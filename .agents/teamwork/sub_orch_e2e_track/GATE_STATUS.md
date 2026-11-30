# Gate Status — E2E Testing Track (`sub_orch_e2e_track`)

## Iteration 1 — **FAIL** (Direct Retry to Fresh Test Writer)

- **Forensic Auditor (`iter1_auditor`)**: `CLEAN` (no integrity violation, zero scope violations, zero internal imports, zero secret leakage, 9/9 self-tests pass, `tsc --noEmit` 0 errors)
- **Challenger 1 (`iter1_challenger_1`)**: `PASS` (all 6 DOCX & 2 PDF fixtures pass `unzip -t`, Python `zipfile`, XML well-formedness, `jubarte-wasm/node`, `unpdf`, `@alexstep/doc-extract`, STORE+DEFLATE `inspectDocxZip`)
- **Reviewer 1 (`iter1_reviewer_1`)**: `REQUEST_CHANGES` (1 blocking issue)
- **Reviewer 2 (`iter1_reviewer_2`)**: `REQUEST_CHANGES` (5 blocking issues + 2 hardening notes)
- **Challenger 2 (`iter1_challenger_2`)**: `FAIL` (4 reproducible bugs in `mock-openrouter-server.ts`)

### Consolidated Issues to Fix in Iteration 2
1. **`tests/e2e/mock-openrouter-server.ts` — `detectRequestKind()`**:
   - Narrow counterparty-turn regex so bare `"counterparty"` or `"other party"` (present in clean NDAs and ACC playbook rules) does NOT trigger `"review_chunk_counterparty"`; require explicit prior-draft/counterparty-turn instruction cues (e.g., `isCounterpartyResponse\s*:\s*true`, `counterparty-turn`, `counterparty response`, `prior draft`, `existing revisions`, `global assessment`, `avoid.*(loop|ping.?pong)`, `changes.*made by the other party`).
   - Check `summarize` schema properties (`general_comment`, `generalComment`, `summary`) BEFORE checking `/review|edit|ops|chunk/i` on `schemaName` so a schema named `ReviewSummary` routes to `"summarize"`, not `"review_chunk"`.
2. **`tests/e2e/mock-openrouter-server.ts` — `classifyDocumentPrompt()`**:
   - Isolate the document sample / filename section from the 10-playbook catalog list (strip or ignore the catalog block before matching cues) AND avoid matching generic `"confidential information"` over more specific document titles/headers (e.g., SaaS MSA containing a confidentiality clause).
3. **`tests/e2e/mock-openrouter-server.ts` — JSON paragraph extraction**:
   - Parse JSON arrays/objects containing `{ id, text }` regardless of key ordering (e.g. `[{"index":0,"id":"p1","text":"..."}]`) by attempting `JSON.parse` on extracted JSON blocks/arrays or key-order-independent matching instead of requiring `"id"` immediately before `"text"`.
4. **`CatalogPlaybook.record` / `PlaybookRule` DTOs (`harness.ts`, `tier1-features.test.ts`, `tier3-combinations.test.ts`, `mock-openrouter-server.ts`)**:
   - Align `PlaybookRecord` and `PlaybookRule` wire payloads with `shared/types.ts` (as referenced by `PROJECT.md`): include `name`, `brief`, `summary`, `ai_notes`, `source_excerpt`, `source_filename`, `party_vocabulary: string`, and `PlaybookRule` fields (`id`, `confidence`, `rationale`, `alternates: Array<{ rank, position, condition }>`).
5. **`T2.3` (`tests/e2e/tier2-boundaries.test.ts`)**:
   - Ensure partial-chunk 500/429 fault injection fails ALL retry attempts for one specific chunk (e.g., by matching a unique chunk marker/paragraph in `req.messages` rather than only `chunkSeen === 2`) so OpenAI SDK's built-in retries don't silently absorb the single fault.
6. **`T4.3` (`tests/e2e/tier4-scenarios.test.ts`)**:
   - Do not assert `text.length > 0` on `/shared/processing_types.ts` (since `Bun.Transpiler` erases pure TypeScript types to `""`); assert HTTP `200` on `/shared/processing_types.ts` (or check a runtime module like `/shared/catalog.ts` / `/frontend/processor.tsx` for non-empty JS body).
7. **Hardening notes from Challenger 1 & Reviewer 2**:
   - In `tests/e2e/fixtures.ts`:
     - In `inspectDocxZip()`, fix `/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g` to `/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g` so self-closing `<w:t/>` cannot swallow subsequent tags.
     - In `generateCounterpartyRedlinedDocx()` and `T1.4b`, ensure `counterparty-redlined.docx` has clear non-adjacent tracked changes (or assert `changeCount >= 1` in `T1.4b`) since `jubarte-wasm` coalesces adjacent `w:del`+`w:ins` into a single `"replace"` change.
   - In `tests/e2e/harness.ts`: set `ADMIN_TOKEN: ""` (or explicitly empty) when omitted so a repo `.env` cannot accidentally leak `ADMIN_TOKEN`.
   - In `tests/e2e/tier1-features.test.ts`: normalize whitespace when comparing `comments[0].text` with `review.general_comment`.
   - Add regression tests in `tests/e2e/self-test.test.ts` covering all 4 `mock-openrouter-server.ts` fixes (catalog collision, clean NDA with `"other party"` + playbook `"counterparty"` → `"review_chunk"`, `ReviewSummary` schema → `"summarize"`, and `[{"index":0,"id":"p1","text":"..."}]` anchor extraction).

## Iteration 2 — **PASS**

- **Forensic Auditor (`iter2_auditor`)**: `CLEAN` (independent run: `bun test tests/e2e/self-test.test.ts` → 14 pass, 0 fail, 155 expects; `bun x tsc --noEmit ... tests/e2e/*.ts` → exit 0, 0 errors; `bun test tests/e2e/openrouter-live.test.ts` → 0 pass, 4 skip, 0 fail; zero internal imports, zero `: any`, zero secret leakage, zero scope violations)
- **Reviewer 1 (`iter2_reviewer_1`)**: `APPROVE` (full suite & F1–F12 + L1–L4 coverage verified; all Iteration 1 findings resolved)
- **Reviewer 2 (`iter2_reviewer_2`)**: `APPROVE` (contract & protocol fidelity verified against `PROJECT.md` and `shared/types.ts`; all 5 blocking findings + 2 hardening notes resolved)
- **Challenger 1 (`iter2_challenger_1`)**: `PASS` (empirical ZIP/XML/`jubarte-wasm/node` `validateDocument() === []`, `listChanges()` 2 changes by `"Counterparty Counsel"`, 7/7 `<w:t/>` probes, PDF xref + `unpdf` & `@alexstep/doc-extract` verified)
- **Challenger 2 (`iter2_challenger_2`)**: `PASS` (empirical real `openai` SDK probes: 13/13 catalog-embedded classifications, standard vs counterparty-turn `review_chunk`, `ReviewSummary` → `summarize`, key-order-independent JSON paragraph extraction, recursive `assertStrictJsonSchema`)

### Gate Decision
**PASS** — All 5 verifiers returned CLEAN / APPROVE / PASS. Publishing `TEST_READY.md` and reporting completion to Project Orchestrator.
