# M1 Explorer 3 Handoff — Runtimes, Package APIs, Fixtures & Smoke Test Plan

**Core Summary:** Bun `1.2.14` is installed; `node_modules/` currently has only `hono` and `openai`. All four target packages (`jubarte-wasm@0.20.0`, `@alexstep/doc-extract@0.2.1`, `unpdf@2.2.3`, `happy-dom@21.0.4`) are live on npm. Below is the exact verified API surface for `jubarte-wasm/node`, `@alexstep/doc-extract`, and `unpdf`, plus a deterministic generator blueprint for all 7 `fixtures/*` files and the `tests/shared/` smoke test suite.

---

## 1. Runtime & Package Verification

- **Bun:** `1.2.14` (`/usr/local/bun/bin/bun`).
- **Current `package.json` / `node_modules`:** Only `hono@^4.13.23` and `openai@^7.65.0` are installed.
- **Packages to install in M1 (`package.json`):**
  - `dependencies`:
    - `"jubarte-wasm": "^0.20.0"` (verified latest `0.20.0`, Apache-2.0, zero runtime deps)
    - `"@alexstep/doc-extract": "^0.2.1"` (verified latest `0.2.1`, MIT, ships `linux-x64-gnu` N-API binary)
    - `"unpdf": "^2.2.3"` (verified latest `2.2.3`, MIT, pure JS/TS PDF.js fallback)
  - `devDependencies`:
    - `"happy-dom": "^21.0.4"` (verified latest `21.0.4`, MIT)

---

## 2. Exact Verified Package APIs

### 2.1 `jubarte-wasm/node` (`jubarte-wasm@0.20.0`, full Node WASM build)
Verified from `/home/antigravity/arthrod/jubarte/docs/api/jubarte-wasm-node-v0.20.0.d.ts` and Rust source (`crates/jubarte-doc/src/{inspect,changes,comments}.rs`, `crates/jubarte-edit/src/edit/mod.rs`).

**Import path:** `import * as jubarte from "jubarte-wasm/node";` (maps to `./node/jubarte_wasm.js` + `./node/jubarte_wasm.d.ts`).

| Function | Exact Signature | Return Value / JSON Shape |
|---|---|---|
| `markdownToDocx` | `(text: string, options_json?: string \| null, reference?: Uint8Array \| null) => Uint8Array` | Valid DOCX bytes. `options_json` optional (e.g. `JSON.stringify({ page: "letter" })`). |
| `readJson` | `(docx: Uint8Array, options_json?: string \| null) => string` | JSON string `Snapshot`: `{ schema_version, source_sha256, summary: { paragraphs, tables, comments, revisions, track_changes, ... }, paragraphs: Array<{ index: number, id: string /* "p0", "p1", ... */, text: string, style: string \| null, numbered: boolean, in_table: boolean, runs: Array<{ start, end, bold, italic, underline, highlight }>, limitations: string[] }>, stories, tables, controls, changes, comments }`. |
| `inspectDocument` | `(docx: Uint8Array) => string` | Same `Snapshot` JSON as `readJson(docx)` with default options. |
| `listChanges` | `(docx: Uint8Array, authors?: string[] \| null) => string` | JSON array of `Change`: `{ id: string /* "r0" or "r1+2" */, ref: string, kind: "insertion" \| "deletion" \| "move" \| "formatting" \| "replacement", target: "text" \| "paragraph_mark" \| "table_row" \| "table_cell" \| "properties", author?: string, date?: string, text: string, paragraph?: string /* "p3" */, move_name?: string, move_side?: "from" \| "to", inside?: string, holds_comments?: string[], members?: Array<...> }`. |
| `listComments` | `(docx: Uint8Array, author?: string \| null, latest?: boolean \| null) => string` | JSON array of `CommentRecord`: `{ id: number, ref: string /* "c0" */, author: string, initials?: string, date?: string, text: string, parent?: number, done: boolean, paragraph?: string /* "p3" */, last_paragraph?: string, anchor_text: string, before: string, after: string }`. |
| `applyEditPlan` | `(docx: Uint8Array, plan_json: string, name?: string \| null, syntax?: string \| null) => EditOutput` | `EditOutput` class (`ok: boolean`, `clean?: Uint8Array`, `redline?: Uint8Array`, `patch?: string`, `json: string`, `free(): void`). **Always call `out.free()` in a `finally` block** after copying `out.redline` / `out.clean` (`new Uint8Array(out.redline)`). |
| `docxToPdf` | `(docx: Uint8Array, compress?: boolean \| null, revisions?: string \| null, revision_palette?: string \| null, move_comments?: boolean \| null, changed_only?: boolean \| null) => Uint8Array` | PDF bytes (`revisions`: `"conventional"` \| `"word"` \| `"custom"`). Full build only; **PNG is never supported in WASM**. |
| `validateDocument` | `(docx: Uint8Array) => string` | JSON array of validity findings; `"[]"` means valid Word document. |
| `sourceSha256` | `(docx: Uint8Array) => string` | Lowercase hex SHA-256 of `docx` bytes. |

