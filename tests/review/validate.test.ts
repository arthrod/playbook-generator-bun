import { describe, expect, it } from "bun:test";
import type {
  EditOp,
  Paragraph,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import { getCatalogPlaybookById } from "../../playbooks/catalog.ts";
import {
  reviewChunkWithRetry,
  validateChunkOps,
} from "../../src/review/validate.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";
import { LlmApiError } from "../../src/llm/openai.ts";

const PARAGRAPHS: Paragraph[] = [
  {
    id: "p1",
    index: 0,
    text: "Confidentiality obligations survive for five (5) years after expiration.",
    sectionPath: ["Term"],
  },
  {
    id: "p2",
    index: 1,
    text: "Return or destroy materials within ten (10) business days of request.",
    sectionPath: ["Return"],
  },
  {
    id: "p3",
    index: 2,
    text: "Repeated token aaa and repeated word party and party appear here.",
    sectionPath: ["Misc"],
  },
  {
    id: "p4",
    index: 3,
    text: "Governing law is the State of Delaware without conflict rules.",
    sectionPath: ["General"],
  },
  {
    id: "p5",
    index: 4,
    text: "Neither party may assign this Agreement without prior written consent.",
    sectionPath: ["General"],
  },
];

const CLEAN_DRAFT: PriorDraftAssessment = {
  sourceKind: "docx",
  isCounterpartyResponse: false,
  hasTrackChanges: false,
  changeCount: 0,
  insertionCount: 0,
  deletionCount: 0,
  hasComments: false,
  commentCount: 0,
  authors: [],
  existingChangesSummary: [],
  existingCommentsSummary: [],
  assessmentNote: "Clean draft.",
};

describe("Anchor validator & single-retry reviewer (src/review/validate.ts)", () => {
  it("validateChunkOps accepts valid ops and skips all invalid cases with descriptive reasons", () => {
    const ops: EditOp[] = [
      // Valid replace (clean edit, no external comment_in_redline)
      {
        op: "replace",
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment: "Reduce survival term.",
        comment_in_redline: null,
      },
      // Invalid op enum
      {
        op: "rewrite" as EditOp["op"],
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment: "Bad op kind.",
        comment_in_redline: null,
      },
      // Unknown paragraph
      {
        op: "comment",
        paragraphId: "p999",
        anchor: "anything",
        internal_comment: "Unknown target.",
        comment_in_redline: "Unknown target.",
      },
      // Empty anchor
      {
        op: "comment",
        paragraphId: "p1",
        anchor: "",
        internal_comment: "Empty anchor.",
        comment_in_redline: "Empty anchor.",
      },
      // Anchor not found
      {
        op: "delete",
        paragraphId: "p1",
        anchor: "non-existent phrase",
        internal_comment: "Missing anchor.",
        comment_in_redline: null,
      },
      // Ambiguous anchor (non-overlapping)
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "party",
        internal_comment: "Ambiguous word.",
        comment_in_redline: "Ambiguous word.",
      },
      // Ambiguous overlapping anchor ("aa" in "aaa" occurs at indices 0 and 1)
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "aa",
        internal_comment: "Overlapping ambiguous anchor.",
        comment_in_redline: "Overlapping ambiguous anchor.",
      },
      // Missing newText for replace
      {
        op: "replace",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        internal_comment: "Missing newText.",
        comment_in_redline: null,
      },
      // Missing newText for insert
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: "",
        internal_comment: "Empty newText.",
        comment_in_redline: null,
      },
      // Empty internal_comment
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        internal_comment: "   ",
        comment_in_redline: "Confirm governing law.",
      },
      // Comment op missing comment_in_redline
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        internal_comment: "Internal rationale present.",
        comment_in_redline: null,
      },
    ];

    const { valid, skipped } = validateChunkOps(PARAGRAPHS, ops);
    expect(valid.length).toBe(1);
    expect(valid[0].paragraphId).toBe("p1");

    expect(skipped.length).toBe(10);
    expect(skipped[0].reason).toContain("invalid_op");
    expect(skipped[1].reason).toContain("unknown_paragraph");
    expect(skipped[2].reason).toContain("empty_anchor");
    expect(skipped[3].reason).toContain("anchor_not_found");
    expect(skipped[4].reason).toContain("anchor_ambiguous");
    expect(skipped[5].reason).toContain("anchor_ambiguous");
    expect(skipped[6].reason).toContain("missing_new_text");
    expect(skipped[7].reason).toContain("missing_new_text");
    expect(skipped[8].reason).toContain("empty_internal_comment");
    expect(skipped[9].reason).toContain("empty_comment_in_redline");
  });

  it("reviewChunkWithRetry performs 0 retries (attempts: 1) when all ops are valid on attempt 1", async () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const provider = new FakeLlmProvider({
      scriptedReviewOps: [
        {
          op: "replace",
          paragraphId: "p1",
          anchor: "five (5) years",
          newText: "three (3) years",
          internal_comment: "Align survival term.",
          comment_in_redline: null,
        },
        {
          op: "comment",
          paragraphId: "p4",
          anchor: "State of Delaware",
          internal_comment: "Confirm governing law.",
          comment_in_redline: "Please confirm Delaware governing law.",
        },
      ],
    });

    const result = await reviewChunkWithRetry(
      provider,
      PARAGRAPHS,
      nda,
      CLEAN_DRAFT,
    );
    expect(result.attempts).toBe(1);
    expect(provider.calls.filter((c) => c.method === "reviewChunk").length).toBe(1);
    expect(result.valid.length).toBe(2);
    expect(result.skipped).toEqual([]);
  });

  it("reviewChunkWithRetry retries once when 2 of 5 ops have bad anchors and fixes them on retry (attempts: 2, 5 valid)", async () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const threeValid: EditOp[] = [
      {
        op: "replace",
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment: "Op 1",
        comment_in_redline: null,
      },
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: " (excluding backups)",
        internal_comment: "Op 2",
        comment_in_redline: "Added backup carve-out.",
      },
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        internal_comment: "Op 3",
        comment_in_redline: "Op 3 external",
      },
    ];

    const provider = new FakeLlmProvider({
      scriptedReviewOps: (_paragraphs, _pb, attempt) => {
        if (attempt === 1) {
          return [
            ...threeValid,
            {
              op: "comment",
              paragraphId: "p5",
              anchor: "BAD_ANCHOR_ONE",
              internal_comment: "Op 4",
              comment_in_redline: "Op 4 external",
            },
            {
              op: "comment",
              paragraphId: "p3",
              anchor: "party", // ambiguous
              internal_comment: "Op 5",
              comment_in_redline: "Op 5 external",
            },
          ];
        }
        return [
          ...threeValid,
          {
            op: "comment",
            paragraphId: "p5",
            anchor: "prior written consent",
            internal_comment: "Op 4 fixed",
            comment_in_redline: "Op 4 external",
          },
          {
            op: "comment",
            paragraphId: "p3",
            anchor: "Repeated token aaa",
            internal_comment: "Op 5 fixed",
            comment_in_redline: "Op 5 external",
          },
        ];
      },
    });

    const result = await reviewChunkWithRetry(
      provider,
      PARAGRAPHS,
      nda,
      CLEAN_DRAFT,
    );
    expect(result.attempts).toBe(2);
    expect(provider.calls.filter((c) => c.method === "reviewChunk").length).toBe(2);
    expect(result.valid.length).toBe(5);
    expect(result.skipped).toEqual([]);
  });

  it("reviewChunkWithRetry keeps 3 valid ops and skips 2 persistently bad ops after exactly 2 calls", async () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const fiveOpsTwoBad: EditOp[] = [
      {
        op: "replace",
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment: "Op 1",
        comment_in_redline: null,
      },
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: " (excluding backups)",
        internal_comment: "Op 2",
        comment_in_redline: null,
      },
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        internal_comment: "Op 3",
        comment_in_redline: "Op 3 external",
      },
      {
        op: "comment",
        paragraphId: "p5",
        anchor: "STILL_MISSING_ANCHOR",
        internal_comment: "Op 4 bad",
        comment_in_redline: "Op 4 bad external",
      },
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "party",
        internal_comment: "Op 5 ambiguous",
        comment_in_redline: "Op 5 ambiguous external",
      },
    ];

    const provider = new FakeLlmProvider({
      scriptedReviewOps: fiveOpsTwoBad,
    });

    const result = await reviewChunkWithRetry(
      provider,
      PARAGRAPHS,
      nda,
      CLEAN_DRAFT,
    );
    expect(result.attempts).toBe(2);
    expect(provider.calls.filter((c) => c.method === "reviewChunk").length).toBe(2);
    expect(result.valid.length).toBe(3);
    expect(result.skipped.length).toBe(2);
    expect(result.skipped[0].reason).toContain("anchor_not_found");
    expect(result.skipped[1].reason).toContain("anchor_ambiguous");
  });
});

