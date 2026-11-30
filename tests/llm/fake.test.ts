import { describe, expect, it } from "bun:test";
import type {
  ClassificationResult,
  Paragraph,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import {
  getCatalogPlaybookById,
  getDecisionCatalogSummaries,
} from "../../playbooks/catalog.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";
import { reviewChunkWithRetry } from "../../src/review/validate.ts";

const NDA_PLAYBOOK = getCatalogPlaybookById("pb-mutual-nda")!;
const CATALOG = getDecisionCatalogSummaries();

const NDA_PARAGRAPHS: Paragraph[] = [
  {
    id: "p5",
    index: 5,
    text: "Confidentiality obligations shall survive for five (5) years following termination.",
    sectionPath: ["Term"],
  },
  {
    id: "p11",
    index: 11,
    text: "Receiving Party shall return all materials within ten (10) business days.",
    sectionPath: ["Return"],
  },
  {
    id: "p13",
    index: 13,
    text: "This Agreement is governed by the laws of the State of Delaware.",
    sectionPath: ["Governing Law"],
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

const COUNTERPARTY_DRAFT: PriorDraftAssessment = {
  ...CLEAN_DRAFT,
  isCounterpartyResponse: true,
  hasTrackChanges: true,
  changeCount: 2,
  insertionCount: 1,
  deletionCount: 1,
  hasComments: true,
  commentCount: 1,
  authors: ["Counterparty Counsel"],
  assessmentNote: "Counterparty draft.",
};

const NDA_CLASSIFICATION: ClassificationResult = {
  category: "matched_playbook",
  matched_playbook_id: "pb-mutual-nda",
  detected_document_type: "Mutual Non-Disclosure Agreement",
  confidence: 0.95,
  rationale: "NDA",
};

describe("Instrumented FakeLlmProvider (src/llm/fake.ts)", () => {
  it("records calls[] with real prompts containing playbook id, version, and every rule id", async () => {
    const fake = new FakeLlmProvider();
    const ops = await fake.reviewChunk(NDA_PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);

    expect(ops.length).toBe(3);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].method).toBe("reviewChunk");
    expect(fake.calls[0].paragraphIds).toEqual(["p5", "p11", "p13"]);
    expect(fake.calls[0].playbookId).toBe(NDA_PLAYBOOK.id);
    expect(fake.calls[0].prompt).toContain(NDA_PLAYBOOK.id);
    expect(fake.calls[0].prompt).toContain(`Version: ${NDA_PLAYBOOK.version}`);
    for (const rule of NDA_PLAYBOOK.record.rules) {
      expect(fake.calls[0].prompt).toContain(rule.id);
    }

    fake.reset();
    expect(fake.calls).toEqual([]);
    expect(fake.maxInFlight).toBe(0);
    expect(fake.inFlight).toBe(0);
  });

  it("tracks inFlight and maxInFlight accurately under concurrent Promise.all with delayMs", async () => {
    const fake = new FakeLlmProvider({ delayMs: 25 });

    await Promise.all([
      fake.reviewChunk([NDA_PARAGRAPHS[0]], NDA_PLAYBOOK, CLEAN_DRAFT),
      fake.reviewChunk([NDA_PARAGRAPHS[1]], NDA_PLAYBOOK, CLEAN_DRAFT),
      fake.reviewChunk([NDA_PARAGRAPHS[2]], NDA_PLAYBOOK, CLEAN_DRAFT),
      fake.reviewChunk(NDA_PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT),
    ]);

    expect(fake.maxInFlight).toBe(4);
    expect(fake.inFlight).toBe(0);
    expect(fake.calls.length).toBe(4);
  });

  it("injects permanent errors on configured failChunkIndices", async () => {
    const fake = new FakeLlmProvider({ failChunkIndices: [1] });

    const ops0 = await fake.reviewChunk([NDA_PARAGRAPHS[0]], NDA_PLAYBOOK, CLEAN_DRAFT);
    expect(ops0.length).toBeGreaterThan(0);

    await expect(
      fake.reviewChunk([NDA_PARAGRAPHS[1]], NDA_PLAYBOOK, CLEAN_DRAFT),
    ).rejects.toThrow("chunkIndex=1");

    const ops2 = await fake.reviewChunk([NDA_PARAGRAPHS[2]], NDA_PLAYBOOK, CLEAN_DRAFT);
    expect(ops2.length).toBeGreaterThan(0);
    expect(fake.inFlight).toBe(0);
  });

  it("supports badAnchorOnce (fixed on retry) and alwaysBadAnchor (skipped after retry)", async () => {
    const fakeOnce = new FakeLlmProvider({ badAnchorOnce: true });
    const resOnce = await reviewChunkWithRetry(
      fakeOnce,
      NDA_PARAGRAPHS,
      NDA_PLAYBOOK,
      CLEAN_DRAFT,
    );
    expect(resOnce.attempts).toBe(2);
    expect(resOnce.valid.length).toBe(3);
    expect(resOnce.skipped.length).toBe(0);

    const fakeAlways = new FakeLlmProvider({ alwaysBadAnchor: true });
    const resAlways = await reviewChunkWithRetry(
      fakeAlways,
      NDA_PARAGRAPHS,
      NDA_PLAYBOOK,
      CLEAN_DRAFT,
    );
    expect(resAlways.attempts).toBe(2);
    expect(resAlways.valid.length).toBe(0);
    expect(resAlways.skipped.length).toBe(3);
    expect(resAlways.skipped[0].reason).toContain("anchor_not_found");
  });

  it("summarizes both empty and non-empty ops and includes global counterparty-turn assessment when applicable", async () => {
    const fake = new FakeLlmProvider();

    const emptySummary = await fake.summarize(
      [],
      NDA_PLAYBOOK,
      CLEAN_DRAFT,
      NDA_CLASSIFICATION,
    );
    expect(emptySummary.length).toBeGreaterThan(20);
    expect(emptySummary).toContain("No material deviations");

    const ops = await fake.reviewChunk(NDA_PARAGRAPHS, NDA_PLAYBOOK, COUNTERPARTY_DRAFT);
    const cpSummary = await fake.summarize(
      ops,
      NDA_PLAYBOOK,
      COUNTERPARTY_DRAFT,
      NDA_CLASSIFICATION,
    );
    expect(cpSummary).toContain("Global Counterparty-Turn Assessment");
    expect(cpSummary).toContain("Counterparty Counsel");
    expect(cpSummary).toContain("ping-pong");
  });

  it("classifies deterministically using only catalog IDs present in the passed catalog", async () => {
    const fake = new FakeLlmProvider();
    const subsetCatalog = CATALOG.filter((c) => c.id !== "pb-mutual-nda");
    const res = await fake.classifyDocument(
      "MUTUAL NON-DISCLOSURE AGREEMENT between Disclosing Party and Receiving Party.",
      "nda.docx",
      subsetCatalog,
    );
    expect(res.category).toBe("other_agreement");
    expect(res.matched_playbook_id).toBeNull();
  });
});
