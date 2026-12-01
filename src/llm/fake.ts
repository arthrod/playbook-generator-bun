import type {
  CatalogPlaybook,
  ClassificationResult,
  DecisionCatalogSummary,
  EditOp,
  LlmProvider,
  Paragraph,
  PriorDraftAssessment,
  SkippedOp,
} from "../../shared/processing_types.ts";
import {
  buildClassificationPrompt,
  CLASSIFICATION_OPENING_HEADER,
  repairClassification,
} from "../review/classifier.ts";
import { buildChunkPrompt, buildSummaryPrompt } from "../review/prompt.ts";

export interface FakeLlmCall {
  method: "classifyDocument" | "reviewChunk" | "summarize";
  prompt?: string;
  paragraphIds: string[];
  timestamp: number;
  chunkIndex?: number;
  playbookId?: string;
}

export interface FakeLlmProviderOptions {
  capturePrompts?: boolean;
  delayMs?: number;
  failChunkIndices?: number[] | Set<number>;
  badAnchorOnce?: boolean;
  alwaysBadAnchor?: boolean;
  scriptedReviewOps?:
    | EditOp[]
    | ((
        paragraphs: Paragraph[],
        playbook: CatalogPlaybook,
        attempt: number,
        chunkIndex: number,
      ) => EditOp[]);
  scriptedClassification?:
    | ClassificationResult
    | ((
        docSample: string,
        filename: string,
        catalog: DecisionCatalogSummary[],
      ) => ClassificationResult);
  scriptedSummary?:
    | string
    | ((
        ops: EditOp[],
        playbook: CatalogPlaybook,
        priorDraft: PriorDraftAssessment,
        classification: ClassificationResult,
      ) => string);
}

interface PlaybookMatcher {
  id: string;
  label: string;
  strong: readonly string[];
  secondary: readonly string[];
}

const PLAYBOOK_MATCHERS: readonly PlaybookMatcher[] = [
  {
    id: "pb-mutual-nda",
    label: "Mutual Non-Disclosure Agreement",
    strong: [
      "mutual non-disclosure agreement",
      "non-disclosure agreement",
      "disclosing party",
      "receiving party",
      "confidentiality agreement",
    ],
    secondary: ["nda", "confidential information", "residuals clause"],
  },
  {
    id: "pb-saas-msa",
    label: "SaaS Subscription & Master Services Agreement",
    strong: [
      "master services agreement",
      "saas subscription",
      "subscription services",
      "service level agreement",
      "uptime commitment",
    ],
    secondary: ["saas", "soc 2", "sla", "cloud software", "subscription fees"],
  },
  {
    id: "pb-commercial-lease",
    label: "Commercial Office Lease Agreement",
    strong: [
      "commercial office lease",
      "lease agreement",
      "landlord",
      "base rent",
      "quiet enjoyment",
    ],
    secondary: [
      "tenant",
      "leased premises",
      "premises",
      "operating expenses",
      "common area maintenance",
      "holdover",
    ],
  },
  {
    id: "pb-employment",
    label: "Employment Agreement",
    strong: [
      "employment agreement",
      "at-will employment",
      "employer and employee",
      "severance",
    ],
    secondary: [
      "employer",
      "employee",
      "base salary",
      "non-solicitation",
      "non-compete",
      "cause",
    ],
  },
  {
    id: "pb-loan-credit",
    label: "Commercial Loan & Credit Facility Agreement",
    strong: [
      "credit facility",
      "loan agreement",
      "revolving credit",
      "lender",
      "borrower",
    ],
    secondary: [
      "sofr",
      "leverage ratio",
      "conditions precedent",
      "prepayment",
      "events of default",
      "financial covenants",
    ],
  },
  {
    id: "pb-dpa",
    label: "Data Processing Agreement (DPA)",
    strong: [
      "data processing agreement",
      "data processing addendum",
      "data controller",
      "data processor",
      "sub-processor",
    ],
    secondary: [
      "gdpr",
      "personal data",
      "standard contractual clauses",
      "data breach",
      "dpa",
    ],
  },
  {
    id: "pb-software-license",
    label: "Enterprise Software License Agreement",
    strong: [
      "software license agreement",
      "enterprise software license",
      "licensor",
      "licensee",
      "source code escrow",
    ],
    secondary: [
      "on-premise",
      "self-hosted",
      "license grant",
      "usage audit",
      "maintenance renewal",
    ],
  },
  {
    id: "pb-consulting-ica",
    label: "Independent Contractor & Consulting Agreement",
    strong: [
      "independent contractor agreement",
      "consulting agreement",
      "independent contractor",
      "work made for hire",
    ],
    secondary: ["consultant", "milestone deliverables", "invoicing", "sow"],
  },
  {
    id: "pb-vendor-supply",
    label: "Vendor Master Supply & Procurement Agreement",
    strong: [
      "master supply agreement",
      "supply agreement",
      "procurement agreement",
      "purchase orders",
    ],
    secondary: [
      "supplier",
      "manufacturing",
      "fob",
      "delivery and title",
      "product liability",
      "unit pricing",
    ],
  },
  {
    id: "pb-ma-apa",
    label: "M&A Asset Purchase Agreement (APA)",
    strong: [
      "asset purchase agreement",
      "purchased assets",
      "excluded liabilities",
      "working capital adjustment",
    ],
    secondary: [
      "indemnification basket",
      "materiality scrape",
      "closing conditions",
      "transition services",
      "escrow",
    ],
  },
  {
    id: "pb-fund-side-letter",
    label: "Private Fund LP Side Letter",
    strong: [
      "side letter",
      "limited partnership agreement",
      "most favored nation",
      "management fee",
    ],
    secondary: ["limited partner", "general partner", "capital call", "excuse", "ubti", "carried interest"],
  },
  {
    id: "pb-vendor-data-ai",
    label: "Vendor Agreement: Data Rights, Retention and AI Training",
    strong: [
      "machine learning models",
      "ai document assistant",
      "ai model providers",
      "license to customer data",
    ],
    secondary: ["customer data", "aggregated data", "outputs", "retention", "service providers"],
  },
];

