# Explorer 1 Briefing (`m3_exp_1_contracts_llm`): M1 Contracts, OpenRouter Client & Strict JSON Schema Conventions

## 1. Exact Shared Contracts (`shared/processing_types.ts` & `shared/types.ts`)

### From `shared/processing_types.ts`
- `Paragraph`: `{ id: string; index: number; text: string; sectionPath: string[] }`
- `EditOp`:
  ```ts
  export interface EditOp {
    op: "replace" | "insert" | "delete" | "comment";
    paragraphId: string;
    anchor: string;
    newText?: string;
    comment: string;
    ruleId?: string;
  }
  ```
- `CatalogPlaybook`:
  ```ts
  export interface CatalogPlaybook {
    id: string;
    title: string;
    description: string;
    isUniversal: boolean;
    version: number;
    record: PlaybookRecord;
  }
  ```
- `DecisionCatalogSummary`: `{ id: string; title: string; description: string }`
- `RedlineRule`: `{ id: string; title: string; guidance: string; severity: "must" | "should"; risk: RiskLevel; preferred: string; alternates: AlternatePosition[]; avoid: string; escalate_when: string; sample_language: string; raise_mode: RaiseMode }`
- `DocumentCategory`: `"matched_playbook" | "other_agreement" | "other_legal_document" | "not_a_legal_document"`
- `ClassificationResult`:
  ```ts
  export interface ClassificationResult {
    category: DocumentCategory;
    matched_playbook_id: string | null; // non-null iff category === "matched_playbook"
    detected_document_type: string;
    confidence: number;                 // 0..1
    rationale: string;
  }
  ```
- `ExistingChangeSummary`: `{ id?: string; type: "insert" | "delete" | "replace" | "move" | "other"; author: string; text: string; paragraphId?: string }`
- `ExistingCommentSummary`: `{ id: string; author: string; text: string; paragraphId?: string }`
- `PriorDraftAssessment`:
  ```ts
  export interface PriorDraftAssessment {
    sourceKind: "docx" | "pdf";
    isCounterpartyResponse: boolean;
    hasTrackChanges: boolean;
    changeCount: number;
    insertionCount: number;
    deletionCount: number;
    hasComments: boolean;
    commentCount: number;
    authors: string[];
    existingChangesSummary: ExistingChangeSummary[];
    existingCommentsSummary: ExistingCommentSummary[];
    assessmentNote: string;
  }
  ```
- `LlmProvider` (exact interface that both `OpenAiLlmProvider` / `OpenRouterLlmProvider` and `FakeLlmProvider` MUST implement):
  ```ts
  export interface LlmProvider {
    classifyDocument(
      docSample: string,
      filename: string,
      catalog: Array<{ id: string; title: string; description: string }>,
    ): Promise<ClassificationResult>;
    reviewChunk(
      paragraphs: Paragraph[],
      playbook: CatalogPlaybook,
      priorDraft: PriorDraftAssessment,
    ): Promise<EditOp[]>;
    summarize(
      ops: EditOp[],
      playbook: CatalogPlaybook,
      priorDraft: PriorDraftAssessment,
      classification: ClassificationResult,
    ): Promise<string>;
  }
  ```
- `SkippedOp`: `{ op: EditOp; reason: string }`

### From `shared/types.ts` (re-used inside `CatalogPlaybook.record`)
- `RiskLevel`: `"green" | "yellow" | "red"`
- `RaiseMode`: `"proactive" | "reactive" | "either"`
- `AlternatePosition`: `{ rank: number; text: string; risk: RiskLevel }`
- `PlaybookRule`: `{ id: string; topic: string; preferred: string; alternates: AlternatePosition[]; avoid: string; risk: RiskLevel; sample_language: string; escalate_when: string; source_quote: string; raise_mode: RaiseMode; confidence: number; rationale: string; source_quote_verification?: QuoteVerification }`
- `PlaybookRecord`: `{ name: string; brief: PlaybookBrief; rules: PlaybookRule[]; summary: string; ai_notes: string; source_excerpt: string; source_filename: string | null; agreement_type?: string; party_vocabulary?: string; links?: RuleLink[]; vault_only?: boolean }`

