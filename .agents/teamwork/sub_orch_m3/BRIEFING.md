# Milestone M3 Briefing

- **Milestone**: M3 — Decision Model, Chunker, Prompting, Validator & LLM Providers
- **Repo**: `/home/antigravity/jandira-tech/playbook-generator`
- **Original Request**: `/home/antigravity/jandira-tech/playbook-generator/.agents/teamwork/ORIGINAL_REQUEST.md`
- **Project Spec**: `/home/antigravity/jandira-tech/playbook-generator/PROJECT.md`
- **M1 Handoff**: `/home/antigravity/jandira-tech/playbook-generator/.agents/teamwork/sub_orch_m1/handoff.md`

## Deliverables
1. `src/llm/schema.ts`: Strict OpenAI/OpenRouter `json_schema` definitions (`CLASSIFICATION_SCHEMA`, `EDIT_OPS_SCHEMA`, `SUMMARY_SCHEMA`) — `strict: true`, `additionalProperties: false`, every property listed in `required`.
2. `src/review/classifier.ts`: 13-way Decision / Classification Model (`buildClassificationPrompt`, `repairClassification`, `assertClassification`, `extractClassificationSample`) — 10 catalog agreements + `other_agreement`, `other_legal_document`, `not_a_legal_document`, no SaaS default.
3. `src/review/chunker.ts`: Lossless whole-paragraph chunker (`estimateTokens`, `chunkParagraphs`) preserving order and `sectionPath`, `<= maxTokens` (default 3000) except oversize single paragraph alone.
4. `src/review/prompt.ts`: `buildChunkPrompt` (all playbook rules + ACC fields; `# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)` when `priorDraft.isCounterpartyResponse === true`) and `buildSummaryPrompt` (global reviewer summary + Global Counterparty-Turn Assessment when `isCounterpartyResponse === true`).
5. `src/review/validate.ts`: `validateChunkOps` (exact-once anchor check, valid op, non-empty `newText` for `replace`/`insert`) and `reviewChunkWithRetry` (1 retry on invalid anchors, keeps valid ops, returns remaining invalid ops in `skipped` with reasons).
6. `src/llm/openai.ts`: `OpenRouterLlmProvider` implementing `LlmProvider` via `src/llm/client.ts`, strict `response_format: { type: "json_schema", json_schema: ... }`, typed `LlmApiError` / `LlmParseError`.
7. `src/llm/fake.ts`: Deterministic, instrumented `FakeLlmProvider` (`calls[]`, `maxInFlight`, `delayMs`, `failChunkIndices`, `badAnchorOnce`, `alwaysBadAnchor`, content-based 13-way `classifyDocument`).
8. Unit tests under `tests/review/{classifier,chunker,prompt,validate}.test.ts` and `tests/llm/`.
