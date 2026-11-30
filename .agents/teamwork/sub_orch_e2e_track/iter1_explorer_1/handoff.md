# Explorer 1 Handoff — E2E Testing Track (Repo Setup, Env, API & Runtime)

## 1. Repository & Runtime Setup

- **Workspace**: `/home/antigravity/jandira-tech/playbook-generator` (branch `feat/bun-server-setup`)
- **Bun Version**: `1.2.14`
- **Dependencies (`package.json`)**:
  - Currently only `hono: ^4.13.23` and `openai: ^7.65.0`, with `"start": "bun run backend/server.bun.ts"`.
  - `tsconfig.json` does not exist yet (M1 will create it and add `jubarte-wasm`, `@alexstep/doc-extract`, `unpdf`, `happy-dom`).
- **Preload Shim (`bunfig.toml` → `backend/bun_shim.ts`)**:
  - `bunfig.toml` sets `preload = ["./backend/bun_shim.ts"]`. Every `bun run` and `bun test` command in this repo automatically loads `backend/bun_shim.ts`.
  - `backend/bun_shim.ts`:
    - Shims `Deno.env.get` / `Deno.env.set` onto `process.env`.
    - Opens `bun:sqlite` at `process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite")` (line 22).
    - **Important for E2E isolation**: Pass `PLAYBOOK_DB_PATH=<temp-file>` (and `SQLITE_DB_PATH=<temp-file>` in case M4/M5 reads that alias) when spawning `backend/server.bun.ts` so E2E tests never pollute `<repo>/playbook.sqlite`.
    - Registers `Bun.plugin("valtown-bun-shim")` intercepting `npm:hono`, `https://esm.town/v/std/sqlite/main.ts`, `https://esm.town/v/std/openai`, and `https://esm.town/v/std/utils/index.ts`.
    - Note: `sqliteShim.execute` currently only accepts `(sql: string, args: any[] = [])`, while `backend/db.ts` calls `sqlite.execute({ sql, args })` (M1 is scheduled to fix this).
- **Server Entrypoint (`backend/server.bun.ts`)**:
  - Currently 11 lines: reads `PORT` (default `3000`), calls `Bun.serve({ port, fetch: appFetch })`, logs `playbook-generator listening on http://localhost:${server.port}`.
  - Does not yet wire `LLM`, `OPENROUTER_*`, or the background worker (M5 will wire those).
- **Hono App (`backend/index.http.tsx`) & Auth (`backend/auth.ts`)**:
  - `protectReads(app, () => Deno.env.get("ADMIN_TOKEN"))` guards `/api/playbooks` and `/api/playbooks/*`: returns `503` when `ADMIN_TOKEN` is unset, `401` on wrong/missing `Authorization: Bearer <token>`, `200` on valid token.
  - `limitModelCalls` applies rate limiting and 256 KB body limit to `/api/elicit-brief`, `/api/extract`, `/api/review-counter`, `/api/help`.
  - Existing routes to keep verified as non-regressed: `GET /` (serves `frontend/index.html` with `<div id="root">`), `GET /frontend/*`, `GET /shared/*`, `GET /api/mode`, `GET /api/demo-playbook`, `POST /api/submit`, `GET /api/playbooks*`.

## 2. Environment & `.env` Discovery (No Secrets Logged)

- `/home/antigravity/.env`: **EXISTS** — contains key `OPENROUTER_API_KEY`.
- `/home/antigravity/jandira-tech/playbook-generator/.env`: **MISSING**.
- `process.env.OPENROUTER_API_KEY` when running `bun` in repo CWD: **unset** (`false`), because Bun only auto-loads `.env` from CWD.
- **Implication for E2E harness**:
  - Default offline E2E tests (Tiers 1–4) must run deterministically without network access, using `LLM=fake` and/or `LLM=openrouter` pointed at a local mock OpenAI-compatible HTTP server (`OPENROUTER_BASE_URL=http://127.0.0.1:<mockPort>/v1`, `OPENROUTER_API_KEY=test-key`).
  - Any optional live OpenRouter smoke test should read `OPENROUTER_API_KEY` from `process.env` first, falling back to parsing `/home/antigravity/.env` if present (never logging the value), and skip cleanly if absent.

## 3. API, Status, Error & Contract Details (`PROJECT.md` + `playbook_process.txt`)

