import "../../backend/bun_shim.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import type { CatalogPlaybook } from "../../shared/processing_types.ts";
import { getCatalogPlaybooks } from "../../playbooks/catalog.ts";
import { createRepos } from "../../src/db/repo/index.ts";
import { createProcessingRoutes } from "../../src/server/processing-routes.ts";
import { seedPlaybooks } from "../../scripts/seed-playbooks.ts";

it("rejects the reserved catalog alias as a write ID", async () => {
  const repos = createRepos(":memory:");
  const api = createProcessingRoutes({ repos });
  try {
    repos.playbooks.seedCatalog();
    const original = repos.playbooks.getById("pb-universal-other");
    const response = await api.request("/api/processing/playbooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...getCatalogPlaybooks()[0],
        id: " default-best-practices ",
      }),
    });

    expect(response.status).toBe(400);
    expect(repos.playbooks.list().map((playbook) => playbook.id)).not.toContain(
      "default-best-practices",
    );
    expect(repos.playbooks.getById("pb-universal-other")).toEqual(original);
  } finally {
    repos.close();
  }
});

describe("Processing HTTP API — /api/processing/playbooks & ADMIN_TOKEN guard", () => {
  const token = "test-secret-token";
  const writeHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  let dir: string;
  let prevDbPath: string | undefined;
  let prevAdminToken: string | undefined;
  let fullApp: Hono;

  beforeAll(async () => {
    prevDbPath = process.env.PLAYBOOK_DB_PATH;
    prevAdminToken = process.env.ADMIN_TOKEN;
    dir = mkdtempSync(join(tmpdir(), "playbook-api-playbooks-"));
    process.env.PLAYBOOK_DB_PATH = join(dir, "playbooks.sqlite");
    process.env.ADMIN_TOKEN = token;
    const mod = await import("../../backend/index.http.tsx");
    fullApp = mod.app;
  });

  afterAll(() => {
    if (prevDbPath === undefined) {
      delete process.env.PLAYBOOK_DB_PATH;
    } else {
      process.env.PLAYBOOK_DB_PATH = prevDbPath;
    }
    if (prevAdminToken === undefined) {
      delete process.env.ADMIN_TOKEN;
    } else {
      process.env.ADMIN_TOKEN = prevAdminToken;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("auto-seeds all 11 catalog playbooks idempotently on first access", async () => {
    const res1 = await fullApp.request("/api/processing/playbooks");
    expect(res1.status).toBe(200);
    const list1 = (await res1.json()) as CatalogPlaybook[];
    expect(list1.length).toBe(11);
    expect(list1.some((p) => p.id === "pb-mutual-nda")).toBe(true);
    expect(
      list1.some((p) => p.id === "pb-universal-other" && p.isUniversal),
    ).toBe(true);

    const res2 = await fullApp.request("/api/processing/playbooks");
    expect(res2.status).toBe(200);
    const list2 = (await res2.json()) as CatalogPlaybook[];
    expect(list2.length).toBe(11);
  });

  it("retrieves playbooks by ID, resolves default-best-practices alias, and returns 404 for unknown", async () => {
    const resNda = await fullApp.request(
      "/api/processing/playbooks/pb-mutual-nda",
    );
    expect(resNda.status).toBe(200);
    const nda = (await resNda.json()) as CatalogPlaybook;
    expect(nda.id).toBe("pb-mutual-nda");
    expect(nda.record.rules.length).toBeGreaterThan(0);

    const resAlias = await fullApp.request(
      "/api/processing/playbooks/default-best-practices",
    );
    expect(resAlias.status).toBe(200);
    const universal = (await resAlias.json()) as CatalogPlaybook;
    expect(universal.id).toBe("pb-universal-other");
    expect(universal.isUniversal).toBe(true);

    const res404 = await fullApp.request(
      "/api/processing/playbooks/does-not-exist",
    );
    expect(res404.status).toBe(404);
  });

  it("creates, upserts, and validates playbooks via POST /api/processing/playbooks", async () => {
    const sample = getCatalogPlaybooks()[0];
    const custom: CatalogPlaybook = {
      id: "pb-custom-test",
      title: "Custom Supply Playbook",
      description: "Custom playbook for test verification.",
      isUniversal: false,
      version: 1,
      record: {
        ...sample.record,
        name: "Custom Supply Playbook",
      },
    };

    const createRes = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: JSON.stringify(custom),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as CatalogPlaybook;
    expect(created.id).toBe("pb-custom-test");
    expect(created.version).toBe(1);

    // Upsert bumped version
    const updatedRes = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: JSON.stringify({ ...custom, version: 2, title: "Updated Title" }),
    });
    expect(updatedRes.status).toBe(201);
    const updated = (await updatedRes.json()) as CatalogPlaybook;
    expect(updated.version).toBe(2);
    expect(updated.title).toBe("Updated Title");

    // Invalid bodies -> 400
    const badJson = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: "{not valid json",
    });
    expect(badJson.status).toBe(400);

    const missingTitle = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: JSON.stringify({ ...custom, title: "" }),
    });
    expect(missingTitle.status).toBe(400);

    const badVersion = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: JSON.stringify({ ...custom, version: 0 }),
    });
    expect(badVersion.status).toBe(400);

    const badRecord = await fullApp.request("/api/processing/playbooks", {
      method: "POST",
      headers: writeHeaders,
      body: JSON.stringify({
        ...custom,
        record: { ...custom.record, rules: [] },
      }),
    });
    expect(badRecord.status).toBe(400);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("gates processing catalog %s requests", async (method) => {
    for (const path of ["/api/processing/playbooks", "/api/processing/playbooks/pb-mutual-nda"]) {
      delete process.env.ADMIN_TOKEN;
      try {
        expect((await fullApp.request(path, { method, headers: writeHeaders })).status).toBe(503);
      } finally {
        process.env.ADMIN_TOKEN = token;
      }
      expect((await fullApp.request(path, { method })).status).toBe(401);
      expect((await fullApp.request(path + `?token=${token}`, { method })).status).toBe(401);
      expect((await fullApp.request(path, {
        method,
        headers: { Authorization: "Bearer wrong-token" },
      })).status).toBe(401);
      const handlerStatus = method === "POST" && path.endsWith("/playbooks") ? 400 : 404;
      expect((await fullApp.request(path, { method, headers: writeHeaders })).status).toBe(handlerStatus);
    }
  });

  it("preserves ADMIN_TOKEN guard on /api/playbooks while keeping /api/processing/playbooks public", async () => {
    // ADMIN_TOKEN unset -> /api/playbooks fails closed with 503
    delete process.env.ADMIN_TOKEN;
    expect((await fullApp.request("/api/playbooks")).status).toBe(503);
    expect((await fullApp.request("/api/processing/playbooks")).status).toBe(
      200,
    );

    // ADMIN_TOKEN set -> /api/playbooks requires matching Bearer token
    process.env.ADMIN_TOKEN = token;
    expect((await fullApp.request("/api/playbooks")).status).toBe(401);
    expect(
      (
        await fullApp.request("/api/playbooks", {
          headers: { Authorization: "Bearer wrong-token" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fullApp.request("/api/playbooks", {
          headers: { Authorization: "Bearer test-secret-token" },
        })
      ).status,
    ).toBe(200);

    // /api/processing/playbooks remains readable without token
    expect((await fullApp.request("/api/processing/playbooks")).status).toBe(
      200,
    );
  });

  it("uses PK index (no table scan) and achieves p95 < 50ms on 5,000 playbooks", async () => {
    const scaleDir = mkdtempSync(join(tmpdir(), "playbook-scale-5000-"));
    const scaleDbPath = join(scaleDir, "scale5000.sqlite");

    try {
      const seed1 = seedPlaybooks(scaleDbPath, 5000);
      expect(seed1.total).toBe(5000);

      // Idempotent second run
      const seed2 = seedPlaybooks(scaleDbPath, 5000);
      expect(seed2.total).toBe(5000);

      const repos = createRepos(scaleDbPath);
      try {
        // Verify EXPLAIN QUERY PLAN uses primary key index (SEARCH, not SCAN)
        const planRows = repos.db
          .query<{ detail: string }, [string]>(
            `EXPLAIN QUERY PLAN
             SELECT id, title, description, is_universal, version, json
             FROM processing_playbooks
             WHERE id = ?
             LIMIT 1`,
          )
          .all("pb-synthetic-2500");

        const planText = planRows.map((r) => r.detail).join("\n");
        expect(planText.toUpperCase()).toContain("SEARCH");
        expect(planText.toUpperCase()).not.toContain("SCAN");

        const api = createProcessingRoutes({ repos });
        const sampleIds: string[] = [];
        for (let i = 1; i <= 4989; i++) {
          sampleIds.push(`pb-synthetic-${String(i).padStart(4, "0")}`);
        }

        // 200 warm-up calls
        for (let i = 0; i < 200; i++) {
          const id = sampleIds[(i * 17) % sampleIds.length];
          const res = await api.request(`/api/processing/playbooks/${id}`);
          expect(res.status).toBe(200);
        }

        // 1,000 measured calls
        const latenciesMs: number[] = new Array(1000);
        for (let i = 0; i < 1000; i++) {
          const id = sampleIds[(i * 31 + 7) % sampleIds.length];
          const t0 = performance.now();
          const res = await api.request(`/api/processing/playbooks/${id}`);
          expect(res.status).toBe(200);
          await res.json();
          latenciesMs[i] = performance.now() - t0;
        }

        latenciesMs.sort((a, b) => a - b);
        const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
        expect(p95).toBeLessThan(50);
      } finally {
        repos.close();
      }
    } finally {
      rmSync(scaleDir, { recursive: true, force: true });
    }
  });
});
