# E2E Test Writer (Iteration 2) Handoff — `iter2_test_writer`

## Summary of Changes

All 8 required fixes from Iteration 1 `GATE_STATUS.md` (and all blocking/hardening items from Reviewer 1, Reviewer 2, Challenger 1, and Challenger 2) were implemented strictly within `tests/e2e/`:

1. **`tests/e2e/mock-openrouter-server.ts` — `detectRequestKind()` & `buildSummaryPayload()`**:
   - Narrowed counterparty-turn detection to `COUNTERPARTY_TURN_REGEX`, matching explicit counterparty-turn / prior-draft cues (`counterparty-turn`, `counterparty response`, `isCounterpartyResponse: true`, `prior draft`, `existing_revisions`, `existing tracked changes`, `already contains tracked changes`, `global assessment`, `avoid...loop/ping-pong`, `changes/comments/revisions made by the other party`, `Counterparty Counsel`) so bare `"counterparty"` or `"other party"` in clean NDAs and ACC playbook rules stay `"review_chunk"`.
   - Checked `summarize` schema properties (`general_comment`, `generalComment`, `summary`) and `/summar/i.test(schemaName)` (when `!hasOpsProp`) **before** `/review|edit|ops|chunk/i.test(schemaName)`, so schemas like `ReviewSummary` with `{ summary }` route to `"summarize"`.
   - Added `normalizeOpsForSchema()` so strict JSON schemas requiring nullable `newText` / `ruleId` fields on `comment` ops receive `null` instead of omitted keys.
   - Aligned `buildExistingRoutePayload("extract")` with `shared/types.ts` (`party_vocabulary` as string, `summary`, `ai_notes`, `intent_suggestion`, `intent_suggestion_reason`, and full `PlaybookRule` objects).

2. **`tests/e2e/mock-openrouter-server.ts` — `classifyDocumentPrompt()`**:
   - Added `extractDocumentSectionForClassification()` to isolate explicit document sample/excerpt sections (while preserving `filename:` lines) and strip catalog entries referencing `pb-*` playbook IDs.
   - Split specialized playbook patterns into `primary` (explicit agreement titles / domain cues) and `secondary` (generic `"confidential information"` for NDA), matching `primary` in the document header/first 320 chars first, then `primary` across the document body, then `secondary` as fallback. A SaaS MSA containing `"Confidential Information"` alongside the full 10-playbook catalog now classifies as `pb-saas-msa`.

3. **`tests/e2e/mock-openrouter-server.ts` — `extractParagraphsFromPrompt()`**:
   - Upgraded Strategy 1 to parse JSON arrays/objects (direct JSON, fenced JSON blocks, and balanced `[...]` / `{...}` blocks embedded in prose) via `JSON.parse` with recursive extraction of `{ id | paragraphId, text }` regardless of key order (e.g., `[{"index":0,"id":"p1","sectionPath":["1. Security"],"text":"..."}]`), plus a key-order-independent regex fallback and existing `<!-- p1 -->` / `[p1]` fallbacks.

4. **`PlaybookRecord` & `PlaybookRule` Wire Shape (`tests/e2e/harness.ts`, `tests/e2e/tier1-features.test.ts`, `tests/e2e/tier3-combinations.test.ts`)**:
   - Updated local opaque-box DTOs (`AlternatePositionDto`, `PlaybookRuleDto`, `PlaybookBriefDto`, `PlaybookRecordDto`) in `tests/e2e/harness.ts` to match `shared/types.ts` exactly (`name`, `brief`, `summary`, `ai_notes`, `source_excerpt`, `source_filename`, `party_vocabulary?: string`, and `rules` with `id`, `alternates: Array<{ rank, text, risk }>`, `confidence`, `rationale`).
   - Updated custom playbook POST payloads in `T1.9` (`tier1-features.test.ts`) and `T3.4` (`tier3-combinations.test.ts`) to send complete, valid `PlaybookRecord` payloads.

5. **`tests/e2e/tier2-boundaries.test.ts` — `T2.3` Partial Chunk Failure**:
   - Replaced the single-request `chunkSeen === 2` counter with distinct-chunk user-prompt fingerprinting (`seenChunks` + `poisonedChunkKey`) so ALL retry attempts (including OpenAI SDK default `maxRetries: 2`) for the poisoned chunk receive the injected `500` or `429` status while sibling chunks succeed.

6. **`tests/e2e/tier4-scenarios.test.ts` — `T4.3` Asset Check**:
   - Added `requireNonEmpty` to `assetChecks` so `/shared/processing_types.ts` asserts HTTP `200` and `javascript` MIME type without asserting `text.length > 0` (since `Bun.Transpiler` erases pure TS interfaces to `""`), while preserving non-empty checks on `/`, `/frontend/index.tsx`, `/frontend/processor.tsx`, and `/frontend/design.css`.

