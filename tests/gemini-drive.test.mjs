import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadTs } from "./load-ts.mjs";
const { makeGeminiSegments, geminiJobView } = await loadTs("lib/gemini-drive-contract.ts");
const { DRIVE_REVIEW_RULES } = await loadTs("lib/drive-review-contract.ts");
const { geminiDriveYen, geminiAttemptBudget, parseGeminiDriveResult, aggregateGeminiSegments, createGeminiJob, runGeminiJob } = await loadTs("lib/gemini-drive.ts");
const { writeGeminiRecord, readGeminiRecord } = await loadTs("lib/gemini-drive-store.ts");

function raw(cabin = false) { return { criteria: DRIVE_REVIEW_RULES.map(r => ({ id: r.id, status: r.view === "cabin" && !cabin ? "not_observable" : "observed_ok", score: r.view === "cabin" && !cabin ? null : 5, evidence: r.view === "cabin" && !cabin ? [] : [{ elapsed_seconds: 12, description: "実際に見える場面" }], comment: "観察理由" })), summary: "観察", limitations: ["測定データなし"] }; }
test("native video plan uses contiguous 10-minute intervals including final remainder", () => {
  const segments = makeGeminiSegments(5, 1830);
  assert.deepEqual(segments.map(s => [s.startSeconds, s.endSeconds]), [[5, 605], [605, 1205], [1205, 1805], [1805, 1830]]);
  for (const times of [[-1, 600], [0, Infinity], [2, 1], [0, 14401]]) assert.throws(() => makeGeminiSegments(...times));
});
test("Gemini timestamp evidence is validated and translated to original video time", () => {
  const parsed = parseGeminiDriveResult({ ...raw(), total_score: 999 }, 600, 1200, false);
  assert.equal(parsed.observedScore, 25); assert.equal(parsed.criteria[0].evidence[0].timeSeconds, 612);
  assert.ok(parsed.criteria.slice(5).every(c => c.score === null));
  for (const mutate of [r => { r.criteria[0].evidence[0].elapsed_seconds = 601; }, r => { r.criteria[0].score = 6; }, r => { r.criteria.pop(); }, r => { r.criteria[1].id = "D01"; }, r => { r.criteria[0].evidence = []; }]) { const r = raw(); mutate(r); assert.throws(() => parseGeminiDriveResult(r, 600, 1200, false)); }
  assert.throws(() => parseGeminiDriveResult(raw(true), 0, 600, false));
});
test("aggregate keeps worst observed item, excludes unknowns and does not sum repeated penalties", () => {
  const segments = makeGeminiSegments(0, 1800);
  const first = parseGeminiDriveResult(raw(), 0, 600, false), second = structuredClone(first);
  second.criteria[0].score = 2; second.criteria[0].status = "issue";
  segments[0] = { ...segments[0], state: "completed", review: { result: first } };
  segments[1] = { ...segments[1], state: "completed", review: { result: second } };
  const all = aggregateGeminiSegments(segments);
  assert.equal(all.criteria[0].score, 2); assert.equal(all.observedScore, 22); assert.equal(all.observedMaxScore, 25);
  assert.equal(all.criteria[0].evidence.length, 1); assert.match(all.criteria[0].comment, /未採点/);
});
test("budget includes thought/output allowance and actual previous attempts", () => {
  assert.equal(geminiDriveYen(120000, 8000), 52.8);
  const reserve = geminiAttemptBudget(120000); assert.ok(reserve < 100);
  assert.ok(geminiAttemptBudget(120000, 20) < 100);
  assert.throws(() => geminiAttemptBudget(120000, 60), /100円/);
  assert.throws(() => geminiAttemptBudget(NaN)); assert.throws(() => geminiAttemptBudget(900001));
});
test("job storage CAS prevents concurrent claims and public view excludes upload identifiers", async () => {
  const old = process.env.AZURE_STORAGE_CONNECTION_STRING; process.env.AZURE_STORAGE_CONNECTION_STRING = "";
  try {
    const id = randomUUID(), data = { id, state: "processing", updatedAt: new Date(Date.now() - 180000).toISOString(), roadUploadId: "private", cabinUploadId: "private" };
    const etag = await writeGeminiRecord("jobs", id, data, null);
    const claims = await Promise.allSettled([writeGeminiRecord("jobs", id, { ...data, winner: 1 }, etag), writeGeminiRecord("jobs", id, { ...data, winner: 2 }, etag)]);
    assert.equal(claims.filter(r => r.status === "fulfilled").length, 1);
    const safe = geminiJobView(data); assert.equal(safe.interrupted, true); assert.equal(safe.roadUploadId, undefined); assert.equal(safe.cabinUploadId, undefined);
    await assert.rejects(readGeminiRecord("jobs", "../private"));
  } finally { if (old === undefined) delete process.env.AZURE_STORAGE_CONNECTION_STRING; else process.env.AZURE_STORAGE_CONNECTION_STRING = old; }
});
test("native job is idempotent and worker never sends a second ambiguous inference", async () => {
  const oldStorage = process.env.AZURE_STORAGE_CONNECTION_STRING, oldKey = process.env.GEMINI_API_KEY, oldFetch = globalThis.fetch;
  process.env.AZURE_STORAGE_CONNECTION_STRING = ""; process.env.GEMINI_API_KEY = "fake-key";
  const roadId = randomUUID(), requestId = randomUUID(), now = new Date().toISOString();
  await writeGeminiRecord("uploads", roadId, { id: roadId, filename: "road.mp4", mimeType: "video/mp4", bytes: 10, received: 10, state: "processing", fileName: `files/drv-${roadId}`, fileUri: "https://generativelanguage.googleapis.com/v1beta/files/test", sessionUrl: "private-upload-session", createdAt: now, updatedAt: now }, null);
  try {
    const input = { requestId, roadUploadId: roadId, cabinUploadId: null, title: "検証", startSeconds: 0, endSeconds: 600, offsetSeconds: 0 };
    const a = await createGeminiJob(input), b = await createGeminiJob(input); assert.equal(a.id, b.id);
    await assert.rejects(createGeminiJob({ ...input, endSeconds: 300 }));
    let inference = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(init.headers["x-goog-api-key"], "fake-key");
      if (init.method === "DELETE") return new Response("{}");
      if (url.includes(":countTokens")) return Response.json({ totalTokens: 60000 });
      if (url.includes(":generateContent")) { inference++; throw new Error("Connection lost after dispatch"); }
      return Response.json({ name: `files/drv-${roadId}`, mimeType: "video/mp4", sizeBytes: "10", uri: "https://generativelanguage.googleapis.com/v1beta/files/test", state: "ACTIVE", videoMetadata: { videoDuration: "600s" } });
    };
    await Promise.all([runGeminiJob(requestId), runGeminiJob(requestId)]);
    await runGeminiJob(requestId);
    const saved = (await readGeminiRecord("jobs", requestId)).data;
    assert.equal(inference, 1); assert.equal(saved.state, "failed"); assert.ok(saved.costJpy > 0); assert.match(saved.error, /二重課金/);
    assert.doesNotMatch(JSON.stringify(geminiJobView(saved)), /fake-key|private-upload-session|generativelanguage/);
  } finally { globalThis.fetch = oldFetch; if (oldStorage === undefined) delete process.env.AZURE_STORAGE_CONNECTION_STRING; else process.env.AZURE_STORAGE_CONNECTION_STRING = oldStorage; if (oldKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = oldKey; }
});

