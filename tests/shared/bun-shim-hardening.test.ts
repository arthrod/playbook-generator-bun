import "../../backend/bun_shim.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("backend/bun_shim.ts hardening", () => {
  let tmpDir: string;
  let previousDbPath: string | undefined;
  let sqlite: typeof import("https://esm.town/v/std/sqlite/main.ts").sqlite;
  let utils: typeof import("https://esm.town/v/std/utils/index.ts");

  beforeAll(async () => {
    previousDbPath = process.env.PLAYBOOK_DB_PATH;
    tmpDir = mkdtempSync(join(tmpdir(), "playbook-shim-hardening-"));
    process.env.PLAYBOOK_DB_PATH = join(tmpDir, "a.sqlite");
    sqlite = (await import("https://esm.town/v/std/sqlite/main.ts")).sqlite;
    utils = await import("https://esm.town/v/std/utils/index.ts");
  });

  afterAll(() => {
    if (previousDbPath === undefined) delete process.env.PLAYBOOK_DB_PATH;
    else process.env.PLAYBOOK_DB_PATH = previousDbPath;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("refuses to serve or read files outside the repository root", async () => {
    const escaped = await utils.serveFile("/frontend/../../../../etc/hosts", import.meta.url);
    expect(escaped.status).toBe(404);
    await expect(utils.readFile("/../../../../etc/hosts", import.meta.url)).rejects.toThrow(
      /outside the project root/,
    );
    const inside = await utils.serveFile("/package.json", import.meta.url);
    expect(inside.status).toBe(200);
  });

  it("routes statements by whether they return columns, not by keyword sniffing", async () => {
    await sqlite.execute("CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, note TEXT)");

    const commented = await sqlite.execute("-- leading comment\nSELECT 7 AS n");
    expect(commented.rows).toEqual([[7]]);

    const inserted = await sqlite.execute("INSERT INTO t (note) VALUES (?) RETURNING id", ["a"]);
    expect(inserted.columns).toEqual(["id"]);
    expect(inserted.rows.length).toBe(1);
    expect(inserted.rowsAffected).toBe(1);

    const literal = await sqlite.execute("INSERT INTO t (note) VALUES ('RETURNING is just text')");
    expect(literal.rowsAffected).toBe(1);
    expect(Number(literal.lastInsertRowid)).toBeGreaterThan(0);

    const updated = await sqlite.execute("UPDATE t SET note = 'x' RETURNING id");
    expect(updated.rows.length).toBe(2);
    expect(updated.rowsAffected).toBe(2);
  });

  it("leaves the connection cache retryable when opening a new path fails", async () => {
    const good = process.env.PLAYBOOK_DB_PATH;
    await sqlite.execute("SELECT 1");
    process.env.PLAYBOOK_DB_PATH = join(tmpDir, "missing-dir", "nested", "b.sqlite");
    await expect(sqlite.execute("SELECT 1")).rejects.toThrow();
    process.env.PLAYBOOK_DB_PATH = good;
    const again = await sqlite.execute("SELECT 2 AS n");
    expect(again.rows).toEqual([[2]]);
  });

  it("implements Deno.env.delete and Deno.env.toObject", () => {
    const env = (globalThis as unknown as {
      Deno: { env: { set(k: string, v: string): void; delete(k: string): void; toObject(): Record<string, string>; get(k: string): string | undefined } };
    }).Deno.env;
    env.set("PB_SHIM_TEST", "1");
    expect(env.toObject().PB_SHIM_TEST).toBe("1");
    env.delete("PB_SHIM_TEST");
    expect(env.get("PB_SHIM_TEST")).toBeUndefined();
  });
});
