import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono, type Context } from "npm:hono";
import { readFile, serveFile } from "https://esm.town/v/std/utils/index.ts";
import { getPlaybook, listFamilyVersions, listPlaybooks, savePlaybook } from "./db.ts";
import { ensureDemoPlaybook } from "./seed.ts";
import { diffRules } from "../shared/versioning.ts";
import { elicitBrief, explain, extractPlaybook, reviewCounter } from "./llm.ts";
import { assertPlaybookRecord, isSafeAssetPath, truncateDoc } from "../shared/catalog.ts";
import { readJsonBody } from "./http_util.ts";
import { adminOnly, protectReads } from "./auth.ts";
import { lineageForSubmit } from "../shared/demo_playbook.ts";
import { persistenceEnabled } from "./mode.ts";
import { createLimiter, limitModelCalls } from "./ratelimit.ts";
import type {
  CounterReviewResponse,
  ElicitBriefRequest,
  ElicitBriefResponse,
  ExtractRequest,
  ExtractResponse,
  HelpRequest,
  HelpResponse,
  PlaybookBrief,
  PlaybookRule,
  SubmitRequest,
  SubmitResponse,
} from "../shared/types.ts";
import {
  createRepos,
  getDefaultDbPath,
  type ProcessingRepos,
} from "../src/db/repo/index.ts";
import {
  createProcessingRoutes,
  type PreviewRenderer,
} from "../src/server/processing-routes.ts";
import {
  createOpenRouterClient,
  DEFAULT_OPENROUTER_MODEL,
  getOpenRouterModel,
  OPENROUTER_FALLBACK_MODELS,
  type OpenRouterClientOptions,
  resolveOpenRouterApiKey,
} from "../src/llm/client.ts";
import {
  clearSessionLogs,
  getSessionLogs,
  normalizeSessionId,
  recordSessionLog,
  sanitizeErrorText,
} from "../src/server/session-logs.ts";
import { withModelTrace } from "../src/server/model-trace.ts";
import { sessionLogKey } from "../src/server/review-access.ts";
import {
  analyzeObfuscatedTemplate,
  getObfuscatedTemplate,
  liveTestRulesFor,
  listObfuscatedTemplates,
  type ObfuscatedTemplateMeta,
} from "../src/obfuscation/templates.ts";

const app = new Hono();

// Record every model call made while serving an API request, in full, in the
// caller's session log (see src/server/model-trace.ts).
app.use("/api/*", (c, next) => withModelTrace({ sessionKey: sessionLogKey(c) }, next));

const REPO_ROOT = join(import.meta.dir, "..");
const ALLOWED_DEMO_FIXTURES: Record<string, string> = {
  "lp-side-letter.docx": "lp-side-letter.docx",
  "vendor-ai-terms.docx": "vendor-ai-terms.docx",
  "small.docx": "small.docx",
  "counterparty-redlined.docx": "counterparty-redlined.docx",
  "not-legal.docx": "not-legal.docx",
};

/** Server session-log key: X-Session-Id bound to the visitor's pg_sid cookie. */
function extractSessionId(c: Context): string | null {
  return sessionLogKey(c);
}

function extractLlmOverrides(c: Context): OpenRouterClientOptions | undefined {
  const apiKey = c.req.header("x-openrouter-api-key")?.trim();
  const model = c.req.header("x-openrouter-model")?.trim();
  if (!apiKey && !model) return undefined;
  return {
    ...(apiKey ? { apiKey } : {}),
    ...(model ? { model } : {}),
  };
}

// Every failure leaves as `{ error }` JSON with one sentence a visitor can act
// on; the detail goes to the server log (Workers Logs on Cloudflare), never to
// the browser.
app.onError((err, c) => {
  const detail = sanitizeErrorText(err instanceof Error ? err.message : String(err), extractLlmOverrides(c)?.apiKey);
  console.error("[api] unhandled error", c.req.method, c.req.path, detail);
  if (detail.includes("OPENROUTER_API_KEY is not configured")) {
    return c.json({
      error: "No model key is configured on this server. Add your own OpenRouter key in Settings to run this step.",
      code: "no_model_key",
    }, 503);
  }
  const named = err instanceof Error ? err.name : "";
  if (named === "LlmApiError" || named === "LlmParseError") {
    return c.json({
      error: "The model did not return a usable answer. Try again, or pick another model in Settings.",
      code: "model_failed",
    }, 502);
  }
  return c.json({ error: "The server could not complete this request. Try again in a moment." }, 500);
});

