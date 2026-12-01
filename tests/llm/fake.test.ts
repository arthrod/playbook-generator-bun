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
import { extractClassificationSample } from "../../src/review/classifier.ts";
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
    const fake = new FakeLlmProvider({ capturePrompts: true });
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

  it("reports detected counterparty changes and comments without claiming to assess them", async () => {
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
    expect(cpSummary).toContain("Detected 2 existing tracked change(s) and 1 comment(s)");
    expect(cpSummary).toContain("Their acceptability was not assessed in fake mode.");
    expect(cpSummary).not.toContain("Acceptable counterparty edits");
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

it("routes by document type when an NDA mentions a recipe or court order", async () => {
  const fake = new FakeLlmProvider();
  const title = "MUTUAL NON-DISCLOSURE AGREEMENT between Disclosing Party and Receiving Party.";
  for (const clause of [
    "Confidential Information includes the cake recipe.",
    "Receiving Party may disclose Confidential Information under a court order.",
  ]) {
    const result = await fake.classifyDocument(`${title}\n${clause}`, "upload.docx", CATALOG);
    expect(result.matched_playbook_id).toBe("pb-mutual-nda");
  }

  const orderParagraphs: Paragraph[] = [
    { id: "p1", index: 0, text: "COURT ORDER", sectionPath: [] },
    {
      id: "p2", index: 1, sectionPath: [],
      text: "The court orders production of the parties' non-disclosure agreement. ".repeat(8),
    },
  ];
  for (const maxChars of [200, 7500]) {
    const order = await fake.classifyDocument(
      extractClassificationSample(orderParagraphs, maxChars),
      "upload.docx",
      CATALOG,
    );
    expect(order.category).toBe("other_legal_document");
  }
});

it("uses NDA fixture edits only for the NDA playbook and matching clauses", async () => {
  const fake = new FakeLlmProvider();
  const lease = getCatalogPlaybookById("pb-commercial-lease")!;
  const term: Paragraph = {
    id: "p1",
    index: 0,
    text: "The initial term is five (5) years, with notice within ten (10) business days to an agent in the State of Delaware.",
    sectionPath: ["Term"],
  };

  const leaseOps = await fake.reviewChunk([term], lease, CLEAN_DRAFT);
  expect(leaseOps.map(({ op, ruleId }) => [op, ruleId])).toEqual([
    ["comment", lease.record.rules[0].id],
  ]);
  const mixed = {
    ...term,
    text: "Confidentiality obligations shall survive for one year. " + term.text,
  };
  const ndaOps = await fake.reviewChunk([mixed], NDA_PLAYBOOK, CLEAN_DRAFT);
  expect(ndaOps.map(({ op }) => op)).toEqual(["comment"]);
  expect(ndaOps[0].anchor).not.toBe("State of Delaware");
});

it("records call metadata without retaining prompts by default", async () => {
  const fake = new FakeLlmProvider();
  await fake.classifyDocument("Private contract text", "private.docx", CATALOG);
  const ops = await fake.reviewChunk(NDA_PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);
  await fake.summarize(ops, NDA_PLAYBOOK, CLEAN_DRAFT, NDA_CLASSIFICATION);

  expect(fake.calls.map(({ method }) => method)).toEqual([
    "classifyDocument",
    "reviewChunk",
    "summarize",
  ]);
  expect(fake.calls.map(({ prompt }) => prompt)).toEqual([undefined, undefined, undefined]);
});

it("rejects reset while calls are pending and clears metrics once they settle", async () => {
  const fake = new FakeLlmProvider({ delayMs: 10 });
  const pending = fake.reviewChunk(NDA_PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);
  const resetWhilePending = () => fake.reset();
  try {
    expect(resetWhilePending).toThrow("calls are pending");
    expect(fake.inFlight).toBe(1);
  } finally {
    await pending;
  }

  expect(fake.inFlight).toBe(0);
  fake.reset();
  expect(fake.calls).toEqual([]);
  expect(fake.maxInFlight).toBe(0);
});

it("retries independent chunks even when their paragraph IDs match", async () => {
  const fake = new FakeLlmProvider({ badAnchorOnce: true });
  for (const text of ["First independently reviewed clause.", "Second independently reviewed clause."]) {
    const paragraphs: Paragraph[] = [{ id: "p1", index: 0, text, sectionPath: [] }];
    const result = await reviewChunkWithRetry(fake, paragraphs, NDA_PLAYBOOK, CLEAN_DRAFT);
    expect(result.attempts).toBe(2);
    expect(result.valid).toHaveLength(1);
  }
});

it("keeps a chunk's failChunkIndices identity stable across retries", async () => {
  const fake = new FakeLlmProvider({ failChunkIndices: [1] });
  const playbook = getCatalogPlaybookById("pb-mutual-nda")!;
  const draft: PriorDraftAssessment = {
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
  const chunk0 = [{ id: "p1", index: 1, text: "Alpha clause.", sectionPath: [] }];
  const chunk1 = [{ id: "p2", index: 2, text: "Beta clause.", sectionPath: [] }];
  const chunk2 = [{ id: "p3", index: 3, text: "Gamma clause.", sectionPath: [] }];

  await fake.reviewChunk(chunk0, playbook, draft);
  await fake.reviewChunk(chunk0, playbook, draft); // retry of chunk 0
  await expect(fake.reviewChunk(chunk1, playbook, draft)).rejects.toThrow("chunkIndex=1");
  await expect(fake.reviewChunk(chunk2, playbook, draft)).resolves.toBeArray();
});
