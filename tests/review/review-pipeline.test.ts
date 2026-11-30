import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EditOp } from "../../shared/processing_types.ts";
import { createRepos, type ProcessingRepos } from "../../src/db/repo/index.ts";
import { createDocxEngine } from "../../src/docx/engine.ts";
import { FakeLlmProvider, type FakeLlmProviderOptions } from "../../src/llm/fake.ts";
import { LlmApiError } from "../../src/llm/openai.ts";
import { createReviewPipeline, StaleClaimError } from "../../src/pipeline/review-pipeline.ts";

const input = new Uint8Array(
  readFileSync(join(import.meta.dir, "../../fixtures/small.docx")),
);
const cleanComment = "The agreement aligns with baseline playbook positions.";

async function withReview(
  reviewChunk: FakeLlmProvider["reviewChunk"],
  check: (
    run: (claim?: { jobId: string; attempt: number }) => Promise<void>,
    repos: ProcessingRepos,
    id: string,
  ) => Promise<void>,
  maxChunkTokens = 1,
  scriptedSummary: FakeLlmProviderOptions["scriptedSummary"] = cleanComment,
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
    const llm = new FakeLlmProvider({ scriptedSummary });
    llm.reviewChunk = reviewChunk;
    const processReview = createReviewPipeline({ repos, llm, maxChunkTokens });
    await check((claim) => processReview(review.id, claim), repos, review.id);
  } finally {
    repos.close();
  }
}

it("rejects a reclaimed attempt without overwriting the newer review or output", async () => {
  const newerOutput = new Uint8Array([1, 2, 3]);
  let reclaim: () => void;
  await withReview(async () => {
    reclaim();
    return [];
  }, async (run, repos, id) => {
    repos.jobs.enqueue(id);
    const oldJob = repos.jobs.claimNext(10, { now: 0 })!;
    let newerReview: ReturnType<typeof repos.reviews.markDone>;
    reclaim = () => {
      const newerJob = repos.jobs.claimNext(10, { now: 10 });
      expect(newerJob?.attempts).toBe(oldJob.attempts + 1);
      repos.blobs.put(id, "output", newerOutput);
      newerReview = repos.reviews.markDone(id, {
        outcome: "redlined",
        general_comment: "Published by the newer attempt.",
      });
    };

    await expect(run({ jobId: oldJob.id, attempt: oldJob.attempts }))
      .rejects.toBeInstanceOf(StaleClaimError);
    expect(repos.reviews.getById(id)).toEqual(newerReview!);
    expect(repos.blobs.get(id, "output")).toEqual(newerOutput);
  }, 30_000);
});

it("rolls back the output if finishing a claimed review fails", async () => {
  await withReview(async () => [], async (run, repos, id) => {
    repos.jobs.enqueue(id);
    const job = repos.jobs.claimNext(10, { now: 0 })!;
    repos.db.exec(`
      CREATE TRIGGER reject_done BEFORE UPDATE OF status ON reviews
      WHEN NEW.status = 'done'
      BEGIN
        SELECT RAISE(ABORT, 'cannot finish review');
      END
    `);

    await expect(run({ jobId: job.id, attempt: job.attempts }))
      .rejects.toThrow("cannot finish review");
    expect(repos.reviews.getById(id)?.status).toBe("running");
    expect(repos.blobs.has(id, "output")).toBe(false);
  }, 30_000);
});

