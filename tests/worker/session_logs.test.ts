import { afterEach, expect, mock, test } from "bun:test";
import { countTokens, splitDocument } from "../../src/tokens";
import { createFakeD1 } from "./d1_fake";
import { recordSessionLog } from "../../worker/session_logs";
import { visitorHash } from "../../worker/session";
import { DEFAULT_REVIEW_MODEL } from "../../shared/model_defaults";

mock.module("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));
mock.module("../../worker/tokens", () => ({
  countTokens: async (text: string) => countTokens(text),
  splitDocument: async (text: string, budget?: number) => splitDocument(text, budget),
}));

const { createWorkerApp, ModelGateway } = await import("../../worker/index");

const TAB = "visitor_tab_session_01";
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function completion(content: string, usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }) {
  return Response.json({
    id: "c1",
    object: "chat.completion",
    created: 0,
    model: DEFAULT_REVIEW_MODEL,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });
}

function sse(chunks: string[]) {
  const body = chunks.map((content, i) =>
    `data: ${JSON.stringify({
      id: "s1",
      object: "chat.completion.chunk",
      created: 0,
      model: DEFAULT_REVIEW_MODEL,
      choices: [{ index: 0, delta: { content }, finish_reason: i === chunks.length - 1 ? "stop" : null }],
    })}\n\n`,
  ).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function deployment(db = createFakeD1(), reply: (query: Record<string, unknown>) => Response = () => completion("A cap limits liability.")) {
  const env = {
    OPENROUTER_API_KEY: "deployment-key",
    DB: db,
    AI: {
      gateway: () => ({
        run: async (sent: { query: Record<string, unknown> }) => reply(sent.query),
      }),
    },
    ASSETS: { fetch: async () => new Response("missing", { status: 404 }) },
  };
  return { env, db, app: createWorkerApp() };
}

function cookieFrom(res: Response): string {
  const value = res.headers.get("set-cookie")?.match(/pg_sid=([A-Za-z0-9_-]{43})/)?.[1];
  if (!value) throw new Error("expected a pg_sid cookie");
  return value;
}

async function logs(app: ReturnType<typeof createWorkerApp>, env: object, cookie: string, after = 0, method = "GET") {
  return app.request(`/api/session/logs?after=${after}`, {
    method,
    headers: { "X-Session-Id": TAB, cookie: `pg_sid=${cookie}` },
  }, env);
}

test("cookie is minted with the required attributes and a malformed cookie is replaced", async () => {
  const { app, env } = deployment();
  const minted = await app.request("http://localhost/api/session/logs", {
    headers: { "X-Session-Id": TAB },
  }, env);
  const setCookie = minted.headers.get("set-cookie") ?? "";
  expect(setCookie).toMatch(/pg_sid=[A-Za-z0-9_-]{43}/);
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("SameSite=Strict");
  expect(setCookie).toContain("Path=/");
  expect(setCookie).toContain("Max-Age=2592000");
  expect(setCookie).not.toContain("Secure");

  const https = await app.request("https://playbooks.arthur.law/api/session/logs", {
    headers: { "X-Session-Id": TAB },
  }, env);
  expect(https.headers.get("set-cookie") ?? "").toContain("Secure");

  const forwarded = await app.request("http://localhost/api/session/logs", {
    headers: { "X-Session-Id": TAB, "x-forwarded-proto": "https" },
  }, env);
  expect(forwarded.headers.get("set-cookie") ?? "").toContain("Secure");

  const replaced = await app.request("http://localhost/api/session/logs", {
    headers: { "X-Session-Id": TAB, cookie: "pg_sid=not-a-valid-cookie" },
  }, env);
  const next = cookieFrom(replaced);
  expect(next).not.toBe("not-a-valid-cookie");
  expect(replaced.headers.get("set-cookie") ?? "").toContain(`pg_sid=${next}`);
});

test("missing session id returns 400 and a missing table returns 503", async () => {
  const { app, env } = deployment();
  expect((await app.request("/api/session/logs", {}, env)).status).toBe(400);

  const missing = deployment(createFakeD1({ sessionLogs: false }));
  const cookieRes = await missing.app.request("/api/session/logs", {
    headers: { "X-Session-Id": TAB },
  }, missing.env);
  const cookie = cookieFrom(cookieRes);
  const res = await logs(missing.app, missing.env, cookie);
  expect(res.status).toBe(503);
});

test("write, read with after=, and persistence across app instances", async () => {
  const { env, db } = deployment();
  const app1 = createWorkerApp();
  const help = await app1.request("/api/help", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Session-Id": TAB, "cf-connecting-ip": "logs-1" },
    body: JSON.stringify({ question: "What is a liability cap?" }),
  }, env);
  expect(help.status).toBe(200);
  expect(help.headers.get("cache-control")).toBe("no-store");
  const cookie = cookieFrom(help);

  const first = await logs(app1, env, cookie);
  const body = await first.json() as { entries: { seq: number; event: string; detail?: Record<string, unknown> }[] };
  expect(body.entries.some((e) => e.event === "model.request")).toBe(true);
  expect(body.entries.some((e) => e.event === "model.response")).toBe(true);
  const firstSeq = body.entries[0]!.seq;
  expect(firstSeq).toBeGreaterThan(0);

  const later = await logs(app1, env, cookie, firstSeq);
  const laterBody = await later.json() as { entries: { seq: number }[] };
  expect(laterBody.entries.every((e) => e.seq > firstSeq)).toBe(true);

  const app2 = createWorkerApp();
  const persisted = await logs(app2, { ...env, DB: db }, cookie);
  const persistedBody = await persisted.json() as { entries: unknown[] };
  expect(persistedBody.entries.length).toBe(body.entries.length);
});