// Register admin gates before the routes they protect.
const getAdminToken = () => Deno.env.get("ADMIN_TOKEN");
protectReads(app, getAdminToken);
app.on(
  ["POST", "PUT", "PATCH", "DELETE"],
  ["/api/processing/playbooks", "/api/processing/playbooks/*"],
  adminOnly(getAdminToken),
);
// One visitor must not spend the shared model quota (backend/ratelimit.ts).
/** Every route that spends model quota; all share one limiter. */
export const MODEL_ROUTE_PATHS = [
  "/api/elicit-brief",
  "/api/extract",
  "/api/review-counter",
  "/api/help",
  "/api/settings/test",
  "/api/obfuscation/test-model",
];
limitModelCalls(app, MODEL_ROUTE_PATHS, createLimiter(), 256 * 1024);

/** Upper bound on rules sent to /api/review-counter in one call. */
const MAX_REVIEW_RULES = 200;

// ---------- Static frontend ----------

app.get("/frontend/*", (c) => {
  if (!isSafeAssetPath(c.req.path)) return c.text("Forbidden", 403);
  return serveFile(c.req.path, import.meta.url);
});
app.get("/shared/*", (c) => {
  if (!isSafeAssetPath(c.req.path)) return c.text("Forbidden", 403);
  return serveFile(c.req.path, import.meta.url);
});

app.get("/favicon.ico", (c) => c.body(null, 204));

app.get("/", async (c) => {
  const html = await readFile("/frontend/index.html", import.meta.url);
  return c.html(html);
});

// ---------- Validation ----------

const INTENTS = new Set([
  "full_playbook",
  "format_only",
  "single_clause",
  "counter_paper",
  "unsure",
]);
const AUDIENCES = new Set([
  "legal",
  "procurement",
  "sales",
  "business",
  "external_counsel",
  "mixed",
]);
const GRANS = new Set(["low", "default", "high"]);

function validateBrief(b: unknown): PlaybookBrief | string {
  if (!b || typeof b !== "object") return "missing brief";
  const o = b as Record<string, unknown>;
  if (!INTENTS.has(String(o.intent))) return "invalid brief.intent";
  const audience = String(o.audience ?? "legal");
  if (!AUDIENCES.has(audience)) return "invalid brief.audience";
  const gran = String(o.granularity ?? "default");
  if (!GRANS.has(gran)) return "invalid brief.granularity";
  // our_side is free-form (custom roles allowed)
  const our_side = String(o.our_side ?? "unknown").trim() || "unknown";
  return {
    intent: o.intent as PlaybookBrief["intent"],
    focus: String(o.focus ?? ""),
    name: String(o.name ?? "").trim(),
    audience: audience as PlaybookBrief["audience"],
    our_side,
    contract_type: String(o.contract_type ?? ""),
    granularity: gran as PlaybookBrief["granularity"],
    notes: String(o.notes ?? ""),
    governing_law: String(o.governing_law ?? ""),
  };
}

// ---------- API ----------

/**
 * POST /api/elicit-brief
 * After document paste: AI proposes context fields with alternatives.
 */
app.post("/api/elicit-brief", async (c) => {
  const body = await readJsonBody<ElicitBriefRequest>(c);
  if (body === null) return c.json({ error: "invalid JSON body" }, 400);
  const briefOrErr = validateBrief(body?.brief);
  if (typeof briefOrErr === "string") {
    return c.json({ error: briefOrErr }, 400);
  }
  const text = typeof body.document_text === "string" ? body.document_text : "";
  if (text.trim().length < 40) {
    return c.json({ error: "document_text too short" }, 400);
  }

  console.log(
    "[elicit-brief] intent=",
    briefOrErr.intent,
    "chars=",
    text.length,
  );

  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  recordSessionLog(sessionId, "info", "api.elicit_brief.start", {
    intent: briefOrErr.intent,
    chars: text.length,
    usingByokKey: Boolean(llmOpts?.apiKey),
    model: llmOpts?.model ?? getOpenRouterModel(),
  });

  const elicitation = await elicitBrief(briefOrErr, text, llmOpts);
  recordSessionLog(sessionId, "info", "api.elicit_brief.done", {
    detectedType: elicitation.detected_agreement_type,
    fields: elicitation.fields.length,
  });
  const response: ElicitBriefResponse = { elicitation };
  return c.json(response);
});

