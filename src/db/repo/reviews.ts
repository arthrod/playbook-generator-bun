import type { Database, SQLQueryBindings } from "bun:sqlite";
import type {
  ClassificationResult,
  EditOp,
  PriorDraftAssessment,
  ReviewOutcome,
  ReviewRecord,
  ReviewStatus,
  SkippedOp,
} from "../../../shared/processing_types.ts";

export interface CreateReviewInput {
  id?: string;
  file_name: string;
  kind: "docx" | "pdf";
  playbook_id?: string | null;
  selection_mode?: "manual" | "auto";
  status?: ReviewStatus;
  warnings?: string[];
}

export interface UpdateReviewPatch {
  playbook_id?: string | null;
  status?: ReviewStatus;
  outcome?: ReviewOutcome | null;
  classification?: ClassificationResult | null;
  prior_draft?: PriorDraftAssessment | null;
  general_comment?: string | null;
  warnings?: string[];
  applied_ops?: EditOp[];
  skipped_ops?: SkippedOp[];
  error?: string | null;
}

export interface MarkReviewDoneInput {
  outcome: ReviewOutcome;
  playbook_id?: string | null;
  classification?: ClassificationResult | null;
  prior_draft?: PriorDraftAssessment | null;
  general_comment?: string | null;
  warnings?: string[];
  applied_ops?: EditOp[];
  skipped_ops?: SkippedOp[];
}

export interface ListReviewsOptions {
  limit?: number;
  offset?: number;
  status?: ReviewStatus;
}

