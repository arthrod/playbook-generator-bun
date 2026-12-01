import "../../backend/bun_shim.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoPlaybook } from "../../shared/demo_playbook.ts";

describe("backend/bun_shim.ts SQLite overloads & backend/db.ts round-trip", () => {
  let tmpDir: string;
  let previousDbPath: string | undefined;
  let sqlite: typeof import("https://esm.town/v/std/sqlite/main.ts").sqlite;
  let dbMod: typeof import("../../backend/db.ts");
  let seedMod: typeof import("../../backend/seed.ts");

  beforeAll(async () => {
    previousDbPath = process.env.PLAYBOOK_DB_PATH;
    tmpDir = mkdtempSync(join(tmpdir(), "playbook-shim-test-"));
    process.env.PLAYBOOK_DB_PATH = join(tmpDir, "isolated.sqlite");

    const sqliteMod = await import("https://esm.town/v/std/sqlite/main.ts");
    sqlite = sqliteMod.sqlite;
    dbMod = await import("../../backend/db.ts");
    seedMod = await import("../../backend/seed.ts");
  });

  afterAll(() => {
    if (previousDbPath === undefined) {
      delete process.env.PLAYBOOK_DB_PATH;
    } else {
      process.env.PLAYBOOK_DB_PATH = previousDbPath;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports string, string+args, and { sql, args } object overloads", async () => {
    const r1 = await sqlite.execute("SELECT 1 AS num");
    expect(r1.columns).toEqual(["num"]);
    expect(r1.rows).toEqual([[1]]);
    expect(r1.rowsAffected).toBe(0);

    const r2 = await sqlite.execute("SELECT ? AS val, ? AS label", [42, "ok"]);
    expect(r2.columns).toEqual(["val", "label"]);
    expect(r2.rows).toEqual([[42, "ok"]]);

    const r3 = await sqlite.execute({
      sql: "SELECT ? AS answer",
      args: ["object-overload"],
    });
    expect(r3.columns).toEqual(["answer"]);
    expect(r3.rows).toEqual([["object-overload"]]);
  });

  it("runs migrate, ensureDemoPlaybook (idempotent), savePlaybook, listPlaybooks, getPlaybook, and listFamilyVersions", async () => {
    await dbMod.migrate();

    const demo1 = await seedMod.ensureDemoPlaybook();
    expect(demo1.id).toBeGreaterThan(0);
    expect(demo1.version).toBe(1);

    const demo2 = await seedMod.ensureDemoPlaybook();
    expect(demo2.id).toBe(demo1.id);
    expect(demo2.version).toBe(1);

    const sample = demoPlaybook();
    const savedV1 = await dbMod.savePlaybook({
      ...sample,
      name: "Custom Test NDA Playbook",
    });
    expect(savedV1.version).toBe(1);

    const savedV2 = await dbMod.savePlaybook(
      {
        ...sample,
        name: "Custom Test NDA Playbook",
        summary: "Updated v2 summary",
      },
      savedV1.family_id,
    );
    expect(savedV2.version).toBe(2);
    expect(savedV2.family_id).toBe(savedV1.family_id);

    const fetched = await dbMod.getPlaybook(savedV2.id);
    expect(fetched).not.toBeNull();
    expect(fetched?.name).toBe("Custom Test NDA Playbook");
    expect(fetched?.version).toBe(2);

    const versions = await dbMod.listFamilyVersions(savedV1.family_id);
    expect(versions.length).toBe(2);
    expect(versions[0].version).toBe(2);
    expect(versions[1].version).toBe(1);

    const all = await dbMod.listPlaybooks();
    expect(all.length).toBeGreaterThanOrEqual(2);
  });
  it("migrates each database when PLAYBOOK_DB_PATH changes", async () => {
    const originalPath = process.env.PLAYBOOK_DB_PATH;
    try {
      for (const filename of ["migration-a.sqlite", "migration-b.sqlite"]) {
        process.env.PLAYBOOK_DB_PATH = join(tmpDir, filename);
        await dbMod.migrate();
        expect(await dbMod.listPlaybooks()).toEqual([]);
      }
    } finally {
      if (originalPath === undefined) {
        delete process.env.PLAYBOOK_DB_PATH;
      } else {
        process.env.PLAYBOOK_DB_PATH = originalPath;
      }
    }
  });
});
