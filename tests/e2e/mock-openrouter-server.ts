import type { ClassificationResult, EditOp } from "./harness.ts";

export type DetectedRequestKind =
  | "classify"
  | "review_chunk"
  | "review_chunk_counterparty"
  | "summarize"
  | "extract"
  | "elicit"
  | "review_counter"
  | "help"
  | "unknown";

export interface RecordedResponseFormat {
  type?: string;
  json_schema?: {
    name?: string;
    strict?: boolean;
    schema?: Record<string, unknown>;
  };
}

export interface RecordedLlmRequest {
  seq: number;
  timestamp: number;
  method: string;
  path: string;
  headers: {
    authorization: string | null;
    httpReferer: string | null;
    xTitle: string | null;
    contentType: string | null;
  };
  model: string;
  messages: Array<{ role: string; content: string }>;
  responseFormat: RecordedResponseFormat | null;
  detectedKind: DetectedRequestKind;
  statusCode: number;
}

export interface MockOpenRouterHandle {
  readonly baseUrl: string;
  readonly port: number;
  readonly requests: RecordedLlmRequest[];
  readonly maxInFlight: number;
  reset(): void;
  stop(): void;
  setDelayMs(ms: number): void;
  setAuthRequired(expectedToken?: string): void;
  failNext(count: number, status?: number, errorBody?: unknown): void;
  failWhere(predicate: ((req: RecordedLlmRequest) => number | null) | null): void;
  injectInvalidAnchor(opts: { times?: number; permanent?: boolean }): void;
  injectAllInvalidOps(enabled: boolean): void;
  setClassifierOverride(fn: ((promptText: string) => ClassificationResult) | null): void;
}

interface IncomingChatMessage {
  role?: unknown;
  content?: unknown;
}

interface IncomingChatBody {
  model?: unknown;
  messages?: unknown;
  response_format?: unknown;
}

interface ExtractedParagraph {
  id: string;
  text: string;
}

function normalizeMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (part && typeof part === "object" && "text" in part) {
        const maybeText = (part as { text?: unknown }).text;
        if (typeof maybeText === "string") parts.push(maybeText);
      }
    }
    return parts.join("\n");
  }
  return "";
}

function parseResponseFormat(raw: unknown): RecordedResponseFormat | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rf: RecordedResponseFormat = {};
  if (typeof obj.type === "string") rf.type = obj.type;
  if (obj.json_schema && typeof obj.json_schema === "object") {
    const js = obj.json_schema as Record<string, unknown>;
    rf.json_schema = {
      name: typeof js.name === "string" ? js.name : undefined,
      strict: typeof js.strict === "boolean" ? js.strict : undefined,
      schema:
        js.schema && typeof js.schema === "object"
          ? (js.schema as Record<string, unknown>)
          : undefined,
    };
  }
  return rf;
}

function getSchemaProperties(
  rf: RecordedResponseFormat | null,
): Record<string, unknown> | null {
  const schema = rf?.json_schema?.schema;
  if (!schema || typeof schema !== "object") return null;
  const props = schema.properties;
  if (!props || typeof props !== "object") return null;
  return props as Record<string, unknown>;
}

const COUNTERPARTY_TURN_REGEX =
  /counterparty[- ]turn|counterparty response|isCounterpartyResponse\s*[:=]\s*true|prior[- ]draft|existing_revisions|existing revisions|existing tracked changes|already contains tracked changes|global(?:ly)? assess(?:ment|ing)?|avoid.*(?:loop|ping.?pong)|ping[- ]?pong|(?:changes|comments|revisions).*(?:made|inserted|deleted|added) by the other party|other party'?s (?:tracked )?(?:changes|revisions|comments)|Counterparty Counsel/i;

