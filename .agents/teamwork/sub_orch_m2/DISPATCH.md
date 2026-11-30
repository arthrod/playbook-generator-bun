# Milestone M2 Dispatch Log

## Iteration 1 — Explorers
- `m2_exp_1_docx_jubarte` (`teamwork_preview_explorer`): Investigate `jubarte-wasm/node` APIs, `EditPlan` schema, `listChanges`/`listComments`/`readJson`/`docxToPdf`/`markdownToDocx` shapes on fixtures.
- `m2_exp_2_pdf_priordraft` (`teamwork_preview_explorer`): Investigate `@alexstep/doc-extract`, `unpdf`, `fixtures/text.pdf`, `fixtures/scanned.pdf`, `tsconfig.json`, and prior-draft assessment CLI contract.

## Iteration 1 — Worker
- `m2_worker_1` (`teamwork_preview_worker`): Implement `src/docx/engine.ts`, `src/pdf/ingest.ts`, `src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts`, and unit/CLI tests in `tests/docx/`, `tests/pdf/`, `tests/review/prior-draft.test.ts`.

## Iteration 1 — Parallel Verification Wave
- `m2_rev_1_primary` (`teamwork_preview_reviewer`): Primary Reviewer (full-suite checks + spec audit)
- `m2_rev_2_contracts_cli` (`teamwork_preview_reviewer`): Secondary Reviewer (contracts, WASM safety, CLI audit)
- `m2_chal_1_docx_atomicity` (`teamwork_preview_challenger`): Challenger 1 (DOCX atomicity, immutability, WASM leak stress)
- `m2_chal_2_pdf_priordraft` (`teamwork_preview_challenger`): Challenger 2 (PDF ingest edge cases, fallback, CLI probes)
- `m2_auditor_1` (`teamwork_preview_auditor`): Forensic Auditor (intermediate milestone audit — M2)
