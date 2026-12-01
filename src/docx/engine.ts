import * as jubarte from "jubarte-wasm/node";
import type {
  ApplyPlanOptions,
  DocxEngine,
  EditOp,
  ExistingChangeSummary,
  ExistingCommentSummary,
  Paragraph,
} from "../../shared/processing_types.ts";

export type AnchorErrorCode =
  | "ANCHOR_NOT_FOUND"
  | "ANCHOR_AMBIGUOUS"
  | "PARAGRAPH_NOT_FOUND";

export class AnchorError extends Error {
  readonly code: AnchorErrorCode;
  readonly op: EditOp;
  readonly opIndex: number;
  readonly matchCount: number;

  constructor(
    code: AnchorErrorCode,
    op: EditOp,
    opIndex: number,
    matchCount: number,
  ) {
    const detail =
      code === "PARAGRAPH_NOT_FOUND"
        ? `paragraph "${op.paragraphId}" does not exist`
        : code === "ANCHOR_NOT_FOUND"
          ? `anchor "${op.anchor}" not found in paragraph "${op.paragraphId}"`
          : `anchor "${op.anchor}" matched ${matchCount} times in paragraph "${op.paragraphId}" (must be unique)`;
    super(
      `${code} at operation #${opIndex} (${op.op} on ${op.paragraphId}): ${detail}`,
    );
    this.name = "AnchorError";
    this.code = code;
    this.op = op;
    this.opIndex = opIndex;
    this.matchCount = matchCount;
  }
}

interface JubarteParagraph {
  index: number;
  id: string;
  text: string;
  style?: string | null;
}

interface JubarteReadResult {
  paragraphs: JubarteParagraph[];
}

interface JubarteChange {
  id?: string;
  ref?: string;
  kind?: string;
  author?: string;
  text?: string;
  paragraph?: string;
}

interface JubarteComment {
  id: number | string;
  ref?: string;
  author?: string;
  text?: string;
  paragraph?: string;
}

type JubarteOperation =
  | {
      kind: "replace";
      paragraph: string;
      find: string;
      replacement: string;
      comment?: string;
    }
  | {
      kind: "insert";
      paragraph: string;
      after: string;
      text: string;
      comment?: string;
    }
  | {
      kind: "delete";
      paragraph: string;
      find: string;
      comment?: string;
    }
  | {
      kind: "comment";
      paragraph: string;
      find: string;
      text: string;
    };

interface JubartePlan {
  schema_version: 1;
  author: string;
  existing_revisions: "keep" | "accept" | "reject";
  operations: JubarteOperation[];
}

function parseHeadingLevel(style: string | null | undefined): number | null {
  if (!style) {
    return null;
  }
  const trimmed = style.trim();
  if (trimmed.toLowerCase() === "title") {
    return 1;
  }
  const match = /^Heading\s*(\d+)$/i.exec(trimmed);
  if (!match || !match[1]) {
    return null;
  }
  const level = Number.parseInt(match[1], 10);
  return Number.isFinite(level) && level >= 1 ? level : null;
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      break;
    }
    count += 1;
    pos = idx + 1;
  }
  return count;
}

function mapChangeKind(
  kind: string | undefined,
): ExistingChangeSummary["type"] {
  switch (kind?.toLowerCase()) {
    case "insertion":
    case "insert":
      return "insert";
    case "deletion":
    case "delete":
      return "delete";
    case "replacement":
    case "replace":
      return "replace";
    case "move":
      return "move";
    default:
      return "other";
  }
}

function mapEditOpToJubarte(op: EditOp): JubarteOperation {
  const redlineComment = op.comment_in_redline?.trim();
  switch (op.op) {
    case "replace":
      return {
        kind: "replace",
        paragraph: op.paragraphId,
        find: op.anchor,
        replacement: op.newText ?? "",
        ...(redlineComment ? { comment: redlineComment } : {}),
      };
    case "insert":
      return {
        kind: "insert",
        paragraph: op.paragraphId,
        after: op.anchor,
        text: op.newText ?? "",
        ...(redlineComment ? { comment: redlineComment } : {}),
      };
    case "delete":
      return {
        kind: "delete",
        paragraph: op.paragraphId,
        find: op.anchor,
        ...(redlineComment ? { comment: redlineComment } : {}),
      };
    case "comment":
      return {
        kind: "comment",
        paragraph: op.paragraphId,
        find: op.anchor,
        text: redlineComment ?? "",
      };
  }
}

function formatJubarteRefusal(rawJson: string | undefined): string {
  if (!rawJson) {
    return "unknown refusal (no report JSON)";
  }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const code = typeof parsed.code === "string" ? parsed.code : "REFUSED";
    const message =
      typeof parsed.message === "string" ? parsed.message : rawJson;
    const operation =
      parsed.operation !== undefined ? ` (operation ${String(parsed.operation)})` : "";
    return `${code}${operation}: ${message}`;
  } catch {
    return rawJson;
  }
}

