import type { Database } from "bun:sqlite";
import type { PlaybookRecord } from "../../../shared/types.ts";
import type {
  CatalogPlaybook,
  DecisionCatalogSummary,
} from "../../../shared/processing_types.ts";
import {
  getCatalogPlaybooks,
  UNIVERSAL_PLAYBOOK_ALIAS,
  UNIVERSAL_PLAYBOOK_ID,
} from "../../../playbooks/catalog.ts";

interface PlaybookDbRow {
  id: string;
  title: string;
  description: string;
  is_universal: number;
  version: number;
  json: string;
  created_at: string;
}

interface CountRow {
  count: number;
}

interface ExistsRow {
  found: number;
}

interface SummaryDbRow {
  id: string;
  title: string;
  description: string;
}

function rowToCatalogPlaybook(row: PlaybookDbRow): CatalogPlaybook {
  const parsed = JSON.parse(row.json) as CatalogPlaybook | PlaybookRecord;
  const record: PlaybookRecord =
    parsed && typeof parsed === "object" && "record" in parsed
      ? parsed.record
      : (parsed as PlaybookRecord);

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    isUniversal: row.is_universal === 1,
    version: row.version,
    record,
  };
}

export class PlaybooksRepo {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** Stores or replaces a playbook by ID and returns the saved playbook. */
  upsert(pb: CatalogPlaybook): CatalogPlaybook {
    const serialized = JSON.stringify(pb);
    this.db
      .query(
        `INSERT INTO processing_playbooks (id, title, description, is_universal, version, json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           description = excluded.description,
           is_universal = excluded.is_universal,
           version = excluded.version,
           json = excluded.json`,
      )
      .run(
        pb.id,
        pb.title,
        pb.description,
        pb.isUniversal ? 1 : 0,
        pb.version,
        serialized,
      );
    return this.getById(pb.id) ?? pb;
  }

  /** Upserts a batch in one transaction and returns the number of inputs processed. */
  upsertMany(playbooks: readonly CatalogPlaybook[]): number {
    const stmt = this.db.query(
      `INSERT INTO processing_playbooks (id, title, description, is_universal, version, json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         description = excluded.description,
         is_universal = excluded.is_universal,
         version = excluded.version,
         json = excluded.json`,
    );

    const tx = this.db.transaction((items: readonly CatalogPlaybook[]): number => {
      let count = 0;
      for (const pb of items) {
        stmt.run(
          pb.id,
          pb.title,
          pb.description,
          pb.isUniversal ? 1 : 0,
          pb.version,
          JSON.stringify(pb),
        );
        count++;
      }
      return count;
    });

    return tx(playbooks);
  }

  /** Looks up an ID, falling back to the universal playbook for the universal alias. */
  getById(id: string): CatalogPlaybook | null {
    const stmt = this.db.query<PlaybookDbRow, [string]>(
      `SELECT id, title, description, is_universal, version, json, created_at
       FROM processing_playbooks
       WHERE id = ?
       LIMIT 1`,
    );
    const direct = stmt.get(id);
    if (direct) {
      return rowToCatalogPlaybook(direct);
    }
    if (id === UNIVERSAL_PLAYBOOK_ALIAS) {
      const aliased = stmt.get(UNIVERSAL_PLAYBOOK_ID);
      return aliased ? rowToCatalogPlaybook(aliased) : null;
    }
    return null;
  }

  /** Checks for an ID or its universal alias without loading the playbook. */
  exists(id: string): boolean {
    const stmt = this.db.query<ExistsRow, [string]>(
      `SELECT 1 AS found FROM processing_playbooks WHERE id = ? LIMIT 1`,
    );
    if (stmt.get(id) !== null) {
      return true;
    }
    if (id === UNIVERSAL_PLAYBOOK_ALIAS) {
      return stmt.get(UNIVERSAL_PLAYBOOK_ID) !== null;
    }
    return false;
  }

