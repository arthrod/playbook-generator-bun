# M3 Explorer 2 Handoff — Playbooks Catalog, `playbook_process.txt` S3 Specs & Pipeline Module Design

## 1. M1 Playbook Catalog (`playbooks/catalog.ts` & `playbooks/*.json`)

### Exported Constants & Functions (`playbooks/catalog.ts`)
- `UNIVERSAL_PLAYBOOK_ID = "pb-universal-other" as const`
- `UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices" as const`
- `getCatalogPlaybooks(): CatalogPlaybook[]` — returns shallow copy of all 11 playbooks (10 specific + 1 universal).
- `getCatalogPlaybookById(id: string): CatalogPlaybook | null` — resolves `"default-best-practices"` → `"pb-universal-other"`, returns `null` for unknown IDs.
- `getDecisionCatalogSummaries(): DecisionCatalogSummary[]` — returns **only the 10 non-universal** playbooks as `{ id, title, description }[]` for the 13-way Decision Model (the universal playbook corresponds to category `"other_agreement"`).
- `playbookRecordToRedlineRules(pb: CatalogPlaybook | PlaybookRecord): RedlineRule[]` — maps each `PlaybookRule` to:
  - `id: rule.id`, `title: rule.topic`
  - `severity: rule.risk === "red" ? "must" : "should"`
  - `risk`, `preferred`, `alternates`, `avoid`, `escalate_when`, `sample_language`, `raise_mode`
  - `guidance`: multi-line formatted string (`Preferred (<risk>): ...`, sorted `Alternates: [#rank risk] ...`, `Avoid (deal-breaker): ...`, `Escalate when: ...`, `Sample language: "..."`).

### All 11 Catalog Playbooks (10 Specific + 1 Universal)
Every playbook has `version: 1`, 6–8 rules (each with `id`, `topic`, `preferred`, `alternates[]`, `avoid`, `risk`, `sample_language`, `escalate_when`, `source_quote`, `raise_mode`, `confidence`, `rationale`), `record.agreement_type`, and `record.party_vocabulary`. No non-SaaS playbook mentions `SaaS`.