7. **Hardening Fixes**:
   - `tests/e2e/fixtures.ts`: fixed `<w:t>` regex in `inspectDocxZip()` to `/<w:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/w:t>/g` to safely ignore self-closing `<w:t/>` tags; added a second standalone `<w:ins>` in paragraph 3 of `generateCounterpartyRedlinedDocx()` so both replacement and standalone insertion are exercised.
   - `tests/e2e/tier1-features.test.ts`: updated `T1.4b` to assert `changeCount >= 1`; normalized whitespace (`replace(/\s+/g, " ").trim()`) when comparing `comments[0].text` with `review.general_comment` in `T1.6` (and `T3.1` in `tier3-combinations.test.ts`).
   - `tests/e2e/harness.ts`: explicitly set `childEnv.ADMIN_TOKEN = opts.adminToken ?? ""` so a repo `.env` cannot leak `ADMIN_TOKEN`; extended `assertStrictJsonSchema()` to recurse into `anyOf` / `oneOf` / `$defs` and check `additionalProperties: false` on all `type: "object"` nodes.

8. **`tests/e2e/self-test.test.ts` — Regression Self-Tests**:
   - Added 5 regression tests (`regression (a)` through `regression (e)`) covering:
     - (a) Classifier with full 10-playbook catalog in user message + SaaS MSA containing `"Confidential Information"` → `pb-saas-msa`, plus all 13 categories with embedded catalog.
     - (b) Clean NDA chunk review with `"other party"` and playbook `"counterparty"` → `"review_chunk"`.
     - (c) `ReviewSummary` schema with `{ summary }` → `"summarize"` returning `{ summary }`.
     - (d) JSON paragraph array `[{"index":0,"id":"p1","sectionPath":["1. Security"],"text":"..."}]` → extracts `"p1"` and exact-once anchor.
     - (e) `inspectDocxZip()` ignoring self-closing `<w:t/>` inside `<w:comment>`.

## Modified Files
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/harness.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/fixtures.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/tier1-features.test.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/tier2-boundaries.test.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/tier3-combinations.test.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/tier4-scenarios.test.ts`
- `/home/antigravity/jandira-tech/playbook-generator/tests/e2e/self-test.test.ts`

Zero files outside `tests/e2e/` and this handoff were modified. Zero internal implementation modules were imported. Zero `: any` types were used. Zero secrets were printed or logged.

## Verification Commands & Exact Outputs

### 1. Offline Self-Tests
```text
$ bun test tests/e2e/self-test.test.ts
bun test v1.2.14 (6a363a38)

tests/e2e/self-test.test.ts:
(pass) E2E Test Infrastructure Self-Tests (Offline) > fixtures: clean NDA, other-agreement, non-agreement-legal, not-legal, and multi-chunk DOCX are valid OOXML ZIPs [7.40ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > fixtures: counterparty-redlined DOCX contains w:ins, w:del, and word/comments.xml by Counterparty Counsel [0.71ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > fixtures: inspectDocxZip parses both STORE (method 0) and DEFLATE (method 8) ZIP archives [3.68ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > fixtures: text.pdf and scanned.pdf are valid PDF 1.4 documents with/without text operators [0.67ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > mock-openrouter: health, models, both /v1/chat/completions and /chat/completions, and header recording [6.92ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > mock-openrouter: accurately discriminates all 13 classification routes [6.70ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > mock-openrouter: extracts strictly unique anchors and detects counterparty-turn prompts [3.22ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > mock-openrouter: tracks maxInFlight concurrency and honors fault injection [88.97ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > harness: assertStrictJsonSchema validates strict mode requirements [0.62ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > regression (a): classifier with full 10-playbook catalog in user message classifies SaaS MSA with Confidential Information and all 13 categories accurately [14.38ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > regression (b): clean NDA chunk review with 'other party' and playbook 'counterparty' stays review_chunk [1.32ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > regression (c): ReviewSummary schema with { summary } routes to summarize, not review_chunk [1.13ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > regression (d): JSON paragraph array with keys preceding 'id' extracts real paragraphId and exact-once anchor [0.96ms]
(pass) E2E Test Infrastructure Self-Tests (Offline) > regression (e): inspectDocxZip ignores self-closing <w:t/> tags inside comments [0.43ms]

 14 pass
 0 fail
 155 expect() calls
Ran 14 tests across 1 files. [214.00ms]
```

### 2. Strict TypeScript Typecheck
```text
$ bun x tsc --noEmit --target esnext --module esnext --moduleResolution bundler --strict --skipLibCheck --allowImportingTsExtensions tests/e2e/*.ts
(exit code 0, no output)
```

### 3. Live OpenRouter Skip Gate
```text
$ bun test tests/e2e/openrouter-live.test.ts
bun test v1.2.14 (6a363a38)

tests/e2e/openrouter-live.test.ts:
(skip) Live OpenRouter E2E Scenarios (L1–L4) > L1: Clean NDA auto-classification, redlining, DOCX inspection, and PDF preview against real OpenRouter
(skip) Live OpenRouter E2E Scenarios (L1–L4) > L2: Counterparty-redlined draft global assessment preserves Counterparty Counsel revisions against real OpenRouter
(skip) Live OpenRouter E2E Scenarios (L1–L4) > L3: Non-agreement legal document and non-legal document triage against real OpenRouter
(skip) Live OpenRouter E2E Scenarios (L1–L4) > L4: PDF upload, reconstruction, redlining, and preview against real OpenRouter

 0 pass
 4 skip
 0 fail
Ran 4 tests across 1 files. [93.00ms]
```
