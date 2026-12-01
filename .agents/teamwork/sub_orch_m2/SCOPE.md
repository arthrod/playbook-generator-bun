# Milestone M2 Scope — DOCX Engine, PDF Ingest & Prior-Draft Assessment Script

## Owned Files (STRICT — do NOT edit outside these paths)
- `src/docx/` (`src/docx/engine.ts` and helpers)
- `src/pdf/` (`src/pdf/ingest.ts` and helpers)
- `src/review/prior-draft.ts`
- `scripts/assess-prior-draft.ts`
- `tests/docx/`
- `tests/pdf/`
- `tests/review/prior-draft.test.ts`

## Deliverables & Acceptance Criteria
1. **`src/docx/engine.ts`** implementing `DocxEngine` (`shared/processing_types.ts`) via `jubarte-wasm/node`:
   - `readParagraphs(bytes)`: stable, unique `pN` IDs, `index`, `text`, `sectionPath`.
   - `applyPlan(bytes, ops, opts)`:
     - Validates anchor uniqueness (exact-once in target paragraph) BEFORE calling `jubarte` — throws typed `AnchorError` (naming the failing op) on missing/ambiguous anchor with NO partial output and input bytes untouched.
     - Maps `EditOp` (`replace` | `insert` | `delete` | `comment`) to `jubarte` `EditPlan` JSON (`schema_version: 1`, `author: opts.author`, `existing_revisions: opts.existingRevisions ?? "keep"`).
     - If `opts.generalComment` is provided, inserts it as the **first comment** (anchored to the first non-empty paragraph) so `listComments(output)[0]` contains the general reviewer comment.
     - Atomic all-or-nothing execution via `applyEditPlan`, returning `redline` DOCX `Uint8Array`.
   - `listChanges(bytes)`: returns normalized `ExistingChangeSummary[]` (`id`, `type`, `author`, `text`, `paragraphId`).
   - `listComments(bytes)`: returns `ExistingCommentSummary[]` (`id`, `author`, `text`, `paragraphId`).
   - `renderPreviewPdf(bytes)`: returns valid `%PDF-` `Uint8Array` showing tracked changes & comments.
   - `markdownToDocx(markdown)`: returns valid DOCX `Uint8Array`.
2. **`src/pdf/ingest.ts`** implementing `PdfIngest` (`shared/processing_types.ts`):
   - Extracts text via `@alexstep/doc-extract` with `unpdf` fallback.
   - Empty / whitespace-only text throws typed error with `code = "PDF_NO_TEXT"`.
   - Reconstructs DOCX via `DocxEngine.markdownToDocx` and returns `{ docx, warnings: ["Document was reconstructed from PDF; original layout and native track-changes fidelity may differ."] }` (containing `'reconstructed'`).
3. **`src/review/prior-draft.ts` & `scripts/assess-prior-draft.ts`**:
   - `assessPriorDraft(bytes, sourceKind, engine?)`: inspects DOCX changes & comments, computes `isCounterpartyResponse`, counts, deduplicated `authors`, summaries, and `assessmentNote`; handles PDF cleanly (`isCounterpartyResponse: false`, counts `0`).
   - CLI `scripts/assess-prior-draft.ts <file.docx|file.pdf>`: detects kind by extension, prints JSON `PriorDraftAssessment` to stdout, exits 0; exits non-zero with message to stderr on missing/invalid file.
4. **Tests**:
   - `tests/docx/`, `tests/pdf/`, `tests/review/prior-draft.test.ts` covering all acceptance criteria.
   - Canonical checks: `bun run typecheck` (`bun x tsc --noEmit`) and `bun test tests/docx/ tests/pdf/ tests/review/prior-draft.test.ts`.