export class JubarteDocxEngine implements DocxEngine {
  async readParagraphs(bytes: Uint8Array): Promise<Paragraph[]> {
    const raw = jubarte.readJson(bytes);
    const parsed = JSON.parse(raw) as JubarteReadResult;
    const headingStack: Array<{ level: number; title: string }> = [];

    return parsed.paragraphs.map((p) => {
      const level = parseHeadingLevel(p.style);
      const trimmedText = p.text.trim();
      if (level !== null && trimmedText.length > 0) {
        let lastHeading = headingStack.at(-1);
        while (lastHeading && lastHeading.level >= level) {
          headingStack.pop();
          lastHeading = headingStack.at(-1);
        }
        headingStack.push({ level, title: trimmedText });
      }
      return {
        id: p.id,
        index: p.index,
        text: p.text,
        sectionPath: headingStack.map((h) => h.title),
      };
    });
  }

  /**
   * Validates each anchor as an exact, unique match in its paragraph of the
   * input DOCX before delegating edits to Jubarte with the revision policy.
   * Throws AnchorError for a missing paragraph or a missing or ambiguous anchor.
   */
  async applyPlan(
    bytes: Uint8Array,
    ops: EditOp[],
    opts: ApplyPlanOptions,
  ): Promise<Uint8Array> {
    const paragraphs = await this.readParagraphs(bytes);
    const paragraphById = new Map<string, Paragraph>();
    for (const para of paragraphs) {
      paragraphById.set(para.id, para);
    }

    for (const [i, op] of ops.entries()) {
      const target = paragraphById.get(op.paragraphId);
      if (!target) {
        throw new AnchorError("PARAGRAPH_NOT_FOUND", op, i, 0);
      }
      if (!op.anchor || op.anchor.length === 0) {
        throw new AnchorError("ANCHOR_NOT_FOUND", op, i, 0);
      }
      const matches = countOccurrences(target.text, op.anchor);
      if (matches === 0) {
        throw new AnchorError("ANCHOR_NOT_FOUND", op, i, 0);
      }
      if (matches > 1) {
        throw new AnchorError("ANCHOR_AMBIGUOUS", op, i, matches);
      }
      if (
        (op.op === "replace" || op.op === "insert") &&
        typeof op.newText !== "string"
      ) {
        throw new Error(
          `Operation #${i} (${op.op} on ${op.paragraphId}) requires a string newText`,
        );
      }
      if (op.op === "comment" && !op.comment_in_redline?.trim()) {
        // internal_comment must never be embedded, so a comment op without
        // counterparty-facing text has nothing to place in the DOCX.
        throw new Error(
          `Operation #${i} (comment on ${op.paragraphId}) requires a non-empty comment_in_redline`,
        );
      }
    }

    const trimmedGeneralComment = opts.generalComment?.trim() ?? "";
    const existingRevisions = opts.existingRevisions ?? "keep";
    if (
      ops.length === 0 &&
      trimmedGeneralComment.length === 0 &&
      existingRevisions === "keep"
    ) {
      return new Uint8Array(bytes);
    }

    const operations: JubarteOperation[] = [];
    if (trimmedGeneralComment.length > 0) {
      const firstNonEmpty = paragraphs.find((p) => p.text.trim().length > 0);
      if (firstNonEmpty) {
        operations.push({
          kind: "comment",
          paragraph: firstNonEmpty.id,
          find: firstNonEmpty.text,
          text: trimmedGeneralComment,
        });
      }
    }

    for (const op of ops) {
      operations.push(mapEditOpToJubarte(op));
    }

    const plan: JubartePlan = {
      schema_version: 1,
      author: opts.author,
      existing_revisions: existingRevisions,
      operations,
    };

    const out = jubarte.applyEditPlan(bytes, JSON.stringify(plan));
    try {
      if (!out.ok || !out.redline) {
        throw new Error(
          `jubarte.applyEditPlan failed: ${formatJubarteRefusal(out.json)}`,
        );
      }
      return new Uint8Array(out.redline);
    } finally {
      out.free();
    }
  }

  async listChanges(bytes: Uint8Array): Promise<ExistingChangeSummary[]> {
    const raw = jubarte.listChanges(bytes);
    const parsed = JSON.parse(raw) as JubarteChange[];
    return parsed.map((c) => {
      const summary: ExistingChangeSummary = {
        type: mapChangeKind(c.kind),
        author: c.author ?? "Unknown",
        text: c.text ?? "",
      };
      const resolvedId = c.id ?? c.ref;
      if (resolvedId !== undefined) {
        summary.id = resolvedId;
      }
      if (c.paragraph !== undefined) {
        summary.paragraphId = c.paragraph;
      }
      return summary;
    });
  }

  async listComments(bytes: Uint8Array): Promise<ExistingCommentSummary[]> {
    const raw = jubarte.listComments(bytes);
    const parsed = JSON.parse(raw) as JubarteComment[];
    return parsed.map((c) => {
      const summary: ExistingCommentSummary = {
        id: c.ref ?? String(c.id),
        author: c.author ?? "Unknown",
        text: c.text ?? "",
      };
      if (c.paragraph !== undefined) {
        summary.paragraphId = c.paragraph;
      }
      return summary;
    });
  }

  async renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(jubarte.docxToPdf(bytes, true, "word"));
  }

  async markdownToDocx(markdown: string): Promise<Uint8Array> {
    return new Uint8Array(jubarte.markdownToDocx(markdown));
  }

  validateDocument(bytes: Uint8Array): Array<Record<string, unknown>> {
    const raw = jubarte.validateDocument(bytes);
    return JSON.parse(raw) as Array<Record<string, unknown>>;
  }
}

export function createDocxEngine(): JubarteDocxEngine {
  return new JubarteDocxEngine();
}