it.each(["not_a_legal_document", "other_legal_document"] as const)(
  "rejects a claim that stops running before publishing classification %s",
  async (category) => {
    const repos = createRepos(":memory:");
    try {
      const { review } = repos.createReviewWithJob({
        file_name: "small.docx",
        kind: "docx",
        selection_mode: "auto",
      }, input);
      const claim = repos.jobs.claimNext(10, { now: 0 })!;
      const llm = new FakeLlmProvider({
        scriptedClassification: () => {
          expect(repos.jobs.markDone(claim.id, claim.attempts)?.status).toBe("done");
          return {
            category,
            matched_playbook_id: null,
            detected_document_type: "Test document",
            confidence: 1,
            rationale: "No agreement to review.",
          };
        },
      });

      const run = createReviewPipeline({ repos, llm });
      await expect(run(review.id, { jobId: claim.id, attempt: claim.attempts }))
        .rejects.toBeInstanceOf(StaleClaimError);
      expect(repos.reviews.getById(review.id)?.status).toBe("running");
      expect(repos.blobs.has(review.id, "output")).toBe(false);
    } finally {
      repos.close();
    }
  },
);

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

it.each(["partial", "complete"] as const)("publishes accurate coverage in the review and DOCX (%s)", async (coverage) => {
  const engine = createDocxEngine();
  const paragraphs = await engine.readParagraphs(input);
  await withReview(async ([paragraph]) => {
    if (coverage === "partial" && paragraph.id === paragraphs[0].id) {
      throw new Error("Section unavailable.");
    }
    return [];
  }, async (run, repos, id) => {
    await run();

    const expected = coverage === "partial"
      ? `Partial review: 1 of ${paragraphs.length} sections could not be reviewed automatically; manual review is required for those sections. ${cleanComment}`
      : cleanComment;
    const comments = await engine.listComments(repos.blobs.get(id, "output")!);
    expect(repos.reviews.getById(id)?.general_comment).toBe(expected);
    expect(comments.map((comment) => comment.text)).toContain(expected);
  });
});

it("discloses skipped edits even when all chunks complete", async () => {
  await withReview(async ([paragraph]) => [{
    op: "delete",
    paragraphId: paragraph.id,
    anchor: "__unmatched__",
    internal_comment: "Remove this text.",
    comment_in_redline: null,
  }], async (run, repos, id) => {
    await run();

    const review = repos.reviews.getById(id);
    const expected = `Partial review: Manual review is required for 1 skipped edit. ${cleanComment}`;
    const comments = await createDocxEngine().listComments(repos.blobs.get(id, "output")!);
    expect(review?.skipped_ops).toHaveLength(1);
    expect(review?.general_comment).toBe(expected);
    expect(comments.map((comment) => comment.text)).toContain(expected);
  }, 30_000);
});

it("keeps the first overlapping edit and an independent edit in the same paragraph", async () => {
  const first: EditOp = {
    op: "replace",
    paragraphId: "p5",
    anchor: "five (5) years",
    newText: "three (3) years",
    internal_comment: "Shorten the survival term.",
    comment_in_redline: null,
  };
  const overlapping: EditOp = {
    ...first,
    anchor: "(5) years from the date",
    newText: "years from signing",
  };
  const independent: EditOp = {
    ...first,
    anchor: "applicable law",
    newText: "Delaware law",
  };
  let summarizedOps: EditOp[] = [];
  await withReview(async () => [first, overlapping, independent], async (run, repos, id) => {
    await expect(run()).resolves.toBeUndefined();

    const review = repos.reviews.getById(id);
    expect(review?.status).toBe("done");
    const expectedAnchors = [first.anchor, independent.anchor];
    expect(summarizedOps.map((op) => op.anchor)).toEqual(expectedAnchors);
    expect(review?.applied_ops?.map((op) => op.anchor)).toEqual(expectedAnchors);
    expect(review?.skipped_ops).toEqual([{
      op: overlapping,
      reason: "overlapping_edit: conflicts with p5/five (5) years",
    }]);
    const redlined = await createDocxEngine().readParagraphs(repos.blobs.get(id, "output")!);
    const text = redlined.find((paragraph) => paragraph.id === first.paragraphId)?.text;
    expect(text).toContain("three (3) years from the date of disclosure");
    expect(text).toContain("under Delaware law");
  }, 30_000, (ops) => {
    summarizedOps = ops;
    return cleanComment;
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
