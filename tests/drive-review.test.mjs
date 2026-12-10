import assert from "node:assert/strict";
import test from "node:test";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { loadTs } from "./load-ts.mjs";

const { validateDriveInput, parseDriveResult, driveConfigurationStatus, reviewDrive, DRIVE_REVIEW_INSTRUCTIONS } = await loadTs("lib/drive-review.ts");
const { DRIVE_REVIEW_RULES, DRIVE_SAMPLE } = await loadTs("lib/drive-review-contract.ts");
// Minimal SOF header for validation tests; model calls are mocked here.
const jpeg = "data:image/jpeg;base64," + Buffer.from([255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 217]).toString("base64");
function input(cabin = false, end = 3) {
  return { title: "動画検証", road: { filename: "road.webm", durationSeconds: 120, source: "sample" }, cabin: cabin ? { filename: "cabin.mp4", durationSeconds: 120, offsetSeconds: 2 } : null,
    startSeconds: 0, endSeconds: end, frames: Array.from({ length: Math.floor(end) + 1 }, (_, i) => [
      { id: `road-${i}`, view: "road", timeSeconds: i, dataUrl: jpeg }, ...(cabin ? [{ id: `cabin-${i}`, view: "cabin", timeSeconds: i, dataUrl: jpeg }] : []),
    ]).flat() };
}
function response(cabin = false) {
  return { criteria: DRIVE_REVIEW_RULES.map(r => ({ id: r.id, status: r.view === "cabin" && !cabin ? "not_observable" : "observed_ok", score: r.view === "cabin" && !cabin ? null : 5,
    evidence: r.view === "cabin" && !cabin ? [] : [{ frame_id: `${r.view}-0`, description: "提示画像に存在する内容の検証用" }], comment: "形式テスト用の判定理由" })), summary: "形式検証です。", limitations: ["選択区間の間引き画像だけを評価"] };
}

test("dashcam inputs enforce time, synchronization, sampling grid, image limits and distinct IDs", () => {
  assert.equal(validateDriveInput(input()).frames.length, 4);
  assert.equal(validateDriveInput(input(true, 20)).frames.length, 42);
  const windows = input(); windows.road.filename = "C:\\private\\road.webm";
  assert.equal(validateDriveInput(windows).road.filename, "road.webm");
  const invalids = [
    { ...input(), startSeconds: -1 }, { ...input(), endSeconds: 21 }, { ...input(), endSeconds: 1 }, { ...input(), endSeconds: NaN },
    { ...input(), road: { ...input().road, durationSeconds: 2 } }, { ...input(), frames: [] },
    { ...input(), frames: [...input().frames, input().frames[0]] },
    { ...input(), frames: input().frames.map(f => ({ ...f, dataUrl: "https://example.com/private.jpg" })) },
    { ...input(), frames: input().frames.map(f => ({ ...f, dataUrl: "data:image/jpeg;base64,AAAAAA==" })) },
    { ...input(), frames: input().frames.map(f => ({ ...f, dataUrl: jpeg + "A".repeat(240000) })) },
    { ...input(), frames: input().frames.map(f => ({ ...f, timeSeconds: f.timeSeconds + 1 })) },
    { ...input(), frames: input().frames.map(f => ({ ...f, view: "cabin" })) },
    { ...input(true), cabin: { ...input(true).cabin, offsetSeconds: -1 } },
    { ...input(true), cabin: { ...input(true).cabin, durationSeconds: 2 } },
  ];
  for (const value of invalids) assert.throws(() => validateDriveInput(value));
});

test("unobservable and nonapplicable items never become zero or part of an overall pass/fail score", () => {
  const parsed = parseDriveResult(response(), input());
  assert.equal(parsed.observedScore, 25); assert.equal(parsed.observedMaxScore, 25); assert.equal(parsed.fullMaxScore, 40);
  assert.equal(parsed.needsHumanReview, true);
  assert.ok(parsed.criteria.slice(5).every(c => c.score === null && c.status === "not_observable"));
  assert.ok(parsed.limitations.some(l => l.includes("1秒間隔"))); assert.ok(parsed.limitations.some(l => l.includes("車内映像がない")));
  const allUnknown = response(); allUnknown.criteria.forEach(c => { c.status = "not_observable"; c.score = null; c.evidence = []; });
  const unknown = parseDriveResult(allUnknown, input()); assert.equal(unknown.observedScore, null); assert.equal(unknown.observedMaxScore, 0);
  const na = response(); na.criteria[2] = { ...na.criteria[2], status: "not_applicable", score: null, evidence: [] };
  assert.equal(parseDriveResult(na, input()).observedMaxScore, 20);
});

