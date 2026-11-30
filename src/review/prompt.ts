import type {
  CatalogPlaybook,
  ClassificationResult,
  EditOp,
  Paragraph,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import {
  getCatalogPlaybookById,
  playbookRecordToRedlineRules,
  UNIVERSAL_PLAYBOOK_ID,
} from "../../playbooks/catalog.ts";

export interface BuiltPrompt {
  system: string;
  user: string;
  fullText: string;
}

const MAX_CONTEXT_ITEMS = 20;

function resolvePlaybook(
  playbook: CatalogPlaybook | null | undefined,
): CatalogPlaybook {
  if (playbook) return playbook;
  const fallback = getCatalogPlaybookById(UNIVERSAL_PLAYBOOK_ID);
  if (!fallback) {
    throw new Error(
      `Universal fallback playbook '${UNIVERSAL_PLAYBOOK_ID}' not found in catalog`,
    );
  }
  return fallback;
}

function buildCounterpartyContextSection(
  paragraphs: Paragraph[],
  priorDraft: PriorDraftAssessment,
): string {
  const chunkParagraphIds = new Set(paragraphs.map((p) => p.id));
  const authorsText =
    priorDraft.authors.length > 0 ? priorDraft.authors.join(", ") : "Unknown";

  const prioritizedChanges = [
    ...priorDraft.existingChangesSummary.filter(
      (c) => c.paragraphId !== undefined && chunkParagraphIds.has(c.paragraphId),
    ),
    ...priorDraft.existingChangesSummary.filter(
      (c) => c.paragraphId === undefined || !chunkParagraphIds.has(c.paragraphId),
    ),
  ].slice(0, MAX_CONTEXT_ITEMS);

  const prioritizedComments = [
    ...priorDraft.existingCommentsSummary.filter(
      (c) => c.paragraphId !== undefined && chunkParagraphIds.has(c.paragraphId),
    ),
    ...priorDraft.existingCommentsSummary.filter(
      (c) => c.paragraphId === undefined || !chunkParagraphIds.has(c.paragraphId),
    ),
  ].slice(0, MAX_CONTEXT_ITEMS);

  const lines: string[] = [
    "# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)",
    `This document is a counterparty draft/turn containing existing tracked changes and/or comments.`,
    `- Tracked changes: ${priorDraft.changeCount} total (+${priorDraft.insertionCount} insertions, -${priorDraft.deletionCount} deletions)`,
    `- Comments: ${priorDraft.commentCount} total`,
    `- Authors: ${authorsText}`,
    `- Assessment note: ${priorDraft.assessmentNote}`,
    "",
    "CRITICAL COUNTERPARTY-TURN DIRECTIVES:",
    "1. Existing comments and tracked changes in this document were made by the other party in response to our prior comments/draft.",
    "2. Assess the counterparty's changes globally across the agreement rather than nitpicking minor stylistic edits.",
    "3. Do NOT stay in a negotiation ping-pong loop: accept/leave counterparty edits that meet our preferred position or fall within an acceptable alternate, and only redline or comment on material red/deal-breaker regressions or unresolved critical issues.",
    "4. Existing counterparty tracked changes are preserved automatically by the document engine; respond directly to open counterparty comments where needed rather than repeating prior remarks.",
  ];

  if (prioritizedChanges.length > 0) {
    lines.push("", "Existing Counterparty Tracked Changes (chunk-relevant first):");
    for (const ch of prioritizedChanges) {
      const loc = ch.paragraphId ? `[${ch.paragraphId}] ` : "";
      const snippet = ch.text.replace(/\s+/g, " ").trim().slice(0, 200);
      lines.push(`- ${loc}(${ch.type}, by ${ch.author}): "${snippet}"`);
    }
  }

  if (prioritizedComments.length > 0) {
    lines.push("", "Existing Counterparty Comments (chunk-relevant first):");
    for (const cm of prioritizedComments) {
      const loc = cm.paragraphId ? `[${cm.paragraphId}] ` : "";
      const snippet = cm.text.replace(/\s+/g, " ").trim().slice(0, 240);
      lines.push(`- ${loc}(#${cm.id}, by ${cm.author}): "${snippet}"`);
    }
  }

  return lines.join("\n");
}

/**
 * Builds the chunk-level redlining prompt including playbook metadata,
 * every ACC rule ID and guidance, exact-once anchor rules, and (when
 * `priorDraft.isCounterpartyResponse === true`) the dedicated
 * `# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)` section.
 */
export function buildChunkPrompt(
  paragraphs: Paragraph[],
  playbook: CatalogPlaybook | null | undefined,
  priorDraft: PriorDraftAssessment,
): BuiltPrompt {
  const pb = resolvePlaybook(playbook);
  const rules = playbookRecordToRedlineRules(pb);
  const agreementType = pb.record.agreement_type ?? pb.title;
  const partyVocab = pb.record.party_vocabulary ?? "Party A / Party B";

  const rulesBlock = rules
    .map((r) => {
      return [
        `- [${r.id}] (${r.severity.toUpperCase()} / risk: ${r.risk} / raise_mode: ${r.raise_mode}) ${r.title}`,
        r.guidance
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n"),
      ].join("\n");
    })
    .join("\n");

  const systemParts: string[] = [
    "You are an expert commercial contracts counsel applying an ACC-style negotiating playbook to a document chunk.",
    "Return ONLY valid JSON conforming strictly to the EditOpsResponse schema.",
    "",
    "# PLAYBOOK METADATA",
    `- Playbook ID: ${pb.id}`,
    `- Version: ${pb.version}`,
    `- Title: ${pb.title}`,
    `- Agreement Type: ${agreementType}`,
    `- Party Vocabulary: ${partyVocab}`,
    "Use the party vocabulary and legal framing of this agreement; never default to SaaS framing for non-SaaS agreements.",
    "",
    "# PLAYBOOK RULES",
    rulesBlock,
    "",
    "# ANCHOR & OPERATION INSTRUCTIONS",
    "1. Every EditOp must target an exact `paragraphId` listed in the document chunk below.",
    "2. `anchor` MUST be a non-empty verbatim substring that appears EXACTLY ONCE in that target paragraph's text (0 matches or >=2 matches will be rejected).",
    "3. Allowed `op` values: \"replace\", \"insert\", \"delete\", \"comment\".",
    "4. For \"replace\" and \"insert\", `newText` MUST be a non-empty string. For \"delete\" and \"comment\", set `newText` to null.",
    "5. Every EditOp MUST include `internal_comment`: a concise internal explanation for our reviewing attorney (playbook rule rationale, risk level, fallback/escalation guidance). `internal_comment` is shown ONLY to our attorney in the review dashboard and is NEVER inserted into the deliverable DOCX.",
    "6. Every EditOp MUST include `comment_in_redline` (string or null): a polite, professional, counterparty-facing margin comment placed into the final redlined DOCX ONLY when an external explanation is helpful (required non-empty for `op: \"comment\"`; set to null for clean self-explanatory redline edits so the final document is ready for delivery).",
    "7. Include a matching `ruleId` from the playbook rules above (or null only if no rule applies). If no material playbook issues exist in this chunk, return `{ \"ops\": [] }`.",
  ];

  if (priorDraft.isCounterpartyResponse) {
    systemParts.push("", buildCounterpartyContextSection(paragraphs, priorDraft));
  }

  const system = systemParts.join("\n");

  const paragraphLines = paragraphs.map((p) => {
    const section =
      p.sectionPath.length > 0 ? p.sectionPath.join(" > ") : "Document";
    return `Section: ${section}\n[${p.id}] ${p.text}`;
  });

  const user = [
    "# DOCUMENT CHUNK PARAGRAPHS",
    ...paragraphLines,
  ].join("\n");

  return {
    system,
    user,
    fullText: `${system}\n\n${user}`,
  };
}

/**
 * Builds the global reviewer summary prompt (producing `general_comment` for
 * both the API response and the first DOCX comment).
 */
export function buildSummaryPrompt(
  ops: EditOp[],
  playbook: CatalogPlaybook,
  priorDraft: PriorDraftAssessment,
  classification: ClassificationResult,
): BuiltPrompt {
  const counts = {
    replace: 0,
    insert: 0,
    delete: 0,
    comment: 0,
  };
  for (const op of ops) {
    counts[op.op] += 1;
  }

  const systemParts: string[] = [
    "You are a senior commercial contracts reviewer writing a concise executive general comment for a completed agreement review.",
    "Return ONLY valid JSON conforming strictly to the ReviewSummary schema (`{ \"general_comment\": \"...\" }`).",
    "Your general_comment will be shown in the review dashboard AND inserted as the first comment in the redlined DOCX.",
    "",
    "# SUMMARY REQUIREMENTS",
    "1. Reference the detected agreement type and the applied playbook.",
    "2. If proposed operations > 0, summarize the key risk areas, redlines, and any escalation points cleanly for business and legal stakeholders.",
    "3. If proposed operations === 0, explicitly confirm that the document was reviewed against the playbook and no material deviations requiring redlines were identified.",
  ];

  if (priorDraft.isCounterpartyResponse) {
    systemParts.push(
      "4. Global Counterparty-Turn Assessment REQUIRED: Because this document contains existing counterparty tracked changes and/or comments, explicitly summarize (a) which counterparty edits are acceptable as a package (meeting preferred or alternate positions) so we do NOT stay in a negotiation ping-pong loop, and (b) which remaining material red-line issues require pushback or escalation.",
    );
  }

  const opsDetails =
    ops.length === 0
      ? "None (0 operations proposed)."
      : ops
          .slice(0, 40)
          .map(
            (op, idx) =>
              `${idx + 1}. [${op.op}] ${op.paragraphId}${op.ruleId ? ` (${op.ruleId})` : ""}: ${op.internal_comment}${op.comment_in_redline ? ` | Redline note: ${op.comment_in_redline}` : ""}`,
          )
          .join("\n");

  const userParts: string[] = [
    "# CLASSIFICATION",
    `- Category: ${classification.category}`,
    `- Detected Document Type: ${classification.detected_document_type}`,
    `- Matched Playbook ID: ${classification.matched_playbook_id ?? "none"}`,
    `- Confidence: ${classification.confidence.toFixed(2)}`,
    `- Rationale: ${classification.rationale}`,
    "",
    "# APPLIED PLAYBOOK",
    `- Playbook ID: ${playbook.id}`,
    `- Title: ${playbook.title}`,
    `- Version: ${playbook.version}`,
    "",
    "# OPERATIONS BREAKDOWN",
    `- Total Ops: ${ops.length} (replace: ${counts.replace}, insert: ${counts.insert}, delete: ${counts.delete}, comment: ${counts.comment})`,
    opsDetails,
  ];

  if (priorDraft.isCounterpartyResponse) {
    const authorsText =
      priorDraft.authors.length > 0 ? priorDraft.authors.join(", ") : "Unknown";
    userParts.push(
      "",
      "# COUNTERPARTY-TURN METADATA",
      `- Counterparty Response: true`,
      `- Existing Tracked Changes: ${priorDraft.changeCount} (+${priorDraft.insertionCount} / -${priorDraft.deletionCount})`,
      `- Existing Comments: ${priorDraft.commentCount}`,
      `- Authors: ${authorsText}`,
      `- Assessment Note: ${priorDraft.assessmentNote}`,
    );
  }

  const system = systemParts.join("\n");
  const user = userParts.join("\n");

  return {
    system,
    user,
    fullText: `${system}\n\n${user}`,
  };
}
