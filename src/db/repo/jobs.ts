import type { Database, SQLQueryBindings } from "bun:sqlite";

export type JobStatus = "queued" | "running" | "done" | "failed";

export interface JobRecord {
  id: string;
  review_id: string;
  status: JobStatus;
  attempts: number;
  lease_until: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClaimNextOptions {
  now?: number;
  maxAttempts?: number;
}

export interface ListJobsOptions {
  status?: JobStatus;
  limit?: number;
}

const SELECT_COLUMNS = `
  id, review_id, status, attempts, lease_until, error, created_at, updated_at
`;

export class JobsRepo {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  enqueue(reviewId: string, id?: string): JobRecord {
    const jobId = id ?? crypto.randomUUID();
    const row = this.db
      .query<JobRecord, [string, string]>(
        `INSERT INTO jobs (id, review_id, status, attempts, lease_until, error)
         VALUES (?, ?, 'queued', 0, NULL, NULL)
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(jobId, reviewId);
    if (!row) {
      throw new Error(`Failed to enqueue job ${jobId} for review ${reviewId}`);
    }
    return row;
  }

  /**
   * Atomically claims the oldest eligible queued or stale-leased job using a
   * `BEGIN IMMEDIATE` transaction so concurrent workers on separate connections
   * never double-claim the same job.
   */
  claimNext(leaseMs: number, opts?: ClaimNextOptions): JobRecord | null {
    const now = opts?.now ?? Date.now();
    const maxAttempts = opts?.maxAttempts ?? 3;
    const leaseUntil = now + leaseMs;

    const claimTx = this.db.transaction((): JobRecord | null => {
      // First expire any stale running jobs that have already exhausted maxAttempts.
      this.db
        .query(
          `UPDATE jobs
           SET status = 'failed',
               lease_until = NULL,
               error = COALESCE(error, 'Lease expired after max attempts'),
               updated_at = datetime('now')
           WHERE status = 'running'
             AND lease_until IS NOT NULL
             AND lease_until <= ?
             AND attempts >= ?`,
        )
        .run(now, maxAttempts);

      // Atomically claim the oldest eligible queued or stale-leased job.
      const claimed = this.db
        .query<JobRecord, [number, number, number]>(
          `UPDATE jobs
           SET status = 'running',
               attempts = attempts + 1,
               lease_until = ?,
               updated_at = datetime('now')
           WHERE id = (
             SELECT id FROM jobs
             WHERE (
               status = 'queued'
               OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)
             )
             AND attempts < ?
             ORDER BY created_at ASC, rowid ASC
             LIMIT 1
           )
           RETURNING ${SELECT_COLUMNS}`,
        )
        .get(leaseUntil, now, maxAttempts);

      return claimed ?? null;
    });

    return claimTx.immediate();
  }

  markDone(jobId: string): JobRecord | null {
    const row = this.db
      .query<JobRecord, [string]>(
        `UPDATE jobs
         SET status = 'done',
             lease_until = NULL,
             error = NULL,
             updated_at = datetime('now')
         WHERE id = ?
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(jobId);
    return row ?? null;
  }

  /**
   * Atomically marks a failed attempt: transitions to `failed` when
   * `attempts >= maxAttempts`, otherwise re-queues (`queued`) with lease cleared.
   */
  markFailedOrRetry(
    jobId: string,
    error: string,
    maxAttempts = 3,
  ): JobRecord | null {
    const row = this.db
      .query<JobRecord, [number, string, string]>(
        `UPDATE jobs
         SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END,
             lease_until = NULL,
             error = ?,
             updated_at = datetime('now')
         WHERE id = ?
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(maxAttempts, error, jobId);
    return row ?? null;
  }

  getByReviewId(reviewId: string): JobRecord | null {
    const row = this.db
      .query<JobRecord, [string]>(
        `SELECT ${SELECT_COLUMNS}
         FROM jobs
         WHERE review_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(reviewId);
    return row ?? null;
  }

  getById(id: string): JobRecord | null {
    const row = this.db
      .query<JobRecord, [string]>(
        `SELECT ${SELECT_COLUMNS} FROM jobs WHERE id = ? LIMIT 1`,
      )
      .get(id);
    return row ?? null;
  }

  list(opts?: ListJobsOptions): JobRecord[] {
    const bindings: SQLQueryBindings[] = [];
    let sql = `SELECT ${SELECT_COLUMNS} FROM jobs`;

    if (opts?.status !== undefined) {
      sql += " WHERE status = ?";
      bindings.push(opts.status);
    }
    sql += " ORDER BY created_at ASC, rowid ASC";

    if (opts?.limit !== undefined) {
      sql += " LIMIT ?";
      bindings.push(opts.limit);
    }

    return this.db.query<JobRecord, SQLQueryBindings[]>(sql).all(...bindings);
  }

  extendLease(jobId: string, leaseMs: number, now?: number): boolean {
    const newLeaseUntil = (now ?? Date.now()) + leaseMs;
    const res = this.db
      .query(
        `UPDATE jobs
         SET lease_until = ?,
             updated_at = datetime('now')
         WHERE id = ? AND status = 'running'`,
      )
      .run(newLeaseUntil, jobId);
    return res.changes > 0;
  }
}
