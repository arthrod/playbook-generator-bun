# Explorer 2 Handoff — Opaque-Box E2E Test Architecture

**Track:** E2E Testing Track (`tests/e2e/`)
**Repo:** `/home/antigravity/jandira-tech/playbook-generator` (branch `feat/bun-server-setup`)
**Role:** Read-only architecture design grounded in `ORIGINAL_REQUEST.md`, `PROJECT.md`, `playbook_process.txt`, and existing codebase (`backend/index.http.tsx`, `backend/server.bun.ts`, `backend/auth.ts`, `backend/llm.ts`, `backend/bun_shim.ts`, `shared/types.ts`, `frontend/index.html`).

---

## 0. Opaque-Box Design Principles & Harness (`tests/e2e/harness.ts`)

1. **Zero internal imports**: Tests under `tests/e2e/` NEVER import from `src/`, `backend/`, or `playbooks/`. They interact with the system solely through:
   - HTTP requests to the running Bun server (`backend/server.bun.ts`)
   - CLI subprocess invocations (`bun run scripts/assess-prior-draft.ts <file>`)
   - The local Mock OpenRouter HTTP server (`tests/e2e/mock-openrouter-server.ts`)
   - Independent ZIP/XML & PDF byte inspection (`tests/e2e/fixtures.ts`)
2. **Process & DB Isolation**:
   - Each test suite spawns `bun run backend/server.bun.ts` with:
     - `PORT`: dynamically reserved free port (probe via ephemeral `Bun.serve({ port: 0 })` → close → pass `PORT`, or parse `listening on http://localhost:<port>` from stdout; polling `GET /api/mode` until 200 with 10s readiness timeout).
     - `PLAYBOOK_DB_PATH`: unique temp path (`mkdtempSync(join(tmpdir(), "pb-e2e-")) + "/playbook.sqlite"`) so tests never mutate the repo's `playbook.sqlite`.
     - `LLM`: `"openrouter"` (pointed at mock server) or `"fake"` depending on test tier.
     - `OPENROUTER_BASE_URL` AND `OPENAI_BASE_URL`: set to `${mockServer.baseUrl}` (covers whichever env var `src/llm/client.ts` reads).
     - `OPENROUTER_API_KEY` AND `OPENAI_API_KEY`: `"sk-or-test-mock-key-0000"` in offline tiers.
     - `OPENROUTER_MODEL`: `"openrouter/free"` (verifying default/override propagation).
     - `ADMIN_TOKEN`: unset by default (to verify fail-closed 503 on `/api/playbooks`), or set to `"test-admin-secret"` in auth-specific tests.
   - `afterAll` kills the child process (`proc.kill(); await proc.exited`) and removes the temp DB dir (`rmSync(tmpDir, { recursive: true, force: true })`).
3. **Polling Helper**:
   - `waitForReview(baseUrl, reviewId, { timeoutMs = 20_000, intervalMs = 150 })`: polls `GET /api/reviews/:id` until `status === "done" || status === "failed"`. Throws a descriptive timeout error including the last observed `ReviewRecord` snapshot if exceeded.

---

## 1. Mock OpenRouter HTTP Server (`tests/e2e/mock-openrouter-server.ts`)

### 1.1 Wire Protocol & Endpoint Coverage

The OpenAI TypeScript SDK (`openai@^7.65.0`) posts chat completions to `${baseURL}/chat/completions`. When `baseURL` is `http://127.0.0.1:<port>/v1` (mirroring `https://openrouter.ai/api/v1`), the request hits `POST /v1/chat/completions`. If a caller omits `/v1`, it hits `POST /chat/completions`.

The mock server (`createMockOpenRouterServer()`) uses `Bun.serve({ port: 0, hostname: "127.0.0.1", fetch })` and accepts:
- `POST /v1/chat/completions`
- `POST /chat/completions`
- `GET /v1/models` → `200 { object: "list", data: [{ id: "openrouter/free", object: "model" }] }` (optional readiness/discovery)
- `GET /health` → `200 { ok: true }`

**Exported handle (`MockOpenRouterHandle`)**:
```ts
export interface RecordedLlmRequest {
  seq: number;
  timestamp: number;
  method: string;
  path: string;
  headers: {
    authorization: string | null;
    httpReferer: string | null;
    xTitle: string | null;
    contentType: string | null;
  };
  model: string;
  messages: Array<{ role: string; content: string }>;
  responseFormat: {
    type?: string;
    json_schema?: {
      name?: string;
      strict?: boolean;
      schema?: Record<string, unknown>;
    };
  } | null;
  detectedKind:
    | "classify"
    | "review_chunk"
    | "review_chunk_counterparty"
    | "summarize"
    | "extract"
    | "elicit"
    | "review_counter"
    | "help"
    | "unknown";
  statusCode: number;
}
```
Methods on `MockOpenRouterHandle`:
- `baseUrl`: `http://127.0.0.1:${server.port}/v1`
- `requests`: `RecordedLlmRequest[]` (all recorded requests in arrival order)
- `maxInFlight`: `number` (peak concurrent active requests — used to verify chunk concurrency limit `<= 4`)
- `reset()`: clears `requests`, `maxInFlight`, and fault-injection rules
- `stop()`: calls `server.stop(true)`
- Fault injection & behavior controls:
  - `setDelayMs(ms: number)` — artificial delay per request (e.g., 80–150 ms) to exercise concurrent chunk execution
  - `setAuthRequired(expectedToken?: string)` — returns HTTP `401` if `Authorization: Bearer ...` is missing or mismatched
  - `failNext(count: number, status = 500, errorBody?: unknown)` — returns HTTP 500 or 429 (`{ error: { message: "Injected fault", type: "server_error" } }`) for the next `count` requests
  - `failWhere(predicate: (req: RecordedLlmRequest) => number | null)` — returns given HTTP status (e.g., `500` or `429`) permanently whenever predicate matches (e.g., 2nd chunk review request)
  - `injectInvalidAnchor(opts: { times?: number; permanent?: boolean })` — injects an `EditOp` with `anchor: "__NONEXISTENT_ANCHOR_FOR_RETRY_TEST__"` to test validate-retry-once and skip-with-reason
  - `injectAllInvalidOps(enabled: boolean)` — returns only invalid-anchor ops so every op is skipped, verifying general-comment-only DOCX output
  - `setClassifierOverride(fn: ((promptText: string) => ClassificationResult) | null)` — allows targeted classification overrides in edge-case tests

