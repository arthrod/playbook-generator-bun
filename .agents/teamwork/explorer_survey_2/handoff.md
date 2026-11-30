# Survey Explorer 2 Handoff — Environment, Tooling, OpenRouter & Jubarte Probe

**Executive Summary:** The VM runs **Bun 1.2.14** on Linux `x86_64` (GLIBC 2.39) with full outbound access to npm and OpenRouter, but **`OPENROUTER_API_KEY` is currently UNSET** in the environment and `jubarte` is not preinstalled as a native binary. **`jubarte-wasm@0.20.0`** (Apache-2.0) and **`@alexstep/doc-extract@0.2.1`** (with `linux-x64-gnu` native bindings) are both available on npm and cover the entire DOCX/PDF pipeline in-process, with one important caveat: `jubarte-wasm` renders **PDF** (`docxToPdf`/`renderPdf`), **not PNG**. On OpenRouter, **5 free models** currently advertise `structured_outputs: true`, led by `openrouter/free` and `baidu/ernie-5.5-flash-preview:free`.

---

## 1. Observation

### 1.1 Runtime & System Versions
Observed via direct command execution on `Linux devbox 6.18.57 x86_64 GNU/Linux` (`Ubuntu GLIBC 2.39-0ubuntu8.12`):

| Tool | Status | Path / Version |
|---|---|---|
| `bun` | Installed | `/usr/local/bun/bin/bun` — `1.2.14` |
| `node` | Installed | `/opt/nvm/current/bin/node` — `v22.23.5` |
| `python3` | Installed | `/opt/pyenv/shims/python3` — `Python 3.12.16` |
| `cargo` | Installed | `/opt/cargo/bin/cargo` — `cargo 1.100.0 (3acc79c0c 2026-11-05)` |
| `rustc` | Installed | `/opt/cargo/bin/rustc` — `rustc 1.100.0 (0ef1bc386 2026-11-09)` |
| `pdftotext` | **Not found** | — |
| `soffice` | **Not found** | — |
| `jubarte` / `jubarte-mcp` | **Not found** | Not on `PATH`; `/home/antigravity/arthrod/jubarte/target` does not exist |

Python 3rd-party document libraries checked (`pypdf`, `PyPDF2`, `docx`, `pdfplumber`, `fitz`, `pdfminer`, `jubarte`, `lxml`): **all NOT INSTALLED** (only stdlib `zipfile` is present).

### 1.2 Environment Variables & `.env` Files (Presence Only)
- Checked `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, `GEMINI_API_KEY`: **all UNSET**.
- `env | cut -d= -f1 | grep -iE 'openrouter|openai|anthropic|gemini|google|llm|api_key|token'` returned only:
  - `GDRIVE_TOKEN_FILE`
  - `GITHUB_TOKEN_FILE`
- No `.env*` files found in `/home/antigravity/jandira-tech/playbook-generator` or `/home/antigravity/`.
- No `OPENROUTER_API_KEY` reference found in `~/.bashrc`, `~/.profile`, `~/.bash_profile`, `~/.zshrc`, `/etc/environment`, or `/etc/profile`.

### 1.3 Existing Repo State (`package.json`, `node_modules`, `backend/bun_shim.ts`)
- `/home/antigravity/jandira-tech/playbook-generator/package.json`:
  - Dependencies: `"hono": "^4.13.23"`, `"openai": "^7.65.0"`
  - Scripts: `"start": "bun run backend/server.bun.ts"`
- `node_modules/` currently contains only `.cache`, `hono`, and `openai`.
- `/home/antigravity/jandira-tech/playbook-generator/backend/bun_shim.ts` (lines 113–116):
  - Maps `https://esm.town/v/std/openai` directly to `{ OpenAI }` from the `openai` npm package (`^7.65.0`), without setting `baseURL` or `apiKey` (so `new OpenAI()` currently defaults to OpenAI's endpoint and `OPENAI_API_KEY`).

### 1.4 OpenRouter Free Model Availability (Live Query)
Queried `GET https://openrouter.ai/api/v1/models`: returned **475** total models, **13** free/zero-priced models.

**Free models with BOTH `structured_outputs` and `response_format` in `supported_parameters`:**

| Model ID | Context | Max Completion | Modality | Key `supported_parameters` |
|---|---:|---:|---|---|
| `openrouter/free` | 200,000 | provider-dependent | `text+image->text` | `structured_outputs`, `response_format`, `tools`, `reasoning`, `seed`, `temperature` |
| `baidu/ernie-5.5-flash-preview:free` | 1,024,000 | 921,600 | `text->text` | `structured_outputs`, `response_format`, `tools`, `reasoning`, `temperature` |
| `particle-ai/particle-1:free` | 1,048,576 | 943,718 | `text+image->text` | `structured_outputs`, `response_format`, `tools`, `reasoning`, `seed`, `temperature` |
| `nvidia/nemotron-3.5-super-vl:free` | 1,000,000 | 131,072 | `text+image+video->text` | `structured_outputs`, `response_format`, `tools`, `reasoning`, `seed`, `temperature` |
| `liquid/lfm-3-1.7b:free` | 262,144 | 8,192 | `text->text` | `structured_outputs`, `response_format`, `tools`, `reasoning`, `seed`, `temperature` |