| ID | Title | `agreement_type` | `party_vocabulary` | Description (for Decision Model) | Rule IDs |
|---|---|---|---|---|---|
| `pb-mutual-nda` | Mutual Non-Disclosure Agreement | `mutual NDA` | `Disclosing Party / Receiving Party` | Bilateral confidentiality agreement governing the exchange of proprietary business, technical, and financial information between two parties evaluating a commercial relationship. | `nda-def-ci`, `nda-term-survival`, `nda-permitted-purpose`, `nda-compelled-disclosure`, `nda-residuals`, `nda-return-destruction`, `nda-injunctive-relief` |
| `pb-saas-msa` | SaaS Subscription & Master Services Agreement | `SaaS subscription & master services agreement` | `Customer / Provider` | Cloud software subscription and master services agreement between a SaaS Provider and Customer covering subscription fees, service level commitments, data security, and liability caps. | `saas-fees-renewal`, `saas-sla-uptime`, `saas-lol-supercap`, `saas-ip-indemnity`, `saas-data-ownership`, `saas-termination-transition`, `saas-security-soc2` |
| `pb-commercial-lease` | Commercial Office Lease Agreement | `commercial office lease` | `Landlord / Tenant` | Commercial real estate lease between Landlord and Tenant governing office premises occupancy, base rent escalations, operating expenses (CAM), maintenance, assignment, and default remedies. | `lease-base-rent`, `lease-cam-cap`, `lease-maintenance`, `lease-assignment-sublet`, `lease-default-cure`, `lease-holdover`, `lease-quiet-enjoyment` |
| `pb-employment` | Employment Agreement | `employment agreement` | `Employer / Employee` | Executive or employee employment agreement between Employer and Employee covering at-will status, compensation and bonuses, IP assignment, confidentiality, restrictive covenants, and severance. | `emp-at-will-cause`, `emp-comp-bonus`, `emp-ip-assignment`, `emp-confidentiality`, `emp-non-solicit`, `emp-non-compete`, `emp-severance-release` |
| `pb-loan-credit` | Commercial Loan & Credit Facility Agreement | `senior credit facility` | `Lender / Borrower` | Senior commercial loan or revolving credit facility agreement between Lender and Borrower governing borrowing conditions, interest and prepayment, financial covenants, negative covenants, and events of default. | `loan-conditions-precedent`, `loan-prepayment`, `loan-financial-covenants`, `loan-negative-covenants`, `loan-reporting-mae`, `loan-events-of-default`, `loan-assignment-dqs` |
| `pb-dpa` | Data Processing Agreement (DPA) | `data processing agreement` | `Controller / Processor` | Privacy and data protection addendum between a Data Controller and Data Processor governing personal data processing instructions, sub-processors, security measures, breach notice, and cross-border transfers. | `dpa-processing-scope`, `dpa-subprocessors`, `dpa-toms`, `dpa-breach-notice`, `dpa-dsr-dpia`, `dpa-international-transfers`, `dpa-audit-deletion` |
| `pb-software-license` | Enterprise Software License Agreement | `enterprise software license` | `Licensor / Licensee` | On-premise or self-hosted enterprise software license agreement between Licensor and Licensee covering license scope, usage audits, warranties, IP indemnification, source code escrow, and maintenance renewals. | `swlic-grant-scope`, `swlic-audit-cure`, `swlic-warranties`, `swlic-ip-indemnity`, `swlic-lol`, `swlic-escrow`, `swlic-maintenance-caps` |
| `pb-consulting-ica` | Independent Contractor & Consulting Agreement | `independent contractor / consulting agreement` | `Company / Consultant` | Professional services and independent contractor agreement between Company and Consultant governing contractor status, milestone deliverables, work-made-for-hire IP ownership, invoicing, confidentiality, and insurance. | `ica-contractor-status`, `ica-deliverables-acceptance`, `ica-ip-ownership`, `ica-fees-expenses`, `ica-confidentiality-conflicts`, `ica-termination-convenience`, `ica-insurance` |
| `pb-vendor-supply` | Vendor Master Supply & Procurement Agreement | `master supply & procurement agreement` | `Buyer / Supplier` | Master goods supply and manufacturing procurement agreement between Buyer and Supplier governing purchase orders, pricing, delivery and title transfer, inspection warranties, product liability, and supply continuity. | `supply-po-forecasts`, `supply-pricing-cap`, `supply-delivery-title`, `supply-inspection-warranty`, `supply-product-liability`, `supply-continuity-fm`, `supply-payment-terms` |
| `pb-ma-apa` | M&A Asset Purchase Agreement (APA) | `asset purchase agreement` | `Buyer / Seller` | Mergers and acquisitions asset purchase agreement between Buyer and Seller governing purchased assets, excluded liabilities, working capital adjustments, representations and warranties, indemnification baskets and caps, and closing conditions. | `apa-excluded-liabilities`, `apa-working-capital-escrow`, `apa-reps-materiality-scrape`, `apa-indemnification-caps`, `apa-interim-covenants`, `apa-non-compete-tsa`, `apa-closing-conditions` |
| `pb-universal-other` (alias: `default-best-practices`) | Universal Commercial Contract Best Practices | `other commercial agreement` | `Party A / Party B` | General-purpose fallback legal playbook for any commercial agreement that does not match one of the 10 specialized contract templates, enforcing baseline risk allocation, clarity, and balanced remedies. | `univ-ambiguous-definitions`, `univ-uncapped-liability`, `univ-asymmetric-indemnity`, `univ-unilateral-amendment`, `univ-termination-cure`, `univ-ip-ownership`, `univ-confidentiality`, `univ-governing-law-fees` |