  /** Returns the oldest universal playbook, or null if none exists. */
  getUniversal(): CatalogPlaybook | null {
    const row = this.db
      .query<PlaybookDbRow, []>(
        `SELECT id, title, description, is_universal, version, json, created_at
         FROM processing_playbooks
         WHERE is_universal = 1
         ORDER BY created_at ASC, rowid ASC
         LIMIT 1`,
      )
      .get();
    return row ? rowToCatalogPlaybook(row) : null;
  }

  /** Lists playbooks by ID within each group, with specific playbooks first. */
  list(opts?: { limit?: number; offset?: number }): CatalogPlaybook[] {
    let rows: PlaybookDbRow[];
    if (opts?.limit !== undefined && opts?.offset !== undefined) {
      rows = this.db
        .query<PlaybookDbRow, [number, number]>(
          `SELECT id, title, description, is_universal, version, json, created_at
           FROM processing_playbooks
           ORDER BY is_universal ASC, id ASC
           LIMIT ? OFFSET ?`,
        )
        .all(opts.limit, opts.offset);
    } else if (opts?.limit !== undefined) {
      rows = this.db
        .query<PlaybookDbRow, [number]>(
          `SELECT id, title, description, is_universal, version, json, created_at
           FROM processing_playbooks
           ORDER BY is_universal ASC, id ASC
           LIMIT ?`,
        )
        .all(opts.limit);
    } else if (opts?.offset !== undefined) {
      rows = this.db
        .query<PlaybookDbRow, [number]>(
          `SELECT id, title, description, is_universal, version, json, created_at
           FROM processing_playbooks
           ORDER BY is_universal ASC, id ASC
           LIMIT -1 OFFSET ?`,
        )
        .all(opts.offset);
    } else {
      rows = this.db
        .query<PlaybookDbRow, []>(
          `SELECT id, title, description, is_universal, version, json, created_at
           FROM processing_playbooks
           ORDER BY is_universal ASC, id ASC`,
        )
        .all();
    }
    return rows.map(rowToCatalogPlaybook);
  }

  /** Lists only the specific playbook summaries used by the decision model. */
  listDecisionSummaries(): DecisionCatalogSummary[] {
    const rows = this.db
      .query<SummaryDbRow, []>(
        `SELECT id, title, description
         FROM processing_playbooks
         WHERE is_universal = 0
         ORDER BY id ASC`,
      )
      .all();
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
    }));
  }

  /** Counts all persisted playbooks. */
  count(): number {
    const row = this.db
      .query<CountRow, []>(`SELECT COUNT(*) AS count FROM processing_playbooks`)
      .get();
    return row?.count ?? 0;
  }

  /** Deletes an exact ID and reports whether a row was removed. */
  delete(id: string): boolean {
    const res = this.db
      .query(`DELETE FROM processing_playbooks WHERE id = ?`)
      .run(id);
    return res.changes > 0;
  }

  /**
   * Idempotent upsert of the catalog playbooks (defaults to the 10+1 ACC catalog).
   */
  seedCatalog(playbooks?: readonly CatalogPlaybook[]): number {
    const list = playbooks ?? getCatalogPlaybooks();
    return this.upsertMany(list);
  }

  /**
   * Idempotent `INSERT OR IGNORE` of catalog playbooks so startup auto-seeding
   * never overwrites user edits. Returns the number of newly inserted rows.
   */
  seedCatalogIfMissing(playbooks?: readonly CatalogPlaybook[]): number {
    const list = playbooks ?? getCatalogPlaybooks();
    const stmt = this.db.query(
      `INSERT OR IGNORE INTO processing_playbooks (id, title, description, is_universal, version, json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    const tx = this.db.transaction((items: readonly CatalogPlaybook[]): number => {
      let inserted = 0;
      for (const pb of items) {
        const res = stmt.run(
          pb.id,
          pb.title,
          pb.description,
          pb.isUniversal ? 1 : 0,
          pb.version,
          JSON.stringify(pb),
        );
        inserted += res.changes;
      }
      return inserted;
    });

    return tx(list);
  }
}
