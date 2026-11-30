# Milestone M3 Scope — Decision Model, Chunker, Prompting, Validator & LLM Providers

## Owned Paths (STRICT — M2 & M4 run concurrently; NEVER edit outside these paths)
- `src/review/classifier.ts`
- `src/review/chunker.ts`
- `src/review/prompt.ts`
- `src/review/validate.ts`
- `src/llm/schema.ts`
- `src/llm/openai.ts`
- `src/llm/fake.ts`
- `tests/review/classifier.test.ts`
- `tests/review/chunker.test.ts`
- `tests/review/prompt.test.ts`
- `tests/review/validate.test.ts`
- `tests/llm/` (all test files under `tests/llm/`)

## Forbidden Paths (owned by other milestones)
- `tests/review/prior-draft.test.ts` (owned by M2)
- `src/docx/`, `src/pdf/`, `src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts` (owned by M2)
- `src/db/`, `src/jobs/`, `src/server/`, `backend/`, `scripts/seed-playbooks.ts` (owned by M4)
- `src/pipeline/`, `frontend/` (owned by M5)
- `shared/`, `playbooks/`, `src/llm/client.ts`, `fixtures/`, `package.json`, `tsconfig.json` (owned by M1 — read-only!)
- `tests/e2e/` (owned by E2E Track)

## Canonical Verification Commands
- Typecheck: `bun run typecheck` (runs `bun x tsc --noEmit`)
- M3 target tests: `bun test tests/review/classifier.test.ts tests/review/chunker.test.ts tests/review/prompt.test.ts tests/review/validate.test.ts tests/llm/`
- Full non-E2E tests (primary reviewer): `bun test tests/shared/ tests/review/classifier.test.ts tests/review/chunker.test.ts tests/review/prompt.test.ts tests/review/validate.test.ts tests/llm/`