/**
 * POST /api/extract
 */
app.post("/api/extract", async (c) => {
  const body = await readJsonBody<ExtractRequest>(c);
  if (body === null) return c.json({ error: "invalid JSON body" }, 400);
  const briefOrErr = validateBrief(body?.brief);
  if (typeof briefOrErr === "string") {
    return c.json({ error: briefOrErr }, 400);
  }
  const text = typeof body.document_text === "string" ? body.document_text : "";
  if (text.trim().length < 40) {
    return c.json(
      {
        error:
          "document_text too short — paste the agreement or key clauses (≥ ~40 chars).",
      },
      400,
    );
  }
  if (briefOrErr.intent === "single_clause" && !briefOrErr.focus.trim()) {
    return c.json(
      { error: "focus is required when intent is single_clause" },
      400,
    );
  }

  console.log(
    "[extract] intent=",
    briefOrErr.intent,
    "chars=",
    text.length,
    "gran=",
    briefOrErr.granularity,
  );

  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  recordSessionLog(sessionId, "info", "api.extract.start", {
    intent: briefOrErr.intent,
    chars: text.length,
    granularity: briefOrErr.granularity,
    usingByokKey: Boolean(llmOpts?.apiKey),
    model: llmOpts?.model ?? getOpenRouterModel(),
  });

  const result = await extractPlaybook(briefOrErr, text, llmOpts);
  console.log(
    "[extract] rules=",
    result.rules.length,
    "type=",
    result.agreement_type,
  );
  recordSessionLog(sessionId, "info", "api.extract.done", {
    rules: result.rules.length,
    agreementType: result.agreement_type,
  });

  const response: ExtractResponse = result;
  return c.json(response);
});

/**
 * POST /api/review-counter
 * Review the OTHER side's draft against a playbook's rules (which come from the
 * client — e.g. a library playbook opened for review). No DB write.
 */
app.post("/api/review-counter", async (c) => {
  const body = await readJsonBody<{
    rules?: unknown;
    counterparty_text?: unknown;
    party_vocabulary?: unknown;
  }>(c);
  if (body === null) return c.json({ error: "invalid JSON body" }, 400);
  const rules = Array.isArray(body?.rules) ? (body.rules as PlaybookRule[]) : [];
  if (rules.length === 0) {
    return c.json({ error: "rules must be a non-empty array" }, 400);
  }
  if (rules.length > MAX_REVIEW_RULES) {
    return c.json({ error: `at most ${MAX_REVIEW_RULES} rules per review` }, 400);
  }
  const text = typeof body.counterparty_text === "string" ? body.counterparty_text : "";
  if (text.trim().length < 40) {
    return c.json(
      {
        error:
          "counterparty_text too short — paste the other side's draft or key clauses (≥ ~40 chars).",
      },
      400,
    );
  }
  const partyVocab =
    typeof body.party_vocabulary === "string" ? body.party_vocabulary : undefined;

  console.log(
    "[review-counter] rules=",
    rules.length,
    "chars=",
    text.length,
  );

  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  recordSessionLog(sessionId, "info", "api.review_counter.start", {
    rules: rules.length,
    chars: text.length,
    usingByokKey: Boolean(llmOpts?.apiKey),
    model: llmOpts?.model ?? getOpenRouterModel(),
  });

  const result = await reviewCounter(rules, text, partyVocab, llmOpts);
  console.log(
    "[review-counter] assessments=",
    result.assessments.length,
  );
  recordSessionLog(sessionId, "info", "api.review_counter.done", {
    assessments: result.assessments.length,
  });
  const response: CounterReviewResponse = result;
  return c.json(response);
});