function detectRequestKind(
  messages: Array<{ role: string; content: string }>,
  rf: RecordedResponseFormat | null,
): DetectedRequestKind {
  const schemaName = rf?.json_schema?.name ?? "";
  const props = getSchemaProperties(rf);
  const propKeys = props ? Object.keys(props) : [];
  const combined = messages.map((m) => m.content).join("\n");

  // 1. Existing app routes (backend/llm.ts)
  if (/PlaybookExtract/i.test(schemaName) || /Return JSON matching the PlaybookExtract schema/i.test(combined)) {
    return "extract";
  }
  if (/BriefElicitation/i.test(schemaName) || /BriefElicitation/i.test(combined)) {
    return "elicit";
  }
  if (/CounterReview/i.test(schemaName) || /CounterReview/i.test(combined)) {
    return "review_counter";
  }

  // 2. 15-way document classification
  if (
    (propKeys.includes("category") && propKeys.includes("matched_playbook_id")) ||
    /classif/i.test(schemaName) ||
    (combined.includes("other_agreement") &&
      combined.includes("other_legal_document") &&
      combined.includes("not_a_legal_document"))
  ) {
    return "classify";
  }

  const hasOpsProp =
    propKeys.includes("ops") || propKeys.includes("operations") || propKeys.includes("edits");

  // 3. Summary / general reviewer comment (checked BEFORE /review|edit|ops|chunk/ on schemaName
  // so schemas like "ReviewSummary" with { summary } route to summarize, not review_chunk)
  if (
    !hasOpsProp &&
    (propKeys.includes("general_comment") ||
      propKeys.includes("generalComment") ||
      propKeys.includes("summary") ||
      /summar/i.test(schemaName))
  ) {
    return "summarize";
  }

  // 4. Chunk review (standard vs counterparty-turn)
  if (hasOpsProp || /review|edit|ops|chunk/i.test(schemaName)) {
    const isCounterparty = COUNTERPARTY_TURN_REGEX.test(combined);
    return isCounterparty ? "review_chunk_counterparty" : "review_chunk";
  }

  // 5. Free-text summary / general reviewer comment fallback
  if (
    /general_comment|general reviewer comment|executive summary|summarize.*review|overall review comment/i.test(
      combined,
    )
  ) {
    return "summarize";
  }

  // 6. Existing /api/help (free-text, no json_schema)
  if (!rf || rf.type !== "json_schema") {
    return "help";
  }

  return "unknown";
}

const CATALOG_ID_REGEX =
  /\bpb-(?:mutual-nda|saas-msa|commercial-lease|employment|loan-credit|dpa|software-license|consulting-ica|vendor-supply|ma-apa|universal-other)\b/i;

/**
 * Strips embedded 10-playbook catalog listings from classification prompts and isolates
 * the filename + document excerpt so catalog descriptions cannot cause false matches.
 */
function extractDocumentSectionForClassification(userText: string): string {
  // Capture any filename line present anywhere in the prompt
  const filenameLines: string[] = [];
  for (const line of userText.split(/\r?\n/)) {
    if (/^\s*(?:file\s*name|filename)\s*[:=]/i.test(line)) {
      filenameLines.push(line.trim());
    }
  }

  let candidate = userText;

  // If the prompt has an explicit document sample / excerpt / content section, isolate it
  // Match only the header line (no unbounded tail in the pattern), then slice.
  const docHeader =
    /(?:^|\n)(?:#+[ \t]*)?(?:document[ \t]*(?:sample|excerpt|text|content|body)|agreement[ \t]*(?:sample|excerpt|text|content)|uploaded[ \t]*document|file[ \t]*content)[ \t]*[:\n]/i.exec(
      candidate,
    );
  if (docHeader) {
    const section = candidate.slice(docHeader.index + docHeader[0].length).trim();
    if (section.length > 0) candidate = section;
  }

  // Remove any inline JSON catalog objects containing pb-* playbook IDs
  candidate = candidate.replace(/\{[^{}]*"pb-[a-z0-9-]+"[^{}]*\}/gi, " ");

  // Remove any line mentioning a seeded catalog playbook ID (bulleted or tabular catalog entries)
  const filteredLines = candidate
    .split(/\r?\n/)
    .filter((line) => !CATALOG_ID_REGEX.test(line));

  const cleaned = [...filenameLines, ...filteredLines].join("\n").trim();
  return cleaned.length > 0 ? cleaned : userText;
}