### 1.2 OpenAI Response Envelope

Every successful (`200`) response returns exact OpenAI Chat Completions wire format:
```json
{
  "id": "chatcmpl-mock-0001",
  "object": "chat.completion",
  "created": 1732920000,
  "model": "<echoed body.model or openrouter/free>",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "<JSON.stringify(payload) or plain text>"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 180,
    "completion_tokens": 95,
    "total_tokens": 275
  }
}
```

### 1.3 Dynamic Request Discrimination Strategy

To remain strictly opaque-box (resilient to prompt wording differences between M3 and M5), the mock server classifies each incoming `POST /chat/completions` by inspecting **both** `body.response_format?.json_schema` (name + schema property keys) **and** combined message text (`messages.map(m => m.content).join("\n")`):

1. **13-Way Classification (`"classify"`)**:
   - **Detection**: `schema.properties` contains `category` and `matched_playbook_id`, OR `json_schema.name` matches `/classif/i`, OR combined prompt mentions `"other_agreement"` AND `"other_legal_document"` AND `"not_a_legal_document"`.
   - **Dynamic Response Logic**: Inspects the user message (document sample + filename) in priority order:
     1. Non-legal cues (`cookie`, `flour`, `preheat`, `bake`, `teaspoon`, `recipe`, `not-legal`) → `{ category: "not_a_legal_document", matched_playbook_id: null, detected_document_type: "Recipe", confidence: 0.98, rationale: "Document is a cooking recipe, not a legal document." }`
     2. Non-agreement legal cues (`motion to dismiss`, `memorandum of law`, `in the united states district court`, `plaintiff`, `defendant`, `legal memorandum`, `non-agreement-legal`) → `{ category: "other_legal_document", matched_playbook_id: null, detected_document_type: "Court Motion", confidence: 0.95, rationale: "Document is a litigation filing / legal memorandum, not a commercial agreement." }`
     3. Unlisted agreement cues (`franchise agreement`, `joint venture agreement`, `other-agreement`) → `{ category: "other_agreement", matched_playbook_id: null, detected_document_type: "Franchise Agreement", confidence: 0.91, rationale: "Valid commercial agreement not covered by the 10 specialized playbooks; routing to universal rules." }`
     4. Specific playbook cues (matching the 10 `PROJECT.md` F3 IDs):
        - `mutual non-disclosure` / `confidential information` / `nda` → `"pb-mutual-nda"`
        - `master services` / `saas` / `subscription` / `service level` → `"pb-saas-msa"`
        - `commercial lease` / `landlord` / `tenant` / `demised premises` → `"pb-commercial-lease"`
        - `employment agreement` / `at-will` / `base salary` → `"pb-employment"`
        - `loan agreement` / `credit facility` / `borrower` / `lender` → `"pb-loan-credit"`
        - `data processing` / `controller` / `processor` / `gdpr` → `"pb-dpa"`
        - `software license` / `licensor` / `licensee` → `"pb-software-license"`
        - `consulting` / `independent contractor` → `"pb-consulting-ica"`
        - `supply agreement` / `vendor` / `purchase order` → `"pb-vendor-supply"`
        - `asset purchase` / `merger` / `acquisition` → `"pb-ma-apa"`
     5. Fallback → `"other_agreement"` with `matched_playbook_id: null`.

2. **Chunk Review (`"review_chunk"` vs `"review_chunk_counterparty"`)**:
   - **Detection**: `schema.properties` contains `ops` (or `operations` / `edits`) whose items have `paragraphId` & `anchor`, OR `json_schema.name` matches `/review|edit|ops|chunk/i`.
   - **Counterparty-Turn Detection**: Checks if combined messages contain counterparty-turn markers (`/counterparty|other party|tracked change|existing_revisions|prior draft|global assessment|avoid.*loop|ping.?pong/i`). If matched, sets `detectedKind = "review_chunk_counterparty"`.
   - **Dynamic Anchor Extraction (Opaque-Box Guarantee)**:
     - Parses paragraphs from the user message using a layered extractor:
       1. JSON array/object scan for `{"id":"<pid>","text":"<text>"}` pairs.
       2. Line-prefix scan for `[p0] text`, `(p0) text`, `p0: text`, `id=p0 ...`, or `<!-- p0 -->\ntext`.
     - Selects 1–2 substantive paragraphs (length >= 30 chars) and chooses a **strictly unique substring** (verified via `text.indexOf(anchor) === text.lastIndexOf(anchor)`) of 15–45 chars as `anchor`.
     - Emits schema-compliant `EditOp[]` (e.g., 1 `replace` op + 1 `comment` op) wrapped in the top-level object key required by `schema.properties` (typically `{ ops: [...] }`).
     - If `detectedKind === "review_chunk_counterparty"`, embeds `"Global counterparty-turn assessment: evaluated counterparty revisions holistically to avoid negotiation ping-pong."` in the op `comment`.
     - Honors `injectInvalidAnchor` / `injectAllInvalidOps` fault flags cleanly.

