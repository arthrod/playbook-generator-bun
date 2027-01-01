import { afterEach, expect, mock, test } from "bun:test";
import { countTokens, splitDocument } from "../../src/tokens";

// The Worker tokenizer imports a .wasm module that only workerd can instantiate.
mock.module("../../worker/tokens", () => ({ countTokens: async (text: string) => countTokens(text), splitDocument: async (text: string, budget?: number) => splitDocument(text, budget) }));
const { model } = await import("../../worker/model");

interface Sent { provider: string; endpoint: string; headers: Record<string, string>; query: Record<string, any> }
type Reply = (sent: Sent) => Response;

/** A deployment with its own key, whose gateway answers with `reply` and records each call. */
function deployment(reply: Reply = () => completion("A cap limits liability.")) {
  const calls: { gateway: string; sent: Sent; options: any }[] = [];
  const env = {
    OPENROUTER_API_KEY: "deployment-key",
    AI: { gateway: (gateway: string) => ({ run: async (sent: Sent, options: any) => (calls.push({ gateway, sent, options }), reply(sent)) }) },
  };
  return { env, calls };
}
const completion = (content: string, finish_reason = "stop") => Response.json({ choices: [{ message: { content }, finish_reason }] });
let caller = 0;
const post = (path: string, body: unknown, env: object, headers: Record<string, string> = {}) => model.request(path, {
  method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": `t-${caller++}`, ...headers }, body: JSON.stringify(body),
}, env);
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("a help question returns the model's explanation", async () => {
  const { env, calls } = deployment();
  const res = await post("/help", { brief: {}, question: "What is a liability cap?" }, env);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ explanation: "A cap limits liability." });
  expect(JSON.stringify(calls[0]!.sent.query)).toContain("What is a liability cap?");
});

test("the deployment's key is only ever used through the capped gateway, at a booked price", async () => {
  globalThis.fetch = (() => { throw new Error("called OpenRouter directly"); }) as unknown as typeof fetch;
  const { env, calls } = deployment();
  expect((await post("/help", { question: "q" }, env)).status).toBe(200);
  expect(calls[0]!.gateway).toBe("arthur-law-demos");
  expect(calls[0]!.sent.query.provider.max_price).toEqual({ prompt: 0.15, completion: 0.6 });
  expect(JSON.parse(calls[0]!.options.extraHeaders["cf-aig-custom-cost"]).per_token_out).toBeCloseTo(0.6 / 1e6, 12);
  const noGateway = await post("/help", { question: "q" }, { OPENROUTER_API_KEY: "deployment-key" });
  expect(noGateway.status).toBe(502);
});

test("a visitor cannot spend the deployment's key on another paid model", async () => {
  const { env, calls } = deployment();
  const res = await post("/help", { question: "q" }, env, { "X-OpenRouter-Model": "anthropic/claude-opus-5.6" });
  expect(res.status).toBe(403);
  expect(calls).toHaveLength(0);
});

test("a whitespace-only visitor key cannot unlock the deployment key", async () => {
  const { env, calls } = deployment();
  const res = await post("/help", { question: "q" }, env, {
    "X-OpenRouter-Model": "anthropic/claude-opus-5.6",
    "X-OpenRouter-Api-Key": "\u00A0",
  });
  expect(res.status).toBe(403);
  expect(calls).toHaveLength(0);
});

test("a visitor's own key goes straight to OpenRouter with the model they chose", async () => {
  let auth = "", sent = "";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    auth = new Headers(init?.headers).get("authorization")!; sent = String(init?.body);
    return completion("ok");
  }) as typeof fetch;
  const { env, calls } = deployment();
  const res = await post("/help", { question: "q" }, env, { "X-OpenRouter-Model": "anthropic/claude-opus-5.6", "X-OpenRouter-Api-Key": "mine" });
  expect(res.status).toBe(200);
  expect(auth).toBe("Bearer mine");
  expect(JSON.parse(sent).model).toBe("anthropic/claude-opus-5.6");
  expect(calls).toHaveLength(0);
});

test("a spent budget is explained to the visitor", async () => {
  const { env } = deployment(() => Response.json({ success: false, error: { message: "Spending limit exceeded" } }, { status: 429 }));
  const res = await post("/help", { question: "q" }, env);
  expect(res.status).toBe(429);
  expect((await res.json() as { error: string }).error).toContain("AI budget for the month");
}, 20_000);

test("a cut-off answer is an error, never a result", async () => {
  const { env } = deployment(() => completion("A cap lim", "length"));
  expect((await post("/help", { question: "q" }, env)).status).toBe(502);
});

test("a missing question is refused before any model call", async () => {
  const { env, calls } = deployment();
  expect((await post("/help", { brief: {}, question: " " }, env)).status).toBe(400);
  expect((await post("/help", null, env)).status).toBe(400);
  expect(calls).toHaveLength(0);
});

const rule = (id: string) => ({ id, topic: id, preferred: "Capped at fees", alternates: [], avoid: "", risk: "yellow", sample_language: "", escalate_when: "GC", source_quote: "", raise_mode: "either", confidence: 1, rationale: "" });

test("every part of a long draft is reviewed and the most severe reading wins", async () => {
  const filler = "The parties shall perform their respective obligations under this agreement in good faith and without delay.\n";
  const draft = `FIRST-LINE\n${filler.repeat(9000)}UNLIMITED-LIABILITY\n${filler.repeat(3000)}LAST-LINE`;
  const { env, calls } = deployment(({ query }) => {
    const text = query.messages.at(-1).content as string;
    if (!query.response_format) return completion("One summary of the whole draft.");
    const status = text.includes("UNLIMITED-LIABILITY") ? "nogo" : text.includes("FIRST-LINE") ? "met" : "missing";
    return completion(JSON.stringify({ summary: "s", assessments: ["liability", "law"].map((rule_id) => ({
      rule_id, topic: rule_id, status: rule_id === "law" ? "missing" : status, matched_position: "", evidence_quote: "", proposed_wording: "", deviation_note: "", escalate_when: "", risk: "red",
    })) }));
  });
  const res = await post("/review-counter", { rules: [rule("liability"), rule("law")], counterparty_text: draft }, env);
  expect(res.status).toBe(200);
  expect(calls.length).toBeGreaterThan(1);
  const sent = calls.filter(({ sent }) => sent.query.response_format).map(({ sent }) => (sent.query.messages.at(-1).content as string).split("--- COUNTERPARTY DRAFT START ---\n")[1]!.split("\n--- COUNTERPARTY DRAFT END ---")[0]!);
  expect(sent.join("") === draft).toBe(true);
  const { summary, assessments } = await res.json() as { summary: string; assessments: { rule_id: string; status: string }[] };
  expect(summary).toBe("One summary of the whole draft.");
  expect(assessments.map(a => [a.rule_id, a.status])).toEqual([["liability", "nogo"], ["law", "missing"]]);
});
