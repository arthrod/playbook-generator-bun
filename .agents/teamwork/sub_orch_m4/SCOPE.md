# Milestone M4 Scope — Persistence, Job Worker & Unified Hono HTTP API

## Owned Files (STRICT)
- `src/db/repo/` (`db.ts`, `playbooks.ts`, `reviews.ts`, `jobs.ts`, `blobs.ts`, `index.ts`)
- `src/jobs/worker.ts`
- `src/server/processing-routes.ts`
- `backend/index.http.tsx` (mount processing routes cleanly without breaking existing routes or `ADMIN_TOKEN` auth)
- `scripts/seed-playbooks.ts`
- `tests/server/` (`reviews.test.ts`, `results.test.ts`, `playbooks.test.ts`)
- `tests/jobs/` (`lease.test.ts`)

## Out of Scope (Owned by M1/M2/M3/M5/M6)
- `src/db/processing_schema.sql`, `src/types/`, `playbooks/catalog.ts` (M1 — read-only)
- `src/docx/`, `src/pdf/` (M2 — concurrent, DO NOT TOUCH)
- `src/llm/`, `src/pipeline/` (M3 — concurrent, DO NOT TOUCH)
- `frontend/` (M5 — DO NOT TOUCH)

## Verification Commands
- `bun run typecheck` (`bun x tsc --noEmit`)
- `bun test tests/jobs/ tests/server/`
- `bun test` (primary Reviewer full-suite check)
