# M2 Explorer 1 Handoff — `jubarte-wasm/node` & `DocxEngine`

## 1. Package & Import Details

- **Package**: `jubarte-wasm@0.20.0` (installed in `node_modules/jubarte-wasm/`).
- **Import path**: `import * as jubarte from "jubarte-wasm/node";`
  - Resolves via `package.json` `"./node"` export to `./node/jubarte_wasm.js` + `./node/jubarte_wasm.d.ts` (full WASM build including PDF rendering, edit plans, validation, and markdown conversion).
  - Synchronous WASM functions; `DocxEngine` methods are `async` (`Promise<...>`) per `shared/processing_types.ts`.
- **CRITICAL WASM Memory / Handle Gotcha**:
  - `applyEditPlan()` returns an `EditOutput` WASM class instance with `.free()` (and `[Symbol.dispose]()`).
  - **ALWAYS** copy `out.redline` into an independent JS `Uint8Array` (`new Uint8Array(out.redline)`) and call `out.free()` in `finally` **BEFORE** invoking any subsequent `jubarte.*` call (e.g. `validateDocument`, `listChanges`, `listComments`). Calling another WASM function while an unfreed `EditOutput` is still live caused a spurious `INPUT_LIMIT` error in Bun; freeing `out` immediately after copying `redline` eliminated it completely.

---

## 2. Exact Runtime Shapes & Signatures (Verified Against Fixtures)

### 2.1 `readJson(bytes: Uint8Array, optionsJson?: string | null): string`
- Returns JSON with top-level keys: `schema_version`, `source_sha256`, `summary`, `paragraphs`, `stories`, `tables`, `controls`, `changes`, `comments`.
- Each item in `paragraphs` has exact shape:
  ```ts
  interface JubarteParagraph {
    index: number;          // 0-based
    id: string;             // "p0", "p1", ...
    text: string;           // accepted/current paragraph text (even when revisions exist)
    style: string | null;   // e.g. "Heading1", "Heading2", "Title", or null
    numbered: boolean;
    in_table: boolean;
    page_break: boolean;
    runs: Array<{ start: number; end: number; bold: boolean; italic: boolean; underline: boolean; highlight: string | null }>;
    limitations: string[];  // e.g. ["revision"] on paragraphs with tracked changes
  }
  ```
- **Deriving `Paragraph.sectionPath: string[]`**:
  - Maintain a heading stack as you iterate `paragraphs`:
    - Match `style` against `/^Heading\s*(\d+)$/i` (level = `parseInt(match[1], 10)`) or `"Title"` (level = `1`).
    - When a heading paragraph is encountered: pop stack entries with `level >= currentLevel`, push `{ level, title: p.text.trim() }`, and set that paragraph's `sectionPath` to the stack titles (or ancestor titles; including current heading titles `[...stack.map(h => h.title)]` is clean and deterministic).
    - Non-heading paragraphs inherit `[...stack.map(h => h.title)]`.
  - On `fixtures/small.docx`, `p0` has `style: "Heading1"` (`"MUTUAL NON-DISCLOSURE AGREEMENT"`), `p2`/`p4`/`p6`/`p8`/`p10`/`p12` have `style: "Heading2"` (`"1. Definition..."`, `"2. Term and Survival"`, etc.), so `p5` gets `sectionPath: ["MUTUAL NON-DISCLOSURE AGREEMENT", "2. Term and Survival"]`.

### 2.2 `listChanges(bytes: Uint8Array, authors?: string[] | null): string`
- Returns JSON array of logical changes:
  ```ts
  interface JubarteChange {
    id: string;         // e.g. "r2+3", "r8"
    ref: string;        // same as id
    kind: "insertion" | "deletion" | "replacement" | "move" | "formatting" | string;
    target?: string;    // e.g. "text"
    author?: string;    // e.g. "Counterparty Counsel"
    date?: string;      // ISO 8601
    text?: string;      // e.g. "five → one" for replacement, inserted/deleted text otherwise
    paragraph?: string; // e.g. "p5", "p7"
    members?: Array<{ id: string; kind: string; target?: string; date?: string; text?: string }>;
  }
  ```
- **Mapping to `ExistingChangeSummary`**:
  - `id`: `c.id ?? c.ref`
  - `type`:
    - `"insertion"` → `"insert"`
    - `"deletion"` → `"delete"`
    - `"replacement"` → `"replace"`
    - `"move"` → `"move"`
    - anything else (e.g. `"formatting"`) → `"other"`
  - `author`: `c.author ?? "Unknown"`
  - `text`: `c.text ?? ""`
  - `paragraphId`: `c.paragraph` (omit or `undefined` if absent)