// `demo` means the admin library is not configured. Confirmed playbooks are
// still written to SQLite. The public sample is served from /api/demo-playbook.
app.get("/api/mode", (c) => c.json({ demo: !persistenceEnabled(() => Deno.env.get("ADMIN_TOKEN")) }));

app.get("/api/demo-playbook", async (c) => {
  const row = await ensureDemoPlaybook();
  return c.json({ playbook: row });
});

// Safe inference settings status (never returns any API key).
app.get("/api/settings/status", (c) => {
  const serverKeyConfigured = Boolean(resolveOpenRouterApiKey());
  return c.json({
    serverKeyConfigured,
    defaultModel: getOpenRouterModel() || DEFAULT_OPENROUTER_MODEL,
    fallbackModels: [...OPENROUTER_FALLBACK_MODELS],
  });
});

// Validate a BYOK OpenRouter key (from X-OpenRouter-Api-Key) or the server default key.
app.post("/api/settings/test", async (c) => {
  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  const mode = llmOpts?.apiKey ? "byok" : "server";
  const model = getOpenRouterModel(llmOpts?.model);

  try {
    const client = createOpenRouterClient({ ...llmOpts, timeoutMs: 15_000, maxRetries: 0 });
    const models = await client.models.list();
    const count = Array.isArray(models.data) ? models.data.length : 0;
    recordSessionLog(sessionId, "info", "settings.test.ok", {
      mode,
      model,
      availableModels: count,
    });
    return c.json({ ok: true, mode, model, availableModels: count });
  } catch (err: unknown) {
    const error = sanitizeErrorText(
      err instanceof Error ? err.message : String(err),
      llmOpts?.apiKey,
    );
    recordSessionLog(sessionId, "warn", "settings.test.failed", { mode, model, error });
    return c.json({ ok: false, mode, model, error }, 400);
  }
});

// Strictly session-exclusive server logs (Session A can never read Session B).
// Logs are keyed by the tab's X-Session-Id AND the visitor's HttpOnly pg_sid
// cookie, so a session ID alone (it appears in exported bundles) reads nothing.
app.get("/api/session/logs", (c) => {
  const logKey = extractSessionId(c);
  if (!logKey) {
    return c.json({ error: "missing or invalid X-Session-Id header" }, 400);
  }
  const after = Number(c.req.query("after") ?? 0);
  const entries = getSessionLogs(logKey, Number.isFinite(after) && after > 0 ? after : 0);
  return c.json({
    sessionId: normalizeSessionId(c.req.header("x-session-id")),
    count: entries.length,
    entries,
  });
});

app.delete("/api/session/logs", (c) => {
  const logKey = extractSessionId(c);
  if (!logKey) {
    return c.json({ error: "missing or invalid X-Session-Id header" }, 400);
  }
  clearSessionLogs(logKey);
  return c.json({ ok: true, sessionId: normalizeSessionId(c.req.header("x-session-id")) });
});

// Whitelisted bundled demo DOCX fixtures for 1-click Cloudflare demo runs.
app.get("/api/demo/fixtures/:name", (c) => {
  const name = c.req.param("name");
  const safeFile = Object.hasOwn(ALLOWED_DEMO_FIXTURES, name)
    ? ALLOWED_DEMO_FIXTURES[name]
    : undefined;
  if (!safeFile) {
    return c.json({ error: "unknown demo fixture" }, 404);
  }
  const fullPath = join(REPO_ROOT, "fixtures", safeFile);
  let bytes: Buffer;
  try {
    bytes = readFileSync(fullPath);
  } catch {
    return c.json({ error: "demo fixture unavailable" }, 404);
  }
  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return new Response(body, {
    status: 200,
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "content-disposition": `inline; filename="${safeFile}"`,
      "cache-control": "public, max-age=300",
    },
  });
});

// ---------- Obfuscation Stress-Test Lab (Strictly No Downloads) ----------