export function classifyDocumentPrompt(userText: string): ClassificationResult {
  const docText = extractDocumentSectionForClassification(userText);
  const lower = docText.toLowerCase();
  const headerLower = lower.slice(0, 320);

  // 1. Non-legal cues
  if (
    /\b(cookie|flour|preheat|bake|teaspoon|tablespoon|recipe|chocolate chip)\b/.test(lower) ||
    lower.includes("not-legal")
  ) {
    return {
      category: "not_a_legal_document",
      matched_playbook_id: null,
      detected_document_type: "Recipe",
      confidence: 0.98,
      rationale: "Document is a cooking recipe rather than a legal document or contract.",
    };
  }

  // 2. Non-agreement legal document cues
  if (
    /motion to dismiss|memorandum of law|united states district court|rule 12\(b\)\(6\)|plaintiff.*defendant|legal memorandum|non-agreement-legal/.test(
      lower,
    )
  ) {
    return {
      category: "other_legal_document",
      matched_playbook_id: null,
      detected_document_type: "Court Motion",
      confidence: 0.95,
      rationale: "Document is a litigation filing / legal memorandum, not a commercial agreement.",
    };
  }

  // 3. Unlisted agreement cues -> universal rules
  if (
    /franchise agreement|commercial franchise|joint venture territory|joint venture agreement|other-agreement/.test(
      lower,
    )
  ) {
    return {
      category: "other_agreement",
      matched_playbook_id: null,
      detected_document_type: "Franchise Agreement",
      confidence: 0.91,
      rationale:
        "Valid commercial agreement not covered by the 12 specialized playbooks; routing to universal rules.",
    };
  }

  // 4. The 12 specialized playbooks from PROJECT.md § F3
  // Primary patterns capture explicit agreement titles and strong domain cues (excluding
  // generic clauses like "confidential information" that appear in most commercial contracts).
  const specificRules: Array<{
    primary: RegExp;
    secondary?: RegExp;
    id: string;
    label: string;
  }> = [
    {
      primary: /master services|\bsaas\b|subscription schedule|service level/,
      id: "pb-saas-msa",
      label: "SaaS Master Services Agreement",
    },
    {
      primary: /commercial lease|landlord|tenant|demised premises/,
      id: "pb-commercial-lease",
      label: "Commercial Lease Agreement",
    },
    {
      primary: /employment agreement|at-will|base salary/,
      id: "pb-employment",
      label: "Employment Agreement",
    },
    {
      primary: /loan agreement|credit facility|borrower|lender/,
      id: "pb-loan-credit",
      label: "Loan & Credit Agreement",
    },
    {
      primary: /data processing|controller|processor|\bgdpr\b/,
      id: "pb-dpa",
      label: "Data Processing Addendum",
    },
    {
      primary: /software license|licensor|licensee/,
      id: "pb-software-license",
      label: "Software License Agreement",
    },
    {
      primary: /consulting|independent contractor/,
      id: "pb-consulting-ica",
      label: "Consulting / Independent Contractor Agreement",
    },
    {
      primary: /supply agreement|vendor supply|purchase order/,
      id: "pb-vendor-supply",
      label: "Vendor Supply Agreement",
    },
    {
      primary: /asset purchase|merger|acquisition/,
      id: "pb-ma-apa",
      label: "M&A Asset Purchase Agreement",
    },
    {
      primary: /side letter|limited partnership agreement|most favored nation/,
      id: "pb-fund-side-letter",
      label: "Private Fund LP Side Letter",
    },
    {
      primary: /machine learning models|ai document assistant|ai model providers/,
      id: "pb-vendor-data-ai",
      label: "Vendor Agreement: Data Rights, Retention and AI Training",
    },
    {
      primary: /mutual non-disclosure|non-disclosure agreement|\bnda\b/,
      secondary: /confidential information/,
      id: "pb-mutual-nda",
      label: "Mutual Non-Disclosure Agreement",
    },
  ];

  // Pass A then Pass B: among rules whose primary cue matches, pick the one
  // whose cue appears earliest. The title sits at the top, so an NDA that later
  // names a "Consulting LLC" or a "Data Processor" party stays an NDA; array
  // order only breaks exact ties.
  function earliestPrimaryMatch(text: string) {
    let best: { rule: (typeof specificRules)[number]; index: number } | null = null;
    for (const rule of specificRules) {
      const match = rule.primary.exec(text);
      if (match && (best === null || match.index < best.index)) {
        best = { rule, index: match.index };
      }
    }
    return best?.rule ?? null;
  }

  for (const [text, confidence] of [
    [headerLower, 0.96],
    [lower, 0.94],
  ] as const) {
    const rule = earliestPrimaryMatch(text);
    if (rule) {
      return {
        category: "matched_playbook",
        matched_playbook_id: rule.id,
        detected_document_type: rule.label,
        confidence,
        rationale: `Document matches ${rule.label} (${rule.id}).`,
      };
    }
  }

  // Pass C: Match secondary cues (e.g. bare "confidential information" when no other agreement type matched)
  for (const rule of specificRules) {
    if (rule.secondary && rule.secondary.test(lower)) {
      return {
        category: "matched_playbook",
        matched_playbook_id: rule.id,
        detected_document_type: rule.label,
        confidence: 0.88,
        rationale: `Document matches ${rule.label} (${rule.id}).`,
      };
    }
  }

  // 5. Fallback
  return {
    category: "other_agreement",
    matched_playbook_id: null,
    detected_document_type: "General Commercial Agreement",
    confidence: 0.78,
    rationale: "No specialized playbook matched; routing to universal rules.",
  };
}

