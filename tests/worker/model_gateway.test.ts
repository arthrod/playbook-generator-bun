import { afterEach, expect, mock, test } from "bun:test";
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

const { ModelGateway } = await import("../../worker/model_gateway");

interface Sent { provider: string; endpoint: string; headers: Record<string, string>; query: Record<string, unknown> }
type Reply = (sent: Sent) => Response;

function completion(content: string | null, finish_reason = "stop", usage = { prompt_tokens: 11, completion_tokens: 7 }) {
  return Response.json({
    choices: [{ message: { content }, finish_reason }],
    usage,
  });
}

function deployment(reply: Reply = () => completion("Intake can continue.")) {
  const calls: { gateway: string; sent: Sent }[] = [];
  const env = {
    OPENROUTER_API_KEY: "deployment-key",
    AI: {
      gateway: (gateway: string) => ({
        run: async (sent: Sent) => {
          calls.push({ gateway, sent });
          return reply(sent);
        },
      }),
    },
  };
  const gateway = new ModelGateway({} as never, env);
  return { gateway, calls };
}

const messages = [{ role: "user" as const, content: "Summarize the intake facts." }];
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("an allowed model returns the completion text and token counts", async () => {
  globalThis.fetch = (() => { throw new Error("called OpenRouter directly"); }) as unknown as typeof fetch;
  const { gateway, calls } = deployment();
  const result = await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages });
  expect(result).toEqual({ ok: true, text: "Intake can continue.", inputTokens: 11, outputTokens: 7 });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.gateway).toBe("arthur-law-demos");
  expect(calls[0]!.sent.query.model).toBe(DEFAULT_REVIEW_MODEL);
});

test("the other allowlisted model is accepted", async () => {
  const { gateway, calls } = deployment();
  const result = await gateway.chat({ model: "openai/gpt-oss-20b", messages });
  expect(result.ok).toBe(true);
  expect(calls[0]!.sent.query.model).toBe("openai/gpt-oss-20b");
});

test("a model outside the allowlist is rejected before any gateway call", async () => {
  const { gateway, calls } = deployment();
  const result = await gateway.chat({ model: "anthropic/claude-opus-5.6", messages });
  expect(result).toEqual({ ok: false, status: 400, budget: false });
  expect(calls).toHaveLength(0);
});

test("an empty completion is a 502, never a result", async () => {
  const { gateway } = deployment(() => completion(""));
  expect(await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages })).toEqual({ ok: false, status: 502, budget: false });
});

test("a missing completion body is a 502, never a result", async () => {
  const { gateway } = deployment(() => completion(null));
  expect(await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages })).toEqual({ ok: false, status: 502, budget: false });
});

test("a length finish is a 502, never a cut-off result", async () => {
  const { gateway } = deployment(() => completion("Intake can cont", "length"));
  expect(await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages })).toEqual({ ok: false, status: 502, budget: false });
});

test("a 429 whose message mentions spend is mapped as a budget failure", async () => {
  const { gateway } = deployment(() => Response.json({ success: false, error: { message: "Spending limit exceeded" } }, { status: 429 }));
  expect(await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages })).toEqual({ ok: false, status: 429, budget: true });
}, 20_000);

test("a 429 that is not a spend cap is not mapped as a budget failure", async () => {
  const { gateway } = deployment(() => Response.json({ success: false, error: { message: "Rate limit exceeded" } }, { status: 429 }));
  expect(await gateway.chat({ model: DEFAULT_REVIEW_MODEL, messages })).toEqual({ ok: false, status: 429, budget: false });
}, 20_000);
