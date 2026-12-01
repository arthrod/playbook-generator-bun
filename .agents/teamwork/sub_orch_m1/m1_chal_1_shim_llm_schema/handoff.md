# Challenger 1 Handoff — `m1_chal_1_shim_llm_schema`

## Verdict: **PASS** (with 3 non-blocking adversarial observations)

All required contract, boundary, isolation, and round-trip checks for `backend/bun_shim.ts`, `src/llm/client.ts`, and `src/db/processing_schema.sql` **passed**. All probes ran in an isolated temporary directory (`/tmp/m1_chal_1`), which was removed after execution; the project working tree was not modified, and no real `OPENROUTER_API_KEY` value was ever printed or logged.

---

## 1. `backend/bun_shim.ts` SQLite Edge Cases

Command executed (from `/tmp`, preloading `backend/bun_shim.ts`):
```bash
bun --preload /home/antigravity/jandira-tech/playbook-generator/backend/bun_shim.ts /tmp/m1_chal_1/probe_shim.ts
```

### Results (10/10 required checks PASS; 2 adversarial heuristic observations)

| Probe | Outcome | Observed Output |
|---|---|---|
| `{ sql }` (no `args` key) on empty `SELECT` | **PASS** | `{"rows":[],"columns":["id","name","note"],"rowsAffected":0}` |
| `{ sql, args: undefined }` on empty `SELECT` | **PASS** | `{"rows":[],"columns":["id","name"],"rowsAffected":0}` |
| Positional `INSERT` (`rowsAffected`, `lastInsertRowid`) | **PASS** | `{"rows":[],"columns":[],"rowsAffected":1,"lastInsertRowid":1}` |
| `INSERT ... RETURNING id, name` | **PASS** | `{"rows":[[2,"beta"]],"columns":["id","name"],"rowsAffected":0}` |
| `WITH filtered AS (...) SELECT ...` (CTE) | **PASS** | `{"rows":[[1,"alpha"],[2,"beta"]],"columns":["id","name"],"rowsAffected":0}` |
| `UPDATE` matching 1 row (`rowsAffected`) | **PASS** | `{"rows":[],"columns":[],"rowsAffected":1,"lastInsertRowid":2}` |
| `UPDATE` matching 0 rows (`rowsAffected`) | **PASS** | `{"rows":[],"columns":[],"rowsAffected":0,"lastInsertRowid":2}` |
| `DELETE` matching 1 row (`rowsAffected`) | **PASS** | `{"rows":[],"columns":[],"rowsAffected":1,"lastInsertRowid":2}` |
| Switching `PLAYBOOK_DB_PATH` between two temp DBs | **PASS** | `dbB=[["only_in_b"]]`, `dbA=[["alpha"],["gamma"]]` (zero cross-contamination) |
| `backend/db.ts` + `backend/seed.ts` round-trip | **PASS** | `ensureDemoPlaybook()` idempotent (`id=1`, `version=1`), `listPlaybooks()`, `getPlaybook()`, `savePlaybook()` v2, `listFamilyVersions()` (`[v2, v1]`), and subsequent `ensureDemoPlaybook()` still returns v1 |
| *Adversarial*: `INSERT` with literal `'returning customer'` in SQL | **NOTE** | Row was inserted, but `/\bRETURNING\b/.test(trimmed)` routed to `stmt.all()`, returning `rowsAffected: 0` and no `lastInsertRowid` |
| *Adversarial*: `-- leading comment\nSELECT ...` | **NOTE** | `trimmed.startsWith("SELECT")` returned `false`, routing to `stmt.run()` and returning `rows: []` |