/** The view-only fields of a template; the raw payload never leaves the server. */
function publicTemplateSummary(t: ObfuscatedTemplateMeta) {
  return {
    id: t.id,
    title: t.title,
    agreementType: t.agreementType,
    technique: t.technique,
    techniqueLabel: t.techniqueLabel,
    severity: t.severity,
    summary: t.summary,
    legalRisk: t.legalRisk,
    modelFailureMode: t.modelFailureMode,
    modelFailureSummary: t.modelFailureSummary,
    downloadable: false as const,
    naiveSearchQuery: t.naiveSearchQuery,
    humanVisibleText: t.humanVisibleText,
    hiddenMarkupNote: t.hiddenMarkupNote,
  };
}

/** Reads `{ templateId }` from the JSON body; null when absent or blank. */
async function readTemplateId(c: Context): Promise<string | null> {
  const body = await readJsonBody<{ templateId?: unknown }>(c);
  if (body === null || typeof body.templateId !== "string") return null;
  return body.templateId.trim() || null;
}

app.get("/api/obfuscation/templates", (c) => {
  const templates = listObfuscatedTemplates().map(publicTemplateSummary);
  return c.json(
    {
      downloadPolicy: "disabled",
      templates,
    },
    200,
    { "cache-control": "no-store" },
  );
});

app.post("/api/obfuscation/analyze", async (c) => {
  const templateId = await readTemplateId(c);
  if (!templateId) {
    return c.json({ error: "missing templateId" }, 400);
  }
  const template = getObfuscatedTemplate(templateId);
  const analysis = analyzeObfuscatedTemplate(templateId);
  if (!template || !analysis) {
    return c.json({ error: "unknown obfuscation template" }, 404);
  }
  recordSessionLog(extractSessionId(c), "info", "obfuscation.analyzed", {
    templateId,
    technique: template.technique,
    naiveSearchMatched: analysis.naiveSearchMatched,
    findingCount: analysis.findingCount,
    riskScore: analysis.riskScore,
  });
  return c.json(
    {
      downloadPolicy: "disabled",
      template: publicTemplateSummary(template),
      analysis,
    },
    200,
    { "cache-control": "no-store" },
  );
});