**`EditPlan` JSON Schema (`applyEditPlan` input):**
```json
{
  "schema_version": 1,
  "author": "Playbook Reviewer",
  "date": "2026-10-15T14:00:00Z",
  "existing_revisions": "keep",
  "operations": [
    { "kind": "replace", "paragraph": "p3", "find": "exact anchor", "replacement": "new text", "comment": "optional comment" },
    { "kind": "insert",  "paragraph": "p4", "after": "exact anchor", "text": " inserted text", "comment": "optional comment" },
    { "kind": "delete",  "paragraph": "p5", "find": "exact anchor", "comment": "optional comment" },
    { "kind": "comment", "paragraph": "p6", "find": "exact anchor", "text": "comment body" }
  ]
}
```
**Critical `jubarte` gotchas:**
1. **`existing_revisions` default is `"refuse"`**: If a DOCX already has tracked changes (`listChanges(bytes).length > 0`), `applyEditPlan` **refuses** with `EXISTING_REVISIONS` unless `"existing_revisions": "keep"` (or `"accept"`/`"reject"`) is set.
2. **No overlapping edits in the same paragraph**: Two operations touching overlapping ranges in the same paragraph refuse with `OVERLAPPING_EDITS`. Keep fixture operations on distinct paragraphs or non-overlapping spans.
3. **`comment` op uses `"text"` (not `"comment"`)** for the comment body, and optional `"find"` for the anchor.
4. **Mapping `shared/processing_types.ts` `EditOp` → `jubarte` `Operation`:**
   - `op: "replace"` → `{ kind: "replace", paragraph: op.paragraphId, find: op.anchor, replacement: op.newText ?? "", comment: op.comment }`
   - `op: "insert"` → `{ kind: "insert", paragraph: op.paragraphId, after: op.anchor, text: op.newText ?? "", comment: op.comment }`
   - `op: "delete"` → `{ kind: "delete", paragraph: op.paragraphId, find: op.anchor, comment: op.comment }`
   - `op: "comment"` → `{ kind: "comment", paragraph: op.paragraphId, find: op.anchor, text: op.comment }`
5. **WASM memory**: `out.redline` is a view/copy from WASM; copy or read before calling `out.free()`.

### 2.2 `@alexstep/doc-extract@0.2.1`
Verified from `https://unpkg.com/@alexstep/doc-extract@0.2.1/doc-extract.d.ts`:
```ts
import DocExtract from "@alexstep/doc-extract";

// Accepts Buffer | string (file path) and optional format ('pdf') or ExtractCallOptions:
const text: string = await DocExtract.extractText(Buffer.from(pdfBytes), "pdf");
// Or instance form: new DocExtract().extractText(Buffer.from(pdfBytes), { format: "pdf" })
```
- Note: Pass `Buffer.from(uint8Array)` (not raw `Uint8Array`, since the type is `Buffer | string`) and explicit `"pdf"` format when passing in-memory bytes.

### 2.3 `unpdf@2.2.3` (Pure JS/TS fallback)
Verified from `https://unpkg.com/unpdf@2.2.3/dist/index.d.mts`:
```ts
import { extractText } from "unpdf";

// IMPORTANT: pass a fresh Uint8Array copy (PDF.js may detach/transfer the underlying ArrayBuffer)
const { totalPages, text } = await extractText(new Uint8Array(pdfBytes), { mergePages: true });
// text is string when mergePages: true (string[] when mergePages: false/omitted)
```

---