test("visitor B with A's X-Session-Id cannot read or clear A's logs", async () => {
  const { app, env } = deployment();
  const help = await app.request("/api/help", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Session-Id": TAB, "cf-connecting-ip": "logs-2" },
    body: JSON.stringify({ question: "What is a liability cap?" }),
  }, env);
  const cookieA = cookieFrom(help);
  const own = await (await logs(app, env, cookieA)).json() as { entries: unknown[] };
  expect(own.entries.length).toBeGreaterThan(0);

  const strangerMint = await app.request("/api/session/logs", { headers: { "X-Session-Id": TAB } }, env);
  const cookieB = cookieFrom(strangerMint);
  expect(cookieB).not.toBe(cookieA);
  expect(((await (await logs(app, env, cookieB)).json()) as { entries: unknown[] }).entries).toEqual([]);

  await logs(app, env, cookieB, 0, "DELETE");
  const stillThere = await (await logs(app, env, cookieA)).json() as { entries: unknown[] };
  expect(stillThere.entries.length).toBe(own.entries.length);
});

test("pagination returns at most 100 newer entries", async () => {
  const { app, env, db } = deployment();
  const mint = await app.request("/api/session/logs", { headers: { "X-Session-Id": TAB } }, env);
  const cookie = cookieFrom(mint);
  const key = `${(await visitorHash(cookie)).slice(0, 24)}_${TAB}`;
  for (let i = 0; i < 105; i++) {
    await recordSessionLog(db as never, key, "info", "model.request", { callId: i + 1, n: i });
  }
  const page = await (await logs(app, env, cookie)).json() as { entries: { seq: number }[]; count: number };
  expect(page.count).toBe(100);
  expect(page.entries).toHaveLength(100);
  const next = await (await logs(app, env, cookie, page.entries[99]!.seq)).json() as { entries: unknown[] };
  expect(next.entries).toHaveLength(5);
});

test("an oversized entry is stored with the body omitted", async () => {
  const { app, env, db } = deployment();
  const mint = await app.request("/api/session/logs", { headers: { "X-Session-Id": TAB } }, env);
  const cookie = cookieFrom(mint);
  const key = `${(await visitorHash(cookie)).slice(0, 24)}_${TAB}`;
  await recordSessionLog(db as never, key, "info", "model.request", {
    callId: 9,
    model: "test/model",
    messages: [{ role: "user", content: "x".repeat(1_800_100) }],
  });
  const body = await (await logs(app, env, cookie)).json() as { entries: { detail?: Record<string, unknown> }[] };
  const entry = body.entries.find((e) => e.detail?.callId === 9);
  expect(entry?.detail?.bodyOmitted).toBe(true);
  expect(JSON.stringify(entry)).not.toContain("x".repeat(1000));
});