/**
 * Extracts paragraph IDs and text from the user message using layered opaque-box patterns.
 */
function extractParagraphsFromPrompt(prompt: string): ExtractedParagraph[] {
  const found: ExtractedParagraph[] = [];
  const seenIds = new Set<string>();

  const pushPara = (id: string, text: string) => {
    const cleanId = id.trim();
    const cleanText = text.trim();
    if (!cleanId || !cleanText || seenIds.has(cleanId)) return;
    seenIds.add(cleanId);
    found.push({ id: cleanId, text: cleanText });
  };

  const collectFromJsonValue = (val: unknown): void => {
    if (!val || typeof val !== "object") return;
    if (Array.isArray(val)) {
      for (const item of val) {
        collectFromJsonValue(item);
      }
      return;
    }
    const obj = val as Record<string, unknown>;
    const rawId =
      typeof obj.id === "string"
        ? obj.id
        : typeof obj.paragraphId === "string"
          ? obj.paragraphId
          : null;
    if (rawId && typeof obj.text === "string") {
      pushPara(rawId, obj.text);
      return;
    }
    for (const child of Object.values(obj)) {
      if (child && typeof child === "object") {
        collectFromJsonValue(child);
      }
    }
  };

  const tryParseJsonSnippet = (snippet: string): void => {
    try {
      const parsed = JSON.parse(snippet) as unknown;
      collectFromJsonValue(parsed);
    } catch {
      // ignore non-JSON slice
    }
  };

  // Strategy 1a: Parse JSON arrays/objects regardless of key order
  tryParseJsonSnippet(prompt.trim());
  if (found.length > 0) return found;

  // Fenced JSON blocks
  for (const m of prompt.matchAll(/```([\s\S]*?)```/g)) {
    const snippet = m[1].replace(/^json/i, "").trim();
    if (snippet) tryParseJsonSnippet(snippet);
  }
  if (found.length > 0) return found;

  // Balanced JSON array/object blocks embedded inside prose
  let cursor = 0;
  while (cursor < prompt.length) {
    const start = cursor++;
    const ch = prompt[start];
    if (ch !== "[" && ch !== "{") continue;
    const openCh = ch;
    const closeCh = ch === "[" ? "]" : "}";
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = start; j < prompt.length; j++) {
      const c = prompt[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (c === "\\") {
          escaped = true;
        } else if (c === '"') {
          inString = false;
        }
        continue;
      }
      if (c === '"') {
        inString = true;
      } else if (c === openCh) {
        depth += 1;
      } else if (c === closeCh) {
        depth -= 1;
        if (depth === 0) {
          tryParseJsonSnippet(prompt.slice(start, j + 1));
          cursor = j + 1;
          break;
        }
      }
    }
  }
  if (found.length > 0) return found;

  // Strategy 1b: Key-order-independent fallback for flat JSON objects in partial/malformed snippets
  for (const objMatch of prompt.matchAll(/\{[^{}]*\}/g)) {
    const chunk = objMatch[0];
    const idMatch = chunk.match(/"(?:id|paragraphId)"\s*:\s*"([^"]+)"/);
    const textMatch = chunk.match(/"text"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (idMatch && textMatch) {
      try {
        const parsedText = JSON.parse(`"${textMatch[1]}"`) as string;
        pushPara(idMatch[1], parsedText);
      } catch {
        pushPara(idMatch[1], textMatch[1]);
      }
    }
  }
  if (found.length > 0) return found;

  // Strategy 2: HTML comment markers `<!-- p0 -->\n<text>`
  const commentIdRegex = /<!--\s*([a-zA-Z0-9_-]+)\s*-->\s*\n([^\n]+)/g;
  for (const match of prompt.matchAll(commentIdRegex)) {
    pushPara(match[1], match[2]);
  }
  if (found.length > 0) return found;

  // Strategy 3: Line-prefix markers `[p0] text`, `(p0) text`, `p0: text`, `id=p0 text`
  const lines = prompt.split(/\r?\n/);
  for (const line of lines) {
    const mBracket = line.match(/^\s*\[([a-zA-Z0-9_-]+)\]\s+(\S.*)$/);
    if (mBracket) {
      pushPara(mBracket[1], mBracket[2]);
      continue;
    }
    const mParen = line.match(/^\s*\(([a-zA-Z0-9_-]+)\)\s+(\S.*)$/);
    if (mParen) {
      pushPara(mParen[1], mParen[2]);
      continue;
    }
    const mColon = line.match(/^\s*(p\d+|para[_-]?\d+)\s*[:|-]\s+(\S.*)$/i);
    if (mColon) {
      pushPara(mColon[1], mColon[2]);
      continue;
    }
    const mEq = line.match(/^\s*id=([a-zA-Z0-9_-]+)\s+(\S.*)$/);
    if (mEq) {
      pushPara(mEq[1], mEq[2]);
    }
  }

  return found;
}