### Relevant Helpers Already in `playbooks/catalog.ts`
- `UNIVERSAL_PLAYBOOK_ID = "pb-universal-other"` / `UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices"`
- `getCatalogPlaybooks()`, `getCatalogPlaybookById(id)`, `getDecisionCatalogSummaries()` (returns the 10 non-universal `{ id, title, description }` entries), `playbookRecordToRedlineRules(pb)`.

---

## 2. Existing OpenRouter Client (`src/llm/client.ts`)

Exact exports & signatures:
- Constants:
  - `DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"`
  - `DEFAULT_OPENROUTER_MODEL = "openrouter/free"`
  - `OPENROUTER_FALLBACK_MODELS = ["baidu/ernie-5.5-flash-preview:free", "nvidia/nemotron-3.5-super-vl:free", "particle-ai/particle-1:free"] as const`
- Interfaces:
  - `OpenRouterClientOptions`: `{ apiKey?: string; baseURL?: string; model?: string; siteUrl?: string; appTitle?: string; timeoutMs?: number; maxRetries?: number; envPaths?: string[] }`
  - `OpenRouterConfig`: `{ apiKey: string; baseURL: string; model: string; fallbackModels: readonly string[]; defaultHeaders: Record<string, string> }`
- Functions:
  - `readEnvKeyFromFile(filePath: string, key: string): string`
  - `resolveOpenRouterApiKey(override?: string, envPaths?: string[]): string`
  - `getOpenRouterModel(override?: string): string`
  - `getOpenRouterConfig(opts?: OpenRouterClientOptions): OpenRouterConfig`
  - `createOpenRouterClient(opts?: OpenRouterClientOptions): OpenAI` (defaults `timeout: 60_000`, `maxRetries: 1`; throws `"OPENROUTER_API_KEY is not configured in environment or .env"` if key missing)
  - `parseJsonContent(raw: string): unknown` (parses JSON; gracefully unwraps a single markdown ```` ```json ... ``` ```` code fence if emitted by a free model)

**Note for testing `src/llm/openai.ts`**: `createOpenRouterClient` already supports `{ apiKey, baseURL, model, timeoutMs, maxRetries, envPaths }`. As proven in `tests/shared/openrouter-client.test.ts`, the clean idiomatic way to test OpenAI SDK calls offline in Bun is spinning up an ephemeral `Bun.serve({ port: 0, fetch(...) { ... } })` and passing `baseURL: \`http://127.0.0.1:${server.port}/v1\`` + `apiKey: "sk-or-test"` + `maxRetries: 0` (so error tests fail fast without SDK retry backoff).

---

## 3. Strict `json_schema` Conventions (`AGENTS.md`, `shared/catalog.ts`, `shared/counter.ts`)

OpenAI strict mode + repo conventions (also checked by AC-3.4):
1. Top-level object shape passed as `response_format: { type: "json_schema", json_schema: <SCHEMA> }`:
   ```ts
   export const MY_SCHEMA = {
     name: "SchemaName",
     strict: true,
     schema: {
       type: "object",
       additionalProperties: false,
       required: [/* EVERY key in properties */],
       properties: { ... },
     },
   } as const;
   ```
2. **Every** object level (root and every nested `items` / sub-object) MUST have:
   - `additionalProperties: false`
   - `required` containing **every** key present in `properties` (no optional keys omitted from `required`).
3. **Nullable fields** (for optional TypeScript fields like `newText?: string`, `ruleId?: string`, or `matched_playbook_id: string | null`):
   - `shared/catalog.ts` uses `type: ["string", "null"]` for nullable strings (lines 261, 429, 459) and `anyOf: [ENUM_OBJ, { type: "null" }]` for nullable enums (lines 260, 414).
   - When parsing LLM output back into `EditOp`, normalize `null` (or `""` if appropriate) for `newText` and `ruleId` to `undefined` (omitted property) so `EditOp` matches the TS contract cleanly.
