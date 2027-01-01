import { processor } from "./processor";
import { agreement } from "./agreement";
import { inspection } from "./inspection";
import { model } from "./model";
import { Hono } from "hono";
import { library } from "./library";
import type { D1Database } from "@cloudflare/workers-types";
import type { GatewayBinding } from "./spending";
import { callerApiKey, sessionLogKey, visitorSession } from "./session";
import { withModelTrace } from "./model_trace";
import {
  clearSessionLogs,
  listSessionLogs,
  SessionLogUnavailable,
} from "./session_logs";
import { normalizeSessionId } from "../src/server/session-logs";

export interface WorkerEnv {
  DB?: D1Database;
  AI?: GatewayBinding;
  OPENROUTER_API_KEY?: string;
  ADMIN_TOKEN?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

const MODEL_OR_REVIEW = [
  "/api/extract",
  "/api/elicit-brief",
  "/api/help",
  "/api/review-counter",
  "/api/agreement/review",
  "/api/demo/vendor-review",
  "/api/session/logs",
];

function needsNoStore(path: string): boolean {
  return MODEL_OR_REVIEW.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`));
}

export function createWorkerApp() {
  const app = new Hono<{ Bindings: WorkerEnv }>();
  app.use("/api/*", async (c, next) => {
    if (c.req.method === "POST" && c.req.header("content-type") && c.req.header("content-type")!.split(";")[0]!.trim().toLowerCase() !== "application/json") {
      return c.json({error: "Document uploads are disabled in this demo."}, 415);
    }
    visitorSession(c);
    if (needsNoStore(c.req.path)) c.header("Cache-Control", "no-store");
    const sessionKey = await sessionLogKey(c);
    await withModelTrace({
      db: c.env.DB,
      sessionKey,
      apiKey: callerApiKey(c),
    }, () => next());
    if (needsNoStore(c.req.path)) c.header("Cache-Control", "no-store");
  });
  app.get("/api/session/logs", async (c) => {
    const logKey = await sessionLogKey(c);
    if (!logKey) return c.json({ error: "missing or invalid X-Session-Id header" }, 400);
    const after = Number(c.req.query("after") ?? 0);
    try {
      const entries = await listSessionLogs(c.env.DB, logKey, Number.isFinite(after) && after > 0 ? after : 0);
      return c.json({
        sessionId: normalizeSessionId(c.req.header("x-session-id")),
        count: entries.length,
        entries,
      });
    } catch (err) {
      if (err instanceof SessionLogUnavailable) return c.json({ error: "Session logs are unavailable." }, 503);
      throw err;
    }
  });
  app.delete("/api/session/logs", async (c) => {
    const logKey = await sessionLogKey(c);
    if (!logKey) return c.json({ error: "missing or invalid X-Session-Id header" }, 400);
    try {
      await clearSessionLogs(c.env.DB, logKey);
      return c.json({ ok: true, sessionId: normalizeSessionId(c.req.header("x-session-id")) });
    } catch (err) {
      if (err instanceof SessionLogUnavailable) return c.json({ error: "Session logs are unavailable." }, 503);
      throw err;
    }
  });
  app.route("/api", library);
  app.route("/api", model);
  app.route("/api", agreement);
  app.route("/api", processor);
  app.route("/api", inspection);
  return app;
}

const app = createWorkerApp();
export { ModelGateway } from "./model_gateway";
export default app;
