import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BlobServiceClient } from "@azure/storage-blob";

export type Stored<T> = { data: T; etag: string };
export class RecordConflict extends Error { constructor() { super("処理状態が更新されました。再読込してください。"); } }
function key(kind: "uploads" | "jobs", id: string) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new Error("受付番号が不正です。");
  return `drive-review/gemini-v1/${kind}/${id}.json`;
}
async function blob(recordKey: string) {
  const connection = process.env.AZURE_STORAGE_CONNECTION_STRING?.trim();
  if (!connection) return null;
  const container = BlobServiceClient.fromConnectionString(connection).getContainerClient(process.env.AZURE_STORAGE_CONTAINER?.trim() || "exam-data");
  await container.createIfNotExists(); return container.getBlockBlobClient(recordKey);
}
export async function readGeminiRecord<T>(kind: "uploads" | "jobs", id: string): Promise<Stored<T> | null> {
  const recordKey = key(kind, id), client = await blob(recordKey);
  if (client) {
    try { const result = await client.download(); const chunks: Buffer[] = []; for await (const chunk of result.readableStreamBody!) chunks.push(Buffer.from(chunk)); return { data: JSON.parse(Buffer.concat(chunks).toString("utf8")), etag: result.etag! }; }
    catch (error) { if ((error as { statusCode?: number }).statusCode === 404) return null; throw error; }
  }
  try { return JSON.parse(await fs.readFile(path.join(process.cwd(), "data", recordKey), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export async function writeGeminiRecord<T>(kind: "uploads" | "jobs", id: string, data: T, previous: string | null): Promise<string> {
  const recordKey = key(kind, id), client = await blob(recordKey);
  if (client) {
    try { const r = await client.uploadData(Buffer.from(JSON.stringify(data)), { blobHTTPHeaders: { blobContentType: "application/json; charset=utf-8" }, conditions: previous ? { ifMatch: previous } : { ifNoneMatch: "*" } }); return r.etag!; }
    catch (error) { if ([409, 412].includes((error as { statusCode: number }).statusCode)) throw new RecordConflict(); throw error; }
  }
  const target = path.join(process.cwd(), "data", recordKey); await fs.mkdir(path.dirname(target), { recursive: true });
  let lock;
  try { lock = await fs.open(target + ".lock", "wx"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new RecordConflict(); throw error; }
  try {
    const current = await readGeminiRecord<T>(kind, id);
    if ((current?.etag || null) !== previous) throw new RecordConflict();
    const etag = randomUUID(), temp = target + "." + etag + ".tmp";
    await fs.writeFile(temp, JSON.stringify({ data, etag }), "utf8"); await fs.rename(temp, target); return etag;
  } finally { await lock.close(); await fs.unlink(target + ".lock"); }
}