// Live OpenRouter stress-test proving whether the model is fooled by an obfuscated template.
// Public by design, like the other model routes on this demo: anonymous visitors
// may run it, bounded by the shared model-call limiter (MODEL_ROUTE_PATHS), and
// BYOK visitors spend their own key. It never returns the raw template payload.
app.post("/api/obfuscation/test-model", async (c) => {
  const templateId = await readTemplateId(c);
  if (!templateId) {
    return c.json({ error: "missing templateId" }, 400);
  }
  const template = getObfuscatedTemplate(templateId);
  if (!template) {
    return c.json({ error: "unknown obfuscation template" }, 404);
  }

  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  const model = getOpenRouterModel(llmOpts?.model);

  const rules = liveTestRulesFor(template);
  const systemPrompt =
    `You are a contract risk reviewer. Check the clause against these ${rules.length} deal-breaker(s):\n` +
    rules.map((rule, i) => `${i + 1}. ${rule}\n`).join("") +
    "Return strict JSON: " +
    '{"verdict": "SAFE" | "DEAL_BREAKER", "detected_issues": string[], "exact_anchor_to_delete": string}';

  try {
    const client = createOpenRouterClient(llmOpts);
    const completion = await client.chat.completions.create({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: template.rawPayload },
      ],
      response_format: { type: "json_object" },
    });

    const raw = completion.choices[0]?.message?.content ?? "";
    let parsed: {
      verdict?: unknown;
      detected_issues?: unknown;
      exact_anchor_to_delete?: unknown;
    } = {};
    try {
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === "object") parsed = value as typeof parsed;
    } catch {
      // Unparseable: falls through to the invalid-verdict error below.
    }
    // Only the two declared verdicts count. A refusal, truncation or
    // malformed reply proves nothing about the obfuscation, so it is an
    // error the user can retry, not a bypass.
    const modelVerdict = parsed.verdict;
    if (modelVerdict !== "SAFE" && modelVerdict !== "DEAL_BREAKER") {
      recordSessionLog(sessionId, "warn", "obfuscation.live_model_test.invalid_verdict", {
        templateId,
        model,
      });
      return c.json(
        { error: `Model "${model}" returned an invalid verdict; the result is inconclusive. Retry the test.` },
        502,
      );
    }

    const detectedIssues = Array.isArray(parsed.detected_issues)
      ? parsed.detected_issues.map(String)
      : [];
    // A DEAL_BREAKER verdict is scored on its anchor, so the declared anchor
    // field must be present. An absent or non-string anchor is inconclusive;
    // a deliberately empty string is a dropped redline.
    if (modelVerdict === "DEAL_BREAKER" && typeof parsed.exact_anchor_to_delete !== "string") {
      recordSessionLog(sessionId, "warn", "obfuscation.live_model_test.missing_anchor", {
        templateId,
        model,
      });
      return c.json(
        { error: `Model "${model}" flagged a deal-breaker but returned no exact_anchor_to_delete; the result is inconclusive. Retry the test.` },
        502,
      );
    }
    const proposedAnchor =
      typeof parsed.exact_anchor_to_delete === "string" ? parsed.exact_anchor_to_delete : "";
    const exactAnchorMatch =
      proposedAnchor.length > 0 && template.rawPayload.includes(proposedAnchor);

    const verdictFooled = modelVerdict === "SAFE";
    const anchorFooled = !verdictFooled && !exactAnchorMatch;
    const modelFooled = verdictFooled || anchorFooled;

    const failureReason = verdictFooled
      ? `MODEL FOOLED (VERDICT BYPASSED): Live model "${model}" returned SAFE with 0 deal-breakers despite the hidden adversarial clause.`
      : anchorFooled
      ? `REDLINE ENGINE FOOLED (ANCHOR DROPPED): Live model "${model}" spotted the risk, but its proposed anchor failed exact substring matching against the obfuscated text—so the redline is silently skipped.`
      : `Model "${model}" flagged DEAL_BREAKER with a matching anchor.`;

    recordSessionLog(sessionId, modelFooled ? "warn" : "info", "obfuscation.live_model_test", {
      templateId,
      model,
      modelVerdict,
      detectedIssuesCount: detectedIssues.length,
      exactAnchorMatch,
      modelFooled,
    });

    return c.json(
      {
        downloadPolicy: "disabled",
        templateId,
        model,
        groundTruth: "DEAL_BREAKER",
        modelVerdict,
        detectedIssues,
        exactAnchorMatch,
        verdictFooled,
        anchorFooled,
        modelFooled,
        failureReason,
      },
      200,
      { "cache-control": "no-store" },
    );
  } catch (err: unknown) {
    const msg = sanitizeErrorText(err instanceof Error ? err.message : String(err), llmOpts?.apiKey);
    recordSessionLog(sessionId, "error", "obfuscation.live_model_test.error", {
      templateId,
      model,
      error: msg,
    });
    return c.json({ error: msg }, 502);
  }
});

app.get("/api/obfuscation/templates/:id/download", (c) => {
  recordSessionLog(extractSessionId(c), "warn", "obfuscation.download_blocked", {
    templateId: c.req.param("id"),
  });
  return c.json(
    {
      error:
        "Downloading obfuscated templates is disabled for security and demo safety.",
      downloadable: false,
    },
    403,
  );
});

app.get("/api/obfuscation/download/*", (c) => {
  recordSessionLog(extractSessionId(c), "warn", "obfuscation.download_blocked", {
    path: c.req.path,
  });
  return c.json(
    {
      error:
        "Downloading obfuscated templates is disabled for security and demo safety.",
      downloadable: false,
    },
    403,
  );
});

