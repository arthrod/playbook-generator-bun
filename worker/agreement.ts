import { Hono } from "hono";
import { limitModelCalls, createLimiter } from "../backend/ratelimit";
import { reviewCounter } from "../backend/llm";
import { getCatalogPlaybooks, getCatalogPlaybookById } from "../playbooks/catalog";
import { AGREEMENT_TOKEN_LIMIT, DEFAULT_DECISION_MODEL, DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import { inspectAgreementText } from "../shared/text_integrity";
import { countTokens } from "./tokens";

export const agreement = new Hono<{Bindings: {OPENROUTER_API_KEY?: string}}>();
limitModelCalls(agreement, ["/agreement/review"], createLimiter(), 4 * 1024 * 1024);
agreement.post("/agreement/review", async c => {
  const body = await c.req.json().catch(() => null);
  const text = body?.agreement;
  if (typeof text !== "string" || text.trim().length < 40) return c.json({error:"Provide the agreement text."}, 400);
  const finding = inspectAgreementText(text);
  if (finding) return c.json({error: "Text integrity review required before model processing.", finding}, 422);
  const tokens = await countTokens(text);
  if (tokens >= AGREEMENT_TOKEN_LIMIT) return c.json({tokens, error:"Agreement reaches the 64,000-token limit. Neither model was called."}, 413);
  const apiKey = c.req.header("X-OpenRouter-Api-Key") || c.env.OPENROUTER_API_KEY;
  const decisionModel = c.req.header("X-Decision-Model") || DEFAULT_DECISION_MODEL;
  const reviewModel = c.req.header("X-OpenRouter-Model") || DEFAULT_REVIEW_MODEL;
  let selected = typeof body.playbookId === "string" ? getCatalogPlaybookById(body.playbookId) : null;
  if (body.playbookId && !selected) return c.json({error:"Unknown playbook."},400);
  let confidence: number | undefined;
  if (!selected) {
    const criteria = Object.fromEntries(getCatalogPlaybooks().map(p => [p.id, p.description]));
    const decision = await fetch("https://openrouter.ai/api/alpha/decisions", {
      method:"POST", headers: {Authorization: `Bearer ${apiKey}`, "Content-Type":"application/json"},
      body: JSON.stringify({model:decisionModel, state:text, questions:{playbook:{
        type:"choice", instructions:"Select the negotiating playbook applicable to this agreement. Use universal for agreements outside the named categories.", criteria,
      }}}), signal: c.req.raw.signal,
    });
    if (!decision.ok) {
      if (decision.status === 401) {
        return c.json({tokens, decisionModel, error: "OpenRouter rejected the API key. Enter an active OpenRouter key in Settings and use Test Connection before retrying."}, 401);
      }
      const detail = await decision.json().catch(() => null) as {error?: {message?: string}} | null;
      const denied = detail?.error?.message?.includes("allowed providers");
      return c.json({tokens, decisionModel, error:denied ? "Your OpenRouter provider allowlist excludes the decision model’s provider. Enable it or choose another decision model in Settings." : `Decision provider returned HTTP ${decision.status}. Check model access and context capacity. Review has not started.`}, 502);
    }
    const result = await decision.json() as {answers?: {playbook?: {type:string; choice:string; confidence?:number}}};
    const choice = result.answers?.playbook;
    selected = choice?.type === "choice" ? getCatalogPlaybookById(choice.choice) : null;
    confidence = choice?.confidence;
    if (!selected) return c.json({tokens,error:"Decision model returned no valid playbook. Review has not started."}, 502);
  }
  try {
    const review = await reviewCounter(selected.record.rules, text, selected.record.party_vocabulary, {apiKey,model:reviewModel});
    return c.json({tokens, decisionModel: body.playbookId ? null : decisionModel, reviewModel, playbook:selected.title, confidence, review});
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 0;
    const message = status === 429 ? "The review provider is at capacity." :
      status === 401 ? "The review provider rejected the API key." : "The review provider could not finish a structured assessment.";
    return c.json({tokens, playbook:selected.title, reviewModel, error:`${selected.title} selected. ${message} Retry or choose another review model in Settings.`}, status === 429 ? 429 : 502);
  }
});
