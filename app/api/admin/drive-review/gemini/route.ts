import { after } from "next/server";
import { isAdminRequest } from "@/lib/admin-auth";
import { DRIVE_SAMPLE } from "@/lib/drive-review-contract";
import { GEMINI_CHUNK_BYTES, geminiJobView, type GeminiDriveJob } from "@/lib/gemini-drive-contract";
import { GEMINI_SAVED_SAMPLES } from "@/lib/gemini-drive-samples";
import { createGeminiUpload, geminiConfiguration, getGeminiUpload, safeUpload, uploadGeminiChunk } from "@/lib/gemini-drive-api";
import { createGeminiJob, runGeminiJob } from "@/lib/gemini-drive";
import { readGeminiRecord } from "@/lib/gemini-drive-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function start(id: string) { after(async () => { try { await runGeminiJob(id); } catch { console.error("Gemini drive worker could not persist processing state."); } }); }
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "処理に失敗しました。";
  return Response.json({ error: /https?:|AIza|api.?key|sessionUrl|upload_id|base64/i.test(message) ? "処理に失敗しました。設定・通信を確認してください。" : message }, { status: 400 });
}
async function body(request: Request, max: number) {
  if (Number(request.headers.get("content-length")) > max || !request.body) throw new Error("送信データが大きすぎるか、ありません。");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.byteLength; if (size > max) { await reader.cancel(); throw new Error("送信データが上限を超えています。"); } chunks.push(r.value); } }
  finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}
export async function GET(request: Request) {
  if (!isAdminRequest(request.headers)) return Response.json({ error: "管理者認証に失敗しました。" }, { status: 401 });
  try {
    const query = new URL(request.url).searchParams, jobId = query.get("job"), uploadId = query.get("upload");
    const sampleId = query.get("sample");
    if (sampleId) {
      const sample = GEMINI_SAVED_SAMPLES.find(s => s.id === sampleId);
      if (!sample) return Response.json({ error: "サンプルが見つかりません。" }, { status: 404 });
      return Response.json({ job: sample.job }, { headers: { "Cache-Control": "no-store" } });
    }
    if (jobId) {
      const saved = GEMINI_SAVED_SAMPLES.find(s => s.job.id === jobId);
      if (saved) return Response.json({ job: saved.job }, { headers: { "Cache-Control": "no-store" } });
      const record = await readGeminiRecord<GeminiDriveJob>("jobs", jobId);
      if (!record) return Response.json({ error: "受付番号が見つかりません。" }, { status: 404 });
      if (record.data.state === "queued") start(jobId);
      return Response.json({ job: geminiJobView(record.data) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (uploadId) return Response.json({ upload: safeUpload((await getGeminiUpload(uploadId)).data) });
    return Response.json({ ...geminiConfiguration(), sample: DRIVE_SAMPLE, savedSamples: GEMINI_SAVED_SAMPLES.map(({ job: _job, ...sample }) => { void _job; return sample; }), chunkBytes: GEMINI_CHUNK_BYTES });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  if (!isAdminRequest(request.headers)) return Response.json({ error: "管理者認証に失敗しました。" }, { status: 401 });
  if (!geminiConfiguration().configured) return Response.json({ error: "Geminiの接続設定がありません。" }, { status: 503 });
  try {
    const data = JSON.parse((await body(request, 16_384)).toString("utf8"));
    if (data.action === "upload") return Response.json({ upload: safeUpload(await createGeminiUpload(data)) });
    if (data.action === "start") { const job = await createGeminiJob(data); if (job.state === "queued") start(job.id); return Response.json({ job: geminiJobView(job) }, { status: 202 }); }
    return Response.json({ error: "操作が不正です。" }, { status: 400 });
  } catch (error) { return failure(error); }
}
export async function PUT(request: Request) {
  if (!isAdminRequest(request.headers)) return Response.json({ error: "管理者認証に失敗しました。" }, { status: 401 });
  try {
    const id = new URL(request.url).searchParams.get("upload") || "", offset = Number(request.headers.get("x-upload-offset"));
    const upload = await uploadGeminiChunk(id, offset, await body(request, GEMINI_CHUNK_BYTES));
    return Response.json({ upload: safeUpload(upload) });
  } catch (error) { return failure(error); }
}