/**
 * Finds a strictly unique substring (length 15..45) inside `text`.
 */
function pickUniqueAnchor(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= 20) return trimmed;

  const words = trimmed.split(/\s+/);
  // Try multi-word windows of 4, 3, 5, 2 words from the middle/start of the paragraph
  for (const winSize of [4, 3, 5, 6, 2]) {
    for (let start = 0; start <= words.length - winSize; start++) {
      const candidate = words.slice(start, start + winSize).join(" ");
      if (candidate.length >= 15 && candidate.length <= 45) {
        const firstIdx = text.indexOf(candidate);
        if (firstIdx !== -1 && firstIdx === text.lastIndexOf(candidate)) {
          return candidate;
        }
      }
    }
  }

  // Fallback slice
  const sliceLen = Math.min(32, trimmed.length);
  const candidate = trimmed.slice(0, sliceLen);
  if (text.indexOf(candidate) === text.lastIndexOf(candidate)) {
    return candidate;
  }
  return trimmed;
}

function buildReviewOps(
  promptText: string,
  isCounterparty: boolean,
  forceInvalidSingle: boolean,
  forceAllInvalid: boolean,
): EditOp[] {
  const paragraphs = extractParagraphsFromPrompt(promptText);
  const substantive = paragraphs.filter((p) => p.text.length >= 30);
  const candidates = substantive.length > 0 ? substantive : paragraphs;

  if (candidates.length === 0) {
    return [
      {
        op: "comment",
        paragraphId: "p0",
        anchor: "__NONEXISTENT_ANCHOR_NO_PARAGRAPHS__",
        internal_comment: "Unable to locate paragraph markers in prompt.",
        comment_in_redline: "Unable to locate paragraph markers in prompt.",
      },
    ];
  }

  if (forceAllInvalid) {
    return [
      {
        op: "replace",
        paragraphId: candidates[0].id,
        anchor: "__NONEXISTENT_ANCHOR_ALL_INVALID_1__",
        newText: "revised language",
        internal_comment: "Injected invalid anchor 1 for all-invalid fallback test.",
        comment_in_redline: null,
      },
      {
        op: "comment",
        paragraphId: candidates[Math.min(1, candidates.length - 1)].id,
        anchor: "__NONEXISTENT_ANCHOR_ALL_INVALID_2__",
        internal_comment: "Injected invalid anchor 2 for all-invalid fallback test.",
        comment_in_redline: "Injected invalid anchor 2 external comment.",
      },
    ];
  }

  if (forceInvalidSingle) {
    return [
      {
        op: "replace",
        paragraphId: candidates[0].id,
        anchor: "__NONEXISTENT_ANCHOR_FOR_RETRY_TEST__",
        newText: "revised language after retry",
        internal_comment: "Injected invalid anchor to exercise validate-retry-once.",
        comment_in_redline: null,
      },
    ];
  }

  const ops: EditOp[] = [];
  const first = candidates[0];
  const anchor1 = pickUniqueAnchor(first.text);
  const cpPrefix = isCounterparty
    ? "Global counterparty-turn assessment: evaluated counterparty revisions holistically to avoid negotiation ping-pong. "
    : "";

  ops.push({
    op: "replace",
    paragraphId: first.id,
    anchor: anchor1,
    newText: `${anchor1} (subject to playbook compliance)`,
    internal_comment: `${cpPrefix}Internal attorney note: clarified scope to align with preferred playbook position.`,
    comment_in_redline: null,
    ruleId: "rule-1",
  });

  if (candidates.length >= 2) {
    const second = candidates[1];
    const anchor2 = pickUniqueAnchor(second.text);
    ops.push({
      op: "comment",
      paragraphId: second.id,
      anchor: anchor2,
      internal_comment: `${cpPrefix}Internal attorney note: flagged clause for legal review and escalation threshold verification.`,
      comment_in_redline: `${cpPrefix}Please confirm alignment with standard commercial terms.`,
      ruleId: "rule-2",
    });
  }

  return ops;
}

