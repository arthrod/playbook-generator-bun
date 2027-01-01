import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const playbooks = sqliteTable("playbooks_v2", {
  id: integer().primaryKey({ autoIncrement: true }),
  family_id: text().notNull(),
  version: integer().notNull(),
  created_at: text().notNull().default(sql`(datetime('now'))`),
  name: text().notNull(),
  intent: text().notNull(),
  audience: text().notNull(),
  our_side: text().notNull(),
  contract_type: text(),
  rule_count: integer().notNull(),
  vault_only: integer().notNull().default(0),
  links: text(),
  payload: text().notNull(),
});
