# Playbook from Agreement

[Open the Cloudflare Workers demo](https://playbook-generator-demo.cicero-im.workers.dev)

Turn an agreement into negotiating positions, check a counterparty draft against a playbook, and export counsel-approved tracked revisions with Jubarte WASM. The Folio viewer displays the original and redlined DOCX.

## Try the workflow

1. Choose full playbook, format only, single clause, counterparty paper, or unsure. Single clause requires a focus.
2. Name the playbook and paste an agreement, use the sample NDA, or select a file. `.docx` and text-based `.pdf` files are parsed in the browser; `.txt`, `.md`, `.markdown`, `.rtf`, and `.csv` are read as text. Scanned or protected PDFs may require pasting text instead. File limit is 15 MB.
3. Optionally enable pattern-based redaction, then review the AI-proposed context and supply your own answers.
4. Generate and review positions; select alternatives or write edits, and inspect source quotes and risk labels.
5. Confirm the final draft. Export Markdown or Word from the saved screen. When configured, the library provides versions, diffs, duplication and counterparty-draft review.

The model uses the agreement's own party vocabulary; `our_side` accepts custom roles. Five intents control the depth of the output. The app also has inline AI help. The counterparty review compares another draft to a selected playbook and does not itself save a record.

## Data and demo mode

Confirmed playbooks are stored in the Cloudflare D1 database (`playbooks_v2`), including on the public demo. The browser also keeps the in-progress draft in `localStorage`. Model requests send text to OpenRouter via the Worker. Clear browser site data to remove the local draft; that does not delete the SQLite row.

`GET /api/demo-playbook` returns one sample, seeded by migration under the family id `demo-sample-nda`. The public library opens that sample and does not list other rows. A duplicate of the sample starts a new family, so a visitor cannot append a version onto the sample.

With `ADMIN_TOKEN` unset, every other stored-record GET returns 503. Setting a strong `ADMIN_TOKEN` opens the full library. Those routes require `Authorization: Bearer <ADMIN_TOKEN>` and fail closed when the bearer does not match. Settings keeps the admin token in sessionStorage for the current tab. Submissions themselves are not authenticated. Do not treat this demo as a multi-user private document service.

File binaries are parsed in the browser, but extracted text is sent to the server for AI processing. The optional redaction masks recognized patterns in document text before elicitation and extraction, restores matched placeholders for display, and is best effort: it can miss sensitive data. Brief fields and other inputs are separate from the redacted document. Counterparty review and help are separate model calls. Avoid using confidential documents unless your deployment and data handling are appropriate for them.

The whole agreement is read, whatever its length, once the text is in hand. Size is measured in tokens with tiktoken. A document over 100,000 tokens (`shared/parts.ts`) is split into parts, each part is reviewed, and the results are merged: the same topic becomes one rule, and a counterparty review keeps the most severe reading of each rule. Model processing does not cut, sample or refuse a document for its length. File uploads are still limited to 15 MB. A saved playbook keeps the full source text unless it is discarded, provided the stored record fits in D1.

The default model is DeepSeek V4.1 Flash through OpenRouter. Calls paid for by the deployment's key go through the Cloudflare AI Gateway `arthur-law-demos`, which stops them when the month's budget is spent (`worker/spending.ts`; change the amount in the Cloudflare dashboard under AI Gateway > Policies). A visitor who wants another paid model must enter their own OpenRouter key. `ModelGateway` (`worker/model_gateway.ts`) lets the Client Intake and Prompting demos use the same key and budget over service bindings. Model traffic is also rate-limited in memory per isolate, so those limits are approximate.

## Run and deploy

Install dependencies with `bun install --frozen-lockfile`. Run `bun run typecheck` and `bun test tests/`. Start the Worker locally with `bunx wrangler d1 migrations apply DB --local` and `bunx wrangler dev`.

The Worker name and D1 binding are in `wrangler.jsonc`. Run `bunx wrangler d1 migrations apply DB --remote` and `bunx wrangler deploy` for the configured target. Configure credentials through `bunx wrangler secret put OPENROUTER_API_KEY` and, if admin reads are needed, `bunx wrangler secret put ADMIN_TOKEN`. Wrangler builds the Preact assets with Vite.

## Structure and API

| Path | Responsibility |
| --- | --- |
| `worker/index.ts` | Deployed Hono application and API routes |
| `backend/index.http.tsx` | Legacy Bun HTTP entry point |
| `backend/llm.ts`, `shared/catalog.ts` | Structured model calls, prompts and schema |
| `backend/db.ts`, `backend/auth.ts` | SQLite version families and read authorization |
| `frontend/` | Preact flow, document parsing, library, review and exports |
| `shared/` | Types, ingestion, redaction, quote verification and versioning |

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/mode` | Whether the full library is closed (`demo: true` when `ADMIN_TOKEN` is unset) |
| GET | `/api/demo-playbook` | The sample playbook stored in SQLite. Public. |
| POST | `/api/elicit-brief` | Suggest context from `brief` and `document_text` |
| POST | `/api/extract` | Draft structured rules from `brief` and `document_text` |
| POST | `/api/review-counter` | Compare `counterparty_text` with `rules` |
| POST | `/api/help` | Explain a `question` with optional `brief` |
| POST | `/api/submit` | Validate and optionally save a `playbook`, with optional `family_id` |
| GET | `/api/playbooks`, `/api/playbooks/:id`, `/api/playbooks/family/:familyId` | Token-protected library and version history; `?vault=exclude` filters the list |

The strict extract schema is in `shared/catalog.ts`. Keep React and ReactDOM versions aligned, use relative imports within the val, and preserve the confirmation gate. See [AGENTS.md](AGENTS.md) for the source project's domain and development constraints.

## Design reference

The interface adapts the supplied design archive’s Contracts Playbook demo: paper, ink, square panels and a yellow highlighter. See `DESIGN.md` for tokens. The archive’s example is a scripted mock; this version connects the controls to the real elicitation, extraction, review and demo-save workflow described above. Fonts load from Google Fonts, with system fallbacks.