function normalizeOpsForSchema(
  ops: EditOp[],
  rf: RecordedResponseFormat | null,
  opsKey: string,
): Array<Record<string, unknown>> {
  const props = getSchemaProperties(rf);
  const opsProp = props?.[opsKey] as Record<string, unknown> | undefined;
  const items = opsProp?.items as Record<string, unknown> | undefined;
  const requiredFields = Array.isArray(items?.required) ? (items.required as string[]) : [];
  const needsNewText = requiredFields.includes("newText");
  const needsRuleId = requiredFields.includes("ruleId");
  const needsRedlineComment = requiredFields.includes("comment_in_redline");

  return ops.map((op) => {
    const out: Record<string, unknown> = { ...op };
    if (needsNewText && out.newText === undefined) {
      out.newText = null;
    }
    if (needsRuleId && out.ruleId === undefined) {
      out.ruleId = null;
    }
    if (needsRedlineComment && out.comment_in_redline === undefined) {
      out.comment_in_redline = null;
    }
    return out;
  });
}

function buildReviewResponsePayload(
  ops: EditOp[],
  rf: RecordedResponseFormat | null,
): string {
  const props = getSchemaProperties(rf);
  if (props) {
    if ("ops" in props) return JSON.stringify({ ops: normalizeOpsForSchema(ops, rf, "ops") });
    if ("operations" in props) {
      return JSON.stringify({ operations: normalizeOpsForSchema(ops, rf, "operations") });
    }
    if ("edits" in props) return JSON.stringify({ edits: normalizeOpsForSchema(ops, rf, "edits") });
  }
  return JSON.stringify({ ops });
}

function buildSummaryPayload(
  combinedPrompt: string,
  rf: RecordedResponseFormat | null,
): string {
  const isCounterparty = COUNTERPARTY_TURN_REGEX.test(combinedPrompt);
  const summaryText = isCounterparty
    ? "Counterparty-turn global assessment: reviewed counterparty tracked changes and comments holistically to prioritize material commercial risks and avoid negotiation ping-pong."
    : "Automated playbook review completed. Key commercial and risk-allocation clauses were redlined and annotated for counsel review.";

  const props = getSchemaProperties(rf);
  if (rf?.type === "json_schema" && props) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(props)) {
      out[key] = summaryText;
    }
    return JSON.stringify(out);
  }

  return summaryText;
}

