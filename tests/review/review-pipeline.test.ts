import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRepos, type ProcessingRepos } from "../../src/db/repo/index.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";
import { LlmApiError } from "../../src/llm/openai.ts";
import { createReviewPipeline } from "../../src/pipeline/review-pipeline.ts";

const input = new Uint8Array(
  readFileSync(join(import.meta.dir, "../../fixtures/small.docx")),
);

async function withReview(
  reviewChunk: FakeLlmProvider["reviewChunk"],
  check: (run: () => Promise<void>, repos: ProcessingRepos, id: string) => Promise<void>,
  maxChunkTokens = 1,
) {
  const repos = createRepos(":memory:");
  try {
    repos.playbooks.seedCatalog();
    const review = repos.reviews.create({
      file_name: "small.docx",
      kind: "docx",
      selection_mode: "manual",
      playbook_id: "pb-universal-other",
    });
    repos.blobs.put(review.id, "input", input);
    const llm = new FakeLlmProvider();
    llm.reviewChunk = reviewChunk;
    const processReview = createReviewPipeline({ repos, llm, maxChunkTokens });
    await check(() => processReview(review.id), repos, review.id);
  } finally {
    repos.close();
  }
}

it.each([
  new LlmApiError("HTTP 403 in upstream response details", { status: 503 }),
  new Error("upstream unavailable while reviewing clause 403"),
])("publishes successful chunks when a non-authentication error mentions 403 (%s)", async (error) => {
  let calls = 0;
  await withReview(async () => {
    if (calls++ === 0) throw error;
    return [];
  }, async (run, repos, id) => {
    await expect(run()).resolves.toBeUndefined();
    expect(repos.reviews.getById(id)?.outcome).toBe("redlined");
    expect(repos.reviews.getById(id)?.warnings.join("\n")).toContain(error.message);
  });
});

it("fails a single-chunk review when the chunk throws an empty error", async () => {
  await withReview(async () => {
    throw new Error("");
  }, async (run, repos, id) => {
    await expect(run()).rejects.toBeInstanceOf(Error);
    expect(repos.blobs.has(id, "output")).toBe(false);
  }, 30_000);
});

it("publishes a single-chunk review with zero edits when the chunk succeeds", async () => {
  await withReview(async () => [], async (run, repos, id) => {
    await run();
    expect(repos.reviews.getById(id)?.applied_ops).toEqual([]);
    expect(repos.blobs.has(id, "output")).toBe(true);
  }, 30_000);
});

it.each([
  new LlmApiError("invalid API key", { status: 401 }),
  new Error("HTTP 403 Forbidden"),
])("aborts on an authentication error even when other chunks succeeded (%s)", async (error) => {
  let calls = 0;
  await withReview(async () => {
    if (calls++ === 0) throw error;
    return [];
  }, async (run, repos, id) => {
    await expect(run()).rejects.toThrow(error.message);
    expect(repos.blobs.has(id, "output")).toBe(false);
  });
});
