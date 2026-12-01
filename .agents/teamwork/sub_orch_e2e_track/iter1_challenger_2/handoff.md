# Challenger 2 Handoff — Mock OpenRouter Server & E2E Harness Audit

## Scope
Empirically probed:
- [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts) using the real `openai` SDK (`node_modules/openai`) pointed at `mock.baseUrl`.
- [`tests/e2e/harness.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/harness.ts) (`assertStrictJsonSchema`, `loadOpenRouterKeyFromEnv`, `startTestServer`, `waitForReview`).

All probes were executed in an isolated `/tmp/challenger-e2e-2` directory (cleaned up afterward) with zero modifications to the repository working tree and zero secret values logged.

---

## Probe Matrix Summary

| Area | Probe | Result | Notes |
|------|-------|--------|-------|
| 1(a) | 13-way classification (isolated doc text) | PASS | All 13 categories matched (`10` playbooks + `other_agreement` + `other_legal_document` + `not_a_legal_document`) |
| 1(a) | **Adversarial: Catalog included in user message** | **FAIL** | Commercial Lease misclassified as `pb-mutual-nda` |
| 1(a) | **Adversarial: SaaS MSA containing "Confidential Information" clause** | **FAIL** | SaaS MSA misclassified as `pb-mutual-nda` |
| 1(b) | Chunk review: JSON `[{"id","text"}]`, `[p1] ...`, `<!-- p1 -->\n...` | PASS | Returned anchors are exact-once substrings of referenced paragraphs |
| 1(b) | **Adversarial: JSON paragraph with `index` before `id`** | **FAIL** | Strategy 1 regex fails; returns `paragraphId: "p0"` + `__NONEXISTENT_ANCHOR_NO_PARAGRAPHS__` |
| 1(b) | **Adversarial: Standard review prompt mentioning `"counterparty"` in playbook rules** | **FAIL** | Misclassified as `review_chunk_counterparty` instead of `review_chunk` |
| 1(c) | Counterparty-turn chunk review | PASS | `detectedKind === "review_chunk_counterparty"`, global-assessment/anti-ping-pong language in comments |
| 1(d) | Summarize: `{ general_comment }` schema + free-text | PASS | `detectedKind === "summarize"`, valid structured and plain-text outputs |
| 1(d) | **Adversarial: Summarize with schema named `ReviewSummary` (`{ summary }`)** | **FAIL** | Misclassified as `review_chunk`; returned `{ ops: [...] }` instead of `{ summary: "..." }` |
| 1(e) | Concurrent burst of 6 requests (`setDelayMs(60)`) + `reset()` | PASS | `maxInFlight === 6`, `reset()` clears requests, `maxInFlight`, delay, auth, and all fault rules |
| 1(f) | Fault injection (`failNext`, `failWhere`, `injectInvalidAnchor`, `injectAllInvalidOps`, `setAuthRequired`) | PASS | All 5 fault modes behave as specified with the real `openai` SDK |
| 2(a) | `assertStrictJsonSchema` (missing `required`, missing `additionalProperties: false`, nested array items) | PASS | Catches top-level and nested violations (minor gap: does not recurse into `anyOf`/`oneOf`/`$defs` or `type: "object"` without `properties`) |
| 2(b) | `loadOpenRouterKeyFromEnv` / `loadOpenRouterModelFromEnv` | PASS | Loads key silently (length verified, value never logged); trims env override cleanly |
| 2(c) | `startTestServer` & `waitForReview` lifecycle | PASS | Server starts cleanly, `/api/mode` returns 200, `stop()` releases port (verified by immediate rebind), deletes `tmpDir`, and is idempotent; `waitForReview` polls to completion and times out cleanly |

---

## Reproducible Findings (Must Fix Before Passing)

### Finding 1 [CRITICAL] — `classifyDocumentPrompt` misclassifies non-NDA contracts when the 10-playbook catalog or a "Confidential Information" clause appears in the prompt
- **Location**: [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L179-L291)
- **Root Cause**:
  1. `classifyDocumentPrompt` scans the entire `userMessagesText` in fixed array order starting with `pb-mutual-nda` (`/mutual non-disclosure|non-disclosure agreement|confidential information|\bnda\b/`).
  2. When the real classifier sends the 10-playbook catalog inside the user message (standard practice for `classifyDocument(docSample, filename, catalog)`), the catalog itself contains `"Mutual Non-Disclosure Agreement"`, so every agreement (lease, SaaS, loan, employment, etc.) matches `pb-mutual-nda` first.
  3. Even if the catalog is placed in the `system` message, almost every real commercial contract (SaaS MSA, Employment, Consulting, Loan, M&A APA) contains a `"Confidential Information"` clause, which matches `specificRules[0]` (`pb-mutual-nda`) before its actual agreement type is checked.
- **Empirical Evidence**:
  - Commercial Lease with catalog in user message → returned `matched_playbook / pb-mutual-nda` (expected `pb-commercial-lease`).
  - `MASTER SERVICES AGREEMENT (SaaS)` with a `Section 5. Confidential Information` paragraph → returned `matched_playbook / pb-mutual-nda` (expected `pb-saas-msa`).
- **Fix Direction**:
  - Strip or isolate the document excerpt/filename section from any catalog listing before matching (or score keyword matches across the document section only, rather than first-match-wins across the full user message).
  - Do not let generic `"confidential information"` override explicit agreement titles (`master services agreement`, `commercial lease`, `employment agreement`, `loan agreement`, `asset purchase agreement`, etc.); check specific agreement titles/primary cues before generic confidentiality wording, or rank by strongest/title match.

### Finding 2 [CRITICAL] — `detectRequestKind` & `buildSummaryPayload` false-positive on standard reviews because ACC playbooks contain the word `"counterparty"`
- **Location**: [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L152-L156) and [`L493-L496`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L493-L496)
- **Root Cause**:
  ```ts
  const isCounterparty =
    /counterparty|other party|tracked change|existing_revisions|prior draft|global assessment|avoid.*loop|ping.?pong/i.test(
      combined,
    );
  ```
  Every ACC playbook in this project includes `party_vocabulary.counterparty` and rule text such as `escalate_when: "Counterparty requests ..."` (even `mock-openrouter-server.ts` line 532 uses `"Counterparty requests survival longer than 5 years."`). Because `combined` includes the playbook prompt, **every** standard (non-counterparty) `reviewChunk` and `summarize` call will match `/counterparty/i` and be misclassified as `review_chunk_counterparty`!
- **Empirical Evidence**:
  - Standard `reviewChunk` with system prompt `"Review clauses. Playbook rule: escalate_when: Counterparty requests liability cap below 12 months."` → `detectedKind === "review_chunk_counterparty"` (expected `"review_chunk"`).
- **Fix Direction**:
  - Match explicit counterparty-turn / prior-draft signals rather than the bare word `counterparty` or `other party` (e.g., `counterparty[- ]turn|counterparty response|isCounterpartyResponse\s*:\s*true|tracked changes?|existing revisions|prior draft|avoid.*loop|ping.?pong|global(ly)? assess|changes.*made by the other party|comments.*made by the other party`).

### Finding 3 [HIGH] — `detectRequestKind` misclassifies `summarize` schemas whose name contains `"review"` (e.g., `ReviewSummary`) as `review_chunk`
- **Location**: [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L148-L169)
- **Root Cause**:
  Step 3 (`review_chunk`) runs before Step 4 (`summarize`) and triggers on `/review|edit|ops|chunk/i.test(schemaName)` even when `hasOpsProp` is `false` and `propKeys` contains `"summary"` or `"general_comment"`.
- **Empirical Evidence**:
  - Request with `json_schema: { name: "ReviewSummary", strict: true, schema: { properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false } }` → `detectedKind === "review_chunk"`, response payload `{"ops":[...]}` (missing `summary`!).
- **Fix Direction**:
  - Check explicit `summarize` schema properties (`general_comment`, `generalComment`, `summary`) BEFORE falling back to `/review|edit|ops|chunk/i.test(schemaName)` for `review_chunk` (or require `hasOpsProp` or non-summary schema name).

### Finding 4 [MEDIUM-HIGH] — `extractParagraphsFromPrompt` Strategy 1 fails when JSON paragraph objects have any key before `"id"` (e.g., `index` or `sectionPath`) or `"text"` before `"id"`
- **Location**: [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L319-L328)
- **Root Cause**:
  `jsonObjRegex` anchors `"id"` immediately after `{` (`\{\s*"id"\s*:\s*"([^"]+)"[^{}]*?"text"\s*:\s*"..."`). If the implementation serializes `Paragraph` with `{ index: 0, id: "p1", text: "..." }` or `{ text: "...", id: "p1" }`, Strategy 1 matches nothing and `buildReviewOps` falls back to `paragraphId: "p0"` with `__NONEXISTENT_ANCHOR_NO_PARAGRAPHS__`.
- **Empirical Evidence**:
  - User prompt `[{"index":0,"id":"p1","sectionPath":["1. Term"],"text":"..."}]` → returned `paragraphId: "p0"`, `anchor: "__NONEXISTENT_ANCHOR_NO_PARAGRAPHS__"`.
- **Fix Direction**:
  - Attempt `JSON.parse` on JSON array/object blocks in the prompt first (or match `{...}` objects and extract `"id"` / `"paragraphId"` and `"text"` regardless of key order).

### Non-Blocking Notes (Worth Fixing While Touching These Files)
1. **Strict-schema nullable fields on `comment` ops** (`mock-openrouter-server.ts` lines 464–470, 424–429): `buildReviewOps` omits `newText` (and `ruleId` in `forceAllInvalid`). If the app's strict JSON schema marks `newText: { type: ["string", "null"] }` and `ruleId: { type: ["string", "null"] }` as `required` and validates returned JSON strictly, emitting `newText: null` (when `op === "comment"`) when present in `responseFormat.json_schema.schema` avoids spurious validation failures.
2. **`assertStrictJsonSchema` recursion** (`harness.ts` lines 469–489): Does not recurse into `anyOf` / `oneOf` / `$defs` or flag `{ type: "object" }` without `properties` missing `additionalProperties: false`.

---

## Verdict
**FAIL** — 4 reproducible high-impact bugs in [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts) (Findings 1–4) will cause false failures or false classifications when the real processing pipeline runs against the mock server. [`tests/e2e/harness.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/harness.ts) passed all core lifecycle, env-loading, and strict-schema checks (with minor non-blocking edge-case notes).
