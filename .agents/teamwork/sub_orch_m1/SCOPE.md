# Milestone M1 Scope — sub_orch_m1

## Owned File Paths (STRICT)
- `package.json`, `tsconfig.json`, `.gitignore`
- `backend/bun_shim.ts`
- `src/llm/client.ts`, `backend/llm.ts`
- `shared/processing_types.ts`
- `src/db/processing_schema.sql`
- `playbooks/` (`playbooks/catalog.ts` and/or JSON files)
- `fixtures/` (`small.docx`, `counterparty-redlined.docx`, `text.pdf`, `scanned.pdf`, `non-agreement-legal.docx`, `not-legal.docx`, `expected-ops.json`)
- `tests/shared/`

## Deliverables
1. Dependencies (`jubarte-wasm`, `@alexstep/doc-extract`, `unpdf`, `happy-dom`), `tsconfig.json`, `.gitignore`
2. Fix `backend/bun_shim.ts` SQLite object-overload bug (F2) + tests for `backend/db.ts` & `backend/seed.ts`
3. Shared OpenRouter client `src/llm/client.ts` + wire `backend/llm.ts` (F1)
4. Frozen contracts `shared/processing_types.ts` & `src/db/processing_schema.sql` + schema tests
5. 10 dummy ACC playbooks + 1 universal playbook (`pb-universal-other` / alias `"default-best-practices"`) in `playbooks/` (F3)
6. Valid test fixtures under `fixtures/` + Jubarte/PDF runtime smoke tests in `tests/shared/`
