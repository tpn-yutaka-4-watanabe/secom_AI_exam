import { promises as fs } from "node:fs";
import path from "node:path";
import { BlobServiceClient } from "@azure/storage-blob";
import type { DriveReview } from "./drive-review-contract";

function recordPath(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("解析IDが不正です。");
  return `drive-review/poc-v1/${id}/result.json`;
}
async function container() {
  const connection = process.env.AZURE_STORAGE_CONNECTION_STRING?.trim();
  if (!connection) return null;
  const client = BlobServiceClient.fromConnectionString(connection).getContainerClient(process.env.AZURE_STORAGE_CONTAINER?.trim() || "exam-data");
  await client.createIfNotExists(); return client;
}
export async function saveDriveReview(review: DriveReview) {
  const key = recordPath(review.id), client = await container();
  const content = JSON.stringify(review);
  if (client) await client.getBlockBlobClient(key).uploadData(Buffer.from(content), { blobHTTPHeaders: { blobContentType: "application/json; charset=utf-8" }, conditions: { ifNoneMatch: "*" } });
  else { const target = path.join(process.cwd(), "data", key); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, { encoding: "utf8", flag: "wx" }); }
}
export async function readDriveReview(id: string): Promise<DriveReview | null> {
  const key = recordPath(id), client = await container();
  if (client) { const blob = client.getBlobClient(key); if (!await blob.exists()) return null; return JSON.parse((await blob.downloadToBuffer()).toString("utf8")); }
  try { return JSON.parse(await fs.readFile(path.join(process.cwd(), "data", key), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