## 3. Deterministic Fixture Generation Blueprint (`fixtures/`)

Create a repeatable generator script (e.g., `scripts/generate-fixtures.ts`) and run it once in M1 to commit all 7 fixture files under `fixtures/`. Running via `jubarte-wasm/node` guarantees valid OOXML and exact `paragraphId` anchoring with zero manual XML hand-editing.

### 3.1 `fixtures/small.docx` (Clean Mutual NDA — 0 changes, 0 comments)
Generate via `jubarte.markdownToDocx(SMALL_NDA_MD, JSON.stringify({ page: "letter" }))` with concise, realistic Mutual NDA clauses:
- Heading: `# MUTUAL NON-DISCLOSURE AGREEMENT`
- Preamble: Parties (`Acme Corp` and `Beta Holdings LLC`), Effective Date.
- **Section 1 — Definition of Confidential Information**: Broad definition including oral disclosures without written confirmation (gives realistic playbook rule target).
- **Section 2 — Term and Survival**: Obligations survive for `five (5) years` from disclosure; trade secrets remain protected as long as they qualify under applicable law.
- **Section 3 — Purpose and Permitted Use**: Receiving Party may use Confidential Information solely to evaluate a potential business relationship (`Permitted Purpose`).
- **Section 4 — Compelled Disclosure**: Receiving Party shall provide prompt written notice prior to legally compelled disclosure to allow Disclosing Party to seek a protective order.
- **Section 5 — Return or Destruction**: Within ten (10) business days of written request, Receiving Party shall return or destroy all Confidential Information.
- **Section 6 — Limitation of Liability and Governing Law**: Neither party caps liability for breach of confidentiality; governed by the laws of the State of Delaware, with exclusive jurisdiction in Delaware courts.

### 3.2 `fixtures/counterparty-redlined.docx` (>=2 tracked changes & >=2 comments by `"Counterparty Counsel"`)
Generate directly from `fixtures/small.docx` bytes via `jubarte.applyEditPlan(smallDocxBytes, planJson)`:
1. Parse `JSON.parse(jubarte.readJson(smallDocxBytes)).paragraphs` to look up exact `pN` IDs for Sections 2, 3, 4, and 6 by substring match.
2. Apply an `EditPlan` with:
   - `schema_version: 1`
   - `author: "Counterparty Counsel"`
   - `date: "2026-10-15T14:00:00Z"`
   - `operations` (4 non-overlapping ops on distinct paragraphs):
     1. **Tracked change #1 (`replace`)** on Section 2: `find: "five (5) years"`, `replacement: "one (1) year"`.
     2. **Tracked change #2 (`insert`)** on Section 3: `after: "Permitted Purpose."`, `text: " Notwithstanding the foregoing, Receiving Party may freely use any residuals retained in unaided memory."`.
     3. **Comment #1 (`comment`)** on Section 2: `find: "trade secrets"`, `text: "We require a hard 1-year cap on all confidentiality obligations, including trade secrets."`.
     4. **Comment #2 (`comment`)** on Section 6: `find: "State of Delaware"`, `text: "Counterparty prefers New York governing law and a $50,000 mutual liability cap."`.
3. Assert `out.ok === true` and `out.redline` is defined, copy `new Uint8Array(out.redline)`, call `out.free()`, and write to `fixtures/counterparty-redlined.docx`.
4. Verify:
   - `JSON.parse(jubarte.listChanges(bytes)).length >= 2` (all `author === "Counterparty Counsel"`)
   - `JSON.parse(jubarte.listComments(bytes)).length >= 2` (all `author === "Counterparty Counsel"`)
   - `JSON.parse(jubarte.validateDocument(bytes)).length === 0`.

### 3.3 `fixtures/non-agreement-legal.docx` (Legal document, NOT an agreement)
Generate via `jubarte.markdownToDocx(NON_AGREEMENT_LEGAL_MD)`:
- Example: `# INTERNAL LEGAL MEMORANDUM` (`TO: General Counsel`, `FROM: Litigation Associate`, `RE: Nominative Fair Use Defense Under the Lanham Act`, `DATE: October 10, 2026`), with `## Question Presented`, `## Short Answer`, and `## Analysis` citing *New Kids on the Block v. News America Publishing, Inc.*, 971 F.2d 302 (9th Cir. 1992). Clearly legal prose, zero bilateral contract/offer-acceptance structure.

