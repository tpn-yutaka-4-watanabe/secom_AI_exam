import { isAdminRequest } from "@/lib/admin-auth";
import { driveConfigurationStatus, reviewDrive, validateDriveInput } from "@/lib/drive-review";
import { readDriveReview, saveDriveReview } from "@/lib/drive-review-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const busy = new Set<string>();

export async function GET(request: Request) {
  if (!isAdminRequest(request.headers)) return Response.json({ error: "管理者認証に失敗しました。" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return Response.json(driveConfigurationStatus());
  if (!/^[a-f0-9-]{36}$/.test(id)) return Response.json({ error: "解析IDが不正です。" }, { status: 400 });
  try { const review = await readDriveReview(id); return review ? Response.json({ review }) : Response.json({ error: "解析結果が見つかりません。" }, { status: 404 }); }
  catch { return Response.json({ error: "保存結果の読み出しに失敗しました。" }, { status: 500 }); }
}

async function readLimitedJson(request: Request) {
  const max = 11_000_000;
  if (Number(request.headers.get("content-length")) > max || !request.body) throw new Error("解析画像が大きすぎるか、データがありません。");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > max) { await reader.cancel(); throw new Error("解析画像が大きすぎます。"); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export async function POST(request: Request) {
  if (!isAdminRequest(request.headers)) return Response.json({ error: "管理者認証に失敗しました。" }, { status: 401 });
  if (!driveConfigurationStatus().configured) return Response.json({ error: "運転映像用Foundryの接続設定がまだありません。" }, { status: 503 });
  // Process-local admission limit; this is a low-volume admin-only prototype, not a distributed queue.
  if (busy.size >= 2) return Response.json({ error: "現在解析中です。完了後にもう一度お試しください。" }, { status: 429 });
  let input;
  try { input = validateDriveInput(await readLimitedJson(request)); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "解析データが不正です。" }, { status: 400 }); }
  if (busy.size >= 2) return Response.json({ error: "現在解析中です。完了後にもう一度お試しください。" }, { status: 429 });
  const token = crypto.randomUUID(); busy.add(token);
  try {
    const review = await reviewDrive(input);
    try { const saved = { ...review, storage: { saved: true } }; await saveDriveReview(saved); return Response.json({ review: saved }); }
    catch { return Response.json({ review, warning: "AI解析は完了しましたが保存に失敗しました。JSONをダウンロードして保管してください。" }); }
  } catch (error) { return Response.json({ error: error instanceof Error && !/api-key|https:|data:image|base64/i.test(error.message) ? error.message : "Foundry解析に失敗しました。設定・通信・画像形式を確認してください。" }, { status: 502 }); }
  finally { busy.delete(token); }
}