4. Never call OpenAI without `response_format: { type: "json_schema", ... }` for structured endpoints (`classifyDocument`, `reviewChunk`). For `summarize`, either use a strict `SUMMARY_SCHEMA` (`{ summary: string }`) or plain text — using a strict `SUMMARY_SCHEMA` is recommended so it obeys `AGENTS.md` Rule #2 ("Never call OpenAI without `response_format: { type: 'json_schema', ... }`") and avoids free-form chat drift.

---

## 4. Recommended Design for M3 `src/llm/*` Modules

### `src/llm/schema.ts`
Export 3 strict schemas (all recursive-strict compliant):
1. `EDIT_OPS_SCHEMA` (`name: "EditOpsResponse"`, `strict: true`):
   - Root object: `{ ops: EditOp[] }` (`required: ["ops"]`, `additionalProperties: false`).
   - Item object: `required: ["op", "paragraphId", "anchor", "newText", "comment", "ruleId"]`, `additionalProperties: false`:
     - `op`: `{ type: "string", enum: ["replace", "insert", "delete", "comment"] }`
     - `paragraphId`: `{ type: "string" }`
     - `anchor`: `{ type: "string" }`
     - `newText`: `{ type: ["string", "null"] }`
     - `comment`: `{ type: "string" }`
     - `ruleId`: `{ type: ["string", "null"] }`
2. `CLASSIFICATION_SCHEMA` (`name: "DocumentClassification"`, `strict: true`):
   - Root object: `required: ["category", "matched_playbook_id", "detected_document_type", "confidence", "rationale"]`, `additionalProperties: false`:
     - `category`: `{ type: "string", enum: ["matched_playbook", "other_agreement", "other_legal_document", "not_a_legal_document"] }`
     - `matched_playbook_id`: `{ type: ["string", "null"] }`
     - `detected_document_type`: `{ type: "string" }`
     - `confidence`: `{ type: "number" }`
     - `rationale`: `{ type: "string" }`
3. `SUMMARY_SCHEMA` (`name: "ReviewSummary"`, `strict: true`):
   - Root object: `required: ["summary"]`, `additionalProperties: false`, `properties: { summary: { type: "string" } }`.
- Also export a pure helper `validateStrictSchema(schemaNode: unknown): string[]` (or keep it in tests/schema.ts) to verify `strict: true`, `additionalProperties: false`, and `required` parity at every nested object level.

### `src/llm/openai.ts`
- Typed error classes:
  - `LlmApiError extends Error` (`code = "LLM_API_ERROR"`, optional `status?: number`, `cause?: unknown`) — wraps HTTP/SDK/network errors, empty `choices[0]?.message?.content`, etc. Never leaks API keys.
  - `LlmParseError extends Error` (`code = "LLM_PARSE_ERROR"`, optional `rawLength?: number`, `cause?: unknown`) — wraps `parseJsonContent` failures or structural validation failures (e.g., `ops` not an array, invalid `op` enum, missing required fields).
- Options `OpenAiLlmProviderOptions extends OpenRouterClientOptions`:
  - Supports `baseURL`, `apiKey`, `model`, `fallbackModels?: readonly string[]`, `enableFallbacks?: boolean` (default `true` when using default OpenRouter, or disableable in tests via `fallbackModels: []`), `maxRetries`, `timeoutMs`, `client?: OpenAI` (optional DI for tests).
- Class `OpenAiLlmProvider implements LlmProvider` (and factory `createOpenAiLlmProvider(opts?)`):
  - Uses `createOpenRouterClient(opts)` and `getOpenRouterModel(opts?.model)`.
  - Calls `chat.completions.create` with `response_format: { type: "json_schema", json_schema: ... }`.
  - If primary model fails with transient HTTP error (e.g., 429/502/503/504 or 404 model unavailable) AND `fallbackModels` are configured, iterate through `fallbackModels` before throwing `LlmApiError`. Do **not** mask `LlmParseError` on a mocked single-model test unless configured; or if `fallbackModels: []` is passed in unit tests, single-call fails immediately with `LlmApiError` / `LlmParseError`.
  - Uses `parseJsonContent(raw)` from `./client.ts` to handle free models wrapping JSON in markdown fences.
  - Validates & normalizes parsed objects into `ClassificationResult`, `EditOp[]` (stripping `null` `newText`/`ruleId` to `undefined`), and `string` summary; throws `LlmParseError` on malformed payloads.
  - Delegates prompt construction to `src/review/prompt.ts` and `src/review/classifier.ts` (avoiding circular dependencies by keeping prompt builders pure).

