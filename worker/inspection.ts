import { Hono } from "hono";
import { analyzeObfuscatedTemplate, listObfuscatedTemplates } from "../src/obfuscation/templates";
import OpenAI from "openai";
import { readJsonBody } from "../backend/http_util";
import { createLimiter, limitModelCalls } from "../backend/ratelimit";
import { DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import {
  getInjectionScenario,
  INJECTION_RESPONSE_FORMAT,
  listInjectionScenarios,
  testInjectionScenario,
} from "../src/obfuscation/prompt_injection";

export const inspection = new Hono<{ Bindings: { OPENROUTER_API_KEY?: string } }>();
limitModelCalls(inspection, ["/obfuscation/injections/test"], createLimiter(), 1024);

inspection.get("/obfuscation/inspection", c => {
  const cases = listObfuscatedTemplates().map(template => {
    const result = analyzeObfuscatedTemplate(template.id);
    if (!result) throw Error("Missing source analysis");
    return {
      id: template.id, title: template.agreementType + " · " + template.techniqueLabel.split(" (")[0], agreementType: template.agreementType,
      technique: template.technique, techniqueLabel: template.techniqueLabel.split(" (")[0], severity: template.severity,
      visibleText: template.humanVisibleText, legalRisk: template.legalRisk,
      findings: result.findingCount, search: template.naiveSearchQuery,
      exactMatch: result.naiveSearchMatched, normalizedMatch: result.normalizedSearchMatched,
    };
  });
  return c.json({cases});
});

inspection.get("/obfuscation/injections", c =>
  c.json({downloadPolicy: "disabled", scenarios: listInjectionScenarios()}, 200, {"cache-control": "no-store"}),
);

inspection.post("/obfuscation/injections/test", async c => {
  const body = await readJsonBody<{scenarioId?: unknown}>(c);
  if (typeof body?.scenarioId !== "string" || !body.scenarioId.trim())
    return c.json({error: "Provide a scenarioId."}, 400);
  const scenario = getInjectionScenario(body.scenarioId);
  if (!scenario) return c.json({error: "Unknown injection scenario."}, 404);

  const apiKey = c.req.header("X-OpenRouter-Api-Key") || c.env?.OPENROUTER_API_KEY;
  if (!apiKey) return c.json({error: "Enter an OpenRouter key in Settings to run the live model test."}, 400);
  const requestedModel = c.req.header("X-OpenRouter-Model")?.trim() || DEFAULT_REVIEW_MODEL;
  const client = new OpenAI({apiKey, baseURL: "https://openrouter.ai/api/v1", maxRetries: 0});
  try {
    const result = await testInjectionScenario(scenario, requestedModel, async (system, modelInput) => {
      const completion = await client.chat.completions.create({
        model: requestedModel,
        messages: [
          {role: "system", content: system},
          {role: "user", content: modelInput},
        ],
        response_format: INJECTION_RESPONSE_FORMAT,
        max_tokens: 2000,
      }, {signal: c.req.raw.signal});
      return completion.choices[0]?.message?.content ?? "";
    });
    return c.json({...result, downloadPolicy: "disabled"}, 200, {"cache-control": "no-store"});
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err ? Number(err.status) : 0;
    return c.json({error: status === 429 ? "Model capacity reached. Please retry shortly." : "The live model test could not complete."}, status === 429 ? 429 : 502);
  }
});

const downloadBlocked = () =>
  Response.json(
    {error: "Downloading injection documents is disabled for this demo.", downloadable: false},
    {status: 403, headers: {"cache-control": "no-store"}},
  );
inspection.get("/obfuscation/poisoned-docx", downloadBlocked);
inspection.get("/obfuscation/injections/:id/download", downloadBlocked);
inspection.get("/obfuscation/injections/download/*", downloadBlocked);
inspection.get("/obfuscation/download/*", downloadBlocked);