function buildExistingRoutePayload(kind: "extract" | "elicit" | "review_counter" | "help"): string {
  if (kind === "help") {
    return "A liability cap limits each party's aggregate financial exposure under the agreement, typically to 12 months of fees paid or payable, with narrow super-cap or uncapped carve-outs for confidentiality breaches and IP indemnification.";
  }
  if (kind === "extract") {
    return JSON.stringify({
      agreement_type: "Mutual Non-Disclosure Agreement",
      party_vocabulary: "Disclosing Party / Receiving Party",
      summary: "Extracted confidentiality playbook rules from the provided NDA.",
      ai_notes: "Standard mutual NDA terms identified.",
      intent_suggestion: null,
      intent_suggestion_reason: null,
      rules: [
        {
          id: "rule-confidentiality-term",
          topic: "Confidentiality Term",
          preferred: "3-year survival period; indefinite for trade secrets.",
          alternates: [
            {
              rank: 1,
              text: "5-year survival period for sensitive technical data.",
              risk: "yellow",
            },
          ],
          avoid: "Perpetual obligations for non-trade-secret information.",
          risk: "yellow",
          escalate_when: "Counterparty requests survival longer than 5 years.",
          sample_language: "Confidentiality obligations shall survive for three (3) years.",
          raise_mode: "proactive",
          source_quote: "Confidential Information shall remain protected.",
          confidence: 0.92,
          rationale: "Three-year survival balances protection of commercial data with operational tractability.",
        },
      ],
    });
  }
  if (kind === "elicit") {
    return JSON.stringify({
      questions: ["What is your preferred confidentiality survival period?"],
      summary: "Captured initial contract brief.",
    });
  }
  return JSON.stringify({
    findings: [],
    summary: "Counterparty paper reviewed against playbook.",
  });
}

