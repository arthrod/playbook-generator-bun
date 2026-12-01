# E2E Test Infrastructure (`TEST_INFRA.md`)

## Overview

The E2E test suite under `tests/e2e/` provides **opaque-box, requirement-driven verification** for the `playbook-generator` Document Processing & Counterparty-Turn Redlining Pipeline (`PROJECT.md`, features F1–F12).

The suites exercise the app through its HTTP and CLI interfaces and inspect the resulting artifacts.

1. **HTTP API**: Spawning `bun run backend/server.bun.ts` on an ephemeral free port with an isolated temporary SQLite database.
2. **CLI Script**: Invoking `bun run scripts/assess-prior-draft.ts <file>` via `Bun.spawn`.
3. **OpenRouter HTTP Wire Protocol**: Intercepting OpenAI SDK requests via a local OpenRouter-compatible mock HTTP server (`tests/e2e/mock-openrouter-server.ts`) for deterministic offline Tiers 1–4, plus an on-demand live suite (`tests/e2e/openrouter-live.test.ts`) against real OpenRouter.
4. **Artifact Inspection**: Unpacking downloaded `.docx` ZIP archives and checking `%PDF-` preview bytes via pure TypeScript / `node:zlib` helpers (`tests/e2e/fixtures.ts`). Live L2 also uses the DOCX engine to compare sorted counterparty revisions and comments in the uploaded and downloaded bytes, including duplicates.

---

## Architecture & Files (`tests/e2e/`)

| File | Purpose |
|------|---------|
| `tests/e2e/fixtures.ts` | Load-or-generate DOCX/PDF fixtures (pure-TS CRC-32 PKZIP OOXML `.docx` with `w:ins`/`w:del`/`word/comments.xml`, minimal valid PDF 1.4 text & scanned/empty builders) + `inspectDocxZip()` verifier. |
| `tests/e2e/mock-openrouter-server.ts` | Local OpenRouter/OpenAI-compatible HTTP server (`POST /v1/chat/completions`, `POST /chat/completions`, `GET /v1/models`, `GET /health`). Records headers, `model`, `response_format`, `maxInFlight`; dynamically handles 13-way classification, chunk review (standard & counterparty-turn), summary, and existing `/api/extract`/`/api/help` calls; supports fault injection (`failNext`, `failWhere`, `injectInvalidAnchor`, `injectAllInvalidOps`, `setDelayMs`, `setAuthRequired`). |
| `tests/e2e/harness.ts` | Spawns `backend/server.bun.ts` with isolated temp `PLAYBOOK_DB_PATH` & `SQLITE_DB_PATH`, dynamic free `PORT`, `LLM=openrouter` (or `fake`), `OPENROUTER_BASE_URL` & `OPENAI_BASE_URL`, `waitForReview()` poller, multipart upload helper, and guaranteed teardown cleanup. |
| `tests/e2e/self-test.test.ts` | Self-tests verifying the mock OpenRouter server, DOCX/PDF fixture builders, `inspectDocxZip()`, and harness utilities offline (runs even before M1–M5 implementation completes). |
| `tests/e2e/tier1-features.test.ts` | **Tier 1 (Features)**: Isolated happy-path tests for every feature F1–F12 (T1.1–T1.12). |
| `tests/e2e/tier2-boundaries.test.ts` | **Tier 2 (Boundaries & Errors)**: BVA, `PDF_NO_TEXT`, 400/401/404/409/503 responses, partial chunk 500/429 failure resilience, invalid-anchor retry-once & all-invalid fallback, unknown `playbookId`, `ADMIN_TOKEN` guard on `/api/playbooks`, CLI missing-file exit, upstream 401 failure (T2.1–T2.10). |
| `tests/e2e/tier3-combinations.test.ts` | **Tier 3 (Pairwise Combinations)**: Counterparty-redlined DOCX + auto-classify + mock OpenRouter; PDF + universal fallback; manual playbook override + non-legal text; clean DOCX + custom created playbook (T3.1–T3.4). |
| `tests/e2e/tier4-scenarios.test.ts` | **Tier 4 (Real-World Scenarios)**: 5-document legal-ops triage batch, concurrent DOCX + text PDF + scanned PDF isolation, and dashboard HTML/JS/CSS asset & API verification (T4.1–T4.3). |
| `tests/e2e/openrouter-live.test.ts` | **Live OpenRouter Suite** (requires `RUN_LIVE_OPENROUTER=1` and `OPENROUTER_API_KEY` from the environment or `.env`): (L1) clean agreement auto-classification + redlining, (L2) counterparty-redlined draft global assessment and preservation, (L3) non-agreement / non-legal triage, (L4) PDF upload + reconstruction. |