### Fixture Alignment (`fixtures/`)
- `fixtures/small.docx` & `fixtures/counterparty-redlined.docx`: Mutual NDA (`MUTUAL NON-DISCLOSURE AGREEMENT`, Acme Corp / Beta Holdings LLC).
- `fixtures/expected-ops.json`: 3 ops targeting `small.docx` (`p5` replace `"five (5) years"` → `"three (3) years"` rule `nda-term-survival`; `p11` insert after `"ten (10) business days"` rule `nda-return-destruction`; `p13` comment on `"State of Delaware"` rule `nda-injunctive-relief`).
- `fixtures/non-agreement-legal.docx`: `INTERNAL LEGAL MEMORANDUM` (TO: General Counsel, RE: Nominative Fair Use Defense Under the Lanham Act) → should classify as `other_legal_document`.
- `fixtures/not-legal.docx`: `Classic Dark Chocolate Cake Recipe` (Ingredients, Instructions) → should classify as `not_a_legal_document`.

---

## 2. Requirements from `playbook_process.txt` (S3 & S6 Downstream Expectations)

1. **Chunker (AC-3.1)**:
   - Whole-paragraph chunks with `~3,000`-token budget (`maxTokens = 3000` default), preserving each `Paragraph`'s `id`, `index`, `text`, and `sectionPath`.
   - Concatenating all chunks must yield the exact original `Paragraph[]` in order (lossless, no drops, no duplicates).
   - Every chunk must be `<= maxTokens` by the chunker's own token estimator, **except** a single paragraph exceeding `maxTokens`, which must be placed **alone** in its own chunk.
   - `small.docx` must produce `1` chunk; a 200-page doc (`big.docx`) must produce `>1` chunks.
2. **Prompt Builder (AC-3.2, AC-6.2, AC-6.7)**:
   - Every chunk prompt **must** include the playbook `id`, `version`, and **every rule `id`** (plus title/guidance/severity).
   - If no playbook is provided (or fallback helper is called), default to `getCatalogPlaybookById("pb-universal-other")!` (and note alias `"default-best-practices"`).
   - Must adapt party vocabulary to the playbook's `record.agreement_type` and `record.party_vocabulary` (no SaaS default leakage on non-SaaS docs).
3. **Anchor Validator & Retry (AC-3.3)**:
   - Every `EditOp` must reference a `paragraphId` present in the chunk, have a non-empty `anchor`, and that `anchor` must appear **exact-once** as a substring in `paragraph.text` (0 occurrences = missing anchor; ≥2 occurrences = ambiguous anchor).
   - Also validate op-specific requirements: `replace` and `insert` require non-empty `newText` (or defined string for `replace`/`insert`), `comment` must be non-empty.
   - **Retry policy**: On a chunk whose first `reviewChunk` call returns ≥1 invalid op, retry **at most once** (so `provider.reviewChunk` is called **exactly 2 times** for a chunk with bad ops on attempt 1, and **1 time** if all ops are valid on attempt 1).
   - Keep valid ops from attempt 1; on retry, ask/call for replacement or re-review, validate returned ops, and any op still invalid (or missing after retry) is recorded in `skipped: SkippedOp[]` (`{ op, reason }`) with a clear machine-readable/human-readable reason (`unknown_paragraph`, `empty_anchor`, `anchor_not_found`, `anchor_ambiguous`, `missing_new_text`).
   - Note AC-3.3 concrete scenario: *"the fake emits 5 ops with 2 bad anchors: 3 are kept and 2 are skipped with a reason each; the provider is called exactly 2 times for a chunk whose first response has a bad op; an op whose retry is still bad is skipped"*.
4. **General Comment / Summary (AC-3.6, AC-6.1, AC-6.5)**:
   - `summarize(ops, playbook, priorDraft, classification)` returns a non-empty string for **both** non-empty `ops` and empty `ops` (`[]`).
   - Returned in the API response (`general_comment`) and inserted by the pipeline as the **first DOCX comment** via `ApplyPlanOptions.generalComment`.
