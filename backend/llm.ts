import { Validator } from "@cfworker/json-schema";
import {
  createOpenRouterClient,
  getOpenRouterModel,
  type OpenRouterClientOptions,
  parseJsonContent,
} from "../src/llm/client.ts";
import {
  assertExtract,
  buildElicitBriefPrompt,
  buildExtractPrompt,
  buildHelpPrompt,
  ELICIT_BRIEF_SCHEMA,
  EXTRACT_SCHEMA,
  repairElicitBrief,
  repairExtract,
} from "../shared/catalog.ts";
import { annotateQuoteVerification } from "../shared/verify.ts";
import {
  assertCounterReview,
  buildCounterPrompt,
  COUNTER_SCHEMA,
  repairCounterReview,
} from "../shared/counter.ts";
import type {
  BriefElicitation,
  CounterReviewResponse,
  ExtractResponse,
  PlaybookBrief,
  PlaybookRule,
} from "../shared/types.ts";

/**
 * Document + intent → AI elicits context fields (our_side, audience, …)
 * with ≥2 suggestions each. User confirms before extract.
 */
export async function elicitBrief(
  brief: PlaybookBrief,
  documentText: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<BriefElicitation> {
  const doc = documentText;
  if (doc.length < 40) {
    throw new Error(
      "Document text is too short. Paste the agreement (or at least the key clauses).",
    );
  }

  const openai = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildElicitBriefPrompt(brief);
  const user =
    `Playbook name: ${brief.name || "(untitled)"}\n` +
    `User intent: ${brief.intent}\n` +
    `Focus so far: ${brief.focus || "(none)"}\n\n` +
    `--- DOCUMENT START ---\n${doc}\n--- DOCUMENT END ---\n\n` +
    "Return JSON matching BriefElicitation. Propose alternatives for each field.";

  const completion = await openai.chat.completions.create({
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    response_format: { type: "json_schema", json_schema: ELICIT_BRIEF_SCHEMA },
  });

  const raw = completion.choices[0]?.message?.content;
  if (!raw) throw new Error("elicit: LLM returned no content");

  let parsed: unknown;
  try {
    parsed = parseJsonContent(raw);
  } catch (e) {
    throw new Error(
      `elicit: invalid JSON (${raw.length} chars): ${(e as Error).message}`,
    );
  }

  return repairElicitBrief(parsed, brief);
}

const extractValidator = new Validator(JSON.parse(JSON.stringify(EXTRACT_SCHEMA.schema)));

/**
 * Document → ACC-style playbook rules.
 */
export async function extractPlaybook(
  brief: PlaybookBrief,
  documentText: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<ExtractResponse> {
  const doc = documentText;
  if (doc.length < 40) {
    throw new Error(
      "Document text is too short. Paste the agreement (or at least the key clauses).",
    );
  }

  const openai = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildExtractPrompt(brief) + "\nUse exactly this JSON schema:\n" + JSON.stringify(EXTRACT_SCHEMA.schema);
  const user =
    `Playbook name (user-facing title): ${brief.name || "(untitled)"}\n` +
    `Our side (free-form): ${brief.our_side || "unknown"}\n\n` +
    `--- DOCUMENT START ---\n${doc}\n--- DOCUMENT END ---\n\n` +
    "Return JSON matching the PlaybookExtract schema.";

  const messages: Array<{ role: "system" | "user"; content: string }> = [
    { role: "system", content: system }, { role: "user", content: user },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const request = {
      model, messages, provider: { require_parameters: true },
      response_format: { type: "json_schema" as const, json_schema: EXTRACT_SCHEMA },
    };
    const completion = await openai.chat.completions.create(request);
    try {
      const parsed = JSON.parse(completion.choices[0]?.message?.content ?? "");
      const validation = extractValidator.validate(parsed);
      if (!validation.valid) {
        const issue = validation.errors.at(-1);
        throw new Error(`Schema mismatch at ${issue?.instanceLocation} (${issue?.keyword})`);
      }
      const repaired = repairExtract(parsed);
      assertExtract(repaired);
      return groundQuotes(repaired, documentText);
    } catch (error) {
      if (attempt === 1) throw error;
      messages.push({ role: "system", content: "The previous response failed validation. Return a single JSON object conforming to the supplied schema." });
    }
  }
  throw new Error("Extraction did not produce a validated playbook.");
}

/**
 * Verify each rule's `source_quote` against the full document so the UI can
 * flag paraphrased or hallucinated citations. Verifies against the untruncated
 * text so quotes from later sections still resolve.
 */
function groundQuotes(res: ExtractResponse, documentText: string): ExtractResponse {
  return { ...res, rules: annotateQuoteVerification(documentText, res.rules) };
}

/**
 * Counterparty-redline review: given OUR playbook rules and the OTHER side's
 * draft, classify each rule (met / fallback / nogo / missing / unclear) with a
 * grounded evidence quote and our escalation contact for deviations.
 * Same locked-output discipline as extract: strict json_schema → repair → assert
 * (one retry). The rules come from the client (a library playbook) — no DB write.
 */
const counterValidator = new Validator(JSON.parse(JSON.stringify(COUNTER_SCHEMA.schema)));

export async function reviewCounter(
  rules: PlaybookRule[],
  counterpartyText: string,
  partyVocab?: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<CounterReviewResponse> {
  const doc = counterpartyText;
  if (doc.length < 40) {
    throw new Error(
      "Counterparty text is too short. Paste the other side's draft (or the key clauses).",
    );
  }
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error("No playbook rules to review against.");
  }

  const openai = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildCounterPrompt(rules, partyVocab);
  const user =
    `Review the following counterparty draft against the ${rules.length} ` +
    `playbook rule(s) above.\n\n` +
    `--- COUNTERPARTY DRAFT START ---\n${doc}\n--- COUNTERPARTY DRAFT END ---\n\n` +
    "Return JSON matching the CounterReview schema. One assessment per rule.";

  const messages: Array<{role:"system" | "user"; content:string}> = [
    {role:"system",content:system}, {role:"user",content:user},
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const request = {
      model, messages, provider: {require_parameters:true},
      response_format: {type:"json_schema" as const, json_schema:COUNTER_SCHEMA},
    };
    const completion = await openai.chat.completions.create(request);
    try {
      const parsed = JSON.parse(completion.choices[0]?.message?.content ?? "");
      if (!counterValidator.validate(parsed).valid) throw Error("Invalid counter-review schema.");
      const review = repairCounterReview(parsed, rules);
      assertCounterReview(review);
      return review;
    } catch (error) {
      if (attempt === 1) throw error;
      messages.push({role:"system", content:"Return a complete JSON object using the CounterReview schema, with one assessment per supplied rule."});
    }
  }
  throw Error("No validated counter-review was returned.");
}

export async function explain(
  brief: Partial<PlaybookBrief>,
  question: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<string> {
  const openai = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const { system, user } = buildHelpPrompt(brief, question);
  const completion = await openai.chat.completions.create({
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  const raw = completion.choices[0]?.message?.content?.trim();
  if (!raw) {
    return "Sorry, I couldn't generate a clarification. Try rephrasing your question.";
  }
  return raw;
}