3. **Summary / General Reviewer Comment (`"summarize"`)**:
   - **Detection**: Not `classify`/`review_chunk`/`extract`/`elicit`/`review_counter`, AND either:
     - `schema.properties` contains `general_comment` / `generalComment` / `summary` (returning JSON with that exact required key), OR
     - Prompt asks for a general reviewer comment / executive summary of review operations (returning plain text if `response_format` is absent, or JSON if `json_schema` is requested).
   - If counterparty-turn context is present in messages, includes `"Counterparty-turn global assessment"` in the returned summary text so tests can assert end-to-end propagation into `ReviewRecord.general_comment` and the first DOCX comment.

4. **Existing App Endpoints (`"extract"`, `"elicit"`, `"review_counter"`, `"help"`)**:
   - Matches `json_schema.name` (`PlaybookExtract`, `BriefElicitation`, `CounterReview`) or prompt markers from `backend/llm.ts` (`Return JSON matching the PlaybookExtract schema`, `BriefElicitation`, `CounterReview`).
   - Returns minimal schema-valid JSON for each, and concise plain text for `/api/help` (no `response_format`). This allows Tier 1/Tier 2 to verify F1 (OpenRouter wired into `backend/llm.ts`) and regression-test existing routes offline.

---

## 2. Self-Contained Fixture Strategy (`tests/e2e/fixtures.ts`)

### 2.1 Load-or-Generate Policy