5. **FakeLlmProvider Instrumentation (AC-3.7, AC-6.2, AC-6.3, AC-6.5)**:
   - Must implement `LlmProvider` (`classifyDocument`, `reviewChunk`, `summarize`) deterministically with zero network calls.
   - Expose:
     - `calls: FakeLlmCall[]` — each `reviewChunk` call pushes `{ prompt: string; paragraphIds: string[]; timestamp: number; chunkIndex: number }` (using the real `buildChunkPrompt(...)` so `calls[].prompt` contains the playbook `id`, `version`, and rule IDs as checked by AC-6.2!).
     - `maxInFlight: number` — peak concurrent `reviewChunk` invocations observed (`inFlight++` before `await delay`, `maxInFlight = Math.max(maxInFlight, inFlight)`, `inFlight--` in `finally`).
     - Config options:
       - `delayMs?: number` (artificial async delay per `reviewChunk` so concurrency tests see `maxInFlight` between 2 and concurrency limit)
       - `failChunkIndices?: number[] | Set<number>` (100% permanent throw on matching chunk call index/indices for AC-3.7 & AC-6.5)
       - `badAnchorOnce?: boolean` (emit ops with bad anchors on first attempt for a chunk, valid on retry)
       - `alwaysBadAnchor?: boolean` (always emit invalid anchors so retry also fails and ops are skipped)
       - `customOps?: EditOp[]` or `opGenerator?: (paragraphs, playbook, attempt) => EditOp[]` (handy for AC-3.3 5-ops/2-bad-anchors test and `expected-ops.json` matching)
     - **Content-based 13-way `classifyDocument`**: Deterministically classify by scanning `docSample + "\n" + filename` (case-insensitive) against:
       1. Non-legal cues (`recipe`, `ingredients`, `preheat`, `bake time`, `tablespoons`, `teaspoons`, `grocery list`, `blog post`, `poem`, `weather`) → `not_a_legal_document` (`matched_playbook_id: null`).
       2. Non-agreement legal cues (`legal memorandum`, `internal legal memorandum`, `motion to dismiss`, `court order`, `complaint`, `affidavit`, `subpoena`, `statute`, `brief in support`, `patent application`, `legal opinion`) → `other_legal_document` (`matched_playbook_id: null`).
       3. Specific 10-playbook keyword/title matchers (only returning an ID present in the passed `catalog`!):
          - `pb-mutual-nda`: `non-disclosure`, `nda`, `disclosing party`, `receiving party`, `confidential information`
          - `pb-saas-msa`: `saas`, `master services agreement`, `subscription services`, `uptime`, `sla`
          - `pb-commercial-lease`: `lease agreement`, `landlord`, `tenant`, `premises`, `base rent`, `cam`
          - `pb-employment`: `employment agreement`, `employer`, `employee`, `at-will`, `severance`
          - `pb-loan-credit`: `credit facility`, `loan agreement`, `lender`, `borrower`, `leverage ratio`, `sofr`
          - `pb-dpa`: `data processing agreement`, `dpa`, `controller`, `processor`, `sub-processor`, `gdpr`
          - `pb-software-license`: `software license`, `licensor`, `licensee`, `source code escrow`, `on-premise`
          - `pb-consulting-ica`: `independent contractor`, `consulting agreement`, `consultant`, `work made for hire`
          - `pb-vendor-supply`: `supply agreement`, `procurement`, `purchase order`, `supplier`, `buyer`
          - `pb-ma-apa`: `asset purchase agreement`, `purchased assets`, `excluded liabilities`, `working capital`
       4. Default fallback if legal/agreement cues (`agreement`, `contract`, `parties`, `whereas`, `hereby`, `governing law`, `indemnif`) exist but none of the 10 match → `other_agreement` (`matched_playbook_id: null`).
     - **Deterministic `reviewChunk`**: For `small.docx`-like NDA paragraphs, emit real exact-once anchors from the actual chunk paragraphs (e.g. matching `expected-ops.json` anchors when present, otherwise picking a deterministic unique substring from the first substantive paragraph in the chunk so `big.docx` last-chunk ops work per AC-6.3!).

---

## 3. Exact Module Design Recommendations for M3

### A. `src/review/classifier.ts`
- **`extractDocumentSample(paragraphs: Paragraph[], maxChars = 7500): string`**:
  - Target ~6,000–8,000 chars total.
  - Collect: (1) Opening block (~3,500 chars from start of document: title, recitals, parties, definitions), (2) Section headings / `sectionPath` outline (~1,500 chars deduplicated), (3) Closing block (~2,500 chars from end of document: governing law, remedies, signature blocks).
  - If the entire document is `<= maxChars`, return all paragraphs joined cleanly (`[p0] ...`) without truncation.
