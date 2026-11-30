import type { Database } from "bun:sqlite";

export type BlobRole = "input" | "output";

interface BlobRow {
  bytes: Uint8Array;
}

interface ExistsRow {
  found: number;
}

export class BlobsRepo {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** Stores or replaces the bytes for a review and role. */
  put(reviewId: string, role: BlobRole, bytes: Uint8Array): void {
    this.db
      .query(
        `INSERT INTO blobs (review_id, role, bytes)
         VALUES (?, ?, ?)
         ON CONFLICT(review_id, role) DO UPDATE SET bytes = excluded.bytes`,
      )
      .run(reviewId, role, bytes);
  }

  /** Returns a copy of the bytes, or null if the blob is missing. */
  get(reviewId: string, role: BlobRole): Uint8Array | null {
    const row = this.db
      .query<BlobRow, [string, string]>(
        `SELECT bytes FROM blobs WHERE review_id = ? AND role = ? LIMIT 1`,
      )
      .get(reviewId, role);
    if (!row) return null;
    // Normalize Buffer/Uint8Array view to a standalone Uint8Array copy.
    return new Uint8Array(row.bytes);
  }

  /** Checks for a blob without loading its bytes. */
  has(reviewId: string, role: BlobRole): boolean {
    const row = this.db
      .query<ExistsRow, [string, string]>(
        `SELECT 1 AS found FROM blobs WHERE review_id = ? AND role = ? LIMIT 1`,
      )
      .get(reviewId, role);
    return row !== null;
  }

  /** Deletes blobs for the specified role, or all roles if omitted, and returns the count. */
  delete(reviewId: string, role?: BlobRole): number {
    if (role !== undefined) {
      const res = this.db
        .query(`DELETE FROM blobs WHERE review_id = ? AND role = ?`)
        .run(reviewId, role);
      return res.changes;
    }
    const res = this.db
      .query(`DELETE FROM blobs WHERE review_id = ?`)
      .run(reviewId);
    return res.changes;
  }
}
