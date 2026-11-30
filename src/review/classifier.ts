import type {
  ClassificationResult,
  DecisionCatalogSummary,
  DocumentCategory,
  Paragraph,
} from "../../shared/processing_types.ts";

const VALID_CATEGORIES: readonly DocumentCategory[] = [
  "matched_playbook",
  "other_agreement",
  "other_legal_document",
  "not_a_legal_document",
];

function isValidCategory(value: unknown): value is DocumentCategory {
  return (
    typeof value === "string" &&
    (VALID_CATEGORIES as readonly string[]).includes(value)
  );
}

function formatParagraphForSample(p: Paragraph): string {
  const sectionPrefix =
    p.sectionPath.length > 0 ? `(${p.sectionPath.join(" > ")}) ` : "";
  return `[${p.id}] ${sectionPrefix}${p.text}`;
}

/**
 * Extracts a representative sample (~6,000-8,000 chars by default) for the
 * 13-way Document Classification Model: opening clauses, deduplicated section
 * headings / `sectionPath` outline, and closing clauses.
 * Returns the full formatted document without truncation if it fits in `maxChars`.
 */
export function extractClassificationSample(
  paragraphs: Paragraph[],
  maxChars = 7500,
): string {
  if (paragraphs.length === 0 || maxChars <= 0) {
    return "";
  }

  const formatted = paragraphs.map(formatParagraphForSample);
  const fullText = formatted.join("\n");
  if (fullText.length <= maxChars) {
    return fullText;
  }

  const openBudget = Math.floor(maxChars * 0.45);
  const outlineBudget = Math.floor(maxChars * 0.2);

  // 1. Opening clauses
  const openingLines: string[] = [];
  let openingChars = 0;
  let openingEndIdx = 0;
  for (let i = 0; i < formatted.length; i++) {
    const line = formatted[i];
    const addition = line.length + 1;
    if (openingLines.length > 0 && openingChars + addition > openBudget) {
      break;
    }
    if (openingLines.length === 0 && line.length > openBudget) {
      openingLines.push(line.slice(0, openBudget));
      openingChars = openBudget;
      openingEndIdx = i + 1;
      break;
    }
    openingLines.push(line);
    openingChars += addition;
    openingEndIdx = i + 1;
  }

  // 2. Deduplicated section headings / sectionPath outline
  const seenHeadings = new Set<string>();
  const outlineLines: string[] = [];
  let outlineChars = 0;
  for (const p of paragraphs) {
    const candidates: string[] = [];
    if (p.sectionPath.length > 0) {
      candidates.push(p.sectionPath.join(" > "));
    }
    const trimmed = p.text.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= 120 &&
      (/^(?:article|section|\d+\.|\d+\.\d+|[A-Z][A-Z0-9\s,&/-]{3,})$/.test(
        trimmed,
      ) ||
        p.sectionPath.length === 0)
    ) {
      if (trimmed.length <= 90 && !trimmed.endsWith(".")) {
        candidates.push(trimmed);
      }
    }

    for (const heading of candidates) {
      const normalized = heading.trim();
      if (!normalized || seenHeadings.has(normalized)) continue;
      seenHeadings.add(normalized);
      const line = `- ${normalized}`;
      if (outlineChars + line.length + 1 > outlineBudget) break;
      outlineLines.push(line);
      outlineChars += line.length + 1;
    }
  }

  // 3. Closing clauses (from end, without overlapping opening)
  const headerOverhead = 90;
  const usedSoFar = openingChars + outlineChars + headerOverhead;
  const closeBudget = Math.max(200, maxChars - usedSoFar);

  const closingLinesReversed: string[] = [];
  let closingChars = 0;
  for (let i = formatted.length - 1; i >= openingEndIdx; i--) {
    const line = formatted[i];
    const addition = line.length + 1;
    if (
      closingLinesReversed.length > 0 &&
      closingChars + addition > closeBudget
    ) {
      break;
    }
    if (closingLinesReversed.length === 0 && line.length > closeBudget) {
      closingLinesReversed.push(line.slice(-closeBudget));
      closingChars = closeBudget;
      break;
    }
    closingLinesReversed.push(line);
    closingChars += addition;
  }
  const closingLines = closingLinesReversed.reverse();

  const sections: string[] = [
    `=== OPENING CLAUSES ===\n${openingLines.join("\n")}`,
  ];
  if (outlineLines.length > 0) {
    sections.push(`=== SECTION OUTLINE ===\n${outlineLines.join("\n")}`);
  }
  if (closingLines.length > 0) {
    sections.push(`=== CLOSING CLAUSES ===\n${closingLines.join("\n")}`);
  }

  const combined = sections.join("\n\n");
  return combined.length <= maxChars ? combined : combined.slice(0, maxChars);
}