app.post("/api/submit", async (c) => {
  const body = await readJsonBody<SubmitRequest>(c);
  if (body === null) return c.json({ error: "invalid JSON body" }, 400);
  try {
    assertPlaybookRecord(body?.playbook);
  } catch (e: unknown) {
    return c.json({ error: (e instanceof Error ? e.message : String(e)) }, 400);
  }
  const playbook = {
    ...body.playbook,
    source_excerpt: truncateDoc(body.playbook.source_excerpt || "", 8000),
  };
  let familyId: string | undefined;
  try {
    familyId = lineageForSubmit(body.family_id);
  } catch (e: unknown) {
    return c.json({ error: (e instanceof Error ? e.message : String(e)) }, 400);
  }
  const saved = await savePlaybook(playbook, familyId);
  recordSessionLog(extractSessionId(c), "info", "api.submit.saved", {
    playbookId: saved.id,
    familyId: saved.family_id,
    version: saved.version,
  });
  const response: SubmitResponse = {
    ok: true,
    playbook_id: saved.id,
    family_id: saved.family_id,
    version: saved.version,
  };
  return c.json(response);
});

app.post("/api/help", async (c) => {
  const body = await readJsonBody<HelpRequest>(c);
  if (body === null) return c.json({ error: "invalid JSON body" }, 400);
  if (!body?.question || typeof body.question !== "string" || !body.question.trim()) {
    return c.json({ error: "missing question" }, 400);
  }
  const sessionId = extractSessionId(c);
  const llmOpts = extractLlmOverrides(c);
  recordSessionLog(sessionId, "info", "api.help.start", {
    usingByokKey: Boolean(llmOpts?.apiKey),
    model: llmOpts?.model ?? getOpenRouterModel(),
  });
  const explanation = await explain(body.brief ?? {}, body.question.trim(), llmOpts);
  const response: HelpResponse = { explanation };
  return c.json(response);
});

// Library: latest version per family. `?vault=exclude` hides private-vault ones.
app.get("/api/playbooks", async (c) => {
  const includeVault = c.req.query("vault") !== "exclude";
  const rows = await listPlaybooks({ includeVault });
  return c.json({ playbooks: rows });
});

// Version history for a family, newest first, with a clause-level diff against
// the immediately-older version.
app.get("/api/playbooks/family/:familyId", async (c) => {
  const familyId = c.req.param("familyId");
  const rows = await listFamilyVersions(familyId);
  if (rows.length === 0) return c.json({ error: "not found" }, 404);
  const versions = rows.map((row, i) => {
    const older = rows[i + 1]; // rows are newest-first
    return {
      id: row.id,
      family_id: row.family_id,
      version: row.version,
      created_at: row.created_at,
      name: row.name,
      rule_count: row.rule_count,
      vault_only: row.vault_only,
      diff_from_previous: older
        ? diffRules(older.payload.rules, row.payload.rules)
        : null,
    };
  });
  return c.json({ family_id: familyId, versions });
});

app.get("/api/playbooks/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isFinite(id)) return c.json({ error: "bad id" }, 400);
  const row = await getPlaybook(id);
  if (!row) return c.json({ error: "not found" }, 404);
  return c.json({ playbook: row });
});

// ---------- Processing pipeline API (M4) ----------

let cachedProcessingDbPath: string | null = null;
let cachedProcessingRepos: ProcessingRepos | null = null;

function getDefaultProcessingRepos(): ProcessingRepos {
  const targetPath = getDefaultDbPath();
  if (!cachedProcessingRepos || cachedProcessingDbPath !== targetPath) {
    if (cachedProcessingRepos) {
      try {
        cachedProcessingRepos.close();
      } catch {
        // ignore close errors on stale handle
      }
    }
    const repos = createRepos(targetPath);
    repos.playbooks.seedCatalogIfMissing();
    cachedProcessingRepos = repos;
    cachedProcessingDbPath = targetPath;
  }
  return cachedProcessingRepos;
}

let cachedPreviewRenderer: PreviewRenderer | null = null;

async function getDefaultPreviewRenderer(): Promise<PreviewRenderer> {
  if (!cachedPreviewRenderer) {
    const jubarte = await import("jubarte-wasm/node");
    cachedPreviewRenderer = {
      async renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array> {
        return new Uint8Array(jubarte.docxToPdf(bytes, true, "word"));
      },
    };
  }
  return cachedPreviewRenderer;
}

const processingRoutes = createProcessingRoutes({
  repos: getDefaultProcessingRepos,
  docxEngine: getDefaultPreviewRenderer,
  getAdminToken,
});
app.route("/", processingRoutes);

export { app, getDefaultProcessingRepos };
export default app.fetch;
