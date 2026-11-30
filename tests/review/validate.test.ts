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
      // Valid replace
      {
        op: "replace",
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        comment: "Reduce survival term.",
      },
      // Invalid op enum
      {
        op: "rewrite" as EditOp["op"],
        paragraphId: "p1",
        anchor: "five (5) years",
        newText: "three (3) years",
        comment: "Bad op kind.",
      },
      // Unknown paragraph
      {
        op: "comment",
        paragraphId: "p999",
        anchor: "anything",
        comment: "Unknown target.",
      },
      // Empty anchor
      {
        op: "comment",
        paragraphId: "p1",
        anchor: "",
        comment: "Empty anchor.",
      },
      // Anchor not found
      {
        op: "delete",
        paragraphId: "p1",
        anchor: "non-existent phrase",
        comment: "Missing anchor.",
      },
      // Ambiguous anchor (non-overlapping)
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "party",
        comment: "Ambiguous word.",
      },
      // Ambiguous overlapping anchor ("aa" in "aaa" occurs at indices 0 and 1)
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "aa",
        comment: "Overlapping ambiguous anchor.",
      },
      // Missing newText for replace
      {
        op: "replace",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        comment: "Missing newText.",
      },
      // Missing newText for insert
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: "",
        comment: "Empty newText.",
      },
      // Empty comment
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        comment: "   ",
      },
    ];

    const { valid, skipped } = validateChunkOps(PARAGRAPHS, ops);
    expect(valid.length).toBe(1);
    expect(valid[0].paragraphId).toBe("p1");

    expect(skipped.length).toBe(9);
    expect(skipped[0].reason).toContain("invalid_op");
    expect(skipped[1].reason).toContain("unknown_paragraph");
    expect(skipped[2].reason).toContain("empty_anchor");
    expect(skipped[3].reason).toContain("anchor_not_found");
    expect(skipped[4].reason).toContain("anchor_ambiguous");
    expect(skipped[5].reason).toContain("anchor_ambiguous");
    expect(skipped[6].reason).toContain("missing_new_text");
    expect(skipped[7].reason).toContain("missing_new_text");
    expect(skipped[8].reason).toContain("empty_comment");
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
          comment: "Align survival term.",
        },
        {
          op: "comment",
          paragraphId: "p4",
          anchor: "State of Delaware",
          comment: "Confirm governing law.",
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
        comment: "Op 1",
      },
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: " (excluding backups)",
        comment: "Op 2",
      },
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        comment: "Op 3",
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
              comment: "Op 4",
            },
            {
              op: "comment",
              paragraphId: "p3",
              anchor: "party", // ambiguous
              comment: "Op 5",
            },
          ];
        }
        return [
          ...threeValid,
          {
            op: "comment",
            paragraphId: "p5",
            anchor: "prior written consent",
            comment: "Op 4 fixed",
          },
          {
            op: "comment",
            paragraphId: "p3",
            anchor: "Repeated token aaa",
            comment: "Op 5 fixed",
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
        comment: "Op 1",
      },
      {
        op: "insert",
        paragraphId: "p2",
        anchor: "ten (10) business days",
        newText: " (excluding backups)",
        comment: "Op 2",
      },
      {
        op: "comment",
        paragraphId: "p4",
        anchor: "State of Delaware",
        comment: "Op 3",
      },
      {
        op: "comment",
        paragraphId: "p5",
        anchor: "STILL_MISSING_ANCHOR",
        comment: "Op 4 bad",
      },
      {
        op: "comment",
        paragraphId: "p3",
        anchor: "party",
        comment: "Op 5 ambiguous",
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
