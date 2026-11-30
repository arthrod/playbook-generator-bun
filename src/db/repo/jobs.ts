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

  /** Queues a job for a review with no attempts or lease. */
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
      const expired = this.db
        .query<Pick<JobRecord, "review_id"> & { error: string }, [number, number]>(
          `UPDATE jobs
           SET status = 'failed',
               lease_until = NULL,
               error = COALESCE(error, 'Lease expired after max attempts'),
               updated_at = datetime('now')
           WHERE status = 'running'
             AND lease_until IS NOT NULL
             AND lease_until <= ?
             AND attempts >= ?
           RETURNING review_id, error`,
        )
        .all(now, maxAttempts);

      for (const { review_id, error } of expired) {
        this.db
          .query(
            `UPDATE reviews
             SET status = 'failed', outcome = 'failed', error = ?, updated_at = datetime('now')
             WHERE id = ? AND status IN ('queued', 'running')`,
          )
          .run(error, review_id);
      }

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

  /** Completes the running claim identified by its job ID and attempt. Returns null if lost. */
  markDone(jobId: string, attempt: number): JobRecord | null {
    const row = this.db
      .query<JobRecord, [string, number]>(
        `UPDATE jobs
         SET status = 'done',
             lease_until = NULL,
             error = NULL,
             updated_at = datetime('now')
         WHERE id = ? AND status = 'running' AND attempts = ?
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(jobId, attempt);
    return row ?? null;
  }

  /**
   * Clears the lease of the running claim identified by its job ID and attempt.
   * Fails the job at maxAttempts, requeues it below the limit, or returns null
   * if the caller no longer holds the claim.
   */
  markFailedOrRetry(
    jobId: string,
    attempt: number,
    error: string,
    maxAttempts = 3,
  ): JobRecord | null {
    const row = this.db
      .query<JobRecord, [number, string, string, number]>(
        `UPDATE jobs
         SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END,
             lease_until = NULL,
             error = ?,
             updated_at = datetime('now')
         WHERE id = ? AND status = 'running' AND attempts = ?
         RETURNING ${SELECT_COLUMNS}`,
      )
      .get(maxAttempts, error, jobId, attempt);
    return row ?? null;
  }

  /** Returns the newest job for the review, or null if it has none. */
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

  /** Returns the job, or null if the ID does not exist. */
  getById(id: string): JobRecord | null {
    const row = this.db
      .query<JobRecord, [string]>(
        `SELECT ${SELECT_COLUMNS} FROM jobs WHERE id = ? LIMIT 1`,
      )
      .get(id);
    return row ?? null;
  }

  /** Lists jobs oldest first with an optional status filter and limit. */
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

  /**
   * Pushes a running job's lease forward and reports whether it was updated.
   * When `attempt` is given, only that attempt's claim is renewed, so a worker
   * whose claim was reclaimed cannot extend the newer attempt's lease.
   */
  extendLease(jobId: string, leaseMs: number, now?: number, attempt?: number): boolean {
    const newLeaseUntil = (now ?? Date.now()) + leaseMs;
    const res =
      attempt === undefined
        ? this.db
            .query(
              `UPDATE jobs
               SET lease_until = ?,
                   updated_at = datetime('now')
               WHERE id = ? AND status = 'running'`,
            )
            .run(newLeaseUntil, jobId)
        : this.db
            .query(
              `UPDATE jobs
               SET lease_until = ?,
                   updated_at = datetime('now')
               WHERE id = ? AND status = 'running' AND attempts = ?`,
            )
            .run(newLeaseUntil, jobId, attempt);
    return res.changes > 0;
  }
}