---

## Environment Variables & Isolation

The harness sets the following environment variables on spawned server instances:
- `PORT`: Dynamically allocated free localhost port.
- `PLAYBOOK_DB_PATH` & `SQLITE_DB_PATH`: Isolated temp file inside `mkdtempSync(join(tmpdir(), "pb-e2e-"))` (deleted on teardown; never touches repo `playbook.sqlite`).
- `LLM`: `"openrouter"` (pointed at local mock server in Tiers 1–4, or real OpenRouter in `openrouter-live.test.ts`).
- `OPENROUTER_BASE_URL` & `OPENAI_BASE_URL`: Set to `mockServer.baseUrl` (`http://127.0.0.1:<mockPort>/v1`) in offline tiers.
- `OPENROUTER_API_KEY` & `OPENAI_API_KEY`: `"sk-or-test-mock-key-0000"` in offline tiers; real key from `.env` in `openrouter-live.test.ts`.
- `OPENROUTER_MODEL`: `"openrouter/free"` (or `process.env.OPENROUTER_MODEL` in live tests).
- `ADMIN_TOKEN` is generated per server by default. Pass `adminToken: ""` to test fail-closed `503` responses on `/api/playbooks*` and processing catalog writes. The upload and polling helpers use the server's bearer header. For visitor review tests, omit the bearer and replay the `pg_sid` cookie from `Set-Cookie` on subsequent requests. Processing catalog GETs are public.

The live screenshot script generates its own token and uses it for local protected browser requests and direct review requests.

---

## Running the E2E Tests

```bash
# 1. Verify E2E test infrastructure itself (offline, no app implementation required)
bun test tests/e2e/self-test.test.ts

# 2. Run all offline deterministic E2E suites (Tiers 1–4; openrouter-live skips cleanly)
bun test tests/e2e/

# 3. Run individual tiers
bun test tests/e2e/tier1-features.test.ts
bun test tests/e2e/tier2-boundaries.test.ts
bun test tests/e2e/tier3-combinations.test.ts
bun test tests/e2e/tier4-scenarios.test.ts

# 4. Run live OpenRouter E2E scenarios (uses OPENROUTER_API_KEY from env or .env)
RUN_LIVE_OPENROUTER=1 bun test tests/e2e/openrouter-live.test.ts
```

## Feature Coverage Matrix (F1–F12)

| Feature | Tier 1 | Tier 2 | Tier 3 | Tier 4 | Live |
|---------|--------|--------|--------|--------|------|
| F1 (OpenRouter SDK adaptation) | T1.1, T1.11 | T2.10 | T3.1, T3.2 | T4.1 | L1–L4 |
| F2 (Bun SQLite shim fix) | T1.12 | T2.9 | T3.4 | T4.1 | — |
| F3 (10+1 playbooks) | T1.2 | T2.5, T2.6 | T3.2, T3.4 | T4.1 | L1, L4 |
| F4 (13-way classifier) | T1.3a–d | T2.5 | T3.1–T3.3 | T4.1 | L1, L3 |
| F5 (Prior-draft script & CLI) | T1.4a–c | T2.8 | T3.1 | T4.1 | L2 |
| F6 (Counterparty-turn prompting & `keep`) | T1.5 | — | T3.1 | T4.1 | L2 |
| F7 (DOCX Engine & PDF Ingest) | T1.6, T1.7 | T2.1, T2.2 | T3.2 | T4.1, T4.2 | L4 |
| F8 (Chunker, validator, concurrency <= 4) | T1.8 | T2.3, T2.4 | T3.1 | T4.2 | L1 |
| F9 (SQLite persistence & job worker) | T1.6, T1.9 | T2.3, T2.7 | T3.1–T3.4 | T4.1, T4.2 | L1–L4 |
| F10 (Unified Hono HTTP API + auth) | T1.2, T1.6, T1.10, T1.12 | T2.2, T2.5–T2.7, T2.9 | T3.3, T3.4 | T4.1 | L1–L4 |
| F11 (Pipeline & first DOCX comment) | T1.6, T1.7, T1.8 | T2.1, T2.3, T2.4 | T3.1–T3.4 | T4.1, T4.2 | L1–L4 |
| F12 (Dashboard UI & assets) | T1.10 | — | — | T4.3 | — |
