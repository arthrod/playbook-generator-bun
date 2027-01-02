import { expect, mock, test } from "bun:test";
import { countTokens, splitDocument } from "../../src/tokens";
import { createFakeD1 } from "./d1_fake";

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

const { createWorkerApp } = await import("../../worker/index");
const { LIMITS } = await import("../../backend/ratelimit");

function deployment() {
  const env = {
    OPENROUTER_API_KEY: "deployment-key",
    DB: createFakeD1(),
    AI: { gateway: () => ({ run: async () => Response.json({ error: { message: "unauthorized" } }, { status: 401 }) }) },
    ASSETS: { fetch: async () => new Response("missing", { status: 404 }) },
  };
  const app = createWorkerApp();
  return (ip: string) => app.request("/api/help", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Session-Id": "rate_limit_session_01", "cf-connecting-ip": ip },
    body: JSON.stringify({ question: "q" }),
  }, env);
}

// Leave the quota exhausted to prove the next test starts fresh.
test("the worker still enforces one shared global limit across callers and app instances", async () => {
  const first = deployment();
  const second = deployment();
  for (let i = 0; i < LIMITS.global; i++) {
    const res = await (i % 2 ? first : second)(`global-${i}`);
    expect(res.status).toBe(502);
  }
  const blocked = await deployment()("global-another");
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("retry-after")).toBe("60");
  expect(await blocked.json()).toEqual({ error: "Too many requests to the model; try again in a minute." });
}, 60_000);

test("the next test gets a fresh quota and still enforces the per-caller limit", async () => {
  const call = deployment();
  for (let i = 0; i < LIMITS.perIp; i++) expect((await call("same-caller")).status).toBe(502);
  const blocked = await call("same-caller");
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("retry-after")).toBe("600");
  expect((await call("different-caller")).status).toBe(502);
}, 60_000);