test("redaction keeps prompt_tokens and drops API keys, including the caller BYOK key", async () => {
  const byok = "visitor-byok-key-0042";
  const { app, env } = deployment(createFakeD1(), () => Response.json({
    error: { message: `upstream rejected ${byok}` },
  }, { status: 401 }));
  globalThis.fetch = (async () => Response.json({ error: { message: `upstream rejected ${byok}` } }, { status: 401 })) as unknown as typeof fetch;
  const help = await app.request("/api/help", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Session-Id": TAB,
      "cf-connecting-ip": "logs-3",
      "X-OpenRouter-Api-Key": byok,
      "X-OpenRouter-Model": "anthropic/claude-opus-5.6",
    },
    body: JSON.stringify({ question: "What is a liability cap?" }),
  }, env);
  expect(help.status).toBe(502);
  const cookie = cookieFrom(help);
  const body = await (await logs(app, env, cookie)).json() as { entries: { event: string; detail?: Record<string, unknown> }[] };
  const dumped = JSON.stringify(body);
  expect(dumped).not.toContain(byok);
  expect(dumped).not.toContain("sk-or-v1-");

  const ok = deployment();
  const helpOk = await ok.app.request("/api/help", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Session-Id": TAB, "cf-connecting-ip": "logs-4" },
    body: JSON.stringify({ question: "What is a liability cap?" }),
  }, ok.env);
  const cookieOk = cookieFrom(helpOk);
  const okBody = await (await logs(ok.app, ok.env, cookieOk)).json() as { entries: { event: string; detail?: { usage?: { prompt_tokens?: number } } }[] };
  const response = okBody.entries.find((e) => e.event === "model.response");
  expect(response?.detail?.usage?.prompt_tokens).toBe(11);
});

test("streaming vendor review records the assembled reply", async () => {
  const assembled = JSON.stringify({
    position: "Hold for counsel",
    source_quote: "quote",
    escalate_when: "now",
    decision: "hold",
  });
  const { app, env } = deployment(createFakeD1(), (query) => {
    if (query.stream) return sse([assembled.slice(0, 12), assembled.slice(12)]);
    return completion(assembled);
  });
  const res = await app.request("/api/demo/vendor-review", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Session-Id": TAB, "cf-connecting-ip": "logs-5" },
    body: "{}",
  }, env);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  await res.text();
  const cookie = cookieFrom(res);
  const body = await (await logs(app, env, cookie)).json() as { entries: { event: string; detail?: { content?: string } }[] };
  const response = body.entries.find((e) => e.event === "model.response");
  expect(response?.detail?.content).toBe(assembled);
});

test("a decision-model call is recorded", async () => {
  const { app, env } = deployment();
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes("/decisions")) {
      return Response.json({ answers: { playbook: { type: "choice", choice: "pb-mutual-nda", confidence: 0.9 } } });
    }
    return completion(JSON.stringify({ summary: "ok", assessments: [] }));
  }) as unknown as typeof fetch;
  const res = await app.request("/api/agreement/review", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Session-Id": TAB,
      "cf-connecting-ip": "logs-6",
      "X-OpenRouter-Api-Key": "visitor-key",
    },
    body: JSON.stringify({
      agreement: "The parties shall keep confidential information secret for five years after disclosure.",
    }),
  }, env);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const cookie = cookieFrom(res);
  const body = await (await logs(app, env, cookie)).json() as { entries: { event: string; detail?: { model?: string; content?: string } }[] };
  const decision = body.entries.find((e) => e.event === "model.response" && String(e.detail?.content ?? "").includes("pb-mutual-nda"));
  expect(decision).toBeTruthy();
});

test("ModelGateway does not write a visitor transcript", async () => {
  const { app, env, db } = deployment();
  const mint = await app.request("/api/session/logs", { headers: { "X-Session-Id": TAB } }, env);
  const cookie = cookieFrom(mint);
  const gateway = new ModelGateway({} as never, env as never);
  const result = await gateway.chat({
    model: DEFAULT_REVIEW_MODEL,
    messages: [{ role: "user", content: "Summarize the intake facts." }],
  });
  expect(result.ok).toBe(true);
  const body = await (await logs(app, env, cookie)).json() as { entries: unknown[] };
  expect(body.entries).toEqual([]);
  const rows = db.db.query("SELECT COUNT(*) AS n FROM session_logs").get() as { n: number };
  expect(rows.n).toBe(0);
});