export function createMockOpenRouterServer(): MockOpenRouterHandle {
  const requests: RecordedLlmRequest[] = [];
  let seqCounter = 0;
  let inFlight = 0;
  let maxInFlight = 0;

  // Fault & behavior controls
  let delayMs = 0;
  let requiredAuthToken: string | null = null;
  let failNextRemaining = 0;
  let failNextStatus = 500;
  let failNextBody: unknown = null;
  let failWherePredicate: ((req: RecordedLlmRequest) => number | null) | null = null;
  let invalidAnchorRemaining = 0;
  let invalidAnchorPermanent = false;
  let allInvalidOps = false;
  let classifierOverride: ((promptText: string) => ClassificationResult) | null = null;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const path = url.pathname;

      if (req.method === "GET" && path === "/health") {
        return Response.json({ ok: true });
      }

      if (req.method === "GET" && (path === "/v1/models" || path === "/models")) {
        return Response.json({
          object: "list",
          data: [{ id: "openrouter/free", object: "model" }],
        });
      }

      if (
        req.method === "POST" &&
        (path === "/v1/chat/completions" || path === "/chat/completions")
      ) {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;

        try {
          if (delayMs > 0) {
            await Bun.sleep(delayMs);
          }

          const rawBody = (await req.json()) as IncomingChatBody;
          const rawMessages = Array.isArray(rawBody.messages)
            ? (rawBody.messages as IncomingChatMessage[])
            : [];
          const messages = rawMessages.map((m) => ({
            role: typeof m.role === "string" ? m.role : "user",
            content: normalizeMessageContent(m.content),
          }));
          const model =
            typeof rawBody.model === "string" ? rawBody.model : "openrouter/free";
          const responseFormat = parseResponseFormat(rawBody.response_format);
          const detectedKind = detectRequestKind(messages, responseFormat);

          seqCounter += 1;
          const record: RecordedLlmRequest = {
            seq: seqCounter,
            timestamp: Date.now(),
            method: req.method,
            path,
            headers: {
              authorization: req.headers.get("authorization"),
              httpReferer: req.headers.get("http-referer"),
              xTitle: req.headers.get("x-title"),
              contentType: req.headers.get("content-type"),
            },
            model,
            messages,
            responseFormat,
            detectedKind,
            statusCode: 200,
          };
          requests.push(record);

          // Auth check
          if (requiredAuthToken !== null) {
            const expected = `Bearer ${requiredAuthToken}`;
            if (record.headers.authorization !== expected) {
              record.statusCode = 401;
              return Response.json(
                { error: { message: "Invalid API key", type: "invalid_request_error" } },
                { status: 401 },
              );
            }
          }

          // failNext fault injection
          if (failNextRemaining > 0) {
            failNextRemaining -= 1;
            record.statusCode = failNextStatus;
            return Response.json(
              failNextBody ?? {
                error: {
                  message: `Injected HTTP ${failNextStatus} fault`,
                  type: "server_error",
                },
              },
              { status: failNextStatus },
            );
          }

          // failWhere predicate fault injection
          if (failWherePredicate) {
            const maybeStatus = failWherePredicate(record);
            if (typeof maybeStatus === "number" && maybeStatus >= 400) {
              record.statusCode = maybeStatus;
              return Response.json(
                {
                  error: {
                    message: `Injected conditional HTTP ${maybeStatus} fault`,
                    type: maybeStatus === 429 ? "rate_limit_error" : "server_error",
                  },
                },
                { status: maybeStatus },
              );
            }
          }

          const userMessagesText = messages
            .filter((m) => m.role === "user")
            .map((m) => m.content)
            .join("\n");
          const combinedText = messages.map((m) => m.content).join("\n");

          let assistantContent = "";

          if (detectedKind === "classify") {
            const classification = classifierOverride
              ? classifierOverride(userMessagesText || combinedText)
              : classifyDocumentPrompt(userMessagesText || combinedText);
            assistantContent = JSON.stringify(classification);
          } else if (
            detectedKind === "review_chunk" ||
            detectedKind === "review_chunk_counterparty"
          ) {
            let forceInvalidSingle = false;
            if (invalidAnchorPermanent) {
              forceInvalidSingle = true;
            } else if (invalidAnchorRemaining > 0) {
              invalidAnchorRemaining -= 1;
              forceInvalidSingle = true;
            }
            const ops = buildReviewOps(
              userMessagesText || combinedText,
              detectedKind === "review_chunk_counterparty",
              forceInvalidSingle,
              allInvalidOps,
            );
            assistantContent = buildReviewResponsePayload(ops, responseFormat);
          } else if (detectedKind === "summarize") {
            assistantContent = buildSummaryPayload(combinedText, responseFormat);
          } else if (
            detectedKind === "extract" ||
            detectedKind === "elicit" ||
            detectedKind === "review_counter" ||
            detectedKind === "help"
          ) {
            assistantContent = buildExistingRoutePayload(detectedKind);
          } else {
            assistantContent = JSON.stringify({ ok: true });
          }

          return Response.json({
            id: `chatcmpl-mock-${String(record.seq).padStart(4, "0")}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: assistantContent,
                },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 180,
              completion_tokens: 95,
              total_tokens: 275,
            },
          });
        } finally {
          inFlight -= 1;
        }
      }

      return Response.json({ error: { message: `Not found: ${req.method} ${path}` } }, { status: 404 });
    },
  });

  const port = server.port ?? 0;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  return {
    get baseUrl(): string {
      return baseUrl;
    },
    get port(): number {
      return port;
    },
    get requests(): RecordedLlmRequest[] {
      return requests;
    },
    get maxInFlight(): number {
      return maxInFlight;
    },
    reset(): void {
      requests.length = 0;
      seqCounter = 0;
      maxInFlight = 0;
      delayMs = 0;
      requiredAuthToken = null;
      failNextRemaining = 0;
      failNextStatus = 500;
      failNextBody = null;
      failWherePredicate = null;
      invalidAnchorRemaining = 0;
      invalidAnchorPermanent = false;
      allInvalidOps = false;
      classifierOverride = null;
    },
    stop(): void {
      server.stop(true);
    },
    setDelayMs(ms: number): void {
      delayMs = Math.max(0, ms);
    },
    setAuthRequired(expectedToken?: string): void {
      requiredAuthToken = expectedToken ?? null;
    },
    failNext(count: number, status = 500, errorBody?: unknown): void {
      failNextRemaining = count;
      failNextStatus = status;
      failNextBody = errorBody ?? null;
    },
    failWhere(predicate: ((req: RecordedLlmRequest) => number | null) | null): void {
      failWherePredicate = predicate;
    },
    injectInvalidAnchor(opts: { times?: number; permanent?: boolean }): void {
      invalidAnchorPermanent = Boolean(opts.permanent);
      invalidAnchorRemaining = opts.times ?? 0;
    },
    injectAllInvalidOps(enabled: boolean): void {
      allInvalidOps = enabled;
    },
    setClassifierOverride(fn: ((promptText: string) => ClassificationResult) | null): void {
      classifierOverride = fn;
    },
  };
}
