import { describe, expect, it } from "bun:test";
import OpenAI from "openai";
import { createDocxEngine } from "../../src/docx/engine.ts";
import { OpenRouterLlmProvider } from "../../src/llm/openai.ts";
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

  it("puts uploaded counterparty context in the user message and review directives in the system message", () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda")!;
    const built = buildChunkPrompt(
      SAMPLE_PARAGRAPHS,
      nda,
      COUNTERPARTY_PRIOR_DRAFT,
    );

    expect(built.user).toContain("# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)");
    expect(built.user).toContain("Counterparty Counsel, Beta Legal");
    expect(built.user).toContain("3 total (+2 insertions, -1 deletions)");
    expect(built.user).toContain("Comments: 2 total");
    expect(built.user).toContain("We can accept 3 years");
    expect(built.user).toContain('(insert, by Counterparty Counsel): "three (3) years"');
    expect(built.system).not.toContain("Counterparty Counsel");
    expect(built.system).not.toContain("We can accept 3 years");
    expect(built.system).toContain("CRITICAL COUNTERPARTY-TURN DIRECTIVES");
    expect(built.system).toContain("ping-pong");
    expect(built.system).toContain("other party");
    expect(built.system).toContain("globally");
  });

  it("summarizes detected counterparty changes and proposed edits without inferring acceptance", () => {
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
    expect(counterpartySummary.system).toContain("Report the detected tracked changes and comments and summarize any remaining proposed edits");
    expect(counterpartySummary.system).toContain("Do not infer that an existing change was accepted");
    expect(counterpartySummary.system).not.toContain("which counterparty edits are acceptable");
    expect(counterpartySummary.system).not.toContain("no material deviations");
    expect(counterpartySummary.user).toContain("Existing Tracked Changes: 3");
    expect(counterpartySummary.user).toContain("Existing Comments: 2");
    expect(counterpartySummary.user).toContain("Counterparty Counsel, Beta Legal");
  });
});

it("keeps material escalation details that follow 40 routine operations", () => {
  const nda = getCatalogPlaybookById("pb-mutual-nda")!;
  const routine: EditOp = {
    op: "comment",
    paragraphId: "p5",
    anchor: "five (5) years",
    internal_comment: "Check survival.",
    comment_in_redline: "Please confirm the survival period.",
    ruleId: "nda-term-survival",
  };
  const ops = [
    ...Array.from({ length: 40 }, () => routine),
    { ...routine, ruleId: "nda-residuals", comment_in_redline: "Remove the residuals license." },
    { ...routine, comment_in_redline: "Escalate the survival period for approval." },
  ];
  const { user } = buildSummaryPrompt(ops, nda, CLEAN_PRIOR_DRAFT, NDA_CLASSIFICATION);

  expect(user).toContain("Remove the residuals license.");
  expect(user).toContain("Escalate the survival period for approval.");
  expect(user).toContain("Routine operation details omitted: 2");
});

it("keeps attorney-only comments out of the summary request and inserted DOCX comment", async () => {
  const nda = getCatalogPlaybookById("pb-mutual-nda")!;
  const secret = "ATTORNEY ONLY: Confidential concession limit for this negotiation.";
  const op = {
    op: "replace",
    paragraphId: "p5",
    anchor: "five (5) years",
    newText: "three (3) years",
    internal_comment: secret,
    comment_in_redline: null,
    ruleId: "nda-term-survival",
  } satisfies EditOp;
  const externalSummary = "The redline revises the confidentiality survival period.";
  let requestBody = "";
  const client = new OpenAI({
    apiKey: "test-key",
    baseURL: "https://example.invalid/v1",
    fetch: async (_url, init) => {
      requestBody = String(init?.body);
      const general_comment = requestBody.includes(secret) ? secret : externalSummary;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ general_comment }) } }] });
    },
  });
  const provider = new OpenRouterLlmProvider({ client });
  const summary = await provider.summarize([op], nda, CLEAN_PRIOR_DRAFT, NDA_CLASSIFICATION);
  const engine = createDocxEngine();
  const input = new Uint8Array(await Bun.file(`${import.meta.dir}/../../fixtures/small.docx`).arrayBuffer());
  const redlined = await engine.applyPlan(input, [op], { author: "Playbook Reviewer", generalComment: summary });
  const comments = await engine.listComments(redlined);

  expect({
    requestContainsSecret: requestBody.includes(secret),
    documentComments: comments.map(({ text }) => text),
  }).toEqual({ requestContainsSecret: false, documentComments: [externalSummary] });
  expect(requestBody).toContain(op.anchor);
  expect(requestBody).toContain(op.newText);
});