- **`buildClassificationPrompt(docSample: string, filename: string, catalog: DecisionCatalogSummary[]): { system: string; user: string }`**:
  - Present all 13 mutually exclusive outcomes clearly:
    - The 10 specific playbooks from `catalog` (`id`, `title`, `description`) → `category: "matched_playbook"`, `matched_playbook_id: "<one of the 10 IDs>"`.
    - `"other_agreement"` → binding commercial agreement not covered by the 10 specific playbooks (`matched_playbook_id: null`; routes to universal rules).
    - `"other_legal_document"` → legal document that is NOT a bilateral/multilateral commercial agreement, e.g. legal memo, court pleading, motion, statute, patent filing, corporate minutes (`matched_playbook_id: null`).
    - `"not_a_legal_document"` → non-legal content such as recipes, marketing copy, novels, invoices, technical manuals (`matched_playbook_id: null`).
  - Explicitly instruct: never default to SaaS; base classification on document text, parties, and obligations.
- **`repairClassification(raw: unknown, validPlaybookIds: readonly string[]): ClassificationResult`**:
  - Coerce/normalize `category` to one of the 4 `DocumentCategory` values (fallback `"other_agreement"` if unrecognized).
  - Enforce invariant:
    - If `category === "matched_playbook"`: `matched_playbook_id` must be in `validPlaybookIds`; if null or unknown (including if model returned `"pb-universal-other"` or `"default-best-practices"`), downgrade `category` to `"other_agreement"` and set `matched_playbook_id = null`.
    - If `category !== "matched_playbook"`: force `matched_playbook_id = null`.
  - Clamp `confidence` to `[0, 1]` (default `0.5` if non-finite).
  - Ensure `detected_document_type` and `rationale` are non-empty trimmed strings.
- **`assertClassification(result: ClassificationResult, validPlaybookIds: readonly string[]): void`**:
  - Throws descriptive `Error` if: invalid `category`; `category === "matched_playbook"` without a valid ID in `validPlaybookIds`; `category !== "matched_playbook"` with non-null `matched_playbook_id`; `confidence` outside `[0, 1]` or `NaN`; empty `detected_document_type` or `rationale`.

### B. `src/review/chunker.ts`
- **`DEFAULT_CHUNK_TOKEN_BUDGET = 3000`**
- **`estimateTokens(text: string): number`**:
  - Deterministic, fast approximation: `Math.ceil(text.length / 4)` (or word/char hybrid `Math.max(1, Math.ceil(text.length / 4))` for non-empty text, `0` for empty). Must be exported so tests can verify every chunk against the chunker's own counter (AC-3.1).
  - Also export `estimateParagraphTokens(p: Paragraph): number` (includes `p.text` + small overhead for `p.id` and `p.sectionPath.join(" > ")` so chunk budget stays conservative).
- **`chunkParagraphs(paragraphs: Paragraph[], maxTokens = DEFAULT_CHUNK_TOKEN_BUDGET): Paragraph[][]`**:
  - If `paragraphs.length === 0`, return `[]`.
  - Accumulate whole paragraphs into `currentChunk` while `currentTokens + pTokens <= maxTokens`.
  - If `currentChunk.length > 0` and adding `p` exceeds `maxTokens`, flush `currentChunk` and start a new chunk with `[p]`.
  - If a single paragraph has `pTokens > maxTokens`, flush any prior `currentChunk`, emit `[p]` as its own 1-paragraph chunk, and continue.
  - Guarantees: lossless (`chunks.flat()` deep-equals `paragraphs`), order-preserving, `sectionPath` intact, every multi-paragraph chunk `<= maxTokens`.

