import { Validator } from "@cfworker/json-schema";
import type OpenAI from "openai";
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
  mergeCounterReviews,
  repairCounterReview,
} from "../shared/counter.ts";
import type {
  BriefElicitation,
  CounterReviewResponse,
  ExtractResponse,
  PlaybookBrief,
  PlaybookRule,
} from "../shared/types.ts";

type Message = { role: "system" | "user"; content: string };
interface StrictSchema { name: string; strict: boolean; schema: unknown }

/** The model's answer. A missing or cut-off answer is an error, never a result. */
async function answer(client: OpenAI, model: string, messages: Message[], schema?: StrictSchema): Promise<string> {
  const request = {
    model, messages,
    ...(schema ? { provider: { require_parameters: true }, response_format: { type: "json_schema" as const, json_schema: schema } } : {}),
  };
  const completion = await client.chat.completions.create(request as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
  const choice = completion.choices[0];
  if (choice?.finish_reason === "length") throw new Error("The model stopped before finishing its answer.");
  if (!choice?.message?.content) throw new Error("The model returned no content.");
  return choice.message.content;
}

/** A schema-checked answer, with one retry when the first does not validate. */
async function structured<T>(client: OpenAI, model: string, messages: Message[], schema: StrictSchema, accept: (raw: unknown) => T): Promise<T> {
  try {
    return accept(JSON.parse(await answer(client, model, messages, schema)));
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) throw error; // the provider refused the call
    const retry: Message = { role: "system", content: "The previous response failed validation. Return one complete JSON object conforming to the supplied schema." };
    return accept(JSON.parse(await answer(client, model, [...messages, retry], schema)));
  }
}

function checked(validator: Validator, raw: unknown): unknown {
  const validation = validator.validate(raw);
  if (validation.valid) return raw;
  const issue = validation.errors.at(-1);
  throw new Error(`Schema mismatch at ${issue?.instanceLocation} (${issue?.keyword})`);
}

/** Wraps one part of a document, telling the model when there are others. */
function documentBlock(label: string, parts: string[], index: number): string {
  const note = parts.length > 1
    ? `This is part ${index + 1} of ${parts.length} of one document. The other parts are reviewed separately. Report only what this part shows.\n\n`
    : "";
  return `${note}--- ${label} START ---\n${parts[index]}\n--- ${label} END ---\n\n`;
}

const distinct = (values: string[]) => [...new Set(values.filter(Boolean))];

/** Run one model call per part, with a fixed number of calls in flight. Results stay in input order. */
async function mapParts<T>(parts: string[], run: (index: number) => Promise<T>, limit = 4): Promise<T[]> {
  const found: T[] = new Array(parts.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, parts.length) }, async () => {
    while (next < parts.length) {
      const index = next++;
      found[index] = await run(index);
    }
  }));
  return found;
}

/**
 * Document + intent → AI elicits context fields (our_side, audience, …)
 * with ≥2 suggestions each. User confirms before extract.
 * `parts` is the whole document, in order (see shared/parts.ts).
 */
export async function elicitBrief(
  brief: PlaybookBrief,
  parts: string[],
  llmOpts?: OpenRouterClientOptions,
): Promise<BriefElicitation> {
  const client = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildElicitBriefPrompt(brief);
  const found = await mapParts(parts, async (index) => {
    const user =
      `Playbook name: ${brief.name || "(untitled)"}\n` +
      `User intent: ${brief.intent}\n` +
      `Focus so far: ${brief.focus || "(none)"}\n\n` +
      documentBlock("DOCUMENT", parts, index) +
      "Return JSON matching BriefElicitation. Propose alternatives for each field.";
    const raw = await answer(client, model, [{ role: "system", content: system }, { role: "user", content: user }], ELICIT_BRIEF_SCHEMA);
    return repairElicitBrief(parseJsonContent(raw), brief);
  });
  // The opening part names the agreement and the parties; every part adds its suggestions.
  const first = found[0]!;
  return {
    ...first,
    fields: first.fields.map(field => ({
      ...field,
      suggestions: distinct(found.flatMap(part => part.fields.find(other => other.id === field.id)?.suggestions ?? [])),
    })),
  };
}

const extractValidator = new Validator(JSON.parse(JSON.stringify(EXTRACT_SCHEMA.schema)));