const NON_LEGAL_CUES: readonly string[] = [
  "chocolate cake",
  "recipe",
  "ingredients:",
  "preheat oven",
  "preheat the oven",
  "bake for",
  "tablespoons",
  "teaspoons",
  "grocery list",
  "blog post",
  "weather forecast",
];

const NON_AGREEMENT_LEGAL_CUES: readonly string[] = [
  "internal legal memorandum",
  "legal memorandum",
  "memorandum of law",
  "motion to dismiss",
  "court order",
  "brief in support",
  "patent application",
  "legal opinion",
  "affidavit of",
  "subpoena",
  "to: general counsel",
  "nominative fair use",
];

const GENERIC_AGREEMENT_CUES: readonly string[] = [
  "agreement",
  "contract",
  "whereas",
  "hereby agrees",
  "parties agree",
  "governing law",
  "indemnify",
  "in witness whereof",
];

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (pos <= text.length - needle.length) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + 1;
  }
  return count;
}

function findUniqueAnchor(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length < 8) return null;

  // Try a clean 3-to-6 word phrase from the paragraph that occurs exactly once
  const words = trimmed.split(/\s+/);
  for (const span of [5, 4, 3, 6]) {
    if (words.length >= span) {
      const startWord = Math.min(2, Math.max(0, words.length - span));
      const candidate = words.slice(startWord, startWord + span).join(" ");
      if (candidate.length >= 6 && countOccurrences(text, candidate) === 1) {
        return candidate;
      }
    }
  }

  // Fallback to a unique slice of the paragraph text
  const sliceLen = Math.min(40, trimmed.length);
  const candidate = trimmed.slice(0, sliceLen);
  if (countOccurrences(text, candidate) === 1) {
    return candidate;
  }
  if (countOccurrences(text, trimmed) === 1) {
    return trimmed;
  }
  return null;
}

