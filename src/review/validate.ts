import type {
  CatalogPlaybook,
  EditOp,
  LlmProvider,
  Paragraph,
  PriorDraftAssessment,
  SkippedOp,
} from "../../shared/processing_types.ts";
import { LlmApiError, LlmParseError } from "../llm/openai.ts";

interface ChunkReviewProvider extends LlmProvider {
  reviewChunk(
    paragraphs: Paragraph[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    rejectedOps?: readonly SkippedOp[],
  ): Promise<EditOp[]>;
}

const VALID_OPS = new Set<string>(["replace", "insert", "delete", "comment"]);

/**
 * Counts occurrences of `anchor` in `text` by advancing `pos = idx + 1`
 * so overlapping substrings (e.g., "aa" in "aaa") are accurately detected as ambiguous.
 */
function countAnchorOccurrences(text: string, anchor: string): number {
  if (anchor.length === 0) return 0;
  let count = 0;
  let pos = 0;
  while (pos <= text.length - anchor.length) {
    const idx = text.indexOf(anchor, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + 1;
  }
  return count;
}

/**
 * Validates a list of `EditOp`s against the chunk's `Paragraph[]`.
 * Checks op enum, paragraph existence, non-empty anchor, exact-once anchor match,
 * required `newText` for replace/insert, and non-empty `comment`.
 */
export function validateChunkOps(
  paragraphs: Paragraph[],
  ops: EditOp[],
): { valid: EditOp[]; skipped: SkippedOp[] } {
  const byId = new Map<string, Paragraph>();
  for (const p of paragraphs) {
    byId.set(p.id, p);
  }

  const valid: EditOp[] = [];
  const skipped: SkippedOp[] = [];

  for (const op of ops) {
    if (!VALID_OPS.has(op.op)) {
      skipped.push({
        op,
        reason: `invalid_op: Unsupported operation '${String(op.op)}'`,
      });
      continue;
    }

    const paragraph = byId.get(op.paragraphId);
    if (!paragraph) {
      skipped.push({
        op,
        reason: `unknown_paragraph: Paragraph '${op.paragraphId}' not found in chunk`,
      });
      continue;
    }

    if (typeof op.anchor !== "string" || op.anchor.length === 0) {
      skipped.push({
        op,
        reason: "empty_anchor: Anchor must be a non-empty substring",
      });
      continue;
    }

    const occurrences = countAnchorOccurrences(paragraph.text, op.anchor);
    if (occurrences === 0) {
      skipped.push({
        op,
        reason: `anchor_not_found: Anchor not found in paragraph '${op.paragraphId}'`,
      });
      continue;
    }
    if (occurrences > 1) {
      skipped.push({
        op,
        reason: `anchor_ambiguous: Anchor matched ${occurrences} times in paragraph '${op.paragraphId}'; must match exactly once`,
      });
      continue;
    }

    if (
      (op.op === "replace" || op.op === "insert") &&
      (typeof op.newText !== "string" || op.newText.length === 0)
    ) {
      skipped.push({
        op,
        reason: `missing_new_text: Operation '${op.op}' requires non-empty newText`,
      });
      continue;
    }

    if (
      typeof op.internal_comment !== "string" ||
      op.internal_comment.trim().length === 0
    ) {
      skipped.push({
        op,
        reason:
          "empty_internal_comment: Operation requires a non-empty internal_comment",
      });
      continue;
    }

    if (
      op.op === "comment" &&
      (typeof op.comment_in_redline !== "string" ||
        op.comment_in_redline.trim().length === 0)
    ) {
      skipped.push({
        op,
        reason:
          "empty_comment_in_redline: Comment operation requires a non-empty comment_in_redline",
      });
      continue;
    }

    valid.push(op);
  }

  return { valid, skipped };
}

/**
 * One op per `op|paragraphId|anchor`. When both attempts emit a valid op for
 * the same key, the attempt-1 op wins: two competing edits on one anchor would
 * reach the DOCX as overlapping replacements.
 */
function opDedupeKey(op: EditOp): string {
  return `${op.op}|${op.paragraphId}|${op.anchor}`;
}

function matchesRepair({ op, reason }: SkippedOp, repair: EditOp): boolean {
  return (
    (op.op === repair.op || reason.startsWith("invalid_op:")) &&
    (op.paragraphId === repair.paragraphId || reason.startsWith("unknown_paragraph:")) &&
    (op.anchor === repair.anchor || /^(?:empty_anchor|anchor_not_found|anchor_ambiguous):/.test(reason)) &&
    (op.ruleId ?? null) === (repair.ruleId ?? null) &&
    ((op.newText ?? null) === (repair.newText ?? null) || reason.startsWith("missing_new_text:")) &&
    (op.comment_in_redline === repair.comment_in_redline || reason.startsWith("empty_comment_in_redline:"))
  );
}

function skippedKey({ op, reason }: SkippedOp): string {
  return JSON.stringify([
    op.op, op.paragraphId, op.anchor, op.ruleId ?? null, op.newText ?? null,
    op.comment_in_redline, op.internal_comment, reason,
  ]);
}

function isRecoverableRepairError(error: unknown): boolean {
  if (error instanceof LlmParseError) return true;
  if (!(error instanceof LlmApiError)) return false;
  const { status } = error;
  return (
    status === undefined ||
    status === 408 ||
    status === 409 ||
    status === 429 ||
    (status >= 500 && status < 600)
  );
}

/**
 * Reviews a chunk using `provider.reviewChunk`, validating all returned ops.
 * - If all ops on attempt 1 are valid, returns immediately with `attempts: 1`.
 * - If any op on attempt 1 is invalid, retries ONCE (`attempts: 2`), preserving
 *   valid ops from attempt 1 merged/deduplicated with newly valid ops from attempt 2,
 *   and reporting first-pass failures without a matching valid repair plus new failures.
 * - Recoverable repair failures return the first result with `retryFailed: true`.
 */
export async function reviewChunkWithRetry(
  provider: ChunkReviewProvider,
  paragraphs: Paragraph[],
  playbook: CatalogPlaybook,
  priorDraft: PriorDraftAssessment,
): Promise<{ valid: EditOp[]; skipped: SkippedOp[]; attempts: number; retryFailed?: true }> {
  const firstOps = await provider.reviewChunk(paragraphs, playbook, priorDraft);
  const first = validateChunkOps(paragraphs, firstOps);

  if (first.skipped.length === 0) {
    return {
      valid: first.valid,
      skipped: [],
      attempts: 1,
    };
  }

  let retryOps: EditOp[];
  try {
    retryOps = await provider.reviewChunk(paragraphs, playbook, priorDraft, first.skipped);
  } catch (error) {
    if (!isRecoverableRepairError(error)) throw error;
    return { ...first, attempts: 2, retryFailed: true };
  }
  const second = validateChunkOps(paragraphs, retryOps);

  const mergedValid: EditOp[] = [];
  const seen = new Set<string>();

  for (const op of first.valid) {
    const key = opDedupeKey(op);
    if (!seen.has(key)) {
      seen.add(key);
      mergedValid.push(op);
    }
  }
  const repairCandidates: EditOp[] = [];
  for (const op of second.valid) {
    const key = opDedupeKey(op);
    if (!seen.has(key)) {
      seen.add(key);
      mergedValid.push(op);
      repairCandidates.push(op);
    }
  }

  const originalFailures = new Set(first.skipped.map(skippedKey));
  const unresolved = first.skipped.filter((failed) => {
    const index = repairCandidates.findIndex((op) => matchesRepair(failed, op));
    if (index === -1) return true;
    repairCandidates.splice(index, 1);
    return false;
  });

  return {
    valid: mergedValid,
    skipped: [
      ...unresolved,
      ...second.skipped.filter((failed) => !originalFailures.has(skippedKey(failed))),
    ],
    attempts: 2,
  };
}