### `src/llm/fake.ts`
- Instrumentation required by `playbook_process.txt` AC-3.7 & M5 pipeline tests:
  - `FakeLlmCall`: `{ method: "classifyDocument" | "reviewChunk" | "summarize"; prompt: string; paragraphIds: string[]; timestamp: number; playbookId?: string }`
  - Public properties on `FakeLlmProvider`:
    - `calls: FakeLlmCall[]`
    - `inFlight: number`
    - `maxInFlight: number`
    - `reset(): void`
- Configuration (`FakeLlmProviderOptions`):
  - `delayMs?: number` (per-call async delay to test concurrency / `maxInFlight`)
  - `failParagraphIds?: Set<string> | string[]` or `failOnCall?: (callIndex: number, paragraphs: Paragraph[]) => boolean` (permanent failure injection for specific chunks)
  - `scriptedReviewOps?: EditOp[] | ((paragraphs: Paragraph[], callIndex: number) => EditOp[])` (allows AC-3.3 tests to emit 5 ops with 2 bad anchors on call 1, and still-bad or fixed anchors on retry call 2)
  - `scriptedClassification?: ClassificationResult | ((docSample: string, filename: string, catalog: DecisionCatalogSummary[]) => ClassificationResult)` (default deterministic heuristic classifier that matches the 10 catalog playbooks by keywords/filename, `"other_agreement"`, `"other_legal_document"`, or `"not_a_legal_document"` so E2E with `LLM=fake` works realistically out-of-the-box!)
  - `scriptedSummary?: string | ((ops: EditOp[], playbook: CatalogPlaybook, priorDraft: PriorDraftAssessment, classification: ClassificationResult) => string)` (default returns a non-empty summary for BOTH non-empty and empty `ops`, mentioning counterparty-turn status if `priorDraft.isCounterpartyResponse` is true — satisfies AC-3.6).
- Default `reviewChunk` behavior when `scriptedReviewOps` is not provided:
  - Deterministically emits valid `EditOp`s anchored to actual substrings that appear **exactly once** in the input `paragraphs` (using `playbook.record.rules[0]?.id`), so end-to-end `LLM=fake` runs produce real tracked changes & comments without anchor errors.

---

## 5. TypeScript & Bun Configuration (`tsconfig.json` & `package.json`)

- `tsconfig.json` compiler options:
  - `"strict": true` (standard strict suite: `strictNullChecks`, `noImplicitAny`, etc.)
  - `"exactOptionalPropertyTypes"` and `"noUncheckedIndexedAccess"` are **NOT** enabled, though writing null-safe index checks is still good practice.
  - `"module": "Preserve"`, `"moduleResolution": "bundler"`, `"allowImportingTsExtensions": true`, `"isolatedModules": true`, `"resolveJsonModule": true`, `"noEmit": true`.
  - **Import convention**: Always use explicit `.ts` extensions on relative imports (e.g., `import type { EditOp } from "../../shared/processing_types.ts";`, `import { parseJsonContent } from "./client.ts";`) and `import type` for type-only imports (`isolatedModules: true`).
- `package.json`:
  - `openai`: `^7.65.0`, `typescript`: `^5.8.0`, `@types/bun`: `latest`
  - Scripts: `bun run typecheck` (`bun x tsc --noEmit`), `bun test tests/`.
  - `tsconfig.json` `include` already covers `src/**/*.ts`, `tests/**/*.ts`, `shared/**/*.ts`, `playbooks/**/*.ts`.
