import type { DriveReview } from "./drive-review-contract";

export const GEMINI_DRIVE_MODEL = "gemini-4-hydrogen";
export const GEMINI_SEGMENT_SECONDS = 600;
export const GEMINI_CHUNK_BYTES = 8 * 1024 * 1024;
export const GEMINI_UPLOAD_MAX_BYTES = 4 * 1024 * 1024 * 1024;
export type GeminiUpload = {
  id: string; filename: string; mimeType: string; bytes: number; received: number;
  createdAt: string; updatedAt: string; state: "uploading" | "processing" | "ready" | "failed" | "deleted";
  sessionUrl: string; fileName: string; fileUri?: string; durationSeconds?: number; expiresAt?: string;
  jobId?: string;
};
export type GeminiSegment = {
  index: number; startSeconds: number; endSeconds: number;
  state: "pending" | "running" | "completed" | "failed";
  review?: DriveReview; error?: string; reservedJpy: number;
};
export type GeminiDriveJob = {
  id: string; title: string; createdAt: string; updatedAt: string;
  state: "initializing" | "queued" | "processing" | "completed" | "failed";
  phase: string; roadUploadId: string; cabinUploadId: string | null; offsetSeconds: number;
  startSeconds: number; endSeconds: number; segments: GeminiSegment[];
  summary?: DriveReview["result"]; error?: string; costJpy: number;
};
export type GeminiJobView = Omit<GeminiDriveJob, "roadUploadId" | "cabinUploadId"> & { interrupted: boolean };

export function makeGeminiSegments(start: number, end: number): GeminiSegment[] {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > 14400) throw new Error("解析範囲は動画内の4時間以内で指定してください。");
  const result: GeminiSegment[] = [];
  for (let t = start; t < end; t += GEMINI_SEGMENT_SECONDS) result.push({ index: result.length, startSeconds: t, endSeconds: Math.min(end, t + GEMINI_SEGMENT_SECONDS), state: "pending", reservedJpy: 0 });
  return result;
}
export function geminiJobView(job: GeminiDriveJob): GeminiJobView {
  const { roadUploadId: _road, cabinUploadId: _cabin, ...safe } = job;
  void _road; void _cabin;
  return { ...safe, interrupted: job.state === "processing" && Date.now() - Date.parse(job.updatedAt) > 120_000 };
}
