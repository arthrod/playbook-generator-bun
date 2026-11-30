# Reviewer 2 (Iteration 2 — Contract & Protocol Reviewer) — E2E Testing Track Review

## Verification Performed

1. Read `.agents/teamwork/ORIGINAL_REQUEST.md`, `PROJECT.md`, `shared/types.ts`, `.agents/teamwork/sub_orch_e2e_track/GATE_STATUS.md`, and `iter1_reviewer_2/handoff.md`.
2. Independently ran `bun test tests/e2e/self-test.test.ts`:
   - Result: **14 pass, 0 fail** (155 `expect()` calls, 285ms), including all 5 new regression tests (a)–(e).
3. Independently ran `bun x tsc --noEmit`:
   - Result: **0 errors** (exit code 0).
4. Inspected all in-scope E2E files against `PROJECT.md` and `shared/types.ts`:
   - `tests/e2e/harness.ts`
   - `tests/e2e/mock-openrouter-server.ts`
   - `tests/e2e/tier1-features.test.ts`
   - `tests/e2e/tier2-boundaries.test.ts`
   - `tests/e2e/tier3-combinations.test.ts`
   - `tests/e2e/tier4-scenarios.test.ts`
   - `tests/e2e/self-test.test.ts`

---

## Resolution Verification (Iteration 1 Findings + Hardening Notes)

1. **`PlaybookRecord` & `PlaybookRule` wire payloads match `shared/types.ts` — RESOLVED**
   - `tests/e2e/harness.ts:11-56`: `AlternatePositionDto` (`{ rank, text, risk }`), `PlaybookRuleDto` (`id`, `topic`, `preferred`, `alternates`, `avoid`, `risk`, `sample_language`, `escalate_when`, `source_quote`, `raise_mode`, `confidence`, `rationale`), `PlaybookBriefDto`, and `PlaybookRecordDto` (`name`, `brief`, `rules`, `summary`, `ai_notes`, `source_excerpt`, `source_filename: string | null`, `agreement_type?: string`, `party_vocabulary?: string`, `vault_only?: boolean`) match `shared/types.ts:45-109`.
   - `tests/e2e/tier1-features.test.ts:348-396` (T1.9) and `tests/e2e/tier3-combinations.test.ts:138-186` (T3.4) send complete, schema-compliant `CatalogPlaybook` payloads.
   - `tests/e2e/mock-openrouter-server.ts:711-741` (`buildExistingRoutePayload("extract")`) returns a compliant `ExtractResponse` with string `party_vocabulary`, `intent_suggestion`, `intent_suggestion_reason`, and compliant `PlaybookRule` objects (`id`, `alternates: [{ rank, text, risk }]`, `confidence`, `rationale`).

2. **`mock-openrouter-server.ts` `detectRequestKind()` & `classifyDocumentPrompt()` — RESOLVED**
   - `tests/e2e/mock-openrouter-server.ts:117-118, 151-170`: `COUNTERPARTY_TURN_REGEX` requires explicit counterparty-turn cues (avoiding false positives on bare `"counterparty"` / `"other party"`), and `summarize` properties (`general_comment`, `generalComment`, `summary`) + `/summar/i` are checked prior to `/review|edit|ops|chunk/i` on `schemaName`.
   - `tests/e2e/mock-openrouter-server.ts:189-377`: `extractDocumentSectionForClassification()` strips catalog entries containing `pb-*` IDs and isolates the document section; `classifyDocumentPrompt()` matches primary title/domain cues before secondary `"confidential information"`.
   - `tests/e2e/mock-openrouter-server.ts:391-533`: `extractParagraphsFromPrompt()` parses JSON arrays/objects independently of key order.
   - Verified by regression tests (a)–(d) in `tests/e2e/self-test.test.ts:428-678`.

3. **`T2.3` partial-chunk fault injection poisons all retries for a specific chunk (`500` & `429`) — RESOLVED**
   - `tests/e2e/tier2-boundaries.test.ts:103-124`: fingerprints each `review_chunk` request by its user message content, locks `poisonedChunkKey` on the 2nd distinct chunk (`seenChunks.size === 2`), and returns `faultStatus` (`500` and `429`) on every retry of that chunk so OpenAI SDK retries are exhausted and a chunk warning is genuinely triggered.

4. **`T4.3` `/shared/processing_types.ts` check — RESOLVED**
   - `tests/e2e/tier4-scenarios.test.ts:188-210`: asserts HTTP `200` and `javascript` MIME type on `/shared/processing_types.ts` with `requireNonEmpty: false`, avoiding false failure from `Bun.Transpiler` type erasure while still requiring non-empty bodies on runtime assets (`/`, `/frontend/index.tsx`, `/frontend/processor.tsx`, `/frontend/design.css`).

5. **Hardening Note 1 (`harness.ts` `ADMIN_TOKEN` isolation) — RESOLVED**
   - `tests/e2e/harness.ts:253-254`: sets `childEnv.ADMIN_TOKEN = opts.adminToken ?? "";` so Bun's `.env` loader cannot leak a host `ADMIN_TOKEN` when omitted.

6. **Hardening Note 2 (`T1.6` & `T3.1` whitespace normalization) — RESOLVED**
   - `tests/e2e/tier1-features.test.ts:293-296` and `tests/e2e/tier3-combinations.test.ts:75-78`: both normalize whitespace (`replace(/\s+/g, " ").trim()`) when comparing DOCX comment text against `review.general_comment`.

---

## Verdict

**APPROVE**
