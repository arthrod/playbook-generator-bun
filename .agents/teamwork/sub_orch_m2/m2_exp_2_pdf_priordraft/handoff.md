# M2 Explorer 2 Handoff — PDF Ingest, Prior-Draft Assessment & CLI/Tests

## 1. Repo Conventions & Runtime Constraints
- **TypeScript (`tsconfig.json`)**: `strict: true`, `allowImportingTsExtensions: true`, `moduleResolution: "bundler"`, `noEmit: true`. Always use explicit `.ts` extensions on relative imports (e.g., `../../shared/processing_types.ts`). No `: any`.
- **Includes**: `src/**/*.ts`, `scripts/**/*.ts`, `tests/**/*.ts` are all typechecked by `bun run typecheck` (`bun x tsc --noEmit`).
- **Preload (`bunfig.toml`)**: `preload = ["./backend/bun_shim.ts"]` runs automatically for `bun test` and `bun run`.
- **Test runner**: `bun test tests/` (uses `bun:test` with `describe`, `expect`, `it`).

---

## 2. Verified Package APIs & Probe Results

### `@alexstep/doc-extract` (`0.2.1`)
- **Import**: `import DocExtract from "@alexstep/doc-extract";` (CJS default export class).
- **Signature**: `DocExtract.extractText(input: Buffer | string, formatOrOptions?: "pdf" | ExtractCallOptions): Promise<string>`.
- **Buffer requirement**: Convert `Uint8Array` via `Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)` (or `Buffer.from(bytes)`).
- **Probe results**:
  - `fixtures/text.pdf` → returns 8 newline-separated lines (`MUTUAL NON-DISCLOSURE AGREEMENT\nThis Mutual Non-Disclosure Agreement...` + numbered clauses `1.`–`6.` including `five (5) years` and `State of Delaware`).
  - `fixtures/scanned.pdf` → returns `""` (does **not** throw).
  - Corrupt bytes (`[0, 1, 2, 3]`) → returns `""` (does **not** throw).

### `unpdf` (`2.2.3`)
- **Import**: `import { extractText as unpdfExtractText } from "unpdf";` (ESM named export).
- **Signature**: `extractText(data: Uint8Array, options: { mergePages: true }): Promise<{ totalPages: number; text: string }>`.
- **Buffer safety**: Always pass a fresh copy `new Uint8Array(bytes)` so PDF.js cannot detach the caller's `ArrayBuffer`.
- **Probe results**:
  - `fixtures/text.pdf` → `{ totalPages: 1, text: "<identical 8 lines>" }`.
  - `fixtures/scanned.pdf` → `{ totalPages: 1, text: "" }` (does **not** throw).
  - Corrupt bytes (`[0, 1, 2, 3]`) → throws `InvalidPDFException: Invalid PDF structure.` (and logs a PDF.js warning).

### `jubarte.markdownToDocx` Probe
- Passing raw single-`\n` text from `text.pdf` merges lines 1 & 2 into one paragraph (`p0`).
- Normalizing lines into double-newline paragraphs (`\n\n`) produces **8 clean paragraphs** (`p0` title, `p1` preamble, `p2`–`p7` numbered clauses as `ListParagraph`), passes `jubarte.validateDocument(docx)` with `[]`, and accepts `jubarte.applyEditPlan` cleanly with `ok: true` and `validateDocument` = `[]`.

### DOCX Fixtures Probe (`jubarte-wasm/node`)
- **`fixtures/small.docx`**:
  - 14 paragraphs, `listChanges` = `[]`, `listComments` = `[]`, `validateDocument` = `[]`.
- **`fixtures/counterparty-redlined.docx`**:
  - 14 paragraphs, `validateDocument` = `[]`.
  - `listChanges`: **4 entries**, all `author: "Counterparty Counsel"`:
    - `r2+3` (`kind: "replacement"`, `paragraph: "p5"`, `text: "five → one"`)
    - `r4+5` (`kind: "replacement"`, `paragraph: "p5"`, `text: "5 → 1"`)
    - `r6+7` (`kind: "replacement"`, `paragraph: "p5"`, `text: "years → year"`)
    - `r8` (`kind: "insertion"`, `paragraph: "p7"`, `text: "Notwithstanding the foregoing, Receiving Party may freely use any residuals retained in unaided memory. "`)
  - `listComments`: **2 entries**, both `author: "Counterparty Counsel"`:
    - `id: 0` (`ref: "c0"`, `paragraph: "p5"`, `text: "We require a hard 1-year cap on all confidentiality obligations, including trade secrets."`)
    - `id: 1` (`ref: "c1"`, `paragraph: "p13"`, `text: "Counterparty prefers New York governing law and a $50,000 mutual liability cap."`)
  - Note: raw jubarte comment `id` is a `number` (`0`, `1`); `DocxEngine.listComments` must coerce to `string` (`c.ref ?? String(c.id)` or `String(c.id)`).