/**
 * Document → ACC-style playbook rules. Every part is read; rules on the same
 * topic are merged across parts.
 */
export async function extractPlaybook(
  brief: PlaybookBrief,
  parts: string[],
  llmOpts?: OpenRouterClientOptions,
): Promise<ExtractResponse> {
  const client = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildExtractPrompt(brief) + "\nUse exactly this JSON schema:\n" + JSON.stringify(EXTRACT_SCHEMA.schema);
  const found = await mapParts(parts, (index) => {
    const user =
      `Playbook name (user-facing title): ${brief.name || "(untitled)"}\n` +
      `Our side (free-form): ${brief.our_side || "unknown"}\n\n` +
      documentBlock("DOCUMENT", parts, index) +
      "Return JSON matching the PlaybookExtract schema.";
    return structured(client, model, [{ role: "system", content: system }, { role: "user", content: user }], EXTRACT_SCHEMA, raw => {
      const repaired = repairExtract(checked(extractValidator, raw));
      // One part of several may hold no negotiable terms, such as a signature page.
      if (parts.length === 1) assertExtract(repaired);
      return repaired;
    });
  });
  const merged = found.length === 1 ? found[0]! : repairExtract({
    ...found[0],
    summary: distinct(found.map(part => part.summary)).join("\n\n"),
    ai_notes: distinct(found.map(part => part.ai_notes)).join("\n\n"),
    rules: found.flatMap(part => part.rules),
  });
  assertExtract(merged);
  return groundQuotes(merged, parts.join(""));
}

/**
 * Verify each rule's `source_quote` against the full document so the UI can
 * flag paraphrased or hallucinated citations.
 */
function groundQuotes(res: ExtractResponse, documentText: string): ExtractResponse {
  return { ...res, rules: annotateQuoteVerification(documentText, res.rules) };
}

const counterValidator = new Validator(JSON.parse(JSON.stringify(COUNTER_SCHEMA.schema)));

/**
 * Counterparty-redline review: given OUR playbook rules and the OTHER side's
 * draft, classify each rule (met / fallback / nogo / missing / unclear) with a
 * grounded evidence quote and our escalation contact for deviations.
 * Same locked-output discipline as extract: strict json_schema → repair → assert
 * (one retry). The rules come from the client (a library playbook) — no DB write.
 */
export async function reviewCounter(
  rules: PlaybookRule[],
  parts: string[],
  partyVocab?: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<CounterReviewResponse> {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error("No playbook rules to review against.");
  }
  const client = createOpenRouterClient(llmOpts);
  const model = getOpenRouterModel(llmOpts?.model);
  const system = buildCounterPrompt(rules, partyVocab);
  const found = await mapParts(parts, (index) => {
    const user =
      `Review the following counterparty draft against the ${rules.length} ` +
      `playbook rule(s) above.\n\n` +
      documentBlock("COUNTERPARTY DRAFT", parts, index) +
      "Return JSON matching the CounterReview schema. One assessment per rule.";
    return structured(client, model, [{ role: "system", content: system }, { role: "user", content: user }], COUNTER_SCHEMA, raw => {
      const review = repairCounterReview(checked(counterValidator, raw), rules);
      assertCounterReview(review);
      return review;
    });
  });
  const merged = mergeCounterReviews(found);
  if (parts.length === 1) return merged;
  // Each part's summary only knows its own part, so write one from the combined findings.
  try {
    merged.summary = await answer(client, model, [
      {
        role: "system",
        content: "You write the summary of a contract review for a lawyer. The agreement was read in parts and the findings below " +
          "already combine every part. In 2 to 4 plain sentences, say where the draft stands against the playbook, worst problems first. " +
          "Use only the findings. Speak of the agreement as a whole and never mention parts. Plain text, no markdown.",
      },
      { role: "user", content: JSON.stringify(merged.assessments) },
    ]);
  } catch {
    // Keep the merged assessments if the extra summary call fails.
  }
  return merged;
}

export async function explain(
  brief: Partial<PlaybookBrief>,
  question: string,
  llmOpts?: OpenRouterClientOptions,
): Promise<string> {
  const { system, user } = buildHelpPrompt(brief, question);
  return answer(createOpenRouterClient(llmOpts), getOpenRouterModel(llmOpts?.model), [
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
}
