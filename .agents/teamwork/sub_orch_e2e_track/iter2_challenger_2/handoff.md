# Challenger 2 Handoff (Iteration 2) — Mock OpenRouter Server & E2E Harness Re-Verification

## Scope
Re-ran all 4 previously failing empirical probes against [`tests/e2e/mock-openrouter-server.ts`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts) using the real `openai` SDK pointed at `mock.baseUrl`, plus verified nested strict-schema recursion in [`assertStrictJsonSchema`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/harness.ts#L496-L535).

All probes ran in an isolated `/tmp/challenger-e2e-iter2-2` directory (cleaned up afterward), with zero repository working-tree modifications and zero secrets printed or logged.

---

## Probe Results

| Probe | Scenario | Result | Observed Evidence |
|---|---|---|---|
| **Probe 1 (bulleted catalog)** | All 13 categories with full 10-playbook catalog embedded as bullets in `user` message (including SaaS MSA containing a `"Confidential Information"` clause) | **PASS** | 13/13 exact matches (`10` specialized playbook IDs, `other_agreement`/`null`, `other_legal_document`/`null`, `not_a_legal_document`/`null`) |
| **Probe 1 (JSON catalog)** | All 13 categories with full 10-playbook catalog embedded as pretty-printed JSON in `user` message | **PASS** | 13/13 exact matches |
| **Probe 2a (standard review)** | `review_chunk` with clean NDA text (`"other party"`) + ACC playbook JSON (`party_vocabulary`, `escalate_when: "Counterparty requests..."`) | **PASS** | `detectedKind === "review_chunk"` (not `"review_chunk_counterparty"`) |
| **Probe 2b (counterparty-turn)** | Actual counterparty-turn prompt with tracked changes/comments made by the other party and global-assessment instructions | **PASS** | `detectedKind === "review_chunk_counterparty"`, op comment includes global-assessment & anti-ping-pong language |
| **Probe 3 (`ReviewSummary`)** | `summarize` request with `json_schema.name = "ReviewSummary"` and `{ summary: string }` | **PASS** | `detectedKind === "summarize"`, valid JSON with exact keys `["summary"]` |
| **Probe 4 (key-order JSON)** | `review_chunk` with `[{"index":0,"id":"p1","sectionPath":["1"],"text":"..."}]` | **PASS** | Returned `paragraphId === "p1"`, exact-once anchor `"The Receiving Party shall"`, plus strict-schema required nullable keys (`newText`, `ruleId`) |
| **Probe 5 (`assertStrictJsonSchema`)** | Nested violations in `$defs` (missing `required`, missing `additionalProperties: false`), `anyOf` (missing `additionalProperties: false`), `oneOf` (missing `required`), plus valid nested schema | **PASS** | All 4 invalid schemas threw with exact JSONPath errors (`$.$defs.Item`, `$.payload.anyOf[1]`, `$.choice.oneOf[0]`); valid schema passed |

---

## Non-Blocking Advisory Note
- **DPA recital referencing "Master Services Agreement"**: In [`classifyDocumentPrompt`](file:///home/antigravity/jandira-tech/playbook-generator/tests/e2e/mock-openrouter-server.ts#L339-L350), Pass A iterates `specificRules` in fixed array order (`pb-saas-msa` before `pb-dpa`). If a Data Processing Addendum's opening 320 characters say `"DATA PROCESSING ADDENDUM\nThis Data Processing Addendum supplements the Master Services Agreement..."`, Pass A returns `pb-saas-msa` instead of `pb-dpa`. Selecting the rule whose primary match occurs earliest in `headerLower` would eliminate this edge case if such a fixture is added later.

---

## Verdict
**PASS**
