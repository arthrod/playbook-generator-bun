# Reviewer 2 (Contract & Protocol Reviewer) — E2E Testing Track Review

## Verification Performed

1. Read `.agents/teamwork/ORIGINAL_REQUEST.md` and `PROJECT.md` (`§ Interface Contracts`, `§ SQLite Schema`, `§ HTTP API Contracts`, `§ CLI Script Contract`).
2. Independently ran `bun test tests/e2e/self-test.test.ts`:
   - Result: **9 pass, 0 fail** (102 `expect()` calls, 187ms).
3. Deep-reviewed:
   - `tests/e2e/harness.ts`
   - `tests/e2e/mock-openrouter-server.ts`
   - `tests/e2e/fixtures.ts`
   - `tests/e2e/tier1-features.test.ts`
   - `tests/e2e/tier2-boundaries.test.ts`
   - `tests/e2e/tier3-combinations.test.ts`
   - `tests/e2e/tier4-scenarios.test.ts`
   - `tests/e2e/openrouter-live.test.ts`
   - Cross-checked against `shared/types.ts`, `backend/index.http.tsx`, `backend/bun_shim.ts`, and `frontend/index.html`.
4. Empirically verified `Bun.Transpiler({ loader: "tsx", target: "browser" })` output on `shared/processing_types.ts` (`LEN: 0 ""`).

---

## Contract & Protocol Assessment

### What Is Strong
- **HTTP Endpoints & Status Codes**: All endpoints in `PROJECT.md § HTTP API Contracts` (`POST /api/reviews` `202`/`400`, `GET /api/reviews` `200`, `GET /api/reviews/:id` `200`/`404`, `GET /api/reviews/:id/docx` `200`/`409`/`404`, `GET /api/reviews/:id/preview.pdf` `200`/`409`/`404`, `GET /api/processing/playbooks` `200`, `GET /api/processing/playbooks/:id` `200`/`404`, `POST /api/processing/playbooks` `201`/`400`, plus existing `/api/mode`, `/api/demo-playbook`, `/api/help`, `/api/playbooks` `503`/`401`/`200`) are accurately covered.
- **Core Wire DTOs**: `ReviewRecord`, `ClassificationResult`, `PriorDraftAssessment`, `EditOp`, `ExistingChangeSummary`, `ExistingCommentSummary`, and `CatalogPlaybook` top-level fields in `harness.ts` match `PROJECT.md § Interface Contracts`.
- **CLI Contract**: `T1.4a/b/c` and `T2.8` accurately verify `bun run scripts/assess-prior-draft.ts <file>` exit codes, stdout JSON (`PriorDraftAssessment`), and stderr on error.
- **Implementation Resilience**: `harness.ts` sets both `OPENROUTER_BASE_URL` & `OPENAI_BASE_URL`, `OPENROUTER_API_KEY` & `OPENAI_API_KEY`, and `PLAYBOOK_DB_PATH` & `SQLITE_DB_PATH`; `mock-openrouter-server.ts` accepts both `/v1/chat/completions` & `/chat/completions`, handles both JSON-schema and plain-text `summarize` responses, and accepts `ops`/`operations`/`edits` keys; tests accept both `pb-universal-other` and `default-best-practices`.
- **Secret Hygiene**: `harness.ts` redacts `openRouterApiKey` from startup error logs and never prints secret values.

---

## Blocking Issues (`REQUEST_CHANGES`)

### 1. `CatalogPlaybook.record` / `PlaybookRule` payload mismatch in `harness.ts`, `T1.9`, and `T3.4`
- **Locations**:
  - `tests/e2e/harness.ts:11-28` (`PlaybookRuleDto`, `PlaybookRecordDto`)
  - `tests/e2e/tier1-features.test.ts:345-368` (T1.9)
  - `tests/e2e/tier3-combinations.test.ts:137-160` (T3.4)
  - `tests/e2e/mock-openrouter-server.ts:521-539` (`buildExistingRoutePayload("extract")`)
