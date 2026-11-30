# Reviewer 1 (Primary Full-Suite Reviewer) Handoff — `iter1_reviewer_1`

## Verification Commands Executed Independently

1. **Offline E2E Self-Tests**:
   ```text
   $ bun test tests/e2e/self-test.test.ts
   9 pass, 0 fail, 102 expect() calls [184.00ms]
   ```
2. **Live OpenRouter Suite Skip Gating** (without `RUN_LIVE_OPENROUTER=1`):
   ```text
   $ bun test tests/e2e/openrouter-live.test.ts
   0 pass, 4 skip, 0 fail [64.00ms]
   ```
3. **Strict TypeScript Typecheck**:
   ```text
   $ bun x tsc --noEmit --target esnext --module esnext --moduleResolution bundler --strict --skipLibCheck --allowImportingTsExtensions tests/e2e/*.ts
   (exit code 0, zero errors)
   ```
4. **Opaque-Box Discipline & Hygiene Audit**:
   - Zero imports from `src/`, `backend/`, `frontend/`, `playbooks/`, or `shared/` across all 9 files in `tests/e2e/`.
   - Zero `: any`, `as any`, or `<any>`.
   - Zero secret logging: `loadOpenRouterKeyFromEnv()` silently reads env/`.env`, and `startTestServer()` redacts `openRouterApiKey` from startup error logs via `redactSecret()`.

---

## Coverage & Specification Audit

- **Feature Coverage (F1–F12)**: Every feature in `PROJECT.md § Feature Inventory` is covered across Tiers 1–4 (`T1.1`–`T1.12`, `T2.1`–`T2.10`, `T3.1`–`T3.4`, `T4.1`–`T4.3`).
- **Live OpenRouter Scenarios (`tests/e2e/openrouter-live.test.ts`)**: All 4 required realistic scenarios are present and cleanly gated behind `RUN_LIVE_OPENROUTER=1`:
  - `L1`: Clean NDA auto-classification + redlining + DOCX inspection + PDF preview.
  - `L2`: Counterparty-redlined draft global assessment preserving `"Counterparty Counsel"` revisions.
  - `L3`: Non-agreement legal document (`skipped_non_agreement`) and non-legal document (`rejected_not_legal`) triage with 409 on `/docx`.
  - `L4`: Text PDF upload + reconstruction (`reconstructed` warning) + redlining + PDF preview.
- **`TEST_INFRA.md` Accuracy**: Accurately documents all 9 files in `tests/e2e/`, environment variables, run commands, and the F1–F12 coverage matrix.

---

## Findings

### Blocking Issue 1: False-positive `review_chunk_counterparty` detection on clean contracts & playbooks

- **Locations**:
  - `tests/e2e/mock-openrouter-server.ts:151-157` (`detectRequestKind`)
  - `tests/e2e/mock-openrouter-server.ts:493-496` (`buildSummaryPayload`)
- **Problem**:
  `detectRequestKind()` classifies a chunk review as `"review_chunk_counterparty"` whenever the combined system + user messages match:
  ```ts
  /counterparty|other party|tracked change|existing_revisions|prior draft|global assessment|avoid.*loop|ping.?pong/i.test(combined)
  ```
  However, **clean (non-counterparty) documents and ACC playbooks routinely contain the bare words `"other party"` and `"counterparty"`**:
  - `tests/e2e/fixtures.ts:331` (`generateCleanNdaDocx()`) literally contains `"disclosed by one party (the \"Disclosing Party\") to the other party (the \"Receiving Party\")"`.
  - ACC playbooks (including `tests/e2e/tier3-combinations.test.ts:145` and `tests/e2e/tier1-features.test.ts:353,361`) literally contain `party_vocabulary: { self: ..., counterparty: ... }` and `"Counterparty demands ..."`.
- **Impact**:
  1. **Guaranteed false failures on compliant implementations**: `T1.1` (`tier1-features.test.ts:88`), `T1.8` (`tier1-features.test.ts:338`), `T2.3` (`tier2-boundaries.test.ts:107`), `T2.4` (`tier2-boundaries.test.ts:146`), and `T3.4` (`tier3-combinations.test.ts:181`) all filter on `r.detectedKind === "review_chunk"`. Because every clean NDA and every playbook with `"counterparty"` in its JSON will be misclassified as `"review_chunk_counterparty"`, those 5 tests will fail (and in `T2.3` the partial-chunk fault will never fire).
  2. **False positives on F6 verification**: `T1.5` (`tier1-features.test.ts:260`) and `T3.1` (`tier3-combinations.test.ts:65`) assert `detectedKind === "review_chunk_counterparty"`, which would pass even if the implementation forgot to inject counterparty-turn prompting!
- **Required Fix**:
  1. Narrow the counterparty-turn detector in `tests/e2e/mock-openrouter-server.ts:152-155` (and `493-496`) so it does **not** trigger on bare `"counterparty"` or `"other party"` in contract body text or playbook `party_vocabulary`. Instead, match explicit counterparty-turn / prior-draft redline framing phrases (e.g., `counterparty[- ]turn`, `counterparty response`, `made by the other party`, `other party'?s (tracked )?changes`, `prior draft`, `existing_revisions`, `global assessment`, `ping[- ]?pong`, `avoid.*loop`, `tracked changes.*counterparty|counterparty.*tracked changes`, `isCounterpartyResponse\s*[:=]\s*true`).
  2. Add a regression self-test in `tests/e2e/self-test.test.ts` that sends a **clean** NDA chunk review prompt containing `"other party"` in the paragraph text and `"counterparty"` in the playbook JSON, and asserts `detectedKind === "review_chunk"` (not `"review_chunk_counterparty"`).

### Non-Blocking Suggestion

- **`tests/e2e/mock-openrouter-server.ts:179-301` (`classifyDocumentPrompt`)**: If the M3 classifier includes the 10-playbook catalog inside the `user` message alongside the document sample, `specificRules[0]` (`pb-mutual-nda`) could match the catalog text before a non-NDA specialized agreement (e.g., Lease or Loan). Current Tiers 1–4 only auto-classify NDA, Franchise (`other_agreement`), Motion (`other_legal_document`), and Recipe (`not_a_legal_document`), where Steps 1–3 precede Step 4, so this does not break current tests, but restricting classification matching to the document-sample portion when a catalog is also present in the user message would harden it further.

---

## Verdict

**REQUEST_CHANGES**