---

## 3. Implementation Blueprint

### A. `src/pdf/ingest.ts`
- **Exports**:
  - `export class PdfNoTextError extends Error { readonly code = "PDF_NO_TEXT" as const; constructor(message = "PDF contains no extractable text layer (scanned or image-only PDF).") { super(message); this.name = "PdfNoTextError"; } }`
  - `export interface PdfTextExtractors { primary?: (bytes: Uint8Array) => Promise<string>; fallback?: (bytes: Uint8Array) => Promise<string>; }` (enables deterministic unit tests of the `unpdf` fallback without monkey-patching modules).
  - `export function normalizeExtractedPdfTextToMarkdown(rawText: string): string`
    - Strip NUL/non-whitespace control chars (`[\u0000-\u0008\u000B\u000C\u000E-\u001F]`, replacing `\f` with `\n\n` first).
    - Normalize `\r\n?` → `\n`.
    - Split on `\n`, trim each line, filter out empty lines, join with `"\n\n"`.
  - `export function createPdfIngest(docxEngine: DocxEngine, extractors?: PdfTextExtractors): PdfIngest`
    - Default `primary`: `(bytes) => DocExtract.extractText(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), "pdf")`.
    - Default `fallback`: `async (bytes) => (await unpdfExtractText(new Uint8Array(bytes), { mergePages: true })).text`.
    - `pdfToDocx(bytes: Uint8Array)`:
      1. If `bytes.byteLength === 0`, throw `new PdfNoTextError()`.
      2. Try `primary(bytes)`. If it throws or returns whitespace-only text, record `usedFallback = true` and try `fallback(bytes)` (if `fallback` throws, wrap/throw `PdfNoTextError` if empty/corrupt or propagate? **Recommendation**: if `fallback` throws `InvalidPDFException` or any extraction error and primary yielded no text, throw `new PdfNoTextError("Failed to extract text from PDF: ...")` — or keep `code: "PDF_NO_TEXT"` for empty/scanned and allow corrupt PDFs to also fail clearly with `PdfNoTextError` so callers catching `err.code === "PDF_NO_TEXT"` handle both cleanly, OR check whether `err.name === "InvalidPDFException"`). For `fixtures/scanned.pdf`, neither throws and both return `""`, so `text.trim().length === 0` deterministically throws `new PdfNoTextError()`.
      3. Convert via `normalizeExtractedPdfTextToMarkdown(text)`. If still empty, throw `new PdfNoTextError()`.
      4. Build DOCX via `const docx = await docxEngine.markdownToDocx(markdown)`.
      5. Assemble `warnings`:
         - Always include a string containing `"reconstructed"`, e.g.: `"reconstructed: PDF was converted from extracted text to DOCX; original visual layout and complex formatting may differ."`
         - If `usedFallback` was true (because `primary` threw or returned empty while `fallback` succeeded), push an additional note: `"Primary PDF extractor returned no text; extracted via unpdf fallback."`
      6. Return `{ docx, warnings }`.

### B. `src/review/prior-draft.ts`
- **Exports**:
  - `export async function assessPriorDraft(bytes: Uint8Array, sourceKind: "docx" | "pdf", engine: DocxEngine): Promise<PriorDraftAssessment>`
