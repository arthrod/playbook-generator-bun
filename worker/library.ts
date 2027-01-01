import type { D1Database } from "@cloudflare/workers-types";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { adminOnly } from "../backend/auth";
import { readJsonBody } from "../backend/http_util";
import { assertPlaybookRecord } from "../shared/catalog";
import { DEMO_FAMILY_ID, lineageForSubmit } from "../shared/demo_playbook";
import type { SubmitRequest } from "../shared/types";
import { diffRules, latestPerFamily } from "../shared/versioning";
import { playbooks } from "../src/db/playbook-schema";

export const library = new Hono<{ Bindings: { DB: D1Database; ADMIN_TOKEN?: string } }>();
const { links, payload, ...summary } = getTableColumns(playbooks);

library.use("/playbooks", (c, next) => adminOnly(() => c.env.ADMIN_TOKEN)(c, next));
library.use("/playbooks/*", (c, next) => adminOnly(() => c.env.ADMIN_TOKEN)(c, next));
library.get("/mode", c => c.json({ demo: !c.env.ADMIN_TOKEN?.trim() }));

library.get("/playbooks", async c => {
  const rows = await drizzle(c.env.DB).select(summary).from(playbooks)
    .where(c.req.query("vault") === "exclude" ? eq(playbooks.vault_only, 0) : undefined)
    .orderBy(desc(playbooks.id)).limit(500);
  return c.json({ playbooks: latestPerFamily(rows).map(r => ({ ...r, vault_only: Boolean(r.vault_only) })) });
});

library.get("/playbooks/family/:familyId", async c => {
  const family = c.req.param("familyId");
  const rows = await drizzle(c.env.DB).select().from(playbooks)
    .where(eq(playbooks.family_id, family)).orderBy(desc(playbooks.version));
  if (!rows.length) return c.json({ error: "not found" }, 404);
  const versions = rows.map((r, index) => ({
    id: r.id, family_id: family, version: r.version, created_at: r.created_at,
    name: r.name, rule_count: r.rule_count, vault_only: Boolean(r.vault_only),
    diff_from_previous: rows[index + 1]
      ? diffRules(JSON.parse(rows[index + 1].payload).rules, JSON.parse(r.payload).rules)
      : null,
  }));
  return c.json({ family_id: family, versions });
});

function serializeRow(row: typeof playbooks.$inferSelect) {
  return { ...row, vault_only: Boolean(row.vault_only),
    payload: JSON.parse(row.payload), links: JSON.parse(row.links ?? "[]") };
}

library.get("/demo-playbook", async c => {
  const row = await drizzle(c.env.DB).select().from(playbooks)
    .where(and(eq(playbooks.family_id, DEMO_FAMILY_ID), eq(playbooks.version, 1))).get();
  if (!row) return c.json({ error: "Sample playbook unavailable" }, 503);
  return c.json({ playbook: serializeRow(row) });
});

library.get("/playbooks/:id", async c => {
  const id = Number(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "bad id" }, 400);
  const row = await drizzle(c.env.DB).select().from(playbooks).where(eq(playbooks.id, id)).get();
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json({ playbook: serializeRow(row) });
});

library.post("/submit", async c => {
  const body = await readJsonBody<SubmitRequest>(c);
  if (!body) return c.json({ error: "invalid JSON body" }, 400);
  let family: string;
  try {
    assertPlaybookRecord(body.playbook);
    family = lineageForSubmit(body.family_id) ?? crypto.randomUUID();
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
  const record = body.playbook;
  const payload = JSON.stringify(record);
  // D1 rejects a string or row larger than 2,000,000 bytes.
  if (new TextEncoder().encode(payload).length > 2_000_000) {
    return c.json({ error: "This playbook is too large to store with its full source text. Save the positions only, or shorten the source." }, 413);
  }
  const [saved] = await drizzle(c.env.DB).insert(playbooks).values({
    family_id: family,
    version: sql`(SELECT COALESCE(MAX(version), 0) + 1 FROM playbooks_v2 WHERE family_id = ${family})`,
    name: record.name, intent: record.brief.intent, audience: record.brief.audience,
    our_side: record.brief.our_side, contract_type: record.brief.contract_type || null,
    rule_count: record.rules.length, vault_only: Number(Boolean(record.vault_only)),
    links: JSON.stringify(record.links ?? []), payload,
  }).returning({ playbook_id: playbooks.id, family_id: playbooks.family_id, version: playbooks.version });
  return c.json({ ok: true, ...saved });
});