test("only model item scores count; arbitrary totals and fake evidence timestamps cannot change the result", () => {
  const raw = { ...response(true), total_score: 999, score: -20, max_score: 500 };
  raw.criteria[0].score = 3;
  raw.criteria[0].evidence[0].timeSeconds = 999;
  const before = JSON.stringify(raw), parsed = parseDriveResult(raw, input(true));
  assert.equal(parsed.observedScore, 38);
  assert.equal(parsed.criteria[0].evidence[0].timeSeconds, 0);
  assert.equal(JSON.stringify(raw), before);
  for (const mutate of [
    r => { r.criteria.pop(); }, r => { r.criteria[1].id = "D01"; }, r => { r.criteria[0].score = 6; }, r => { r.criteria[0].score = "5"; },
    r => { r.criteria[0].evidence = []; }, r => { r.criteria[0].evidence[0].frame_id = "unknown"; },
    r => { r.criteria[0].evidence[0].frame_id = "cabin-0"; }, r => { r.criteria[0].comment = ""; },
    r => { r.criteria[0].status = "not_observable"; }, r => { r.criteria[0].status = "passed"; },
  ]) { const invalid = response(true); mutate(invalid); assert.throws(() => parseDriveResult(invalid, input(true))); }
  assert.throws(() => parseDriveResult(response(true), input()), /車内映像/);
});

async function mockFoundry(run) {
  const keys = ["DRIVING_FOUNDRY_ENDPOINT", "DRIVING_FOUNDRY_API_KEY", "DRIVING_FOUNDRY_DEPLOYMENT", "DRIVING_FOUNDRY_MODEL"];
  const values = keys.map(k => process.env[k]), fetch = globalThis.fetch;
  ["https://secom-mai.openai.azure.com", "not-a-real-key", "test-driving-review", "gpt-6.1-sol"].forEach((v, i) => { process.env[keys[i]] = v; });
  try { await run(); } finally { keys.forEach((k, i) => { if (values[i] === undefined) delete process.env[k]; else process.env[k] = values[i]; }); globalThis.fetch = fetch; }
}
const azureResponse = raw => new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(raw) }] }], usage: { input_tokens: 100, output_tokens: 50 } }));

test("Foundry uses only the configured secom Azure OpenAI deployment; secrets/frames stay out of saved results", async () => {
  await mockFoundry(async () => {
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++; assert.equal(url, "https://secom-mai.openai.azure.com/openai/v1/responses");
      assert.equal(init.headers["api-key"], "not-a-real-key");
      const body = JSON.parse(init.body); assert.equal(body.model, "test-driving-review"); assert.equal(body.store, false);
      assert.equal(body.text.format.type, "json_schema"); assert.equal(body.text.format.strict, true);
      assert.ok(body.input[0].content.some(p => p.type === "input_image" && p.image_url === jpeg));
      return azureResponse(response());
    };
    assert.equal(driveConfigurationStatus().configured, true);
    const review = await reviewDrive(validateDriveInput(input()));
    assert.equal(calls, 1); assert.equal(review.model, "gpt-6.1-sol"); assert.equal(review.modelVersion, "2026-09-29"); assert.equal(review.result.observedScore, 25); assert.equal(review.storage.saved, false);
    assert.ok(review.cost.estimatedMaxJpy <= 100); assert.equal(review.cost.attempts, 1);
    assert.equal(review.frameManifest.length, 4);
    assert.equal(review.frameManifest[0].sha256, createHash("sha256").update(jpeg).digest("hex"));
    assert.doesNotMatch(JSON.stringify(review), /not-a-real-key|data:image|base64/);
    process.env.DRIVING_FOUNDRY_MODEL = "Qwen3"; assert.equal(driveConfigurationStatus().configured, false);
    await assert.rejects(reviewDrive(input()), /Azure OpenAI/); assert.equal(calls, 1);
    process.env.DRIVING_FOUNDRY_MODEL = "gpt-6.2-astra"; assert.equal(driveConfigurationStatus().configured, false);
    process.env.DRIVING_FOUNDRY_MODEL = "gpt-6.1-sol"; process.env.DRIVING_FOUNDRY_ENDPOINT = "https://attacker.example";
    assert.equal(driveConfigurationStatus().configured, false);
    await assert.rejects(reviewDrive(input()), /Azure OpenAI/); assert.equal(calls, 1);
  });
});

