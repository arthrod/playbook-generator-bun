import type {
  DocxEngine,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import { createDocxEngine } from "../docx/engine.ts";

export async function assessPriorDraft(
  bytes: Uint8Array,
  sourceKind: "docx" | "pdf",
  engine: DocxEngine = createDocxEngine(),
): Promise<PriorDraftAssessment> {
  if (sourceKind === "pdf") {
    return {
      sourceKind: "pdf",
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
      assessmentNote:
        "PDF input does not carry native OOXML track changes or comments; processing as a clean draft.",
    };
  }

  const changes = await engine.listChanges(bytes);
  const comments = await engine.listComments(bytes);

  const changeCount = changes.length;
  const insertionCount = changes.filter(
    (c) => c.type === "insert" || c.type === "replace",
  ).length;
  const deletionCount = changes.filter(
    (c) => c.type === "delete" || c.type === "replace",
  ).length;
  const hasTrackChanges = changeCount > 0;

  const commentCount = comments.length;
  const hasComments = commentCount > 0;
  const isCounterpartyResponse = changeCount > 0 || commentCount > 0;

  const authorSet = new Set<string>();
  for (const c of changes) {
    const trimmed = c.author.trim();
    if (trimmed.length > 0) {
      authorSet.add(trimmed);
    }
  }
  for (const c of comments) {
    const trimmed = c.author.trim();
    if (trimmed.length > 0) {
      authorSet.add(trimmed);
    }
  }
  const authors = Array.from(authorSet).sort((a, b) => a.localeCompare(b));

  const assessmentNote = isCounterpartyResponse
    ? `Counterparty response draft detected: ${changeCount} tracked change(s) (${insertionCount} insertion(s), ${deletionCount} deletion(s)) and ${commentCount} comment(s) by ${authors.length > 0 ? authors.join(", ") : "Unknown"}. Treat existing tracked changes and comments as made by the counterparty and assess them globally to avoid redline ping-pong loops.`
    : "No tracked changes or comments detected; processing as a clean initial draft for standard playbook review.";

  return {
    sourceKind: "docx",
    isCounterpartyResponse,
    hasTrackChanges,
    changeCount,
    insertionCount,
    deletionCount,
    hasComments,
    commentCount,
    authors,
    existingChangesSummary: changes,
    existingCommentsSummary: comments,
    assessmentNote,
  };
}
