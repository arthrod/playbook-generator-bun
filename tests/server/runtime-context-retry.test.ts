import { afterEach, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRepos } from "../../src/db/repo/index.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";
import { createReviewPipeline } from "../../src/pipeline/review-pipeline.ts";
import {
  clearReviewRuntimeContext,
  getReviewRuntimeContext,
  releaseRuntimeContextIfTerminal,
  setReviewRuntimeContext,
} from "../../src/server/runtime-context.ts";
import { getSessionLogs } from "../../src/server/session-logs.ts";

const input = new Uint8Array(readFileSync(join(import.meta.dir, "../../fixtures/small.docx")));

afterEach(() => {
  clearReviewRuntimeContext("ctx-ttl");
});

function setupReview() {
  const repos = createRepos(":memory:");
  repos.playbooks.seedCatalog();
  const review = repos.reviews.create({
    file_name: "small.docx",
    kind: "docx",
    selection_mode: "manual",
    playbook_id: "pb-universal-other",
  });
  repos.blobs.put(review.id, "input", input);
  return { repos, id: review.id };
}

it("keeps the BYOK runtime context after a retryable failure and clears it after success", async () => {
  const { repos, id } = setupReview();
  try {
    let fail = true;
    const llm = new FakeLlmProvider({ scriptedSummary: "Clean." });
    llm.reviewChunk = async () => {
      if (fail) throw new Error("transient upstream failure");
      return [];
    };
    const processReview = createReviewPipeline({ repos, llm, maxChunkTokens: 30_000 });
    setReviewRuntimeContext(id, { sessionId: "session-retry-0001" });

    await expect(processReview(id, undefined)).rejects.toThrow();
    expect(getReviewRuntimeContext(id)?.sessionId).toBe("session-retry-0001");
    const failed = getSessionLogs("session-retry-0001").find((e) => e.event === "review.failed");
    expect(failed?.detail).toMatchObject({ reviewId: id, attempt: null });

    fail = false;
    await processReview(id, undefined);
    expect(getReviewRuntimeContext(id)).toBeUndefined();
  } finally {
    clearReviewRuntimeContext(id);
    repos.close();
  }
});

it("expires a runtime context only after it sits unused, not from upload time", () => {
  const now = spyOn(Date, "now");
  try {
    now.mockReturnValue(0);
    setReviewRuntimeContext("ctx-ttl", { sessionId: "session-ttl-00001" });
    now.mockReturnValue(90 * 60_000);
    expect(getReviewRuntimeContext("ctx-ttl")).toBeDefined();
    now.mockReturnValue(90 * 60_000 + 110 * 60_000);
    expect(getReviewRuntimeContext("ctx-ttl")).toBeDefined();
    now.mockReturnValue(90 * 60_000 + 110 * 60_000 + 121 * 60_000);
    expect(getReviewRuntimeContext("ctx-ttl")).toBeUndefined();
  } finally {
    now.mockRestore();
  }
});

it("releases the context when the worker reports a terminal failure, not on a requeue", () => {
  setReviewRuntimeContext("ctx-ttl", { sessionId: "session-ttl-00002" });
  releaseRuntimeContextIfTerminal({ status: "queued", review_id: "ctx-ttl" });
  expect(getReviewRuntimeContext("ctx-ttl")).toBeDefined();
  releaseRuntimeContextIfTerminal(null);
  expect(getReviewRuntimeContext("ctx-ttl")).toBeDefined();
  releaseRuntimeContextIfTerminal({ status: "failed", review_id: "ctx-ttl" });
  expect(getReviewRuntimeContext("ctx-ttl")).toBeUndefined();
});