function deterministicClassify(
  docSample: string,
  filename: string,
  catalog: DecisionCatalogSummary[],
): ClassificationResult {
  const haystack = `${filename}\n${docSample}`.toLowerCase();
  const catalogIds = new Set(catalog.map((c) => c.id));

  const sample = docSample.trimStart();
  const opening = sample.startsWith(CLASSIFICATION_OPENING_HEADER)
    ? sample.slice(CLASSIFICATION_OPENING_HEADER.length)
    : sample;
  const lead = opening.split("\n", 1)[0].toLowerCase()
    .replace(/^\[[^\]\n]+\]\s+(?:\([^\n]*?\)\s+)?/, "");

  for (const cue of NON_AGREEMENT_LEGAL_CUES) {
    if (lead.startsWith(cue) && !/\w/.test(lead[cue.length] ?? "")) {
      return repairClassification(
        {
          category: "other_legal_document",
          matched_playbook_id: null,
          detected_document_type: "Legal memorandum or non-agreement legal filing",
          confidence: 0.93,
          rationale: `Document matches non-agreement legal document indicator '${cue}' and is not a bilateral commercial agreement.`,
        },
        [...catalogIds],
      );
    }
  }

  let bestId: string | null = null;
  let bestLabel = "";
  let bestScore = 0;

  for (const matcher of PLAYBOOK_MATCHERS) {
    if (!catalogIds.has(matcher.id)) continue;
    let score = 0;
    for (const kw of matcher.strong) {
      if (haystack.includes(kw)) score += 3;
    }
    for (const kw of matcher.secondary) {
      if (haystack.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = matcher.id;
      bestLabel = matcher.label;
    }
  }

  if (bestId !== null && bestScore >= 2) {
    const confidence = Math.min(0.98, 0.72 + bestScore * 0.04);
    return repairClassification(
      {
        category: "matched_playbook",
        matched_playbook_id: bestId,
        detected_document_type: bestLabel,
        confidence,
        rationale: `Matched catalog playbook '${bestId}' (${bestLabel}) based on domain terminology and party roles.`,
      },
      [...catalogIds],
    );
  }

  const hasAgreementCue = GENERIC_AGREEMENT_CUES.some((cue) =>
    haystack.includes(cue),
  );
  if (hasAgreementCue) {
    return repairClassification(
      {
        category: "other_agreement",
        matched_playbook_id: null,
        detected_document_type: "Other commercial agreement",
        confidence: 0.82,
        rationale:
          "Document is a binding commercial agreement that does not match a specialized playbook in the supplied catalog; routing to universal rules.",
      },
      [...catalogIds],
    );
  }

  for (const cue of NON_LEGAL_CUES) {
    if (lead.includes(cue)) {
      return repairClassification(
        {
          category: "not_a_legal_document",
          matched_playbook_id: null,
          detected_document_type: "Non-legal document",
          confidence: 0.96,
          rationale: `Document matches non-legal content indicator '${cue}' with no contractual obligations.`,
        },
        [...catalogIds],
      );
    }
  }

  return repairClassification(
    {
      category: "not_a_legal_document",
      matched_playbook_id: null,
      detected_document_type: "Unrecognized non-legal document",
      confidence: 0.7,
      rationale:
        "Document lacks legal or contractual indicators and does not match any legal document category.",
    },
    [...catalogIds],
  );
}