- Observed on `fixtures/counterparty-redlined.docx`: 4 logical changes (`r2+3`, `r4+5`, `r6+7` all `kind: "replacement"` on `p5`; `r8` `kind: "insertion"` on `p7`), all `author: "Counterparty Counsel"`.

### 2.3 `listComments(bytes: Uint8Array, author?: string | null, latest?: boolean | null): string`
- Returns JSON array of comments:
  ```ts
  interface JubarteComment {
    id: number | string;  // NOTE: runtime returns number (0, 1, 2, ...)
    ref?: string;         // e.g. "c0", "c1", "c2"
    author?: string;      // e.g. "Counterparty Counsel"
    initials?: string;
    date?: string;
    text?: string;
    done?: boolean;
    paragraph?: string;   // e.g. "p5", "p13"
    anchor_text?: string;
  }
  ```
- **Mapping to `ExistingCommentSummary`**:
  - `id`: `c.ref ?? String(c.id)` (guarantees `string`, matches jubarte short id `"c0"`, `"c1"`, ...)
  - `author`: `c.author ?? "Unknown"`
  - `text`: `c.text ?? ""`
  - `paragraphId`: `c.paragraph`
- Observed on `fixtures/counterparty-redlined.docx`: 2 comments (`c0` on `p5`, `c1` on `p13`), both `author: "Counterparty Counsel"`.

### 2.4 `applyEditPlan(bytes: Uint8Array, planJson: string): EditOutput`
- **Plan JSON schema**:
  ```ts
  interface JubartePlan {
    schema_version: 1;
    author: string;
    existing_revisions?: "keep" | "accept" | "reject" | "refuse"; // default in jubarte is "refuse"!
    operations: JubarteOperation[];
  }
  ```
- **Default `existing_revisions`**: Pass `opts.existingRevisions ?? "keep"`. Verified: `"keep"` works cleanly on BOTH clean docs (`small.docx`) AND redlined docs (`counterparty-redlined.docx`, even when editing `p5` which already has Counterparty Counsel revisions — preserves all counterparty changes + adds reviewer changes, with `validateDocument(redline)` returning `[]`).
- **Operation mapping (`EditOp` → `JubarteOperation`)**:
  - `op.op === "replace"`:
    `{ kind: "replace", paragraph: op.paragraphId, find: op.anchor, replacement: op.newText ?? "", ...(op.comment?.trim() ? { comment: op.comment } : {}) }`
  - `op.op === "insert"`:
    `{ kind: "insert", paragraph: op.paragraphId, after: op.anchor, text: op.newText ?? "", ...(op.comment?.trim() ? { comment: op.comment } : {}) }`
  - `op.op === "delete"`:
    `{ kind: "delete", paragraph: op.paragraphId, find: op.anchor, ...(op.comment?.trim() ? { comment: op.comment } : {}) }`
  - `op.op === "comment"`:
    `{ kind: "comment", paragraph: op.paragraphId, find: op.anchor, text: op.comment }`
- **General Reviewer Comment (`opts.generalComment`)**:
  - When `opts.generalComment?.trim()` is provided:
    - Read paragraphs via `readJson(bytes)` and find the first non-empty paragraph: `const firstPara = snap.paragraphs.find((p) => p.text.trim().length > 0)`.
    - If found, **prepend** as `operations[0]`:
      `{ kind: "comment", paragraph: firstPara.id, find: firstPara.text, text: opts.generalComment.trim() }`
      (Verified: using full `firstPara.text` guarantees an exact-once match `matches: 1` even on short or repetitive headings.)
  - **Comment ordering nuance (IMPORTANT for tests)**:
    - On a **clean** document (`small.docx`), prepending the general comment makes it `c0` → `listComments(redline)[0]` IS the general comment!
    - On a **counterparty-redlined** document (`counterparty-redlined.docx`) that already has comments `c0` (`p5`) and `c1` (`p13`), `jubarte` appends new comments to `comments.xml` with incrementing IDs (`c2`, `c3`, `c4`), and `listComments(redline)` returns comments in ID order (`[c0, c1, c2, c3, c4]`). So `c2` (anchored on `p0`, first visually in Word/PDF) is the **first comment authored by `opts.author`** (`listComments(redline).filter(c => c.author === opts.author)[0]`), while preserving `c0` and `c1`.
- **Empty operations**:
  - `operations: []` returns `out.ok === true` with `out.redline` valid. Still copy `new Uint8Array(out.redline)` and `out.free()`.
- **Refusal / error handling**:
  - `applyEditPlan` returns refusal as data (`out.ok === false`), NOT an exception.
  - `out.json` contains `{ code, operation, message, outcomes: [...] }` (e.g. `code: "ANCHOR_NOT_FOUND"`).
  - Throw a descriptive `Error` containing `code`, `operation`, and `message` (and free `out` in `finally`).

