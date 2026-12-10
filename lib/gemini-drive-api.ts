import { randomUUID } from "node:crypto";
import { GEMINI_DRIVE_MODEL, GEMINI_UPLOAD_MAX_BYTES, GEMINI_CHUNK_BYTES, type GeminiUpload } from "./gemini-drive-contract";
import { readGeminiRecord, writeGeminiRecord } from "./gemini-drive-store";

const API = "https://generativelanguage.googleapis.com";
export function geminiKey() { const key = process.env.GEMINI_API_KEY?.trim(); if (!key) throw new Error("Geminiの接続設定がありません。"); return key; }
export function geminiConfiguration() { return { configured: Boolean(process.env.GEMINI_API_KEY?.trim()), provider: "Google Gemini", model: GEMINI_DRIVE_MODEL, maxSegmentSeconds: 600, maxUploadBytes: GEMINI_UPLOAD_MAX_BYTES, budgetJpy: 100 }; }
export async function geminiJson(route: string, body?: unknown, timeout = 45_000) {
  const response = await fetch(API + route, { method: body === undefined ? "GET" : "POST", headers: { "x-goog-api-key": geminiKey(), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout), cache: "no-store" });
  if (!response.ok) throw new Error(`Gemini APIエラー（HTTP ${response.status}）。利用枠・接続・動画形式を確認してください。`);
  return await response.json();
}
export async function createGeminiUpload(input: unknown): Promise<GeminiUpload> {
  const value = input as { filename?: unknown; bytes?: unknown; mimeType?: unknown };
  if (!value || typeof value.filename !== "string" || value.filename.length > 240 || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > GEMINI_UPLOAD_MAX_BYTES || !["video/mp4", "video/webm", "video/quicktime", "video/mpeg"].includes(value.mimeType as string)) throw new Error("動画形式・サイズが不正です。MP4・WebM等の4GB以下の動画を指定してください。");
  const id = randomUUID(), fileName = `files/drv-${id}`, mimeType = value.mimeType as string;
  const response = await fetch(API + "/upload/v1beta/files", { method: "POST", headers: { "x-goog-api-key": geminiKey(), "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(value.bytes), "X-Goog-Upload-Header-Content-Type": mimeType }, body: JSON.stringify({ file: { name: fileName, displayName: "運転映像検証 " + id } }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Geminiへのアップロード準備に失敗しました（HTTP ${response.status}）。`);
  const granularity = Number(response.headers.get("x-goog-upload-chunk-granularity")) || 256 * 1024;
  if (GEMINI_CHUNK_BYTES % granularity !== 0) throw new Error("動画転送サイズの仕様が変わっています。管理者が設定を確認してください。");
  const sessionUrl = response.headers.get("x-goog-upload-url") || "";
  const session = new URL(sessionUrl);
  if (session.protocol !== "https:" || session.hostname !== "generativelanguage.googleapis.com" || session.username || session.password) throw new Error("動画アップロード先を確認できませんでした。");
  const now = new Date().toISOString();
  const upload: GeminiUpload = { id, filename: value.filename.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f]/g, ""), mimeType, bytes: value.bytes as number, received: 0, createdAt: now, updatedAt: now, state: "uploading", sessionUrl, fileName };
  await writeGeminiRecord("uploads", id, upload, null); return upload;
}
export function safeUpload(upload: GeminiUpload) { return { id: upload.id, filename: upload.filename, bytes: upload.bytes, received: upload.received, state: upload.state, durationSeconds: upload.durationSeconds }; }
export async function getGeminiUpload(id: string) {
  const record = await readGeminiRecord<GeminiUpload>("uploads", id); if (!record) throw new Error("アップロード受付番号が見つかりません。"); return record;
}
export async function uploadGeminiChunk(id: string, offset: number, bytes: Uint8Array) {
  const record = await getGeminiUpload(id), upload = record.data;
  if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.byteLength || offset + bytes.byteLength > upload.bytes) throw new Error("アップロードの位置・サイズが不正です。");
  if (offset < upload.received) return upload;
  if (upload.state !== "uploading" || offset !== upload.received) throw new Error("アップロードの順序が一致しません。動画を選び直してください。");
  const final = offset + bytes.byteLength === upload.bytes;
  const response = await fetch(upload.sessionUrl, { method: "POST", headers: { "Content-Type": upload.mimeType, "X-Goog-Upload-Offset": String(offset), "X-Goog-Upload-Command": final ? "upload, finalize" : "upload" }, body: Buffer.from(bytes), signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`動画の転送に失敗しました（HTTP ${response.status}）。`);
  if (final) { const result = await response.json(); if (result.file?.name !== upload.fileName || !result.file?.uri) throw new Error("転送した動画の識別情報が一致しません。"); upload.fileUri = result.file.uri; upload.state = "processing"; }
  upload.received += bytes.byteLength; upload.updatedAt = new Date().toISOString();
  await writeGeminiRecord("uploads", id, upload, record.etag); return upload;
}
export async function refreshGeminiUpload(id: string): Promise<GeminiUpload> {
  const record = await getGeminiUpload(id), upload = record.data;
  if (upload.received !== upload.bytes) throw new Error("動画のアップロードが完了していません。");
  const metadata = await geminiJson("/v1beta/" + upload.fileName);
  if (metadata.name !== upload.fileName || metadata.mimeType !== upload.mimeType || Number(metadata.sizeBytes) !== upload.bytes) throw new Error("動画のメタデータが一致しません。");
  if (metadata.state === "FAILED") throw new Error("Geminiで動画を読み込めませんでした。別の形式で保存してお試しください。");
  if (metadata.state === "ACTIVE") {
    const duration = Number.parseFloat(metadata.videoMetadata?.videoDuration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("動画の実際の長さを確認できませんでした。");
    upload.state = "ready"; upload.fileUri = metadata.uri; upload.durationSeconds = duration; upload.expiresAt = metadata.expirationTime; upload.updatedAt = new Date().toISOString();
    await writeGeminiRecord("uploads", id, upload, record.etag);
  }
  return upload;
}
export async function deleteGeminiUpload(id: string) {
  const record = await getGeminiUpload(id);
  const response = await fetch(API + "/v1beta/" + record.data.fileName, { method: "DELETE", headers: { "x-goog-api-key": geminiKey() }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok && response.status !== 404) throw new Error("Google側の一時動画を削除できませんでした。");
  const data = { ...record.data, sessionUrl: "", fileUri: undefined, state: "deleted" as const, updatedAt: new Date().toISOString() };
  await writeGeminiRecord("uploads", id, data, record.etag);
}