- **Contract**: `PROJECT.md § Interface Contracts` specifies `CatalogPlaybook.record: PlaybookRecord` imported from `shared/types.ts`. In `shared/types.ts:45-109`:
  - `PlaybookRecord` requires `name: string`, `brief: PlaybookBrief`, `rules: PlaybookRule[]`, `summary: string`, `ai_notes: string`, `source_excerpt: string`, `source_filename: string | null`, and defines `party_vocabulary?: string` (a **string**, not `Record<string, string>`).
  - `PlaybookRule` requires `id: string`, `alternates: Array<{ rank: number; text: string; risk: "green" | "yellow" | "red" }>` (not `string[]`), `confidence: number`, and `rationale: string`.
- **Impact**: T1.9 and T3.4 POST an incomplete, wrong-typed `record` (`party_vocabulary` as an object, `alternates` as `string[]`, missing `name`, `brief`, `summary`, `ai_notes`, `source_excerpt`, `source_filename`, `rule.id`, `rule.confidence`, `rule.rationale`) to `POST /api/processing/playbooks` and assert `201`. A compliant M4 implementation that validates `body.record` with `assertPlaybookRecord` (or strict `PlaybookRecord` validation) will reject this with `400`, causing false failures in T1.9 and T3.4.
- **Required Fix**: Align `PlaybookRuleDto` and `PlaybookRecordDto` in `harness.ts` with `shared/types.ts`, and send valid `PlaybookRecord` objects in T1.9 and T3.4 (and in `mock-openrouter-server.ts:521-539`).

### 2. `mock-openrouter-server.ts` `detectRequestKind()` has two misclassification bugs
- **Location 2a**: `tests/e2e/mock-openrouter-server.ts:152-156`
  - The `isCounterparty` regex matches bare `counterparty` and `tracked change` anywhere in `combined`:
    ```ts
    /counterparty|other party|tracked change|existing_revisions|prior draft|global assessment|avoid.*loop|ping.?pong/i
    ```
  - Almost every ACC playbook rule contains the word `"counterparty"` (e.g., `escalate_when: "Counterparty requests..."`, `party_vocabulary`), and clean-document prompts may also state `"no tracked changes"`.
  - When a clean document's chunk call is misclassified as `review_chunk_counterparty`, **T1.1 (`tier1-features.test.ts:88`), T1.8 (`tier1-features.test.ts:338`), T2.3 (`tier2-boundaries.test.ts:107`), T2.4 (`tier2-boundaries.test.ts:146`), and T3.4 (`tier3-combinations.test.ts:181`)** all break because they filter strictly for `detectedKind === "review_chunk"`.
  - **Required Fix**: Match positive counterparty-turn prompt cues (e.g., `counterparty[- ]turn|counterparty response|isCounterpartyResponse.*true|prior[- ]draft.*response|existing tracked changes|global assessment|avoid.*loop|ping.?pong|other party.*(?:made|inserted|deleted|commented)|Counterparty Counsel`) rather than bare `counterparty` or `tracked change`.
- **Location 2b**: `tests/e2e/mock-openrouter-server.ts:151` vs `160-169`
  - Step 3 checks `/review|edit|ops|chunk/i.test(schemaName)` **before** step 4 checks `summarize` (`general_comment`, `generalComment`, `summary`). If M3 names its summary JSON schema `"ReviewSummary"` or `"review_summary"`, it matches `/review/i` in step 3 and is misclassified as `review_chunk`, returning `{"ops": [...]}` instead of a summary.
  - **Required Fix**: Check `summarize` schema properties (`general_comment`, `generalComment`, `summary`) and `/summar/i.test(schemaName)` **before** the `/review|edit|ops|chunk/i` fallback.

