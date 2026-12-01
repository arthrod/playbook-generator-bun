import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SCHEMA_PATH = join(
  import.meta.dir,
  "..",
  "..",
  "src",
  "db",
  "processing_schema.sql",
);

function openFreshDb(): Database {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  const sql = readFileSync(SCHEMA_PATH, "utf8");
  db.exec(sql);
  return db;
}

describe("src/db/processing_schema.sql", () => {
  it("creates exact expected tables and indexes", () => {
    const db = openFreshDb();
    try {
      const tables = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      expect(tables.map((t) => t.name)).toEqual([
        "blobs",
        "jobs",
        "processing_playbooks",
        "review_owners",
        "reviews",
      ]);
      expect(db.query("PRAGMA index_info(idx_review_owners_hash)").all()).toEqual([
        { seqno: 0, cid: 1, name: "owner_hash" },
      ]);

      const jobCols = db.query("PRAGMA table_info(jobs)").all() as Array<{
        name: string;
      }>;
      const colNames = jobCols.map((c) => c.name);
      expect(colNames).toContain("status");
      expect(colNames).toContain("attempts");
      expect(colNames).toContain("lease_until");
      expect(colNames).toContain("error");
    } finally {
      db.close();
    }
  });

  it("supports valid inserts and cascades delete from reviews to jobs and blobs", () => {
    const db = openFreshDb();
    try {
      db.query(
        `INSERT INTO processing_playbooks (id, title, description, is_universal, version, json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run("pb-mutual-nda", "Mutual NDA", "Bilateral NDA", 0, 1, "{}");

      db.query(
        `INSERT INTO reviews (id, file_name, kind, playbook_id, selection_mode, status, outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "rev-1",
        "small.docx",
        "docx",
        "pb-mutual-nda",
        "auto",
        "queued",
        null,
      );

      db.query(
        `INSERT INTO jobs (id, review_id, status, attempts) VALUES (?, ?, ?, ?)`,
      ).run("job-1", "rev-1", "queued", 0);

      db.query(
        `INSERT INTO blobs (review_id, role, bytes) VALUES (?, ?, ?)`,
      ).run("rev-1", "input", new Uint8Array([1, 2, 3, 4]));

      db.query("DELETE FROM reviews WHERE id = ?").run("rev-1");

      const remainingJobs = db
        .query("SELECT COUNT(*) AS c FROM jobs WHERE review_id = ?")
        .get("rev-1") as { c: number };
      const remainingBlobs = db
        .query("SELECT COUNT(*) AS c FROM blobs WHERE review_id = ?")
        .get("rev-1") as { c: number };
      expect(remainingJobs.c).toBe(0);
      expect(remainingBlobs.c).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces CHECK and FOREIGN KEY constraints", () => {
    const db = openFreshDb();
    try {
      // Invalid is_universal
      expect(() =>
        db
          .query(
            `INSERT INTO processing_playbooks (id, title, description, is_universal, version, json)
             VALUES ('pb-bad', 'Bad', 'Bad', 2, 1, '{}')`,
          )
          .run(),
      ).toThrow();

      // Invalid reviews.kind
      expect(() =>
        db
          .query(
            `INSERT INTO reviews (id, file_name, kind, selection_mode, status)
             VALUES ('r1', 'a.txt', 'txt', 'auto', 'queued')`,
          )
          .run(),
      ).toThrow();

      // Invalid reviews.selection_mode
      expect(() =>
        db
          .query(
            `INSERT INTO reviews (id, file_name, kind, selection_mode, status)
             VALUES ('r2', 'a.docx', 'docx', 'hybrid', 'queued')`,
          )
          .run(),
      ).toThrow();

      // Invalid reviews.status
      expect(() =>
        db
          .query(
            `INSERT INTO reviews (id, file_name, kind, selection_mode, status)
             VALUES ('r3', 'a.docx', 'docx', 'auto', 'pending')`,
          )
          .run(),
      ).toThrow();

      // Invalid reviews.outcome
      expect(() =>
        db
          .query(
            `INSERT INTO reviews (id, file_name, kind, selection_mode, status, outcome)
             VALUES ('r4', 'a.docx', 'docx', 'auto', 'done', 'unknown_outcome')`,
          )
          .run(),
      ).toThrow();

      // Valid review for testing jobs & blobs constraints
      db.query(
        `INSERT INTO reviews (id, file_name, kind, selection_mode, status)
         VALUES ('r-ok', 'a.docx', 'docx', 'auto', 'queued')`,
      ).run();

      // Invalid jobs.status
      expect(() =>
        db
          .query(
            `INSERT INTO jobs (id, review_id, status) VALUES ('j-bad', 'r-ok', 'paused')`,
          )
          .run(),
      ).toThrow();

      // Invalid blobs.role
      expect(() =>
        db
          .query(
            `INSERT INTO blobs (review_id, role, bytes) VALUES ('r-ok', 'preview', X'01')`,
          )
          .run(),
      ).toThrow();

      // FK violation on jobs.review_id
      expect(() =>
        db
          .query(
            `INSERT INTO jobs (id, review_id, status) VALUES ('j-fk', 'missing-review', 'queued')`,
          )
          .run(),
      ).toThrow();

      // FK violation on blobs.review_id
      expect(() =>
        db
          .query(
            `INSERT INTO blobs (review_id, role, bytes) VALUES ('missing-review', 'input', X'01')`,
          )
          .run(),
      ).toThrow();
    } finally {
      db.close();
    }
  });
});