### C. `src/review/prompt.ts`
- **`buildChunkPrompt(paragraphs: Paragraph[], playbook: CatalogPlaybook | null | undefined, priorDraft: PriorDraftAssessment): { system: string; user: string }`** (and/or flat `string` helper if callers want a single string — recommend returning `{ system: string; user: string; fullText: string }` or exporting both `buildChunkPromptMessages` and `buildChunkPrompt` returning `string` / `{ system, user }` so `FakeLlmProvider.calls[].prompt` and `OpenAiLlmProvider` share the exact same prompt!).
  - If `playbook` is null/undefined, resolve `getCatalogPlaybookById(UNIVERSAL_PLAYBOOK_ID)!`.
  - Always include in the prompt:
    - Playbook header: `Playbook ID: ${pb.id}`, `Version: ${pb.version}`, `Title: ${pb.title}`, `Agreement Type: ${pb.record.agreement_type ?? pb.title}`, `Party Vocabulary: ${pb.record.party_vocabulary ?? "Party A / Party B"}`.
    - Full rules list converted via `playbookRecordToRedlineRules(pb)` — every rule prints `[${r.id}] (${r.severity.toUpperCase()} / ${r.risk}) ${r.title}\n${r.guidance}` so AC-3.2 (100% of prompts contain playbook `id`, `version`, and every rule `id`) is guaranteed.
    - Exact-once anchor instructions: every `EditOp` must use an exact `paragraphId` from the chunk, an `anchor` substring that appears **exactly once** in that paragraph's text, a concise reviewer `comment`, and `ruleId` from the playbook when applicable; for `replace`/`insert`, supply `newText`; for `delete`/`comment`, omit `newText` (or set `null` in strict JSON schema and strip on parse).
  - **Counterparty-Turn Mode (`priorDraft.isCounterpartyResponse === true`)**:
    - Append dedicated section `# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)`:
      - State explicitly that existing tracked changes (`priorDraft.changeCount`: `+${priorDraft.insertionCount} / -${priorDraft.deletionCount}`) and comments (`priorDraft.commentCount`) by authors (`priorDraft.authors.join(", ")`) were made by the **counterparty** in response to our prior draft/comments.
      - Include concise summary of `priorDraft.existingChangesSummary` and `priorDraft.existingCommentsSummary` (filtering/highlighting items relevant to this chunk's `paragraphId`s plus overall summary, capped to avoid token bloat).
      - **Anti-ping-pong global assessment directives**:
        1. Assess the counterparty's changes **globally** against the playbook's preferred, alternate, and avoid/red-line positions — do NOT reflexively revert stylistic or acceptable fallback compromises (`green`/`yellow` alternates) just to restore our exact prior wording.
        2. Accept/leave intact counterparty compromises that satisfy our alternate positions; focus redlines ONLY on material deviations, `red`/deal-breaker violations, or unresolved risks.
        3. Respond directly to open counterparty comments when relevant instead of repeating prior comments in a loop.
        4. Preserve existing counterparty tracked changes (the DOCX engine keeps them via `existing_revisions: "keep"`).
- **`buildSummaryPrompt(ops: EditOp[], playbook: CatalogPlaybook, priorDraft: PriorDraftAssessment, classification: ClassificationResult): { system: string; user: string }`**:
  - Summarize the review for the reviewer as an executive general comment (used both in API response and as the first DOCX comment):
    - Include document classification (`classification.category`, `classification.detected_document_type`, `classification.confidence`), playbook applied (`playbook.id`, `playbook.title`, `playbook.version`), count/breakdown of ops by type (`replace`/`insert`/`delete`/`comment`) and key rules triggered.
    - Handle `ops.length === 0` gracefully (produce a clear confirmation that the document was reviewed against the playbook with no material deviations requiring redlines).
    - When `priorDraft.isCounterpartyResponse === true`, instruct the model to provide a **global counterparty-turn assessment**: summarize what the counterparty changed/commented, which counterparty proposals are acceptable/within playbook alternates (no further pushback needed), which material red-line issues still require pushback or escalation, and recommended next-turn posture to close the deal without ping-ponging.

### D. `src/review/validate.ts`
- **`validateChunkOps(ops: EditOp[], paragraphs: Paragraph[]): { valid: EditOp[]; skipped: SkippedOp[] }`**:
  - Build `Map<string, Paragraph>` by `p.id`.
  - For each `op`:
    1. Check `paragraphId` exists in map → else skip with `reason: "unknown_paragraph: Paragraph '${op.paragraphId}' not found in chunk"`.
    2. Check `typeof op.anchor === "string" && op.anchor.length > 0` → else skip with `reason: "empty_anchor: Anchor must be a non-empty substring"`.
    3. Count non-overlapping (or indexOf stepping by 1) occurrences of `op.anchor` in `para.text`:
       - `count === 0` → skip with `reason: "anchor_not_found: Anchor not found in paragraph '${op.paragraphId}'"`.
       - `count > 1` → skip with `reason: "anchor_ambiguous: Anchor matched ${count} times in paragraph '${op.paragraphId}'; must match exactly once"`.
    4. If `(op.op === "replace" || op.op === "insert") && (!op.newText || op.newText.length === 0)` → skip with `reason: "missing_new_text: Operation '${op.op}' requires non-empty newText"`.
    5. Check `typeof op.comment === "string" && op.comment.trim().length > 0` → else skip with `reason: "empty_comment: Operation requires a non-empty comment"`.
    6. Otherwise push to `valid`.
- **`reviewChunkWithRetry(provider: LlmProvider, paragraphs: Paragraph[], playbook: CatalogPlaybook, priorDraft: PriorDraftAssessment): Promise<{ valid: EditOp[]; skipped: SkippedOp[]; attempts: number }>`**:
  - Attempt 1: call `const firstOps = await provider.reviewChunk(paragraphs, playbook, priorDraft)`.
  - Run `const first = validateChunkOps(firstOps, paragraphs)`.
  - If `first.skipped.length === 0`: return `{ valid: first.valid, skipped: [], attempts: 1 }` (no unnecessary retry).
  - Attempt 2 (exact 1 retry): call `const retryOps = await provider.reviewChunk(paragraphs, playbook, priorDraft)`.
  - Run `const second = validateChunkOps(retryOps, paragraphs)`.
  - Merge strategy (critical for AC-3.3!):
    - If `second.valid.length > 0`, deduplicate/merge valid ops cleanly: e.g., take `second.valid` (if the retry returned the full chunk's corrected ops) OR union `first.valid` + newly fixed ops from `second.valid` (keyed by `${op.op}|${op.paragraphId}|${op.anchor}`), while keeping `second.skipped` for ops that remained invalid on retry.
    - Specifically, if `FakeLlmProvider` returns the same 5 ops (3 valid + 2 bad) on attempt 1 and attempt 2 (`alwaysBadAnchor`), unioning `first.valid` + `second.valid` deduplicated gives **3 valid** and `second.skipped` gives **2 skipped** with reasons, and `provider.reviewChunk` was called **exactly 2 times**! And if `badAnchorOnce` fixes the 2 bad ops on attempt 2, `second.valid` has all 5 valid and `skipped` is `[]`, with `attempts: 2`.
    - Return `{ valid, skipped: second.skipped, attempts: 2 }`.

---

## 4. Key Gotchas for M3 Worker
1. **Strict TypeScript (`tsconfig.json`)**: No `: any` anywhere; import shared types from `../../shared/processing_types.ts` and `../../shared/types.ts`.
2. **Strict JSON Schema for OpenAI/OpenRouter (`src/llm/schema.ts`)**: Per AC-3.4 and repo `AGENTS.md`, `strict: true`, `additionalProperties: false` on every object, and **every** property listed in `required` (for optional fields like `newText` and `ruleId` in `EditOp`, type them as `["string", "null"]` in JSON schema and convert `null` → `undefined` when mapping to `EditOp`).
3. **Playbook Alias**: `getCatalogPlaybookById("default-best-practices")` returns `pb-universal-other`. If a caller passes `playbookId: "default-best-practices"`, preserve or recognize both IDs in tests.
4. **Count Occurrences Carefully**: Use `indexOf(anchor, pos)` advancing by `pos = idx + 1` (not `idx + anchor.length`) so overlapping occurrences like `"aa"` in `"aaa"` are still caught as ambiguous (`count > 1`).