| Endpoint / Script | Method / Invocation | Expected Success | Expected Errors / Edge Cases |
|---|---|---|---|
| `/api/reviews` | `POST` (`multipart/form-data`: `file`, optional `playbookId`) | `202 { reviewId, status: "queued" }` | `400` on missing `file`, unsupported extension (not `.docx`/`.pdf`), or unknown `playbookId` (creates no DB rows) |
| `/api/reviews` | `GET` | `200 ReviewRecord[]` (newest first) | — |
| `/api/reviews/:id` | `GET` | `200 ReviewRecord` (`id`, `file_name`, `kind`, `playbook_id`, `selection_mode`, `status`, `outcome`, `classification`, `prior_draft`, `general_comment`, `warnings`, `skipped_ops`, `error`, `created_at`, `updated_at`) | `404` if unknown id |
| `/api/reviews/:id/docx` | `GET` | `200` `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (ZIP bytes starting with `PK\x03\x04`) | `409` if not `done` or no output DOCX (`queued`/`running`/`failed`/`skipped_non_agreement`/`rejected_not_legal`); `404` if unknown |
| `/api/reviews/:id/preview.pdf` | `GET` | `200` `application/pdf` (bytes starting with `%PDF-`) | `409` if not `done` or no output DOCX; `404` if unknown |
| `/api/processing/playbooks` | `GET` | `200 CatalogPlaybook[]` (includes 10 specific + 1 universal `pb-universal-other`, public/local read) | Does not break `ADMIN_TOKEN` guard on `/api/playbooks` |
| `/api/processing/playbooks/:id` | `GET` | `200 CatalogPlaybook` | `404` if unknown id |
| `/api/processing/playbooks` | `POST` | `201` created/upserted `CatalogPlaybook` | `400` on invalid body |
| `scripts/assess-prior-draft.ts` | `bun run scripts/assess-prior-draft.ts <file>` | Exit `0`, stdout JSON `PriorDraftAssessment` | Non-zero exit + stderr message on missing/unreadable file |

Key behavioral details from `playbook_process.txt` & `PROJECT.md` to verify in E2E:
- **General reviewer comment**: Present as non-empty `general_comment` in `GET /api/reviews/:id` AND inserted as the **first** comment in the output DOCX (`word/comments.xml`).
- **PDF handling**:
  - Text PDF: completes `status: "done"`, `outcome: "redlined"`, `warnings` includes `'reconstructed'`, output DOCX has `>= 1` tracked change and `>= 1` comment.
  - Scanned/image-only PDF (no text layer): fails with `status: "failed"`, `error` contains `PDF_NO_TEXT`.
- **13-way Classification (auto mode, no `playbookId`)**:
  - Matches one of the 10 seeded playbooks (`category: "matched_playbook"`, `matched_playbook_id` non-null, `outcome: "redlined"`).
  - `"other_agreement"` → routes to universal rules (`pb-universal-other` / `default-best-practices`, `outcome: "redlined"`).
  - `"other_legal_document"` → `status: "done"`, `outcome: "skipped_non_agreement"`, no redlined DOCX (`GET /docx` returns `409`), explanation present.
  - `"not_a_legal_document"` → `status: "done"`, `outcome: "rejected_not_legal"`, no redlined DOCX (`GET /docx` returns `409`), warning/explanation present.
- **Counterparty-response DOCX (Req 3)**:
  - Clean DOCX (no `w:ins`/`w:del`, no comments) → `prior_draft.isCounterpartyResponse === false`, standard processing.
  - Redlined/commented DOCX → `prior_draft.isCounterpartyResponse === true`, `hasTrackChanges`/`hasComments` accurate, authors/counts populated, still processed (`outcome: "redlined"`), LLM prompt receives counterparty-turn global-assessment context (verifiable via local mock OpenRouter server), and existing counterparty revisions are preserved in output DOCX (`existing_revisions: "keep"`).
- **OpenRouter OpenAI-compatible wire contract (Req 1 + AC-6.7)**:
  - Server configured with `LLM=openrouter`, `OPENROUTER_API_KEY=test-key`, `OPENROUTER_BASE_URL=http://127.0.0.1:<mockPort>/v1`.
  - Mock captures `POST /v1/chat/completions`, verifies `Authorization: Bearer test-key`, `response_format.type === "json_schema"`, `response_format.json_schema.strict === true`, all object schemas have `additionalProperties: false` and all `properties` in `required`, and prompt messages contain the playbook id/rules (and counterparty-turn instructions when applicable).

## 4. Zero-Dependency Fixture & OOXML Inspection Capabilities in Bun 1.2.14

Verified via `bun -e`:
- `node:zlib` (`deflateRawSync`, `inflateRawSync`) works natively.
- `Bun.deflateSync` and `Bun.hash.crc32` work natively (`typeof crc === "number"`).
- This allows `tests/e2e/fixtures.ts` to have **zero external dependencies** and remain 100% opaque-box (no imports from `src/`):
  1. **Minimal valid OOXML `.docx` builder**: constructs valid ZIP archives containing `[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`, `word/document.xml` (supporting plain paragraphs, `w:ins`/`w:del` tracked changes with `w:author`/`w:date`, and `w:commentRangeStart`/`w:commentRangeEnd`/`w:commentReference`), and optional `word/comments.xml`.
  2. **Minimal valid `.pdf` builder**: constructs valid PDF 1.4 byte buffers with accurate `xref` table — both a text-layer contract PDF (`BT /F1 12 Tf ... Tj ET`) and a scanned/empty PDF (no text operators) to trigger `PDF_NO_TEXT`.
  3. **Pure-stdlib OOXML ZIP reader**: unpacks downloaded `/api/reviews/:id/docx` responses using `inflateRawSync` so tests can directly assert on `word/document.xml` (`w:ins`, `w:del`, preserved counterparty authors) and `word/comments.xml` (first comment equals `general_comment`, comment count `>= 1`).