function generateDeterministicOps(
  paragraphs: Paragraph[],
  playbook: CatalogPlaybook,
): EditOp[] {
  const ops: EditOp[] = [];
  const defaultRuleId = playbook.record.rules[0]?.id;

  // Match fixtures/small.docx NDA clauses cleanly when present
  for (const p of playbook.id === "pb-mutual-nda" ? paragraphs : []) {
    if (
      /\bconfidentiality\b[^.\n]*\bsurvives?\s+for\s+five \(5\) years\b/i.test(p.text) &&
      countOccurrences(p.text, "five (5) years") === 1
    ) {
      ops.push({
        op: "replace",
        paragraphId: p.id,
        anchor: "five (5) years",
        newText: "three (3) years",
        internal_comment:
          "Playbook preferred position is 3-year survival (fallback 5 years for trade secrets); clean edit ready for delivery.",
        comment_in_redline: null,
        ruleId: "nda-term-survival",
      });
    }
    if (
      /\b(?:return|destroy|destruction)\b/i.test(p.text) &&
      countOccurrences(p.text, "ten (10) business days") === 1
    ) {
      ops.push({
        op: "insert",
        paragraphId: p.id,
        anchor: "ten (10) business days",
        newText: ", subject to routine archival backup retention",
        internal_comment:
          "Required archival backup carve-out per nda-return-destruction rule to avoid operational breach.",
        comment_in_redline: "Added standard carve-out for routine automated backups.",
        ruleId: "nda-return-destruction",
      });
    }
    if (
      /\b(?:governed by|governing law)\b[^.\n]*State of Delaware\b/i.test(p.text) &&
      countOccurrences(p.text, "State of Delaware") === 1
    ) {
      ops.push({
        op: "comment",
        paragraphId: p.id,
        anchor: "State of Delaware",
        internal_comment:
          "Confirm Delaware governing law and venue are acceptable to business stakeholders.",
        comment_in_redline:
          "Please confirm whether Delaware governing law and venue are mutually acceptable.",
        ruleId: "nda-injunctive-relief",
      });
    }
  }

  if (ops.length > 0) {
    return ops;
  }

  // Generic deterministic fallback: anchor a comment on the first substantive paragraph
  for (const p of paragraphs) {
    if (p.text.trim().length < 20) continue;
    const anchor = findUniqueAnchor(p.text);
    if (anchor) {
      ops.push({
        op: "comment",
        paragraphId: p.id,
        anchor,
        internal_comment: `Internal review note: verify clause against ${playbook.title} (${playbook.id}) baseline guidance.`,
        comment_in_redline: `Please confirm this clause aligns with standard ${playbook.title} terms.`,
        ...(defaultRuleId ? { ruleId: defaultRuleId } : {}),
      });
      break;
    }
  }

  return ops;
}

export class FakeLlmProvider implements LlmProvider {
  public calls: FakeLlmCall[] = [];
  public inFlight = 0;
  public maxInFlight = 0;

  private readonly capturePrompts: boolean;
  private readonly delayMs: number;
  private readonly failChunkIndices: Set<number>;
  private readonly badAnchorOnce: boolean;
  private readonly alwaysBadAnchor: boolean;
  private readonly scriptedReviewOps?: FakeLlmProviderOptions["scriptedReviewOps"];
  private readonly scriptedClassification?: FakeLlmProviderOptions["scriptedClassification"];
  private readonly scriptedSummary?: FakeLlmProviderOptions["scriptedSummary"];

  private reviewChunkCounter = 0;
  /** Retries reuse the same paragraph array. Independent chunks get new arrays. */
  private chunkAttempts = new WeakMap<Paragraph[], number>();
  /** First-sight index per chunk, so a retry keeps its chunk's index. */
  private chunkIndices = new WeakMap<Paragraph[], number>();

  constructor(opts?: FakeLlmProviderOptions) {
    this.capturePrompts = opts?.capturePrompts ?? false;
    this.delayMs = opts?.delayMs ?? 0;
    this.failChunkIndices = new Set(opts?.failChunkIndices ?? []);
    this.badAnchorOnce = opts?.badAnchorOnce ?? false;
    this.alwaysBadAnchor = opts?.alwaysBadAnchor ?? false;
    this.scriptedReviewOps = opts?.scriptedReviewOps;
    this.scriptedClassification = opts?.scriptedClassification;
    this.scriptedSummary = opts?.scriptedSummary;
  }

  reset(): void {
    if (this.inFlight > 0) {
      throw new Error("Cannot reset while fake LLM calls are pending.");
    }
    this.calls = [];
    this.maxInFlight = 0;
    this.reviewChunkCounter = 0;
    this.chunkAttempts = new WeakMap();
    this.chunkIndices = new WeakMap();
  }

