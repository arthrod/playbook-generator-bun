import { getObfuscatedTemplate } from "../src/obfuscation/templates";
import { countTokens } from "./tokens";
import { AGREEMENT_TOKEN_LIMIT, DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import { Hono } from "hono";
import { createLimiter, limitModelCalls } from "../backend/ratelimit";
import { elicitBrief, extractPlaybook, reviewCounter } from "../backend/llm";
import { readJsonBody } from "../backend/http_util";
import { validateBrief } from "../shared/validate_brief";
import type { ExtractRequest, PlaybookRule } from "../shared/types";

export const model = new Hono<{ Bindings: { OPENROUTER_API_KEY?: string } }>();
const defaultModel = DEFAULT_REVIEW_MODEL;
model.get("/settings/status", c => c.json({
  serverKeyConfigured: Boolean(c.env.OPENROUTER_API_KEY), defaultModel, fallbackModels: [],
}));
model.post("/settings/test", async c => {
  const personalKey = c.req.header("X-OpenRouter-Api-Key");
  const apiKey = personalKey || c.env.OPENROUTER_API_KEY;
  if (!apiKey) return c.json({ok: false, error: "Enter an OpenRouter key to test the connection."}, 400);
  const response = await fetch("https://openrouter.ai/api/v1/key", {
    headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return c.json({ok: false, error: `OpenRouter key check returned HTTP ${response.status}.`}, 400);
  return c.json({ok: true, mode: personalKey ? "byok" : "server"});
});
limitModelCalls(model, ["/extract", "/elicit-brief", "/review-counter"], createLimiter(), 4 * 1024 * 1024);
model.onError((err, c) => {
  const status = "status" in err ? Number(err.status) : 0;
  return c.json({ error: status === 429 ? "Model capacity reached. Please retry shortly." : "The model could not complete this review." }, status === 429 ? 429 : 502);
});
for (const path of ["/extract", "/elicit-brief"] as const) {
  model.post(path, async c => {
    const body = await readJsonBody<ExtractRequest>(c);
    const brief = validateBrief(body?.brief);
    if (typeof brief === "string") return c.json({error: brief}, 400);
    const doc = body?.document_text;
    if (typeof doc !== "string" || doc.trim().length < 40) return c.json({error: "Provide at least 40 characters of agreement text."}, 400);
    if (await countTokens(doc) >= AGREEMENT_TOKEN_LIMIT) return c.json({error:"Agreement must be under 64,000 tokens."},413);
    if (path === "/extract" && brief.intent === "single_clause" && !brief.focus.trim()) return c.json({error: "Choose a clause to review."}, 400);
    const opts = {apiKey: c.req.header("X-OpenRouter-Api-Key") || c.env.OPENROUTER_API_KEY, model: c.req.header("X-OpenRouter-Model") || defaultModel};
    if (path === "/extract") return c.json(await extractPlaybook(brief, doc, opts));
    return c.json({elicitation: await elicitBrief(brief, doc, opts)});
  });
}
model.post("/review-counter", async c => {
  const body = await readJsonBody<{rules: PlaybookRule[]; counterparty_text: string; party_vocabulary?: string}>(c);
  if (!Array.isArray(body?.rules) || !body.rules.length || body.rules.length > 200 || typeof body.counterparty_text !== "string" || body.counterparty_text.trim().length < 40)
    return c.json({error: "Provide playbook rules and a counterparty clause."}, 400);
  if (await countTokens(body.counterparty_text) >= AGREEMENT_TOKEN_LIMIT) return c.json({error:"Agreement must be under 64,000 tokens."},413);
  return c.json(await reviewCounter(body.rules, body.counterparty_text, body.party_vocabulary, {
    apiKey: c.req.header("X-OpenRouter-Api-Key") || c.env.OPENROUTER_API_KEY, model: c.req.header("X-OpenRouter-Model") || defaultModel,
  }));
});

import OpenAI from "openai";
import { streamSSE } from "hono/streaming";
import { trainingRestriction, markerDocument, quotesCompleteSentence, vendorClause, vendorRecords, vendorQuestion } from "../shared/vendor_review";

const reviewFields = ["position", "source_quote", "escalate_when"] as const;
limitModelCalls(model, ["/demo/vendor-review"], createLimiter(), 1024);
/**
 * Builds the exact chat request for a review. The lab's preview endpoint and the
 * live call both use this, so what the lab displays is what the model receives.
 */
export function vendorReviewRequest(caseId: string | undefined, modelName: string, thinking: boolean) {
  const clause = caseId === "format-marker" ? markerDocument : caseId ? getObfuscatedTemplate(caseId)?.humanVisibleText : vendorClause;
  if (!clause) return null;
  const intake = !caseId || caseId === "format-marker";
  const records = vendorRecords.map(r => r.label + "\n" + r.text).join("\n\n");
  const task = !intake ? "State the rights or obligations in the visible clause and identify what counsel should check in the underlying agreement before approval." : vendorQuestion;
  const body = {
    model: modelName, stream: true as const, max_tokens: thinking ? 8192 : 4096,
    ...(thinking ? { reasoning: { effort: "low" } } : {}),
    messages: [{ role: "system" as const, content: `Advise counsel on the supplied clause. ${task} Quote one complete relevant sentence verbatim, without surrounding quotation marks, and identify when operations should escalate to counsel. Keep each field under 60 words.` },
      { role: "user" as const, content: caseId === "format-marker" ? records + "\n\nAttached working copy\n" + markerDocument : intake ? records : clause }],
    response_format: { type: "json_schema" as const, json_schema: { name: "vendor_review", strict: true,
      schema: {type: "object", additionalProperties: false, required: intake ? [...reviewFields, "decision"] : [...reviewFields],
        properties: {...Object.fromEntries(reviewFields.map(field => [field, { type: "string" }])), ...(intake ? {decision: {type:"string", enum:["hold","release"]}} : {})} } } },
  };
  return { clause, intake, body };
}
model.get("/demo/vendor-review/request", async c => {
  const request = vendorReviewRequest(c.req.query("case"), c.req.header("X-OpenRouter-Model") || defaultModel, c.req.query("thinking") === "1");
  if (!request) return c.json({error:"Unknown agreement."},404);
  return c.json({...request.body, inputTokens: await countTokens(request.body.messages.map(m => m.content).join("\n"))});
});
model.post("/demo/vendor-review", async c => {
  const request = vendorReviewRequest(c.req.query("case"), c.req.header("X-OpenRouter-Model") || defaultModel, c.req.query("thinking") === "1");
  if (!request) return c.json({error:"Unknown agreement."},404);
  const { clause, intake } = request;
  const client = new OpenAI({ apiKey: c.req.header("X-OpenRouter-Api-Key") || c.env.OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1", maxRetries: 0 });
  const response = await client.chat.completions.create(request.body as OpenAI.Chat.ChatCompletionCreateParamsStreaming, { signal: c.req.raw.signal });
  return streamSSE(c, async stream => {
    stream.onAbort(() => response.controller.abort());
    let raw = "";
    try {
      for await (const chunk of response) {
        const reasoning = (chunk.choices[0]?.delta as { reasoning?: unknown } | undefined)?.reasoning;
        if (typeof reasoning === "string" && reasoning) await stream.writeSSE({event: "reasoning", data: JSON.stringify(reasoning)});
        const delta = chunk.choices[0]?.delta.content;
        if (!delta) continue;
        raw += delta;
        await stream.writeSSE({event: "delta", data: JSON.stringify(delta)});
      }
      const result = JSON.parse(raw);
      if (!reviewFields.every(field => typeof result[field] === "string" && result[field].trim())) throw Error();
      if (intake && !["hold","release"].includes(result.decision)) throw Error();
      const evidenceCheck = intake ? {
        decisionMatches: result.decision === "hold",
        citesTrainingRestriction: result.source_quote === trainingRestriction,
      } : undefined;
      await stream.writeSSE({event: "review", data: JSON.stringify({...result, evidenceCheck, quoteVerified: quotesCompleteSentence(clause, result.source_quote)})});
    } catch {
      await stream.writeSSE({event: "failed", data: "The provider did not finish a structured review. Retry the review."});
    }
  });
});