`getFixture(name: FixtureName): Uint8Array`:
1. Checks if `path.join(REPO_ROOT, "fixtures", name)` exists on disk (`existsSync`).
2. If present AND non-empty, returns `new Uint8Array(readFileSync(diskPath))` (allowing seamless alignment with M1's committed fixtures).
3. Otherwise, generates the spec-compliant bytes deterministically in-memory using pure TypeScript builders.
4. Also exports `generate*()` functions directly so tests needing guaranteed custom content (e.g., multi-chunk 40-paragraph DOCX, custom counterparty authors, or freshly generated docs independent of disk fixtures) can call them explicitly.

### 2.2 Pure-TS Spec-Compliant OOXML `.docx` Builder

Uses a minimal, zero-dependency PKZIP writer (STORE method 0 + IEEE 802.3 CRC-32 table):
- Local File Header (`0x04034b50`), Data, Central Directory File Header (`0x02014b50`), End of Central Directory Record (`0x06054b50`), all UTF-8 filenames, exact little-endian sizes and CRC-32 checksums.
- **Required OOXML Parts**:
  - `[Content_Types].xml`: Default `rels` (`application/vnd.openxmlformats-package.relationships+xml`), Default `xml` (`application/xml`), Override `/word/document.xml` (`application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml`), and when comments exist, Override `/word/comments.xml` (`application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml`).
  - `_rels/.rels`: Relationship `rId1` (`http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument` → `word/document.xml`).
  - `word/_rels/document.xml.rels`: Empty `<Relationships/>` for clean docs; adds `rIdComments` (`http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments` → `comments.xml`) when comments are present.
  - `word/document.xml`: Valid `w:document` with `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`, `w:body`, `<w:p>` paragraphs, and `<w:sectPr/>`. XML-escapes `&`, `<`, `>`, `"`, `'`.
- **Counterparty-Redlined DOCX (`counterparty-redlined.docx`)**:
  - Contains real OOXML tracked changes and comments authored by `"Counterparty Counsel"`:
    - Deletion: `<w:del w:id="1" w:author="Counterparty Counsel" w:date="2026-11-20T14:30:00Z"><w:r><w:delText xml:space="preserve">two (2) years</w:delText></w:r></w:del>`
    - Insertion: `<w:ins w:id="2" w:author="Counterparty Counsel" w:date="2026-11-20T14:30:00Z"><w:r><w:t xml:space="preserve">five (5) years</w:t></w:r></w:ins>`
    - Comment anchor in `word/document.xml`: `<w:commentRangeStart w:id="0"/><w:r><w:t>Confidential Information shall remain protected</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>`
    - `word/comments.xml`: `<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="Counterparty Counsel" w:date="2026-11-20T14:35:00Z" w:initials="CC"><w:p><w:r><w:t>We need a five-year survival period to align with our enterprise policy.</w:t></w:r></w:p></w:comment></w:comments>`
  - This guarantees `jubarte-wasm`'s `listChanges` returns `>= 2` changes (`insert` + `delete`) and `listComments` returns `>= 1` comment, triggering `isCounterpartyResponse === true`.

### 2.3 Five Core DOCX Fixtures + Multi-Chunk Builder

| Fixture Name | Content Profile | Expected Classification | Prior-Draft State |
|---|---|---|---|
| `small.docx` / `small-nda.docx` | Clean 6-paragraph Mutual NDA (Definitions, Confidentiality Obligations, Exclusions, Term of 3 years, Remedies, Governing Law in Delaware) | `matched_playbook` (`pb-mutual-nda`) | `isCounterpartyResponse: false` (0 changes, 0 comments) |
| `counterparty-redlined.docx` | Mutual NDA with `w:ins`, `w:del`, and `word/comments.xml` by `"Counterparty Counsel"` | `matched_playbook` (`pb-mutual-nda`) | `isCounterpartyResponse: true` (`>=2` changes, `>=1` comment) |
| `other-agreement.docx` | Commercial Franchise & Joint Venture Territory Agreement (royalties, territory exclusivity, brand standards) | `other_agreement` (`matched_playbook_id: null` → routes to `pb-universal-other`) | `isCounterpartyResponse: false` |
| `non-agreement-legal.docx` | United States District Court Motion to Dismiss under Rule 12(b)(6) & Supporting Legal Memorandum | `other_legal_document` (`outcome: "skipped_non_agreement"`) | N/A (halted after classification) |
| `not-legal.docx` | Classic Chocolate Chip Cookie Recipe (ingredients, preheat 375°F, bake 10 minutes) | `not_a_legal_document` (`outcome: "rejected_not_legal"`) | N/A (rejected after classification) |
| `buildMultiChunkDocx(n)` | Generates an NDA/MSA with `n` distinct ~120-word paragraphs (e.g., `n = 60` ≈ 7,200 words ≈ 9,500 tokens → 3–4 chunks at ~3k-token budget) | `matched_playbook` (`pb-saas-msa`) | `isCounterpartyResponse: false` |

### 2.4 Pure-TS Minimal PDF 1.4 Generators

1. **`text.pdf` (Extractable Text PDF)**:
   - Valid PDF 1.4 header `%PDF-1.4\n`, 5 indirect objects:
     - `1 0 obj` Catalog (`/Type /Catalog /Pages 2 0 R`)
     - `2 0 obj` Pages (`/Type /Pages /Kids [3 0 R] /Count 1`)
     - `3 0 obj` Page (`/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R`)
     - `4 0 obj` Font (`/Type /Font /Subtype /Type1 /BaseFont /Helvetica`)
     - `5 0 obj` Stream (`BT /F1 11 Tf 72 740 Td (MUTUAL NON-DISCLOSURE AGREEMENT) Tj ... ET`) with 5–6 clear contract lines (parties, confidentiality obligation, term, governing law) properly escaped for PDF parentheses `\(`, `\)`, `\\`.
   - Dynamically computes exact byte offsets for `xref`, `trailer << /Size 6 /Root 1 0 R >>`, `startxref`, `%%EOF`.
   - Readable by both `@alexstep/doc-extract` and `unpdf`.

2. **`scanned.pdf` (Image-Only / Zero-Text PDF)**:
   - Identical valid PDF 1.4 structure (`1 0 obj` .. `4 0 obj` without font or with an empty `q Q` graphics-only `/Contents` stream and zero `BT`/`ET`/`Tj`/`TJ` text operators).
   - Guaranteed valid PDF header (`%PDF-1.4`) and xref table, but yields 0 extracted characters → triggers `PDF_NO_TEXT`.

### 2.5 Opaque-Box DOCX ZIP Inspector (`inspectDocxZip`)

Included in `tests/e2e/fixtures.ts` (using only `node:zlib`'s `inflateRawSync` + standard ZIP End-of-Central-Directory parsing):
- Verifies ZIP magic bytes (`PK\x03\x04`).
- Extracts `word/document.xml` and `word/comments.xml` (supporting both STORE method 0 and DEFLATE method 8).
- Exposes helper assertions:
  - `hasTrackedChanges`: checks `<w:ins\b` or `<w:del\b` in `word/document.xml`.
  - `trackedChangeAuthors`: extracts `w:author="..."` values from `<w:ins` and `<w:del` elements (allowing Tier 1/Tier 3/Tier 4 to verify BOTH counterparty edits preserved AND AI reviewer edits added!).
  - `comments`: extracts ordered `<w:comment w:id="..." w:author="...">` text entries from `word/comments.xml`, allowing exact assertion that **the first comment** matches `ReviewRecord.general_comment` (F11 / AC-6.1 / A6).

---

## 3. Complete 4-Tier + Live E2E Test Matrix (F1–F12)

### Feature Coverage Traceability Matrix

| Feature | Description | Tier 1 (Happy Path) | Tier 2 (Boundaries/Errors) | Tier 3 (Combinations) | Tier 4 (Scenarios) | Live OpenRouter |
|---|---|---|---|---|---|---|
| **F1** | OpenRouter OpenAI SDK adaptation (`backend/llm.ts` & `src/llm/openai.ts`) | T1.1, T1.11 | T2.10 (missing/bad key or 500) | T3.1, T3.2 | T4.1 | L1–L4 |
| **F2** | Bun SQLite shim object overload (`backend/db.ts` via `/api/submit`, `/api/demo-playbook`) | T1.12 | T2.9 (`ADMIN_TOKEN` guard) | T3.4 | T4.1 | — |
| **F3** | 10 dummy playbooks + universal rules seeded | T1.2 | T2.5 (unknown playbookId), T2.6 (invalid POST body) | T3.2, T3.4 | T4.1 | L1, L4 |
| **F4** | 13-way Decision / Classification Model | T1.3a, T1.3b, T1.3c, T1.3d | T2.5 | T3.1, T3.2, T3.3 | T4.1 | L1, L3 |
| **F5** | Prior-draft / counterparty-response script & CLI | T1.4a (clean), T1.4b (redlined), T1.4c (PDF) | T2.8 (CLI missing file / bad path) | T3.1 | T4.1 | L2 |
| **F6** | Global counterparty-turn prompting + `existing_revisions: "keep"` | T1.5 | — | T3.1 | T4.1 | L2 |
| **F7** | DOCX Engine & PDF Ingest (`reconstructed`, `PDF_NO_TEXT`, preview PDF) | T1.6, T1.7 | T2.1 (`scanned.pdf` → `PDF_NO_TEXT`), T2.2 (bad ext/empty) | T3.2 | T4.1, T4.2 | L4 |
| **F8** | Chunker, anchor validator (retry once + skip), concurrency <= 4 | T1.8 | T2.3 (partial chunk 500 failure), T2.4 (all-invalid anchors) | T3.1 | T4.2 | L1 |
| **F9** | SQLite persistence & async job worker | T1.6, T1.9 | T2.3, T2.7 (`409` before done, `404` unknown id) | T3.1–T3.4 | T4.1, T4.2 | L1–L4 |
| **F10** | Unified Hono HTTP API + existing routes + `ADMIN_TOKEN` | T1.2, T1.6, T1.10, T1.12 | T2.2, T2.5, T2.6, T2.7, T2.9 | T3.3, T3.4 | T4.1 | L1–L4 |
| **F11** | Review pipeline & server wiring (general comment = first DOCX comment) | T1.6, T1.7, T1.8 | T2.1, T2.3, T2.4 | T3.1–T3.4 | T4.1, T4.2 | L1–L4 |
| **F12** | Processing & Reviews Dashboard UI (`/`, `/frontend/*`, assets) | T1.10 | — | — | T4.3 | — |

---

### Tier 1: `tests/e2e/tier1-features.test.ts` (Isolated Happy-Path per Feature F1–F12)

Runs against a spawned `backend/server.bun.ts` with `LLM=openrouter` pointed at `mock-openrouter-server.ts` (and isolated temp SQLite DB).

- **T1.1 (F1 — OpenRouter Wire Protocol)**: Upload `small-nda.docx` → wait for `done`. Assert mock server received `>= 2` requests with `Authorization: Bearer sk-or-test-mock-key-0000`, `model === "openrouter/free"`, and `response_format.type === "json_schema"` with `response_format.json_schema.strict === true`.
- **T1.2 (F3, F10 — Seeded 10+1 Playbook Catalog)**: `GET /api/processing/playbooks` returns `200` array with `>= 11` playbooks containing all 10 named IDs (`pb-mutual-nda`, `pb-saas-msa`, `pb-commercial-lease`, `pb-employment`, `pb-loan-credit`, `pb-dpa`, `pb-software-license`, `pb-consulting-ica`, `pb-vendor-supply`, `pb-ma-apa`) plus `pb-universal-other` (`isUniversal === true`). `GET /api/processing/playbooks/pb-mutual-nda` returns `200` with non-empty `title`, `description`, and `record.rules.length >= 6`.
- **T1.3a (F4 — Classify Matched Playbook)**: Upload `small-nda.docx` with no `playbookId` (`selection_mode === "auto"`). Assert `status === "done"`, `outcome === "redlined"`, `classification.category === "matched_playbook"`, `classification.matched_playbook_id === "pb-mutual-nda"`, `playbook_id === "pb-mutual-nda"`.
- **T1.3b (F4 — Classify Other Agreement → Universal Rules)**: Upload `other-agreement.docx` with no `playbookId`. Assert `status === "done"`, `outcome === "redlined"`, `classification.category === "other_agreement"`, `classification.matched_playbook_id === null`, `playbook_id === "pb-universal-other"` (or `"default-best-practices"`), and output DOCX is downloadable (`200`).
- **T1.3c (F4 — Classify Other Legal Document → Halt)**: Upload `non-agreement-legal.docx` with no `playbookId`. Assert `status === "done"`, `outcome === "skipped_non_agreement"`, `classification.category === "other_legal_document"`, `general_comment` is non-empty explanation, and `GET /api/reviews/:id/docx` returns `409` (no redlined DOCX produced).
- **T1.3d (F4 — Classify Not Legal Document → Reject)**: Upload `not-legal.docx` with no `playbookId`. Assert `status === "done"`, `outcome === "rejected_not_legal"`, `classification.category === "not_a_legal_document"`, `warnings.length >= 1` (or explanatory `general_comment`), and `GET /api/reviews/:id/docx` returns `409`.
- **T1.4a/b/c (F5 — Prior-Draft CLI Script)**: Run `bun run scripts/assess-prior-draft.ts <tempFile>` via `Bun.spawn`:
  - On `small-nda.docx`: exit `0`, stdout JSON has `sourceKind: "docx"`, `isCounterpartyResponse: false`, `hasTrackChanges: false`, `hasComments: false`.
  - On `counterparty-redlined.docx`: exit `0`, stdout JSON has `sourceKind: "docx"`, `isCounterpartyResponse: true`, `hasTrackChanges: true`, `changeCount >= 2`, `hasComments: true`, `commentCount >= 1`, `authors` includes `"Counterparty Counsel"`.
  - On `text.pdf`: exit `0`, stdout JSON has `sourceKind: "pdf"`, `isCounterpartyResponse: false`.
- **T1.5 (F6 — Counterparty-Turn Global Prompting & Revision Preservation)**: Upload `counterparty-redlined.docx` with `playbookId=pb-mutual-nda`. Assert:
  - `review.prior_draft.isCounterpartyResponse === true`
  - Mock OpenRouter recorded a `"review_chunk_counterparty"` request containing counterparty-turn / global-assessment instructions.
  - Downloaded DOCX ZIP (`GET /api/reviews/:id/docx`) retains `"Counterparty Counsel"` tracked changes (`existing_revisions: "keep"`) AND adds new reviewer tracked changes/comments.
- **T1.6 (F7, F9, F10, F11 — Clean DOCX Full Pipeline + First Comment + PDF Preview)**: Upload `small-nda.docx` with explicit `playbookId=pb-mutual-nda` → `202 { reviewId, status: "queued" }`. Poll until `done`:
  - `selection_mode === "manual"`, `outcome === "redlined"`, `general_comment` non-empty.
  - `GET /api/reviews/:id/docx` returns `200`, `content-type` includes `wordprocessingml.document`, valid ZIP with `>= 1` tracked change, and `inspectDocxZip(bytes).comments[0]` equals `review.general_comment` (trimmed).
  - `GET /api/reviews/:id/preview.pdf` returns `200`, `content-type` includes `application/pdf`, bytes start with `%PDF-` and length `> 500`.
- **T1.7 (F7, F11 — Text PDF Reconstruction & Redlining)**: Upload `text.pdf` with `playbookId=pb-mutual-nda`. Poll until `done`:
  - `kind === "pdf"`, `outcome === "redlined"`, `warnings.some(w => /reconstructed/i.test(w)) === true`.
  - `GET /api/reviews/:id/docx` returns `200` valid DOCX ZIP with `>= 1` tracked change and `>= 1` comment.
- **T1.8 (F8, F11 — Multi-Chunk Concurrency <= 4)**: Set mock server delay `60ms`, upload `buildMultiChunkDocx(60)` with `playbookId=pb-saas-msa`. Poll until `done`:
  - Mock server recorded `>= 2` `"review_chunk"` requests.
  - `mockServer.maxInFlight <= 4` (and `>= 1`; if >= 2 chunks, `<= 4`).
- **T1.9 (F9, F10 — Custom Playbook Create & Read)**: `POST /api/processing/playbooks` with valid `CatalogPlaybook` payload → `201`. `GET /api/processing/playbooks/:id` → `200` matching created playbook.
- **T1.10 (F10, F12 — Dashboard HTML & Assets)**: `GET /` returns `200` `text/html` containing `<div id="root"></div>` and `<script type="module" src="/frontend/index.tsx">`; `GET /frontend/index.tsx` returns `200` `application/javascript`; `GET /frontend/processor.tsx` returns `200` `application/javascript`; `GET /api/reviews` returns `200` JSON array.
- **T1.11 (F1 — Existing `/api/help` & `/api/extract` via OpenRouter)**: `POST /api/help` with `{ brief: {}, question: "What is a liability cap?" }` returns `200 { explanation }` and hits the mock OpenRouter server (proving `backend/llm.ts` is wired to the shared OpenRouter client).
- **T1.12 (F2, F10 — Existing SQLite Routes via Fixed Bun Shim)**: `GET /api/mode` returns `200 { demo: true }`; `GET /api/demo-playbook` returns `200 { playbook }` (exercises `backend/db.ts` → `sqlite.execute({ sql, args })` on Bun).

---

### Tier 2: `tests/e2e/tier2-boundaries.test.ts` (BVA, Negative & Error Cases)

- **T2.1 (F7 — Scanned/Image PDF → `PDF_NO_TEXT`)**: Upload `scanned.pdf` → `202`. Poll until terminal state: `status === "failed"`, `error` contains `"PDF_NO_TEXT"`. `GET /api/reviews/:id/docx` returns `409`.
- **T2.2 (F10 — Invalid Upload Inputs → `400`)**:
  - `POST /api/reviews` with empty `FormData` (missing `file`) → `400`.
  - `POST /api/reviews` with unsupported file extension (`notes.txt`, `image.png`) → `400`.
  - `POST /api/reviews` with 0-byte `.docx` file → `400` (or `202` that transitions cleanly to `failed` with non-empty `error`, never crashing the server; verify server stays healthy afterward).
- **T2.3 (F8, F11 — Partial Chunk LLM 500/429 Failure Resilience)**: Configure mock server `failWhere` to return HTTP `500` permanently on the 2nd `"review_chunk"` call (and test `429` as well). Upload `buildMultiChunkDocx(60)` with `playbookId=pb-saas-msa`. Assert:
  - Review still reaches `status === "done"` (does not lose the entire document).
  - `warnings.length >= 1` reporting the failed chunk.
  - Output DOCX is downloadable (`200`) with ops from the surviving chunks applied.
- **T2.4 (F8 — Invalid Anchor Retry-Once & All-Invalid Fallback)**:
  - Subcase A (`injectInvalidAnchor({ times: 1 })`): Upload `small-nda.docx` → mock returns an invalid anchor on chunk attempt 1, valid ops on attempt 2. Verify mock received `2` chunk requests for that chunk and review completes with valid ops applied.
  - Subcase B (`injectAllInvalidOps(true)`): Upload `small-nda.docx` → all emitted ops have invalid anchors even on retry. Assert review completes (`status === "done"`), `skipped_ops.length >= 1` with non-empty `reason`s, and output DOCX still exists (`200`) containing the general reviewer comment.
- **T2.5 (F3, F10 — Unknown `playbookId` → `400`)**: `POST /api/reviews` with `file=small-nda.docx` and `playbookId="pb-does-not-exist"` → `400` and creates no review row in `GET /api/reviews`.
- **T2.6 (F3, F10 — Invalid `POST /api/processing/playbooks` & Unknown `GET` → `400`/`404`)**:
  - `POST /api/processing/playbooks` with malformed JSON or missing `id`/`title`/`record` → `400`.
  - `GET /api/processing/playbooks/nonexistent-id` → `404`.
- **T2.7 (F9, F10 — Unknown Review ID `404` & Incomplete Review `409`)**:
  - `GET /api/reviews/nonexistent-id`, `GET /api/reviews/nonexistent-id/docx`, `GET /api/reviews/nonexistent-id/preview.pdf` → all return `404`.
  - With mock server delay `1500ms`, immediately after `POST /api/reviews` returns `202 { reviewId }`, call `GET /api/reviews/:id/docx` and `GET /api/reviews/:id/preview.pdf` → both return `409`.
- **T2.8 (F5 — Prior-Draft CLI Error Handling)**:
  - `bun run scripts/assess-prior-draft.ts /tmp/definitely-missing-file-xyz.docx` → exits with non-zero code (`!== 0`) and writes error message to stderr.
  - `bun run scripts/assess-prior-draft.ts` (no args) → exits non-zero.
- **T2.9 (F2, F10 — `ADMIN_TOKEN` Guard Intact on `/api/playbooks`)**:
  - When `ADMIN_TOKEN` is unset: `GET /api/playbooks` returns `503` (fail-closed), while `GET /api/processing/playbooks` still returns `200`.
  - On a server instance with `ADMIN_TOKEN="secret-e2e-token"`: `GET /api/playbooks` without header → `401`; with wrong Bearer token → `401`; with `Authorization: Bearer secret-e2e-token` → `200 { playbooks: [...] }`.
- **T2.10 (F1 — Upstream LLM Auth Error Handling)**: Configure mock server `failNext(10, 401)` → upload `small-nda.docx` → review transitions to `status === "failed"` with non-empty `error` (never hangs in `running` forever).

---

### Tier 3: `tests/e2e/tier3-combinations.test.ts` (Pairwise Feature Combinations)

- **T3.1 (Counterparty-Redlined DOCX + Auto-Classify + Mock OpenRouter)**:
  - Upload `counterparty-redlined.docx` WITHOUT `playbookId`.
  - Verify full chain: 13-way classifier matches `pb-mutual-nda` → prior-draft script detects `isCounterpartyResponse === true` → chunk & summary prompts include counterparty global-assessment instructions → output DOCX preserves `"Counterparty Counsel"` revisions AND adds new tracked changes + first comment matching `general_comment`.
- **T3.2 (Text PDF + Auto-Classify Other Agreement → Universal Fallback)**:
  - Generate an extractable `franchise.pdf` (Franchise Agreement text). Upload WITHOUT `playbookId`.
  - Verify: PDF reconstructed to DOCX (`warnings` includes `"reconstructed"`) → classifier returns `other_agreement` → routes to `pb-universal-other` → redlined DOCX + PDF preview both return `200`.
- **T3.3 (Manual Playbook Override + Non-Legal Text)**:
  - Upload `not-legal.docx` WITH explicit `playbookId=pb-mutual-nda`.
  - Verify `selection_mode === "manual"`, classifier is bypassed (mock receives `0` `"classify"` calls for this review), and pipeline processes directly against `pb-mutual-nda` to `status === "done"`.
- **T3.4 (Clean DOCX + Newly Created Custom Playbook)**:
  - `POST /api/processing/playbooks` creating `pb-custom-e2e` with custom rules → upload `small-nda.docx` with `playbookId=pb-custom-e2e`.
  - Verify mock OpenRouter chunk prompt includes `pb-custom-e2e` (and its custom rule topic/text) and review completes with redlined DOCX.

---

### Tier 4: `tests/e2e/tier4-scenarios.test.ts` (Realistic Multi-Document Workflows)

- **T4.1 (Realistic Legal Ops Triage Batch — 5 Diverse Documents)**:
  - Upload 5 realistic documents in sequence/concurrency against the same running server:
    1. `small-nda.docx` (auto) → `matched_playbook` (`pb-mutual-nda`), `outcome: "redlined"`
    2. `counterparty-redlined.docx` (auto) → `matched_playbook` (`pb-mutual-nda`), `isCounterpartyResponse: true`, `outcome: "redlined"`
    3. `other-agreement.docx` (auto) → `other_agreement` (`pb-universal-other`), `outcome: "redlined"`
    4. `non-agreement-legal.docx` (auto) → `other_legal_document`, `outcome: "skipped_non_agreement"`
    5. `not-legal.docx` (auto) → `not_a_legal_document`, `outcome: "rejected_not_legal"`
  - Wait for all 5 to complete. Assert:
    - `GET /api/reviews` lists all 5 reviews newest-first with zero cross-contamination of `classification`, `prior_draft`, `playbook_id`, or `general_comment`.
    - Redlined docs (1, 2, 3) return valid DOCX ZIPs (`200`) with tracked changes, first comment matching `general_comment`, and `%PDF-` previews (`200`).
    - Non-redlined docs (4, 5) return `409` on `/docx` and `/preview.pdf`.
- **T4.2 (Mixed DOCX + Valid PDF + Scanned PDF Concurrent Isolation)**:
  - Fire 3 uploads concurrently (`Promise.all`): `small-nda.docx`, `text.pdf`, `scanned.pdf`.
  - Assert `small-nda.docx` and `text.pdf` both finish `done` (`outcome: "redlined"`, `text.pdf` has `"reconstructed"` warning), while `scanned.pdf` finishes `failed` with `PDF_NO_TEXT` without disrupting the concurrent jobs.
- **T4.3 (Dashboard End-to-End Asset & API Integrity)**:
  - Verify `GET /` serves the React shell HTML, `GET /frontend/index.tsx`, `GET /frontend/processor.tsx`, `GET /frontend/design.css`, `GET /shared/processing_types.ts` all return `200` with proper MIME types (`text/html`, `application/javascript`, `text/css`) and zero 404/500 errors, and that `GET /api/reviews` and `GET /api/processing/playbooks` return the expected JSON shapes the UI consumes.

---

### Live Suite: `tests/e2e/openrouter-live.test.ts` (Real OpenRouter Verification)

- **Gating**: Runs ONLY when `process.env.RUN_LIVE_OPENROUTER === "1"`. Otherwise skips cleanly (`describe.skipIf(...)`) so `bun test` stays 100% offline, deterministic, and fast.
- **Key Loading (Zero Secret Leakage)**:
  - Checks `process.env.OPENROUTER_API_KEY`; if unset, parses `/home/antigravity/jandira-tech/playbook-generator/.env` or `/home/antigravity/.env` in-memory to extract `OPENROUTER_API_KEY` (and optional `OPENROUTER_MODEL`) without ever logging or printing the value.
  - Passes the key into the spawned `backend/server.bun.ts` (`LLM=openrouter`, `OPENROUTER_MODEL=openrouter/free` or env override, isolated temp SQLite DB).
- **4 Realistic End-to-End Live Scenarios** (timeout 120s per test):
  1. **L1 — Clean Agreement Auto-Classification + Redlining**: Upload `small-nda.docx` (no `playbookId`). Assert `status === "done"`, `outcome === "redlined"`, `classification.category === "matched_playbook"` (or `"other_agreement"`), non-empty `general_comment`, downloadable DOCX ZIP with `>= 1` tracked change or comment, and `%PDF-` preview.
  2. **L2 — Counterparty-Redlined Draft Global Assessment**: Upload `counterparty-redlined.docx` (no `playbookId`). Assert `prior_draft.isCounterpartyResponse === true`, `status === "done"`, `outcome === "redlined"`, non-empty `general_comment`, downloadable DOCX ZIP preserving `"Counterparty Counsel"` revisions.
  3. **L3 — Non-Agreement / Non-Legal Triage**: Upload `not-legal.docx` (cookie recipe) and `non-agreement-legal.docx` (court motion) with no `playbookId`. Assert `not-legal.docx` classifies as `not_a_legal_document` (`outcome === "rejected_not_legal"`) and `non-agreement-legal.docx` classifies as `other_legal_document` (`outcome === "skipped_non_agreement"`), neither producing a redlined DOCX (`409`).
  4. **L4 — PDF Upload + Reconstruction + Redlining**: Upload `text.pdf` (no `playbookId`). Assert `status === "done"`, `warnings` includes `"reconstructed"`, `outcome === "redlined"`, downloadable DOCX ZIP with `>= 1` comment/change and `%PDF-` preview.

---

## 4. Recommended File Layout Under `tests/e2e/`

```text
tests/e2e/
  harness.ts                  # Server spawner (isolated temp SQLite, free port, readiness, cleanup), pollReview()
  mock-openrouter-server.ts   # Wire-compliant OpenAI/OpenRouter mock HTTP server + dynamic dispatcher + fault injection
  fixtures.ts                 # Load-or-generate DOCX/PDF builders (CRC32 ZIP, OOXML w:ins/w:del/comments, PDF 1.4) + inspectDocxZip()
  tier1-features.test.ts      # F1–F12 isolated happy-path E2E tests
  tier2-boundaries.test.ts    # BVA, 400/401/404/409/503, PDF_NO_TEXT, chunk 500/429, anchor retry/skip, CLI errors
  tier3-combinations.test.ts  # Pairwise feature combinations (counterparty+auto, PDF+universal, manual+non-legal, custom playbook)
  tier4-scenarios.test.ts     # Realistic multi-doc triage batch, concurrent isolation, dashboard asset/API check
  openrouter-live.test.ts     # Gated (RUN_LIVE_OPENROUTER=1) 4-scenario live OpenRouter suite
```

## 5. Key Contract Risks & Alignment Notes for E2E Implementation

1. **Env Var Name for Mock Base URL**: `PROJECT.md` specifies `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`, while `playbook_process.txt` mentions `OPENAI_BASE_URL`. The harness should pass BOTH `OPENROUTER_BASE_URL` and `OPENAI_BASE_URL` (pointing to `mockServer.baseUrl`) so the E2E suite works seamlessly regardless of which env var name M1/M3 checks first.
2. **Universal Playbook ID Alias**: `PROJECT.md` notes `pb-universal-other` is aliased to `default-best-practices`. E2E assertions for `other_agreement` routing should accept `playbook_id === "pb-universal-other" || playbook_id === "default-best-practices"`.
3. **Summary Response Format**: `LlmProvider.summarize` may call OpenRouter either with a strict `json_schema` (e.g. `{ general_comment: string }` or `{ summary: string }`) or as free-text completion. The mock server inspects `body.response_format?.json_schema?.schema?.properties` dynamically and emits matching JSON if a schema is present, or plain text otherwise.
4. **First DOCX Comment Check**: When `counterparty-redlined.docx` already has a counterparty comment (`w:id="0"`), `inspectDocxZip` should verify that `general_comment` appears as the first comment in `word/comments.xml` (for clean docs, `comments[0]` equals `general_comment`; for counterparty-redlined docs, `comments[0]` equals `general_comment` OR `comments.some(...)` if `jubarte` appends after preserved counterparty comments — prefer checking `comments[0]` on clean docs and verifying `general_comment` is present in `comments` on counterparty-redlined docs, matching `PROJECT.md` F11).