### 3. `mock-openrouter-server.ts` `classifyDocumentPrompt()` breaks when the 10-playbook catalog is in the user message
- **Location**: `tests/e2e/mock-openrouter-server.ts:179-301`
- **Issue**: `LlmProvider.classifyDocument(docSample, filename, catalog)` sends all 10 playbook titles/descriptions to the LLM (typically in the user message). `classifyDocumentPrompt` scans the entire `userMessagesText` in order, starting with `pb-mutual-nda` (`/mutual non-disclosure|non-disclosure agreement|confidential information|\bnda\b/`). Because the catalog listing itself contains `"Mutual Non-Disclosure Agreement"`, any document belonging to the other 9 specialized playbooks (SaaS MSA, Lease, Employment, Loan, DPA, Software License, Consulting, Vendor Supply, M&A) will match `pb-mutual-nda` from the catalog instead of its own content.
- **Required Fix**: Strip catalog lines (e.g., lines containing `pb-` playbook IDs or a catalog section) before running `specificRules`, or extract/prioritize the document sample/filename section.

### 4. `T2.3` partial-chunk fault injection will be transparently absorbed by OpenAI SDK default retries (`maxRetries: 2`)
- **Location**: `tests/e2e/tier2-boundaries.test.ts:105-124`
- **Issue**: `failWhere` fails only the single request where `chunkSeen === 2` with HTTP `500` or `429`, then asserts `expect(review.warnings.length).toBeGreaterThanOrEqual(1)`. The official `openai` SDK automatically retries HTTP `500` and `429` up to 2 times by default (`maxRetries = 2`). On retry, `chunkSeen` increments to `3`, so the mock returns `200`, the chunk succeeds transparently, `review.warnings` is empty, and line 124 false-fails.
- **Required Fix**: Fail **all** attempts for one specific chunk (e.g., identify the 2nd distinct chunk by a content marker such as `MSA-030` or the user prompt text of the first failing chunk and return `faultStatus` for every retry of that same chunk) so SDK retries are exhausted and the pipeline genuinely records a partial-chunk warning while other chunks succeed.

### 5. `T4.3` guaranteed false-failure asserting non-empty body on `/shared/processing_types.ts`
- **Location**: `tests/e2e/tier4-scenarios.test.ts:193, 201-202`
- **Issue**: `backend/bun_shim.ts:129-135` transpiles `.ts` files with `Bun.Transpiler({ loader: "tsx", target: "browser" })`. Because `shared/processing_types.ts` is a pure types/interfaces file (`PROJECT.md:27`), TypeScript erasure produces `""` (length `0`). Empirically verified: `Bun.Transpiler.transformSync(readFileSync("shared/processing_types.ts", "utf-8")).length === 0`. T4.3 asserts `expect(text.length).toBeGreaterThan(0)`, which will always fail.
- **Required Fix**: Either assert `text.length > 0` on a runtime-bearing shared module (e.g., `/shared/catalog.ts`) or allow empty transpiled output (`text.length >= 0`) for type-only `/shared/processing_types.ts`.

---

## Non-Blocking Hardening Recommendations

1. **`tests/e2e/harness.ts:203`**: Deleting `childEnv.ADMIN_TOKEN` allows Bun's automatic `.env` loader in `REPO_ROOT` to repopulate `ADMIN_TOKEN` if the host `.env` defines one, which would break T2.9's `503` unconfigured-admin assertion. Setting `childEnv.ADMIN_TOKEN = ""` when `opts.adminToken === undefined` prevents `.env` leakage (as `persistenceEnabled` checks `Boolean(token?.trim())`).
2. **`tests/e2e/tier1-features.test.ts:293`**: Normalizing whitespace (`replace(/\s+/g, " ").trim()`) when comparing `inspected.comments[0].text` to `review.general_comment` avoids false failures if a general comment contains multiple paragraphs/newlines (`inspectDocxZip` joins `<w:t>` runs without inserting spaces between `<w:p>` elements).

---

## Verdict

**REQUEST_CHANGES**