### 2.5 `docxToPdf` (`renderPreviewPdf`)
- Signature: `docxToPdf(docx: Uint8Array, compress?: boolean | null, revisions?: string | null, revision_palette?: string | null, move_comments?: boolean | null, changed_only?: boolean | null): Uint8Array`
- Recommended call: `new Uint8Array(jubarte.docxToPdf(bytes, true, "word"))` (or `"conventional"` — both produce valid `%PDF-1.4` bytes with tracked changes and comment balloons; `"word"` renders Word-style redline markup & balloons, `"conventional"` renders Litera-style red/blue/green marks & balloons; either starts with `%PDF-` and is ~44 KB on `counterparty-redlined.docx`).

### 2.6 `markdownToDocx`
- Signature: `markdownToDocx(text: string, options_json?: string | null, reference?: Uint8Array | null): Uint8Array`
- Call: `new Uint8Array(jubarte.markdownToDocx(markdown))`.
- Verified: produces valid OOXML (`validateDocument` returns `[]`) with proper `Heading1`/`Heading2` styles and `p0`/`p1` IDs.

### 2.7 `validateDocument`
- Signature: `validateDocument(docx: Uint8Array): string`
- Returns JSON array of validity findings; `[]` means valid OOXML.
- Consider exporting a helper `validateDocx(bytes: Uint8Array): unknown[]` (or method on `JubarteDocxEngine`) for tests and internal checks.

---

## 3. Concrete Blueprint for `src/docx/engine.ts`

1. Export `class JubarteDocxEngine implements DocxEngine` and a default factory `createDocxEngine(): DocxEngine` (plus optional singleton `docxEngine`).
2. Methods:
   - `async readParagraphs(bytes: Uint8Array): Promise<Paragraph[]>`: parse `jubarte.readJson(bytes)`, build `sectionPath` via heading stack, return `Paragraph[]`.
   - `async listChanges(bytes: Uint8Array): Promise<ExistingChangeSummary[]>`: parse `jubarte.listChanges(bytes)`, map `kind` → `type`, normalize `author`/`text`/`paragraphId`.
   - `async listComments(bytes: Uint8Array): Promise<ExistingCommentSummary[]>`: parse `jubarte.listComments(bytes)`, map `id: c.ref ?? String(c.id)`, normalize `author`/`text`/`paragraphId`.
   - `async applyPlan(bytes: Uint8Array, ops: EditOp[], opts: ApplyPlanOptions): Promise<Uint8Array>`:
     - Build `operations` array: prepend general comment op on first non-empty paragraph if `opts.generalComment?.trim()` is non-empty, then map each `EditOp`.
     - Set `existing_revisions: opts.existingRevisions ?? "keep"`.
     - Call `jubarte.applyEditPlan(bytes, JSON.stringify(plan))`, copy `new Uint8Array(out.redline)` inside `try`, call `out.free()` in `finally`.
     - If `!out.ok || !out.redline`, parse `out.json` for `code`/`message` and throw `Error`.
   - `async renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array>`: return `new Uint8Array(jubarte.docxToPdf(bytes, true, "word"))`.
   - `async markdownToDocx(markdown: string): Promise<Uint8Array>`: return `new Uint8Array(jubarte.markdownToDocx(markdown))`.
   - Extra helper `validate(bytes: Uint8Array): Array<Record<string, unknown>>` (parses `jubarte.validateDocument(bytes)`).
3. Recommended unit tests in `tests/docx/engine.test.ts`:
   - `readParagraphs` on `fixtures/small.docx`: verifies `p0..p13` IDs, indices, text, and non-empty `sectionPath` (e.g. `p5` under `["MUTUAL NON-DISCLOSURE AGREEMENT", "2. Term and Survival"]`).
   - `applyPlan` on `fixtures/small.docx` with `fixtures/expected-ops.json` + `generalComment`: verifies `validateDocument` is `[]`, `listChanges` has >= 2 changes, `listComments` has `generalComment` at `[0]` (`p0`), and all ops applied cleanly.
   - `applyPlan` with `delete` op as well (covering all 4 op kinds: `replace`, `insert`, `delete`, `comment`).
   - `applyPlan` on `fixtures/counterparty-redlined.docx` with `existingRevisions: "keep"` + `generalComment` + edits on `p5` and `p11`: verifies `validateDocument` is `[]`, all original `Counterparty Counsel` changes & comments are preserved, new `Playbook Reviewer` changes & comments are added, and the first comment by `Playbook Reviewer` is `generalComment` on `p0`.
   - `applyPlan` refusal on nonexistent anchor throws descriptive error containing `ANCHOR_NOT_FOUND`.
   - `renderPreviewPdf` on redlined DOCX returns `Uint8Array` starting with `%PDF-`.
   - `markdownToDocx` round-trips through `readParagraphs` and passes `validateDocument`.