**Free models with `response_format` ONLY (NO `structured_outputs`):**
- `google/gemma-4-31b-it:free` (ctx=262,144)
- `google/gemma-4-26b-a4b-it:free` (ctx=262,144)
- `recursive/flint-v1.0:free` (ctx=262,144)
- (`google/lyria-3-clip-preview`, `google/lyria-3-pro-preview` — audio/music preview models, not text LLMs)

**Free models with NEITHER `structured_outputs` nor `response_format`:**
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`
- `nvidia/nemotron-3-ultra-550b-a55b:free`
- `nvidia/nemotron-3.5-lightning:free`

*(Note: older commonly cited IDs such as `meta-llama/*:free`, `qwen/*:free`, `openai/gpt-oss-*:free` are NOT in the current OpenRouter free catalog.)*

### 1.5 Jubarte Availability & API Surface
- Native binary: not installed on `PATH`; `/home/antigravity/arthrod/jubarte` is a clean source checkout (`target/` does not exist).
- npm registry:
  - **`jubarte-wasm@0.20.0`** (Apache-2.0, zero runtime deps, `unpackedSize` ~104.6 MB across all builds): exports `.` / `./node` (full), `./slim` / `./node-slim`, `./redlines` / `./node-redlines`, `./pdf` / `./node-pdf`, and `./web*` browser builds.
  - **`jubarte-redlines@0.20.0`** (Apache-2.0, depends on `jubarte-wasm@^0.20.0`): Node/WASM CLI wrapper (`npx jubarte-redlines`).
- Verified exported functions in `/home/antigravity/arthrod/jubarte/docs/api/jubarte-wasm-node-v0.20.0.d.ts`:
  - **Reading / Inspection:** `readJson(docx, optionsJson?)` (line 526), `readView(docx, optionsJson?)` (line 540), `inspectDocument(docx)` (line 424), `documentMarkdown(docx)` (line 305), `forEdit(docx, optionsJson?)` (line 376), `sourceSha256(docx)` (line 638).
  - **Tracked-Change & Comment Detection (Requirement 3):** `listChanges(docx, authors?)` (line 443), `listComments(docx, author?, latest?)` (line 454), `getRevisions(docx, inputLimitsJson?)` (line 387).
  - **Editing / Redlining:** `applyEditPlan(docx, planJson, name?, syntax?) -> EditOutput` (line 152, returns `{ ok, clean, redline, patch, json }`; supports `existing_revisions: "keep"` to preserve another party's tracked changes and add ours beside them, per `skills/jubarte-documents/SKILL.md` lines 145–152), `previewEditPlan(docx, planJson, syntax?)` (line 512), `planError(planJson)` (line 505), `compareDocuments(orig, mod, author)` (line 254), `acceptChanges` / `rejectChanges` / `acceptRevisions` / `rejectRevisions`.
  - **DOCX Reconstruction from Markdown (for PDFs):** `markdownToDocx(text, optionsJson?, reference?) -> Uint8Array` (line 483).
  - **Rendering / Preview:** `docxToPdf(docx, compress?, revisions?, revisionPalette?, moveComments?, changedOnly?) -> Uint8Array` (line 330) and `renderPdf(docx, revisions?, revisionPalette?) -> RenderOutput` (line 593, full build only). **Explicit limitation (line 176–177):** *"PDF and field refresh only in the full build, PNG never."*
  - **Validation:** `validateDocument(docx)` (line 683), `repairDocument(docx)` (line 601), `auditTracked(original, edited, author)` (line 173).

### 1.6 PDF / DOCX / Test npm Packages (Registry Probe)
All candidate packages are reachable on `https://registry.npmjs.org/`:

| Package | Latest | License | Notes |
|---|---:|---|---|
| `jubarte-wasm` | `0.20.0` | Apache-2.0 | Full Node/WASM DOCX engine (no native deps) |
| `jubarte-redlines` | `0.20.0` | Apache-2.0 | WASM CLI wrapper over `jubarte-wasm` |
| `@alexstep/doc-extract` | `0.2.1` | MIT | Rust N-API extractor; includes `@alexstep/doc-extract-linux-x64-gnu` matching this host (`x86_64`, GLIBC 2.39) + `wasm32-wasi` fallback |
| `unpdf` | `2.2.3` | MIT | Pure JS/TS PDF extraction across JS runtimes (good fallback if N-API fails under Bun) |
| `pdf-parse` | `2.4.5` | Apache-2.0 | Pure TS PDF extraction |
| `docx` | `9.16.2` | MIT | Declarative DOCX creation (only needed if `jubarte-wasm`'s `markdownToDocx` is insufficient) |
| `jszip` | `3.10.2` | MIT OR GPL-3.0-or-later | ZIP inspection (only needed if inspecting raw OOXML) |
| `happy-dom` | `21.0.4` | MIT | Lightweight DOM for frontend tests |
| `bunview` | `0.0.3` | MIT | Webview bindings for Bun (very early v0.0.3) |
| `pdfjs-dist` | `6.5.438` | Apache-2.0 | PDF.js for in-browser PDF rendering if needed |

---

## 2. Logic Chain

1. **OpenRouter Client Adaptation (Observation 1.3 & 1.4):**
   - `openai@^7.65.0` is already installed and shimmed in `backend/bun_shim.ts`.
   - OpenRouter exposes an OpenAI-compatible Chat Completions endpoint at `https://openrouter.ai/api/v1` supporting `response_format: { type: "json_schema", json_schema: { ..., strict: true } }` on models with `structured_outputs` in `supported_parameters`.
   - Configuring `new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1", defaultHeaders: { "HTTP-Referer": ..., "X-Title": ... } })` satisfies Requirement (1) cleanly for both existing playbook-extraction code (`backend/llm.ts`) and the new processing/decision pipeline.
   - Using `openrouter/free` as the default model (overridable via `OPENROUTER_MODEL`, with `baidu/ernie-5.5-flash-preview:free` or `nvidia/nemotron-3.5-super-vl:free` as concrete fallbacks) avoids breaking when individual `:free` models rotate out, while guaranteeing `structured_outputs` support per live catalog metadata.

2. **DOCX Engine Strategy — `jubarte-wasm@0.20.0` Full Node Build (Observation 1.1 & 1.5):**
   - Native `jubarte` CLI is absent and would require a multi-minute Rust release build; `jubarte-wasm@0.20.0` installs in seconds from npm with zero native dependencies and exposes the complete `jubarte` API in-process.
   - Every requirement of the processing pipeline maps 1:1 to `jubarte-wasm`:
     - Paragraph extraction with stable `pN` ids: `readJson(docx)` / `inspectDocument(docx)`.
     - **Requirement (3) prior-redline / comment detection script**: `listChanges(docx)` + `listComments(docx)` directly return JSON arrays of existing tracked changes and comments (with authors, ids, anchored text), deterministically answering whether a document is a counter-draft in response to prior comments/edits.
     - Applying tracked changes + comments atomically: `applyEditPlan(docx, planJson)` with `"existing_revisions": "keep"` when `listChanges(docx).length > 0` so the counterparty's changes are preserved alongside ours.
     - PDF-to-DOCX reconstruction: `markdownToDocx(extractedMarkdown)` converts extracted PDF text into a valid DOCX without needing `docx` npm.
     - Preview: `docxToPdf(docx, true, "conventional")` (or `"word"`) produces a real Word-layout PDF with tracked changes and comment balloons, which can be served via `GET /api/reviews/:id/preview.pdf` and rendered directly in the browser (`<iframe>`/`<embed>` or `pdfjs-dist`). Because `jubarte-wasm` never produces PNGs, serving PDF preview avoids needing the native Rust binary.

3. **PDF Text Extraction Strategy (Observation 1.1 & 1.6):**
   - Neither `pdftotext` nor Python PDF libraries are installed, so PDF extraction must use an npm package.
   - `@alexstep/doc-extract@0.2.1` ships a prebuilt `linux-x64-gnu` N-API binary matching this VM and aligns with `playbook_process.txt` (Decision D3).
   - `unpdf@2.2.3` (pure JS/TS, MIT) is a reliable fallback if Bun 1.2.14 hits any N-API incompatibility with `@alexstep/doc-extract`.

---

## 3. Caveats

1. **`OPENROUTER_API_KEY` is UNSET in the current environment:** Live OpenRouter API calls cannot be verified until the key is injected into the environment or a `.env` file (Bun loads `.env` automatically). Automated tests should use mocked HTTP / `FakeLlmProvider`, and live smoke tests should gate on `Boolean(process.env.OPENROUTER_API_KEY)`.
2. **Untested Bun 1.2.14 runtime compatibility (read-only survey):** Because no packages were installed during this survey, `jubarte-wasm@0.20.0` (`./node`) and `@alexstep/doc-extract@0.2.1` have not yet been executed inside Bun 1.2.14. A quick Wave 1 install + spike (`bun run spike/jubarte.ts` and a PDF extract check) is still necessary to confirm Bun's WASM/N-API loaders work cleanly (with `unpdf` as instant PDF fallback and `jubarte-redlines` CLI / native Rust build as Jubarte fallback).
3. **No PNG output in `jubarte-wasm`:** `playbook_process.txt` originally specified `GET /api/reviews/:id/preview/:page.png`, but `jubarte-wasm@0.20.0` explicitly documents *"PDF and field refresh only in the full build, PNG never."* Either adapt preview to PDF (`GET /api/reviews/:id/preview.pdf` — recommended, zero build cost) or compile the native `jubarte` CLI from `/home/antigravity/arthrod/jubarte`.
4. **OpenRouter free model routing & strict `json_schema` quirks:** `openrouter/free` routes dynamically among free models; while it advertises `structured_outputs: true`, individual upstream free providers occasionally reject strict `json_schema` or return markdown-fenced JSON. Keep `OPENROUTER_MODEL` configurable, include a fallback list of explicit `:free` models (`baidu/ernie-5.5-flash-preview:free`, `nvidia/nemotron-3.5-super-vl:free`, `particle-ai/particle-1:free`), and keep defensive JSON parsing/repair in `backend/llm.ts`.
5. **Disk footprint:** `jubarte-wasm@0.20.0` has an unpacked size of ~104.6 MB (it bundles full, slim, redlines, and pdf builds for both Node and Web). That is fine for local dev, just worth knowing during `bun install`.

---

## 4. Conclusion

1. **Runtime:** Proceed with **Bun 1.2.14** + `bun:sqlite` + `hono` + `openai@^7.65.0` (already installed).
2. **OpenRouter Configuration:**
   - Endpoint: `https://openrouter.ai/api/v1` via `openai` SDK, reading `OPENROUTER_API_KEY` (with `OPENROUTER_MODEL` override).
   - Recommended default model: **`openrouter/free`** (supports `structured_outputs` & `response_format`, 200k ctx); concrete pinned fallback candidates with verified `structured_outputs: true`: **`baidu/ernie-5.5-flash-preview:free`** (1M ctx, text->text), **`nvidia/nemotron-3.5-super-vl:free`** (1M ctx), **`particle-ai/particle-1:free`** (1M ctx).
   - Note that `OPENROUTER_API_KEY` is currently unset in this container, so the orchestrator/user must supply it for live LLM calls.
3. **DOCX Engine:** Install **`jubarte-wasm@0.20.0`** (import `jubarte-wasm/node` full build) for in-process `readJson`, `listChanges`, `listComments`, `applyEditPlan` (using `existing_revisions: "keep"` on counter-drafts), `markdownToDocx`, `docxToPdf`/`renderPdf`, and `validateDocument`. Adapt the preview endpoint to serve PDF (`docxToPdf`) rather than PNG, avoiding a native Rust build.
4. **PDF Ingest:** Install **`@alexstep/doc-extract@0.2.1`** (with **`unpdf@2.2.3`** as pure-TS fallback if N-API misbehaves in Bun), feeding extracted text into `jubarte-wasm`'s `markdownToDocx` with a `"reconstructed"` fidelity warning.

---

## 5. Verification Method

Re-run any of the following read-only probes from `/home/antigravity/jandira-tech/playbook-generator`:

1. **Runtime & env presence:**
   ```bash
   bun --version && node --version && python3 --version && cargo --version
   test -n "$OPENROUTER_API_KEY" && echo SET || echo UNSET
   ```
2. **OpenRouter free models with `structured_outputs`:**
   ```bash
   curl -s https://openrouter.ai/api/v1/models | python3 -c 'import sys,json; ms=json.load(sys.stdin)["data"]; print("\n".join(m["id"] for m in ms if (m["id"].endswith(":free") or m["id"]=="openrouter/free") and "structured_outputs" in (m.get("supported_parameters") or [])))'
   ```
3. **Jubarte WASM API & npm availability:**
   - Inspect `/home/antigravity/arthrod/jubarte/docs/api/jubarte-wasm-node-v0.20.0.d.ts` (lines 152, 176–177, 330, 443, 454, 483, 526).
   - `curl -s https://registry.npmjs.org/jubarte-wasm/latest | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["version"], d["license"])'`
4. **Invalidation conditions:**
   - If `OPENROUTER_API_KEY` is later exported in the environment, re-verify live `chat.completions.create` with `response_format: { type: "json_schema", ... }` against `openrouter/free`.
   - If Bun 1.2.14 fails to load `jubarte-wasm/node` or `@alexstep/doc-extract` after `bun install`, switch PDF extraction to `unpdf` and/or fall back to `jubarte-redlines` CLI / building native `jubarte` from `/home/antigravity/arthrod/jubarte`.