test("two complete native-video segments use clip offsets, meter every response and clean up only their own file", async () => {
  const oldStorage = process.env.AZURE_STORAGE_CONNECTION_STRING, oldKey = process.env.GEMINI_API_KEY, oldFetch = globalThis.fetch;
  process.env.AZURE_STORAGE_CONNECTION_STRING = ""; process.env.GEMINI_API_KEY = "fake-key";
  const roadId = randomUUID(), requestId = randomUUID(), now = new Date().toISOString();
  const name = `files/drv-${roadId}`;
  await writeGeminiRecord("uploads", roadId, { id: roadId, filename: "road.mp4", mimeType: "video/mp4", bytes: 10, received: 10, state: "processing", fileName: name, fileUri: "https://generativelanguage.googleapis.com/v1beta/" + name, sessionUrl: "private-session", createdAt: now, updatedAt: now }, null);
  try {
    const clips = [], deleted = [];
    globalThis.fetch = async (url, init) => {
      if (init.method === "DELETE") { deleted.push(url); return new Response("{}"); }
      if (url.includes(":countTokens")) { const b = JSON.parse(init.body); assert.equal(b.generateContentRequest.generationConfig.mediaResolution, "MEDIA_RESOLUTION_LOW"); return Response.json({ totalTokens: 60000 }); }
      if (url.includes(":generateContent")) {
        const body = JSON.parse(init.body); clips.push(body.contents[0].parts.find(p => p.videoMetadata).videoMetadata);
        assert.equal(body.generationConfig.maxOutputTokens, 5000);
        return Response.json({ modelVersion: "gemini-4-hydrogen-test", candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(raw()) }] } }], usageMetadata: { promptTokenCount: 60000, candidatesTokenCount: 1000, thoughtsTokenCount: 1000 } });
      }
      return Response.json({ name, mimeType: "video/mp4", sizeBytes: "10", uri: "https://generativelanguage.googleapis.com/v1beta/" + name, state: "ACTIVE", videoMetadata: { videoDuration: "1200s" } });
    };
    await createGeminiJob({ requestId, roadUploadId: roadId, cabinUploadId: null, title: "分割検証", startSeconds: 0, endSeconds: 1200.08, offsetSeconds: 0 });
    await runGeminiJob(requestId);
    const saved = (await readGeminiRecord("jobs", requestId)).data;
    assert.equal(saved.state, "completed"); assert.equal(saved.segments.length, 2); assert.equal(saved.endSeconds, 1200);
    assert.deepEqual(clips.map(c => [c.startOffset, c.endOffset, c.fps]), [["0s", "600s", 1], ["600s", "1200s", 1]]);
    assert.equal(saved.segments[1].review.result.criteria[0].evidence[0].timeSeconds, 612);
    assert.equal(saved.costJpy, geminiDriveYen(60000, 2000) * 2);
    assert.deepEqual(deleted, ["https://generativelanguage.googleapis.com/v1beta/" + name]);
    assert.equal((await readGeminiRecord("uploads", roadId)).data.sessionUrl, "");
  } finally { globalThis.fetch = oldFetch; if (oldStorage === undefined) delete process.env.AZURE_STORAGE_CONNECTION_STRING; else process.env.AZURE_STORAGE_CONNECTION_STRING = oldStorage; if (oldKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = oldKey; }
});