interface ReviewDbRow {
  id: string;
  file_name: string;
  kind: "docx" | "pdf";
  playbook_id: string | null;
  selection_mode: "manual" | "auto";
  status: ReviewStatus;
  outcome: ReviewOutcome | null;
  classification_json: string | null;
  prior_draft_json: string | null;
  general_comment: string | null;
  warnings_json: string;
  applied_ops_json: string;
  skipped_ops_json: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToReviewRecord(row: ReviewDbRow): ReviewRecord {
  return {
    id: row.id,
    file_name: row.file_name,
    kind: row.kind,
    playbook_id: row.playbook_id,
    selection_mode: row.selection_mode,
    status: row.status,
    outcome: row.outcome,
    classification: safeParseJson<ClassificationResult | null>(
      row.classification_json,
      null,
    ),
    prior_draft: safeParseJson<PriorDraftAssessment | null>(
      row.prior_draft_json,
      null,
    ),
    general_comment: row.general_comment,
    warnings: safeParseJson<string[]>(row.warnings_json, []),
    applied_ops: safeParseJson<EditOp[]>(row.applied_ops_json, []),
    skipped_ops: safeParseJson<SkippedOp[]>(row.skipped_ops_json, []),
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const SELECT_COLUMNS = `
  id, file_name, kind, playbook_id, selection_mode, status, outcome,
  classification_json, prior_draft_json, general_comment,
  warnings_json, applied_ops_json, skipped_ops_json, error, created_at, updated_at
`;

export class ReviewsRepo {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** Creates a review, defaulting its status to queued. */
  create(input: CreateReviewInput): ReviewRecord {
    const id = input.id ?? crypto.randomUUID();
    const playbookId = input.playbook_id ?? null;
    const selectionMode =
      input.selection_mode ?? (playbookId !== null ? "manual" : "auto");
    const status: ReviewStatus = input.status ?? "queued";
    const warningsJson = JSON.stringify(input.warnings ?? []);

    const row = this.db
      .query<ReviewDbRow, [string, string, string, string | null, string, string, string]>(
        `INSERT INTO reviews (
           id, file_name, kind, playbook_id, selection_mode, status, warnings_json
         )
         VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(
        id,
        input.file_name,
        input.kind,
        playbookId,
        selectionMode,
        status,
        warningsJson,
      );

    if (!row) {
      throw new Error(`Failed to create review ${id}`);
    }
    return rowToReviewRecord(row);
  }

  /** Returns the review, or null if the ID does not exist. */
  getById(id: string): ReviewRecord | null {
    const row = this.db
      .query<ReviewDbRow, [string]>(
        `SELECT ${SELECT_COLUMNS} FROM reviews WHERE id = ? LIMIT 1`,
      )
      .get(id);
    return row ? rowToReviewRecord(row) : null;
  }

  setOwner(id: string, ownerHash: string): void {
    this.db.query(
      `INSERT INTO review_owners (review_id, owner_hash) VALUES (?, ?)
       ON CONFLICT(review_id) DO UPDATE SET owner_hash = excluded.owner_hash`,
    ).run(id, ownerHash);
  }

  getOwner(id: string): string | null {
    const row = this.db.query<{ owner_hash: string }, [string]>(
      "SELECT owner_hash FROM review_owners WHERE review_id = ?",
    ).get(id);
    return row?.owner_hash ?? null;
  }

  /** Lists reviews newest first with optional status filtering and pagination. */
  list(limitOrOpts?: number | ListReviewsOptions): ReviewRecord[] {
    return this.listMatching(limitOrOpts);
  }

  listByOwner(ownerHash: string, limitOrOpts?: number | ListReviewsOptions): ReviewRecord[] {
    return this.listMatching(limitOrOpts, ownerHash);
  }

  private listMatching(limitOrOpts?: number | ListReviewsOptions, ownerHash?: string): ReviewRecord[] {
    const opts: ListReviewsOptions =
      typeof limitOrOpts === "number"
        ? { limit: limitOrOpts }
        : (limitOrOpts ?? {});

    const whereClauses: string[] = [];
    const bindings: SQLQueryBindings[] = [];

    if (ownerHash !== undefined) {
      whereClauses.push("id IN (SELECT review_id FROM review_owners WHERE owner_hash = ?)");
      bindings.push(ownerHash);
    }
    if (opts.status !== undefined) {
      whereClauses.push("status = ?");
      bindings.push(opts.status);
    }

    let sql = `SELECT ${SELECT_COLUMNS} FROM reviews`;
    if (whereClauses.length > 0) {
      sql += ` WHERE ${whereClauses.join(" AND ")}`;
    }
    sql += " ORDER BY created_at DESC, rowid DESC";

    if (opts.limit !== undefined && opts.offset !== undefined) {
      sql += " LIMIT ? OFFSET ?";
      bindings.push(opts.limit, opts.offset);
    } else if (opts.limit !== undefined) {
      sql += " LIMIT ?";
      bindings.push(opts.limit);
    } else if (opts.offset !== undefined) {
      sql += " LIMIT -1 OFFSET ?";
      bindings.push(opts.offset);
    }

    const rows = this.db.query<ReviewDbRow, SQLQueryBindings[]>(sql).all(...bindings);
    return rows.map(rowToReviewRecord);
  }

  /** Preserves omitted fields and clears nullable fields set explicitly to null. */
  updateStatus(id: string, patch: UpdateReviewPatch): ReviewRecord | null {
    const sets: string[] = [];
    const bindings: SQLQueryBindings[] = [];

    if (patch.status !== undefined) {
      sets.push("status = ?");
      bindings.push(patch.status);
    }
    if (patch.outcome !== undefined) {
      sets.push("outcome = ?");
      bindings.push(patch.outcome);
    }
    if (patch.playbook_id !== undefined) {
      sets.push("playbook_id = ?");
      bindings.push(patch.playbook_id);
    }
    if (patch.classification !== undefined) {
      sets.push("classification_json = ?");
      bindings.push(
        patch.classification === null ? null : JSON.stringify(patch.classification),
      );
    }
    if (patch.prior_draft !== undefined) {
      sets.push("prior_draft_json = ?");
      bindings.push(
        patch.prior_draft === null ? null : JSON.stringify(patch.prior_draft),
      );
    }
    if (patch.general_comment !== undefined) {
      sets.push("general_comment = ?");
      bindings.push(patch.general_comment);
    }
    if (patch.warnings !== undefined) {
      sets.push("warnings_json = ?");
      bindings.push(JSON.stringify(patch.warnings));
    }
    if (patch.applied_ops !== undefined) {
      sets.push("applied_ops_json = ?");
      bindings.push(JSON.stringify(patch.applied_ops));
    }
    if (patch.skipped_ops !== undefined) {
      sets.push("skipped_ops_json = ?");
      bindings.push(JSON.stringify(patch.skipped_ops));
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      bindings.push(patch.error);
    }

    sets.push("updated_at = datetime('now')");
    bindings.push(id);

    const row = this.db
      .query<ReviewDbRow, SQLQueryBindings[]>(
        `UPDATE reviews SET ${sets.join(", ")} WHERE id = ? RETURNING ${SELECT_COLUMNS}`,
      )
      .get(...bindings);

    return row ? rowToReviewRecord(row) : null;
  }

  /** Sets the review to running and clears its error. */
  markRunning(id: string): ReviewRecord | null {
    return this.updateStatus(id, { status: "running", error: null });
  }

  /** Saves the outcome and supplied result fields, marks the review done, and clears its error. */
  markDone(id: string, result: MarkReviewDoneInput): ReviewRecord | null {
    const patch: UpdateReviewPatch = {
      status: "done",
      outcome: result.outcome,
      error: null,
    };
    if (result.playbook_id !== undefined) patch.playbook_id = result.playbook_id;
    if (result.classification !== undefined) patch.classification = result.classification;
    if (result.prior_draft !== undefined) patch.prior_draft = result.prior_draft;
    if (result.general_comment !== undefined) patch.general_comment = result.general_comment;
    if (result.warnings !== undefined) patch.warnings = result.warnings;
    if (result.applied_ops !== undefined) patch.applied_ops = result.applied_ops;
    if (result.skipped_ops !== undefined) patch.skipped_ops = result.skipped_ops;
    return this.updateStatus(id, patch);
  }

  /** Sets the review status and outcome to failed and records the error. */
  markFailed(id: string, error: string): ReviewRecord | null {
    return this.updateStatus(id, {
      status: "failed",
      outcome: "failed",
      error,
    });
  }

  /** Deletes the review and its dependent records, returning whether it existed. */
  delete(id: string): boolean {
    const res = this.db.query(`DELETE FROM reviews WHERE id = ?`).run(id);
    return res.changes > 0;
  }
}