/**
 * Builds the system and user prompts for the 13-way Document Classification Model:
 * all 10 specific catalog agreements + 3 explicit non-catalog buckets
 * (`other_agreement`, `other_legal_document`, `not_a_legal_document`).
 */
export function buildClassificationPrompt(
  docSample: string,
  filename: string,
  catalog: DecisionCatalogSummary[],
): { system: string; user: string } {
  const catalogList = catalog
    .map(
      (item, idx) =>
        `${idx + 1}. id="${item.id}" | Title: ${item.title}\n   Description: ${item.description}`,
    )
    .join("\n");

  const system = [
    "You are a legal document classification model for a contracts playbook processor.",
    "Your task is to classify an incoming document into exactly ONE of 13 mutually exclusive outcomes:",
    "10 specific commercial agreement playbooks (category: \"matched_playbook\") OR 3 non-catalog buckets.",
    "",
    "# CATALOG PLAYBOOKS (use category: \"matched_playbook\" and set matched_playbook_id to the exact id)",
    catalogList,
    "",
    "# NON-CATALOG BUCKETS (MUST set matched_playbook_id: null)",
    "- category: \"other_agreement\" — A binding commercial or legal agreement between two or more parties that does NOT fit any of the specialized catalog playbooks above (for example: joint venture agreement, franchise agreement, distribution agreement, settlement agreement, sponsorship agreement). Routes to universal commercial best-practices rules.",
    "- category: \"other_legal_document\" — A legal document that is NOT a commercial agreement or contract between negotiating parties (for example: internal legal memorandum, court pleading, motion to dismiss, legal brief, court order, statute, regulation, affidavit, subpoena, patent application, legal opinion, corporate board minutes).",
    "- category: \"not_a_legal_document\" — Non-legal content with no legal rights, obligations, or legal analysis (for example: cooking recipes, blog posts, marketing brochures, novels, grocery lists, general news articles, technical user guides).",
    "",
    "# STRICT DISAMBIGUATION RULES",
    "1. NO SaaS default. Classify strictly from the document's actual text, named parties, party roles, and substantive obligations.",
    "2. Only return category=\"matched_playbook\" when the document genuinely matches one of the listed catalog playbook IDs above. Never invent an ID and never return \"pb-universal-other\" or \"default-best-practices\" as matched_playbook_id (use category=\"other_agreement\" with matched_playbook_id=null instead).",
    "3. Whenever category is \"other_agreement\", \"other_legal_document\", or \"not_a_legal_document\", matched_playbook_id MUST be null.",
    "4. Set confidence to a number between 0.0 and 1.0 reflecting classification certainty.",
    "5. Provide a concise, specific detected_document_type (e.g., \"Mutual Non-Disclosure Agreement\", \"Internal Legal Memorandum\", \"Chocolate Cake Recipe\") and a clear rationale grounded in the document text.",
  ].join("\n");

  const user = [
    `Filename: ${filename}`,
    "",
    "# DOCUMENT SAMPLE",
    docSample,
  ].join("\n");

  return { system, user };
}