- **Behavior**:
  - **If `sourceKind === "pdf"`**:
    - Return `{ sourceKind: "pdf", isCounterpartyResponse: false, hasTrackChanges: false, changeCount: 0, insertionCount: 0, deletionCount: 0, hasComments: false, commentCount: 0, authors: [], existingChangesSummary: [], existingCommentsSummary: [], assessmentNote: "PDF input cannot carry DOCX tracked changes or comments; treating as initial draft." }`.
  - **If `sourceKind === "docx"`**:
    - Call `const [changes, comments] = await Promise.all([engine.listChanges(bytes), engine.listComments(bytes)]);`
    - Counts:
      - `changeCount = changes.length`
      - `insertionCount = changes.filter((c) => c.type === "insert" || c.type === "replace").length`
      - `deletionCount = changes.filter((c) => c.type === "delete" || c.type === "replace").length`
        *(Rationale: in OOXML and jubarte, a `replace` change consists of both a deletion and an insertion — e.g. `counterparty-redlined.docx` has 3 `replace` + 1 `insert`, giving `changeCount: 4, insertionCount: 4, deletionCount: 3`.)*
      - `hasTrackChanges = changeCount > 0`
      - `commentCount = comments.length`
      - `hasComments = commentCount > 0`
      - `isCounterpartyResponse = hasTrackChanges || hasComments`
    - Authors:
      - Collect non-empty `author.trim()` from both `changes` and `comments`, deduplicate via `Set`, and sort alphabetically.
    - `assessmentNote`:
      - If `!isCounterpartyResponse`: `"No prior tracked changes or comments detected; proceeding with standard initial-draft playbook review."`
      - If `isCounterpartyResponse`: Include change count, comment count, authors list, and explicit directive that existing edits/comments were made by the counterparty and should be assessed globally to avoid redline ping-pong loops.

### C. `scripts/assess-prior-draft.ts`
- **Contract** (`PROJECT.md` lines 228–230):
  - `bun run scripts/assess-prior-draft.ts <path/to/file.docx|file.pdf>`
  - Prints JSON `PriorDraftAssessment` to stdout and exits `0`.
  - Exits non-zero (`process.exit(1)`) with a concise error message on stderr if:
    - No file path argument is provided.
    - Extension is not `.docx` or `.pdf` (case-insensitive).
    - File does not exist or cannot be read.
- **Implementation notes**:
  - Use `readFileSync` from `node:fs` and `extname` from `node:path`.
  - Instantiate the `DocxEngine` from `../src/docx/engine.ts` (coordinate exact factory/class name with M2 Explorer 1).
  - Write only `console.log(JSON.stringify(assessment, null, 2))` to stdout so callers can `JSON.parse(stdout)` cleanly.

### D. Tests
1. **`tests/pdf/ingest.test.ts`**:
   - `fixtures/text.pdf`: returns `{ docx, warnings }`, `docx.byteLength > 0`, `warnings.some((w) => w.toLowerCase().includes("reconstructed"))` is `true`, `docxEngine.readParagraphs(docx)` returns `>= 6` paragraphs containing `"MUTUAL NON-DISCLOSURE AGREEMENT"` and `"Delaware"`, and `jubarte.validateDocument(docx)` has 0 errors.
   - `fixtures/scanned.pdf`: rejects with `PdfNoTextError` where `err.code === "PDF_NO_TEXT"`.
   - Empty `Uint8Array(0)`: rejects with `PdfNoTextError` (`code === "PDF_NO_TEXT"`).
   - Fallback test (via `createPdfIngest(engine, { primary: async () => { throw new Error("boom"); } })`): falls back to `unpdf` on `fixtures/text.pdf`, still produces valid DOCX with `>= 6` paragraphs and `'reconstructed'` warning.
2. **`tests/review/prior-draft.test.ts`**:
   - `fixtures/small.docx` (`"docx"`): `isCounterpartyResponse === false`, `hasTrackChanges === false`, `changeCount === 0`, `insertionCount === 0`, `deletionCount === 0`, `hasComments === false`, `commentCount === 0`, `authors === []`, `existingChangesSummary === []`, `existingCommentsSummary === []`.
   - `fixtures/counterparty-redlined.docx` (`"docx"`): `isCounterpartyResponse === true`, `hasTrackChanges === true`, `changeCount === 4`, `insertionCount === 4`, `deletionCount === 3`, `hasComments === true`, `commentCount === 2`, `authors` equals `["Counterparty Counsel"]`, `existingChangesSummary.length === 4`, `existingCommentsSummary.length === 2`, `assessmentNote` mentions counterparty / global assessment.
   - `fixtures/text.pdf` (`"pdf"`): `sourceKind === "pdf"`, `isCounterpartyResponse === false`, all counts 0, `authors === []`.
   - CLI tests via `Bun.spawnSync(["bun", "run", "scripts/assess-prior-draft.ts", ...])`:
     - `fixtures/small.docx` → exit code `0`, valid JSON with `isCounterpartyResponse: false`.
     - `fixtures/counterparty-redlined.docx` → exit code `0`, valid JSON with `isCounterpartyResponse: true`, `changeCount: 4`, `commentCount: 2`.
     - `fixtures/text.pdf` → exit code `0`, valid JSON with `sourceKind: "pdf"`, `isCounterpartyResponse: false`.
     - Missing file / bad extension → non-zero exit code, non-empty stderr.