test("malformed AI outputs retry once; model failures cannot create pretend results or expose raw remote errors", async () => {
  await mockFoundry(async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return calls === 1 ? azureResponse({ criteria: [] }) : azureResponse(response()); };
    const retried = await reviewDrive(input());
    assert.equal(retried.result.observedScore, 25); assert.equal(calls, 2);
    assert.equal(retried.cost.attempts, 2); assert.equal(retried.cost.inputTokens, 200); assert.equal(retried.cost.outputTokens, 100);
    calls = 0; globalThis.fetch = async () => { calls++; return azureResponse({ criteria: [] }); };
    await assert.rejects(reviewDrive(input()), /再試行後/); assert.equal(calls, 2);
    globalThis.fetch = async () => new Response("not-a-real-key private image echoed", { status: 429 });
    await assert.rejects(reviewDrive(input()), error => error.message.includes("429") && !error.message.includes("not-a-real-key"));
    delete process.env.DRIVING_FOUNDRY_API_KEY; assert.equal(driveConfigurationStatus().configured, false);
    await assert.rejects(reviewDrive(input()), /接続設定/);
  });
});

test("cost gate blocks large requests before inference and respects usage from rejected attempts", async () => {
  await mockFoundry(async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return azureResponse(response()); };
    await assert.rejects(reviewDrive({ ...input(), frames: Array.from({ length: 60 }, () => input().frames[0]) }), /100円/);
    assert.equal(calls, 0);
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ status: "completed", output: [], usage: { input_tokens: 230000, output_tokens: 8000 } }));
    };
    await assert.rejects(reviewDrive(input()), /上限により再試行を停止/);
    assert.equal(calls, 1);
  });
});

test("prototype is isolated, admin gated, source-attributed and explicitly warns about unobserved movements", async () => {
  const route = await readFile(new URL("../app/api/admin/drive-review/route.ts", import.meta.url), "utf8");
  assert.ok(route.indexOf("isAdminRequest(request.headers)") < route.indexOf("readDriveReview(id)"));
  assert.match(route, /readLimitedJson/); assert.match(route, /reader.cancel/); assert.match(route, /busy.size >= 2/);
  const store = await readFile(new URL("../lib/drive-review-store.ts", import.meta.url), "utf8");
  assert.match(store, /drive-review\/poc-v1/); assert.doesNotMatch(store, /submissions\//);
  const client = await readFile(new URL("../app/admin/[accessKey]/drive-review/DriveReviewClient.tsx", import.meta.url), "utf8");
  assert.match(client, /合否判定には使用しない/); assert.match(client, /全編未評価/); assert.doesNotMatch(client, /localStorage|sessionStorage/);
  assert.match(DRIVE_REVIEW_INSTRUCTIONS, /映っていない動作/); assert.match(DRIVE_REVIEW_INSTRUCTIONS, /合計・小計・百分率・合否は出力しません/);
  assert.equal(DRIVE_SAMPLE.license, "CC0 1.0");
  const sample = new URL("../public/samples/dashcam-urban-cc0.webm", import.meta.url);
  assert.equal((await stat(sample)).size, 20556621);
  const digest = createHash("sha256").update(await readFile(sample)).digest("hex").toUpperCase();
  assert.equal(digest, "FA90043B949A468A4669CF68294C313DB40AD1403EBD785DDFC4E7BD5206AF7F");
});
