import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

test("saved driving samples load completed real results without AI calls or private upload data", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("Saved samples must not call AI or storage"); };
  try {
    const { GEMINI_SAVED_SAMPLES } = await loadTs("lib/gemini-drive-samples.ts");
    assert.deepEqual(GEMINI_SAVED_SAMPLES.map(s => s.id), ["wintry", "urban"]);
    for (const { job } of GEMINI_SAVED_SAMPLES) {
      assert.equal(job.state, "completed");
      assert.equal(job.interrupted, false);
      assert.doesNotMatch(JSON.stringify(job), /AIza|sessionUrl|fileUri|roadUploadId|cabinUploadId/);
      assert.ok(job.summary.criteria.length > 0);
      for (const segment of job.segments) {
        assert.equal(segment.state, "completed");
        for (const item of segment.review.result.criteria) {
          for (const evidence of item.evidence) {
            assert.ok(evidence.timeSeconds >= segment.startSeconds && evidence.timeSeconds <= segment.endSeconds);
          }
        }
      }
    }
    const long = GEMINI_SAVED_SAMPLES[0].job;
    assert.deepEqual(long.segments.map(s => [s.startSeconds, s.endSeconds]), [[0, 600], [600, 1200], [1200, 1800], [1800, 2380]]);
    assert.equal(long.costJpy, 75.14);
  } finally { globalThis.fetch = originalFetch; }
});
