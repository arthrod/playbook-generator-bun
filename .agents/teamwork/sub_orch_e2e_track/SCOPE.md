# Scope: E2E Testing Track (`sub_orch_e2e_track`)

## Owned Files (STRICT)
- `/home/antigravity/jandira-tech/playbook-generator/TEST_INFRA.md`
- `/home/antigravity/jandira-tech/playbook-generator/TEST_READY.md`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/`
  - `tests/e2e/mock-openrouter-server.ts`
  - `tests/e2e/fixtures.ts` (self-contained minimal valid DOCX, counterparty-redlined DOCX with tracked changes & comments, text PDF, scanned/empty PDF, non-agreement legal DOCX, not-legal DOCX builders + optional `fixtures/` lookup)
  - `tests/e2e/harness.ts` (ephemeral server & temp SQLite DB lifecycle, mock OpenRouter server integration, helper utilities)
  - `tests/e2e/self-test.test.ts` (self-tests verifying mock OpenRouter server protocol, fixture builders, and harness utilities offline)
  - `tests/e2e/tier1-features.test.ts` (isolated happy-path tests for F1–F12)
  - `tests/e2e/tier2-boundaries.test.ts` (boundary, corner, negative/error-handling cases)
  - `tests/e2e/tier3-combinations.test.ts` (pairwise cross-feature combinations)
  - `tests/e2e/tier4-scenarios.test.ts` (realistic multi-document end-to-end workflows)
  - `tests/e2e/openrouter-live.test.ts` (live OpenRouter E2E suite gated on `RUN_LIVE_OPENROUTER=1`, loading `OPENROUTER_API_KEY` from `.env`, exercising 4 realistic scenarios against the running Bun server: (1) clean agreement auto-classification + redlining, (2) counterparty-redlined draft global assessment, (3) non-agreement / non-legal triage, and (4) PDF upload + reconstruction)

## Prohibited Files
- NEVER touch any implementation source files (`src/`, `backend/`, `frontend/`, `shared/`, `playbooks/`, `scripts/`, `fixtures/`, `package.json`, `tsconfig.json`, `bunfig.toml`).
- NEVER import internal implementation modules (`src/`, `backend/`, `frontend/`) from `tests/e2e/`.

## Verification Criteria
1. `TEST_INFRA.md` documents the E2E harness, mock OpenRouter server, environment variables, fixture strategy, 4-tier test layout, and exact commands to run.
2. All `tests/e2e/*.ts` files have zero TypeScript syntax/type errors under `bunx tsc --noEmit` (or standalone Bun typecheck if `tsconfig.json` is still being updated in parallel by M1).
3. `tests/e2e/self-test.test.ts` passes 100% via `bun test tests/e2e/self-test.test.ts` (proving the mock OpenRouter server, ZIP/DOCX/PDF fixture builders, and harness utilities work genuinely).
4. Complete opaque-box coverage of F1–F12 across Tiers 1–4.
5. Parallel Verification Wave (2 Reviewers + 2 Challengers + 1 Forensic Auditor) passes with CLEAN / APPROVE verdicts.
6. `TEST_READY.md` is published at project root only after Gate passes.