function defaultDetectedType(category: DocumentCategory): string {
  switch (category) {
    case "matched_playbook":
      return "Matched commercial agreement";
    case "other_agreement":
      return "Commercial agreement";
    case "other_legal_document":
      return "Non-agreement legal document";
    case "not_a_legal_document":
      return "Non-legal document";
  }
}

/**
 * Normalizes and repairs raw classification output from an LLM so all
 * `ClassificationResult` invariants strictly hold.
 */
export function repairClassification(
  raw: unknown,
  validPlaybookIds: readonly string[],
): ClassificationResult {
  const obj: Record<string, unknown> =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const validSet = new Set(validPlaybookIds);

  let category: DocumentCategory = isValidCategory(obj.category)
    ? obj.category
    : "other_agreement";

  let matchedPlaybookId: string | null =
    typeof obj.matched_playbook_id === "string" &&
    obj.matched_playbook_id.trim().length > 0
      ? obj.matched_playbook_id.trim()
      : null;

  let downgradedNote = "";
  if (category === "matched_playbook") {
    if (matchedPlaybookId === null || !validSet.has(matchedPlaybookId)) {
      const badId = matchedPlaybookId ?? "null";
      category = "other_agreement";
      matchedPlaybookId = null;
      downgradedNote = ` (Downgraded from matched_playbook because playbook id '${badId}' is not in the active decision catalog.)`;
    }
  } else {
    matchedPlaybookId = null;
  }

  let confidence = 0.5;
  if (typeof obj.confidence === "number" && Number.isFinite(obj.confidence)) {
    confidence = Math.min(1, Math.max(0, obj.confidence));
  }

  const detectedDocType =
    typeof obj.detected_document_type === "string" &&
    obj.detected_document_type.trim().length > 0
      ? obj.detected_document_type.trim()
      : defaultDetectedType(category);

  const rawRationale =
    typeof obj.rationale === "string" && obj.rationale.trim().length > 0
      ? obj.rationale.trim()
      : `Classified as ${category} (${detectedDocType}).`;

  const rationale = `${rawRationale}${downgradedNote}`;

  return {
    category,
    matched_playbook_id: matchedPlaybookId,
    detected_document_type: detectedDocType,
    confidence,
    rationale,
  };
}

/**
 * Asserts that a `ClassificationResult` satisfies every contract invariant.
 * Throws a descriptive Error if any invariant is violated.
 */
export function assertClassification(
  result: ClassificationResult,
  validPlaybookIds: readonly string[],
): void {
  if (!isValidCategory(result.category)) {
    throw new Error(
      `Invalid classification category '${String(result.category)}'; expected one of ${VALID_CATEGORIES.join(", ")}`,
    );
  }

  const validSet = new Set(validPlaybookIds);

  if (result.category === "matched_playbook") {
    if (
      typeof result.matched_playbook_id !== "string" ||
      result.matched_playbook_id.trim().length === 0
    ) {
      throw new Error(
        `Classification with category 'matched_playbook' must specify a non-null matched_playbook_id`,
      );
    }
    if (!validSet.has(result.matched_playbook_id)) {
      throw new Error(
        `Classification matched_playbook_id '${result.matched_playbook_id}' is not in the valid catalog playbook IDs`,
      );
    }
  } else if (result.matched_playbook_id !== null) {
    throw new Error(
      `Classification with category '${result.category}' must have matched_playbook_id === null (got '${result.matched_playbook_id}')`,
    );
  }

  if (
    typeof result.confidence !== "number" ||
    !Number.isFinite(result.confidence) ||
    result.confidence < 0 ||
    result.confidence > 1
  ) {
    throw new Error(
      `Classification confidence must be a finite number in [0, 1] (got ${String(result.confidence)})`,
    );
  }

  if (
    typeof result.detected_document_type !== "string" ||
    result.detected_document_type.trim().length === 0
  ) {
    throw new Error(
      "Classification detected_document_type must be a non-empty string",
    );
  }

  if (
    typeof result.rationale !== "string" ||
    result.rationale.trim().length === 0
  ) {
    throw new Error("Classification rationale must be a non-empty string");
  }
}