it("retains first-pass edits on transient repair failures and propagates authentication failures", async () => {
  const nda = getCatalogPlaybookById("pb-mutual-nda")!;
  const valid: EditOp = {
    op: "replace", paragraphId: "p1", anchor: "five (5) years", newText: "three (3) years",
    internal_comment: "Align survival term.", comment_in_redline: null,
  };
  const invalid = { ...valid, anchor: "missing anchor" };
  const run = (status: number) => {
    const provider = new FakeLlmProvider({
      scriptedReviewOps: (_paragraphs, _playbook, attempt) => {
        if (attempt === 2) throw new LlmApiError("Repair failed", { status });
        return [valid, invalid];
      },
    });
    return reviewChunkWithRetry(provider, PARAGRAPHS, nda, CLEAN_DRAFT);
  };

  const outcome = await run(503).catch((error: unknown) => error);
  expect(outcome).toMatchObject({
    valid: [valid],
    skipped: [{ op: invalid, reason: expect.stringContaining("anchor_not_found") }],
    attempts: 2,
    retryFailed: true,
  });
  await expect(run(401)).rejects.toMatchObject({ status: 401 });
  await expect(run(403)).rejects.toMatchObject({ status: 403 });
});

it("sends repair context and retains first-pass skips until a valid matching repair", async () => {
  const nda = getCatalogPlaybookById("pb-mutual-nda")!;
  const first: EditOp = {
    op: "replace", paragraphId: "p1", anchor: "missing first anchor",
    newText: "three (3) years", internal_comment: "Shorten survival.", comment_in_redline: null,
  };
  const second: EditOp = {
    ...first, anchor: "missing second anchor", newText: "four (4) years",
  };
  const repaired = { ...first, anchor: "five (5) years" };
  const unrelated = { ...repaired, anchor: "after expiration", newText: "after termination" };
  for (const repairs of [[], [repaired, unrelated]]) {
    const provider = new FakeLlmProvider({
      capturePrompts: true,
      scriptedReviewOps: (_paragraphs, _playbook, attempt) =>
        attempt === 1 ? [first, second] : repairs,
    });
    const result = await reviewChunkWithRetry(provider, PARAGRAPHS, nda, CLEAN_DRAFT);
    expect(result.valid).toEqual(repairs);
    expect(result.skipped.map(({ op }) => op)).toEqual(repairs.length > 0 ? [second] : [first, second]);
    expect(provider.calls[1].prompt).toContain("missing first anchor");
    expect(provider.calls[1].prompt).toContain("missing second anchor");
    expect(provider.calls[1].prompt).toContain("anchor_not_found");
  }
});