*Advisory*: In `backend/bun_shim.ts` (lines 63–71), checking `stmt.columnNames.length > 0` after `activeDb.query(sql)` instead of regex/prefix heuristics would eliminate both adversarial edge cases. (Also note that `backend/db.ts` caches `let migrated = false` at module scope, so switching `PLAYBOOK_DB_PATH` to a brand-new empty DB *after* `migrate()` already ran on another DB in the same process won't re-run `CREATE TABLE IF NOT EXISTS playbooks_v2`.)

---

## 2. `src/llm/client.ts` Edge Cases

Command executed (from `/tmp`, with all real env vars isolated and synthetic dummy keys only):
```bash
bun /tmp/m1_chal_1/probe_llm.ts
```

### Results (11/11 required checks PASS; 1 adversarial observation)

| Probe | Outcome | Observed Output |
|---|---|---|
| `process.env.OPENROUTER_API_KEY` overrides `.env` | **PASS** | Resolved env key over temp `.env` file |
| Explicit `override` beats `process.env.OPENROUTER_API_KEY` | **PASS** | Resolved explicit override |
| Double-quoted value (`OPENROUTER_API_KEY="..."`) in `.env` | **PASS** | Unquoted cleanly |
| Single-quoted + `export` + indented `#` comment in `.env` | **PASS** | Unquoted cleanly |
| Full-line `#` comments, malformed lines, `export KEY = val` | **PASS** | Parsed cleanly |
| Fallback to `OPENAI_API_KEY` when OpenRouter key absent | **PASS** | Resolved `OPENAI_API_KEY` |
| Base URL precedence (`opts.baseURL` > `OPENROUTER_BASE_URL` > `OPENAI_BASE_URL` > default) | **PASS** | Default `https://openrouter.ai/api/v1`, overridden in exact precedence order |
| Model precedence (`opts.model` > `OPENROUTER_MODEL` > default) | **PASS** | Default `openrouter/free`, overridden in exact precedence order |
| `parseJsonContent` (raw, ` ```json `, ` ``` `, ` ```JSON ` + CRLF, invalid raw, invalid fenced) | **PASS** | Parsed all valid variants; threw on both invalid raw and invalid fenced JSON |
| Missing key error message safety | **PASS** | `"OPENROUTER_API_KEY is not configured in environment or .env"` (no secret) |
| Unreachable endpoint SDK error inspection | **PASS** | `leaked=false` (dummy API key absent from error message and `util.inspect`) |
| *Adversarial*: Unquoted inline comment (`KEY=val # comment`) in `.env` | **NOTE** | Trailing `# inline comment` was retained in the parsed value |

---

## 3. `src/db/processing_schema.sql` Edge Cases

Command executed (from `/tmp`, preloading `backend/bun_shim.ts` for the `playbooks_v2` coexistence check):
```bash
bun --preload /home/antigravity/jandira-tech/playbook-generator/backend/bun_shim.ts /tmp/m1_chal_1/probe_schema.ts
```

### Results (23/23 PASS)

- **`processing_playbooks.is_universal` CHECK**: `0` and `1` accepted; `2` and `-1` rejected (`CHECK constraint failed: is_universal IN (0, 1)`).
- **`reviews.kind` CHECK**: `'docx'` and `'pdf'` accepted; `'rtf'` rejected (`CHECK constraint failed: kind IN ('docx', 'pdf')`).
- **`reviews.selection_mode` CHECK**: `'manual'` and `'auto'` accepted; `'hybrid'` rejected (`CHECK constraint failed: selection_mode IN ('manual', 'auto')`).
- **`reviews.status` CHECK**: `'queued'`, `'running'`, `'done'`, `'failed'` accepted; `'pending'` rejected.
- **`reviews.outcome` CHECK**: `NULL`, `'redlined'`, `'skipped_non_agreement'`, `'rejected_not_legal'`, `'failed'` accepted; `'unknown'` rejected.
- **`jobs.status` CHECK & FK**: `'queued'`, `'running'`, `'done'`, `'failed'` accepted; `'cancelled'` rejected; orphan `review_id` rejected (`FOREIGN KEY constraint failed`).
- **`blobs.role` CHECK & FK**: `'input'` and `'output'` accepted; `'image'` rejected (`CHECK constraint failed: role IN ('input', 'output')`); orphan `review_id` rejected. *(Note: the column name is `role` in both `processing_schema.sql` and `PROJECT.md`.)*
- **`ON DELETE CASCADE`**: Deleting `reviews` row `'rev-1'` cascaded and removed all 4 dependent `jobs` rows and 2 dependent `blobs` rows (`before=(jobs:4,blobs:2) -> after=(jobs:0,blobs:0)` with `PRAGMA foreign_keys = ON`).
- **Idempotent re-execution**: Re-executing the entire `processing_schema.sql` succeeded with `err=null` and preserved all existing rows (`5 -> 5`).
- **Coexistence with `playbooks_v2`**: Running `backend/db.ts` + `backend/seed.ts` against the same SQLite DB produced all tables (`["blobs","jobs","playbooks_v2","processing_playbooks","reviews","sqlite_sequence"]`) with both `reviews` (`5`) and `playbooks_v2` (`1`) intact.
