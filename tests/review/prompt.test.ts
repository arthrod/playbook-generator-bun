import { describe, expect, it } from "bun:test";
import type {
  ClassificationResult,
  EditOp,
  Paragraph,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import {
  getCatalogPlaybookById,
  UNIVERSAL_PLAYBOOK_ID,
} from "../../playbooks/catalog.ts";
import { buildChunkPrompt, buildSummaryPrompt } from "../../src/review/prompt.ts";

const SAMPLE_PARAGRAPHS: Paragraph[] = [
  {
    id: "p5",
    index: 5,
    text: "Confidentiality obligations shall survive for five (5) years following termination.",
    sectionPath: ["Article 3", "Term"],
  },
  {
    id: "p11",
    index: 11,
    text: "Receiving Party shall return or destroy all Confidential Information within ten (10) business days.",
    sectionPath: ["Article 6", "Return"],
  },
];

const CLEAN_PRIOR_DRAFT: PriorDraftAssessment = {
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
  assessmentNote: "Clean draft with no tracked changes or comments.",
};

const COUNTERPARTY_PRIOR_DRAFT: PriorDraftAssessment = {
  sourceKind: "docx",
  isCounterpartyResponse: true,
  hasTrackChanges: true,
  changeCount: 3,
  insertionCount: 2,
  deletionCount: 1,
  hasComments: true,
  commentCount: 2,
  authors: ["Counterparty Counsel", "Beta Legal"],
  existingChangesSummary: [
    {
      id: "chg-1",
      type: "insert",
      author: "Counterparty Counsel",
      text: "three (3) years",
      paragraphId: "p5",
    },
    {
      id: "chg-2",
      type: "delete",
      author: "Counterparty Counsel",
      text: "five (5) years",
      paragraphId: "p5",
    },
  ],
  existingCommentsSummary: [
    {
      id: "c1",
      author: "Beta Legal",
      text: "We can accept 3 years if trade secrets remain protected as long as they remain trade secrets.",
      paragraphId: "p5",
    },
  ],
  assessmentNote: "Counterparty response with 3 tracked changes and 2 comments.",
};

const NDA_CLASSIFICATION: ClassificationResult = {
  category: "matched_playbook",
  matched_playbook_id: "pb-mutual-nda",
  detected_document_type: "Mutual Non-Disclosure Agreement",
  confidence: 0.95,
  rationale: "Contains mutual confidentiality covenants.",
};

describe("Prompt builders (src/review/prompt.ts)", () => {
  it("buildChunkPrompt includes playbook id, version, agreement type, party vocabulary, and EVERY rule ID", () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const built = buildChunkPrompt(SAMPLE_PARAGRAPHS, nda, CLEAN_PRIOR_DRAFT);

    expect(built.system).toContain(nda.id);
    expect(built.system).toContain(`Version: ${nda.version}`);
    expect(built.system).toContain(nda.title);
    expect(built.system).toContain(nda.record.party_vocabulary!);

    for (const rule of nda.record.rules) {
      expect(built.system).toContain(rule.id);
      expect(built.system).toContain(rule.preferred);
      expect(built.system).toContain(rule.avoid);
    }

    expect(built.user).toContain("[p5]");
    expect(built.user).toContain("[p11]");
    expect(built.fullText).toContain(built.system);
    expect(built.fullText).toContain(built.user);

    // Must NOT include counterparty-turn section when isCounterpartyResponse === false
    expect(built.fullText).not.toContain(
      "# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)",
    );
  });

  it("buildChunkPrompt falls back to pb-universal-other when playbook is null or undefined", () => {
    const universal = getCatalogPlaybookById(UNIVERSAL_PLAYBOOK_ID)!;
    const fromNull = buildChunkPrompt(SAMPLE_PARAGRAPHS, null, CLEAN_PRIOR_DRAFT);
    const fromUndefined = buildChunkPrompt(
      SAMPLE_PARAGRAPHS,
      undefined,
      CLEAN_PRIOR_DRAFT,
    );

    expect(fromNull.system).toContain(UNIVERSAL_PLAYBOOK_ID);
    expect(fromUndefined.system).toContain(UNIVERSAL_PLAYBOOK_ID);
    for (const rule of universal.record.rules) {
      expect(fromNull.system).toContain(rule.id);
    }
  });

  it("buildChunkPrompt injects counterparty-turn global assessment context when isCounterpartyResponse === true", () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const built = buildChunkPrompt(
      SAMPLE_PARAGRAPHS,
      nda,
      COUNTERPARTY_PRIOR_DRAFT,
    );

    expect(built.system).toContain(
      "# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)",
    );
    expect(built.system).toContain("Counterparty Counsel, Beta Legal");
    expect(built.system).toContain("3 total (+2 insertions, -1 deletions)");
    expect(built.system).toContain("Comments: 2 total");
    expect(built.system).toContain("ping-pong");
    expect(built.system).toContain("other party");
    expect(built.system).toContain("globally");
    expect(built.system).toContain("We can accept 3 years");
  });

  it("buildSummaryPrompt handles both empty and non-empty ops and injects counterparty-turn guidance iff isCounterpartyResponse === true", () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const ops: EditOp[] = [
      {
        op: "replace",
        paragraphId: "p5",
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment: "Align survival term.",
        comment_in_redline: null,
        ruleId: "nda-term-survival",
      },
    ];

    const cleanWithOps = buildSummaryPrompt(
      ops,
      nda,
      CLEAN_PRIOR_DRAFT,
      NDA_CLASSIFICATION,
    );
    expect(cleanWithOps.user).toContain("Total Ops: 1");
    expect(cleanWithOps.user).toContain("pb-mutual-nda");
    expect(cleanWithOps.fullText).not.toContain(
      "Global Counterparty-Turn Assessment",
    );

    const cleanEmptyOps = buildSummaryPrompt(
      [],
      nda,
      CLEAN_PRIOR_DRAFT,
      NDA_CLASSIFICATION,
    );
    expect(cleanEmptyOps.user).toContain("Total Ops: 0");
    expect(cleanEmptyOps.user).toContain("None (0 operations proposed)");

    const counterpartySummary = buildSummaryPrompt(
      ops,
      nda,
      COUNTERPARTY_PRIOR_DRAFT,
      NDA_CLASSIFICATION,
    );
    expect(counterpartySummary.system).toContain(
      "Global Counterparty-Turn Assessment",
    );
    expect(counterpartySummary.system).toContain("ping-pong");
    expect(counterpartySummary.user).toContain("Counterparty Counsel, Beta Legal");
  });
});
