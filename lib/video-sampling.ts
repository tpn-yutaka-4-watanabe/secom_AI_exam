import { DRIVE_FRAME_INTERVAL, MAX_DRIVE_FRAMES, MAX_DRIVE_SECONDS, type DriveFrame } from "./drive-review-contract";

type SamplingOptions = { road: HTMLVideoElement; cabin: HTMLVideoElement | null; startSeconds: number; endSeconds: number; cabinOffsetSeconds: number; onProgress?: (done: number, total: number) => void; signal: AbortSignal };
function aborted(signal: AbortSignal) { if (signal.aborted) throw new DOMException("中止しました。", "AbortError"); }

function seek(video: HTMLVideoElement, time: number, signal: AbortSignal): Promise<void> {
  aborted(signal);
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error("動画の読み出しがタイムアウトしました。別の形式でお試しください。")), 15_000);
    const target = Math.max(0, Math.min(time, video.duration - 0.01));
    const finish = (error?: Error) => { window.clearTimeout(timer); video.removeEventListener("seeked", done); video.removeEventListener("loadeddata", done); video.removeEventListener("error", failed); signal.removeEventListener("abort", cancel); if (error) reject(error); else resolve(); };
    const done = () => { if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) < 0.01) finish(); }, failed = () => finish(new Error("動画を読み出せません。")), cancel = () => finish(new DOMException("中止しました。", "AbortError"));
    video.addEventListener("seeked", done); video.addEventListener("loadeddata", done); video.addEventListener("error", failed, { once: true }); signal.addEventListener("abort", cancel, { once: true });
    video.pause();
    if (Math.abs(video.currentTime - target) >= 0.002) video.currentTime = target;
    done();
  });
}

export async function sampleFrames(options: SamplingOptions): Promise<DriveFrame[]> {
  const { road, cabin, startSeconds, endSeconds, cabinOffsetSeconds, signal, onProgress } = options;
  if (![startSeconds, endSeconds, road.duration, cabinOffsetSeconds].every(Number.isFinite) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > road.duration + 0.01 || endSeconds - startSeconds > MAX_DRIVE_SECONDS) throw new Error("解析区間は動画内の20秒以内で指定してください。");
  if (cabin && (!Number.isFinite(cabin.duration) || startSeconds + cabinOffsetSeconds < 0 || endSeconds + cabinOffsetSeconds > cabin.duration + 0.01)) throw new Error("車内動画と解析区間の時刻が合っていません。時刻差を確認してください。");
  const times: number[] = [];
  for (let t = startSeconds; t <= endSeconds + 0.001; t += DRIVE_FRAME_INTERVAL) times.push(Math.min(t, endSeconds));
  const total = times.length * (cabin ? 2 : 1); if (total > MAX_DRIVE_FRAMES) throw new Error("画像枚数が上限を超えています。");
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d"); if (!context) throw new Error("このブラウザでは画像抽出できません。");
  const result: DriveFrame[] = [];
  for (const timeSeconds of times) {
    for (const [view, video, offset] of [["road", road, 0], ["cabin", cabin, cabinOffsetSeconds]] as const) {
      if (!video) continue;
      aborted(signal); await seek(video, timeSeconds + offset, signal); aborted(signal);
      if (!video.videoWidth || !video.videoHeight) throw new Error("動画の映像を取得できません。");
      const scale = Math.min(1, 768 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      let dataUrl: string;
      try { dataUrl = canvas.toDataURL("image/jpeg", 0.7); } catch { throw new Error("動画から画像を抽出できません。同じアプリのサンプルかローカル動画を使ってください。"); }
      if (dataUrl.length > 220_000) dataUrl = canvas.toDataURL("image/jpeg", 0.45);
      if (dataUrl.length > 240_000) throw new Error("画像サイズが上限を超えました。小さい解像度の動画でお試しください。");
      result.push({ id: `${view}-${result.length + 1}`, view, timeSeconds: Math.round(timeSeconds * 1000) / 1000, dataUrl });
      onProgress?.(result.length, total);
    }
  }
  return result;
}
