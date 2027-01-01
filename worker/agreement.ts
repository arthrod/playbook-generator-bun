import { Hono } from "hono";
import { limitModelCalls, createLimiter } from "../backend/ratelimit";
import { reviewCounter } from "../backend/llm";
import { getCatalogPlaybooks, getCatalogPlaybookById } from "../playbooks/catalog";
import { DEFAULT_DECISION_MODEL } from "../shared/model_defaults";
import { inspectAgreementText } from "../shared/text_integrity";
import { isFree, modelAccess, modelFailure, NEEDS_OWN_KEY, type ModelEnv } from "./spending";
import { countTokens, splitDocument } from "./tokens";
import { traceDecisionCall } from "./model_trace";

/** Decision models such as LingDT accept 32,768 tokens per question. Leave room for instructions and criteria. */
export const DECISION_PART_TOKENS = 24_000;

export const agreement = new Hono<{Bindings: ModelEnv}>();
limitModelCalls(agreement, ["/agreement/review"], createLimiter());
agreement.post("/agreement/review", async c => {
  const body = await c.req.json().catch(() => null);
  const text = body?.agreement;
  if (typeof text !== "string" || !text.trim()) return c.json({error:"Provide the agreement text."}, 400);
  const finding = inspectAgreementText(text);
  if (finding) return c.json({error: "Text integrity review required before model processing.", finding}, 422);
  const tokens = await countTokens(text);
  const parts = await splitDocument(text);
  const access = modelAccess(name => c.req.header(name), c.env);
  const decisionModel = c.req.header("X-Decision-Model") || DEFAULT_DECISION_MODEL;
  const personalKey = c.req.header("X-OpenRouter-Api-Key")?.trim();
  if (!access) return c.json({tokens, error: NEEDS_OWN_KEY}, 403);
  const { apiKey, model: reviewModel } = access;
  let selected = typeof body.playbookId === "string" ? getCatalogPlaybookById(body.playbookId) : null;
  if (body.playbookId && !selected) return c.json({error:"Unknown playbook."},400);
  // Decision calls do not pass through the capped gateway, so only free ones may use this deployment's key.
  if (!selected && !(personalKey || isFree(decisionModel))) return c.json({tokens, error: NEEDS_OWN_KEY}, 403);
  let confidence: number | undefined;
  if (!selected) {
    const criteria = Object.fromEntries(getCatalogPlaybooks().map(p => [p.id, p.description]));
    const questions = {playbook:{
      type:"choice", instructions:"Select the negotiating playbook applicable to this agreement. Use universal for agreements outside the named categories.", criteria,
    }};
    const decide = (state: string) => traceDecisionCall({ model: decisionModel, state, questions }, () => fetch("https://openrouter.ai/api/alpha/decisions", {
      method:"POST", headers: {Authorization: `Bearer ${apiKey}`, "Content-Type":"application/json"},
      body: JSON.stringify({model:decisionModel, state, questions}), signal: c.req.raw.signal,
    }));
    const decisionParts = await splitDocument(text, DECISION_PART_TOKENS);
    const decisions = await Promise.all(decisionParts.map(decide));
    const decision = decisions.find(response => !response.ok);
    if (decision) {
      if (decision.status === 401) {
        return c.json({tokens, decisionModel, error: "OpenRouter rejected the API key. Enter an active OpenRouter key in Settings and use Test Connection before retrying."}, 401);
      }
      const detail = await decision.json().catch(() => null) as {error?: {message?: string}} | null;
      const denied = detail?.error?.message?.includes("allowed providers");
      return c.json({tokens, decisionModel, error:denied ? "Your OpenRouter provider allowlist excludes the decision model’s provider. Enable it or choose another decision model in Settings." : `Decision provider returned HTTP ${decision.status}. Check model access and context capacity. Review has not started.`}, 502);
    }
    const results = await Promise.all(decisions.map(response => response.json())) as {answers?: {playbook?: {type:string; choice:string; confidence?:number}}}[];
    // Every part votes; the most confident choice names the playbook.
    const choice = results.map(result => result.answers?.playbook).filter(answer => answer?.type === "choice")
      .sort((a, b) => (b?.confidence ?? 0) - (a?.confidence ?? 0))[0];
    selected = choice ? getCatalogPlaybookById(choice.choice) : null;
    confidence = choice?.confidence;
    if (!selected) return c.json({tokens,error:"Decision model returned no valid playbook. Review has not started."}, 502);
  }
  try {
    const review = await reviewCounter(selected.record.rules, parts, selected.record.party_vocabulary, access);
    return c.json({tokens, decisionModel: body.playbookId ? null : decisionModel, reviewModel, playbook:selected.title, confidence, review});
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
    const message = status === 429 ? modelFailure(error).error :
      status === 401 ? "The review provider rejected the API key." : "The review provider could not finish a structured assessment.";
    return c.json({tokens, playbook:selected.title, reviewModel, error:`${selected.title} selected. ${message} Retry or choose another review model in Settings.`}, status === 429 ? 429 : 502);
  }
});