### 3.4 `fixtures/not-legal.docx` (Non-legal document)
Generate via `jubarte.markdownToDocx(NOT_LEGAL_MD)`:
- Example: `# Classic Dark Chocolate Cake Recipe` with `## Ingredients` (flour, sugar, cocoa powder, eggs, milk, vanilla) and `## Instructions` (preheat oven to 350°F, bake 30–35 minutes). Zero legal terminology.

### 3.5 `fixtures/text.pdf` (Valid minimal text-based PDF with contract clauses)
Build deterministically in TypeScript with exact byte-offset `xref` calculation (no external PDF library required, ~1.5 KB, 100% valid PDF 1.4, uses built-in `/BaseFont /Helvetica` so both `@alexstep/doc-extract` and `unpdf` extract exact ASCII text with zero font-embedding issues):
```ts
function buildMinimalPdf(lines: string[]): Uint8Array {
  const enc = new TextEncoder();
  const escapePdf = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

  // Content stream: empty when lines.length === 0 (for scanned.pdf)
  let streamBody = "";
  if (lines.length > 0) {
    const ops = ["BT", "/F1 11 Tf", "50 740 Td", "16 TL"];
    for (let i = 0; i < lines.length; i++) {
      ops.push(i === 0 ? `(${escapePdf(lines[i])}) Tj` : `T* (${escapePdf(lines[i])}) Tj`);
    }
    ops.push("ET");
    streamBody = ops.join("\n") + "\n";
  }
  const streamLen = enc.encode(streamBody).byteLength;

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    lines.length > 0
      ? "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
      : "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamBody}endstream\nendobj\n`,
  ];

  const chunks: string[] = ["%PDF-1.4\n"];
  let offset = enc.encode(chunks[0]).byteLength;
  const offsets: number[] = [0]; // obj 0 free entry

  for (const obj of objects) {
    offsets.push(offset);
    chunks.push(obj);
    offset += enc.encode(obj).byteLength;
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);

  return enc.encode(chunks.join(""));
}
```
- Populate `fixtures/text.pdf` with 8–10 lines of Mutual NDA contract clauses (title, parties, Confidential Information, 5-year survival, Permitted Purpose, Delaware governing law).

### 3.6 `fixtures/scanned.pdf` (Valid minimal PDF with NO text layer)
Call `buildMinimalPdf([])` — produces a valid 1-page PDF 1.4 (`%PDF-1.4` header, valid `Catalog`/`Pages`/`Page`, empty `/Contents` stream, exact `xref` table) that parses cleanly without throwing a PDF syntax error and extracts `""` (empty trimmed text) in both `@alexstep/doc-extract` and `unpdf`.

### 3.7 `fixtures/expected-ops.json` (Valid `EditOp[]` anchored to `fixtures/small.docx`)
Generated in the same script by reading `JSON.parse(jubarte.readJson(smallDocxBytes)).paragraphs` so `paragraphId` values match `fixtures/small.docx` verbatim. Include 3 `EditOp` items matching `shared/processing_types.ts`:
1. `op: "replace"` on Section 2 (`anchor: "five (5) years"`, `newText: "three (3) years"`, `comment: "Align survival term to standard 3-year preferred position."`, `ruleId: "nda-term-survival"`).
2. `op: "insert"` on Section 5 (`anchor: "ten (10) business days"`, `newText: ", subject to routine archival backup retention"`, `comment: "Add standard automated backup carve-out."`, `ruleId: "nda-return-destruction"`).
3. `op: "comment"` on Section 6 (`anchor: "State of Delaware"`, `comment: "Confirm Delaware venue is acceptable to business stakeholders."`, `ruleId: "nda-governing-law"`).

Verify during generation that every `op.anchor` appears **exactly once** in its target paragraph's `.text` AND that translating `expected-ops.json` into a `jubarte` `EditPlan` and running `jubarte.applyEditPlan(smallDocxBytes, planJson)` returns `out.ok === true`.

---

## 4. Smoke Test Plan (`tests/shared/fixtures-runtime.test.ts`)

Write a `bun:test` suite under `tests/shared/` (e.g., `tests/shared/fixtures-runtime.test.ts`) covering every runtime & fixture invariant:

1. **`jubarte-wasm/node` loads in Bun:**
   - `import * as jubarte from "jubarte-wasm/node"` succeeds.
   - `JSON.parse(jubarte.capabilities()).runtime === "wasm"`.
2. **`fixtures/small.docx` integrity:**
   - `readJson` returns `>= 6` paragraphs with `p0`, `p1`, ... IDs and contains `"MUTUAL NON-DISCLOSURE AGREEMENT"` / `"five (5) years"`.
   - `JSON.parse(jubarte.listChanges(bytes)).length === 0`.
   - `JSON.parse(jubarte.listComments(bytes)).length === 0`.
   - `JSON.parse(jubarte.validateDocument(bytes)).length === 0`.
3. **`fixtures/counterparty-redlined.docx` integrity:**
   - `const changes = JSON.parse(jubarte.listChanges(bytes))` → `changes.length >= 2` and every change has `author === "Counterparty Counsel"`.
   - `const comments = JSON.parse(jubarte.listComments(bytes))` → `comments.length >= 2` and every comment has `author === "Counterparty Counsel"`.
   - `JSON.parse(jubarte.validateDocument(bytes)).length === 0`.
   - Bonus check: `applyEditPlan` with `existing_revisions: "keep"` succeeds on `counterparty-redlined.docx` and preserves the counterparty's existing changes.
4. **`fixtures/non-agreement-legal.docx` & `fixtures/not-legal.docx`:**
   - Both parse cleanly via `jubarte.readJson`, have `>= 3` paragraphs, and `validateDocument` returns `[]`.
   - `non-agreement-legal.docx` contains `"MEMORANDUM"` / `"Lanham Act"`; `not-legal.docx` contains `"Chocolate Cake"`.
5. **PDF extraction (`fixtures/text.pdf` & `fixtures/scanned.pdf`):**
   - Test primary extractor (`@alexstep/doc-extract`: `DocExtract.extractText(Buffer.from(bytes), "pdf")`) with fallback check against `unpdf` (`extractText(new Uint8Array(bytes), { mergePages: true })`):
     - `text.pdf`: extracted text is non-empty and contains `"MUTUAL NON-DISCLOSURE AGREEMENT"` and `"Delaware"`.
     - `scanned.pdf`: extracted text `.trim().length === 0`.
   - Note: If `@alexstep/doc-extract` hits a Bun N-API loader issue on Linux, document it immediately in M1 and use `unpdf` as primary in M2's `PdfIngest` (both packages are installed and verified).
6. **`fixtures/expected-ops.json` applies cleanly to `fixtures/small.docx`:**
   - Parse `expected-ops.json` as `EditOp[]` (`length >= 3`).
   - Verify each `op.paragraphId` exists in `readJson(smallDocx).paragraphs` and `op.anchor` occurs **exact-once** in that paragraph's `.text`.
   - Translate `EditOp[]` → `jubarte` `EditPlan` (`schema_version: 1, author: "Playbook Reviewer", operations: [...]`) and call `jubarte.applyEditPlan(smallDocx, JSON.stringify(plan))`:
     - Assert `out.ok === true` and `out.redline` is non-empty `Uint8Array`.
     - Assert `JSON.parse(jubarte.validateDocument(out.redline)).length === 0`.
     - Assert `JSON.parse(jubarte.listChanges(out.redline)).length >= 2` and `JSON.parse(jubarte.listComments(out.redline)).length >= 3`.
     - Free `out.free()` in `finally`.

---

## 5. Caveats & Edge Cases for M1 Coder

- **Bun preload (`bunfig.toml`)**: Remember `bun test` automatically preloads `./backend/bun_shim.ts`. Ensure M1's `bun_shim.ts` fix lands cleanly so `bun test` doesn't fail during preload.
- **No `PNG` in `jubarte-wasm`**: `docxToPdf` works in `jubarte-wasm/node` full build (`PROJECT.md` already specifies `GET /api/reviews/:id/preview.pdf`).
- **`@alexstep/doc-extract` under Bun 1.2.14**: Has a prebuilt `linux-x64-gnu` N-API addon; verify it runs under Bun in the M1 smoke test, and keep `unpdf` tested alongside it so M2 knows immediately whether `@alexstep/doc-extract` works natively or should fall back to `unpdf`.