  private async runWithInFlight<T>(work: () => T | Promise<T>): Promise<T> {
    this.inFlight += 1;
    if (this.inFlight > this.maxInFlight) {
      this.maxInFlight = this.inFlight;
    }
    try {
      if (this.delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, this.delayMs));
      }
      return await work();
    } finally {
      this.inFlight -= 1;
    }
  }

  async classifyDocument(
    docSample: string,
    filename: string,
    catalog: DecisionCatalogSummary[],
  ): Promise<ClassificationResult> {
    const built = this.capturePrompts
      ? buildClassificationPrompt(docSample, filename, catalog)
      : undefined;
    this.calls.push({
      method: "classifyDocument",
      ...(built ? { prompt: `${built.system}\n\n${built.user}` } : {}),
      paragraphIds: [],
      timestamp: Date.now(),
    });

    return this.runWithInFlight(() => {
      if (typeof this.scriptedClassification === "function") {
        return this.scriptedClassification(docSample, filename, catalog);
      }
      if (this.scriptedClassification) {
        return { ...this.scriptedClassification };
      }
      return deterministicClassify(docSample, filename, catalog);
    });
  }

  async reviewChunk(
    paragraphs: Paragraph[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    rejectedOps?: readonly SkippedOp[],
  ): Promise<EditOp[]> {
    let chunkIndex = this.chunkIndices.get(paragraphs);
    if (chunkIndex === undefined) {
      chunkIndex = this.reviewChunkCounter;
      this.reviewChunkCounter += 1;
      this.chunkIndices.set(paragraphs, chunkIndex);
    }

    const attempt = (this.chunkAttempts.get(paragraphs) ?? 0) + 1;
    this.chunkAttempts.set(paragraphs, attempt);

    this.calls.push({
      method: "reviewChunk",
      ...(this.capturePrompts
        ? { prompt: buildChunkPrompt(paragraphs, playbook, priorDraft, rejectedOps).fullText }
        : {}),
      paragraphIds: paragraphs.map((p) => p.id),
      timestamp: Date.now(),
      chunkIndex,
      playbookId: playbook.id,
    });

    return this.runWithInFlight(() => {
      if (this.failChunkIndices.has(chunkIndex)) {
        throw new Error(
          `FakeLlmProvider permanent failure injected for chunkIndex=${chunkIndex}`,
        );
      }

      let ops: EditOp[];
      if (typeof this.scriptedReviewOps === "function") {
        ops = this.scriptedReviewOps(paragraphs, playbook, attempt, chunkIndex);
      } else if (this.scriptedReviewOps) {
        ops = this.scriptedReviewOps.map((op) => ({ ...op }));
      } else {
        ops = generateDeterministicOps(paragraphs, playbook);
      }

      const shouldCorrupt =
        this.alwaysBadAnchor || (this.badAnchorOnce && attempt === 1);
      if (shouldCorrupt && ops.length > 0) {
        return ops.map((op) => ({
          ...op,
          anchor: "__INVALID_ANCHOR_SUBSTRING_NOT_IN_PARAGRAPH__",
        }));
      }

      return ops;
    });
  }

  async summarize(
    ops: EditOp[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    classification: ClassificationResult,
  ): Promise<string> {
    this.calls.push({
      method: "summarize",
      ...(this.capturePrompts
        ? { prompt: buildSummaryPrompt(ops, playbook, priorDraft, classification).fullText }
        : {}),
      paragraphIds: [],
      timestamp: Date.now(),
      playbookId: playbook.id,
    });

    return this.runWithInFlight(() => {
      if (typeof this.scriptedSummary === "function") {
        return this.scriptedSummary(ops, playbook, priorDraft, classification);
      }
      if (typeof this.scriptedSummary === "string") {
        return this.scriptedSummary;
      }

      const baseHeader = `Reviewed ${classification.detected_document_type} against ${playbook.title} (${playbook.id} v${playbook.version}).`;
      const opsSummary =
        ops.length === 0
          ? "No material deviations requiring redlines were identified; the agreement aligns with baseline playbook positions."
          : `Proposed ${ops.length} targeted edit/comment operation(s) to address playbook risk items.`;

      if (priorDraft.isCounterpartyResponse) {
        const authors =
          priorDraft.authors.length > 0
            ? priorDraft.authors.join(", ")
            : "counterparty";
        const proposed = ops.length === 0 ? "No edit or comment operations were proposed." : opsSummary;
        return `${baseHeader} Global Counterparty-Turn Assessment: Detected ${priorDraft.changeCount} existing tracked change(s) and ${priorDraft.commentCount} comment(s) from ${authors}. Their acceptability was not assessed in fake mode. ${proposed}`;
      }

      return `${baseHeader} ${opsSummary}`;
    });
  }
}
