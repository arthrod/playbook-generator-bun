import { afterEach, expect, mock, test } from "bun:test";

// The Worker tokenizer imports a .wasm module that only workerd can instantiate.
mock.module("../../worker/tokens", () => ({ countTokens: async (text: string) => text.length }));
const { model } = await import("../../worker/model");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const ask = (body: unknown) => model.request("/help", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
}, { OPENROUTER_API_KEY: "test" });

test("a help question returns the model's explanation", async () => {
  let sent = "";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = String(init?.body);
    return Response.json({ choices: [{ message: { content: "A cap limits liability." } }] });
  }) as typeof fetch;
  const res = await ask({ brief: {}, question: "What is a liability cap?" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ explanation: "A cap limits liability." });
  expect(sent).toContain("What is a liability cap?");
});

test("a missing question is refused before any model call", async () => {
  globalThis.fetch = (() => { throw new Error("model called"); }) as unknown as typeof fetch;
  expect((await ask({ brief: {}, question: " " })).status).toBe(400);
  expect((await ask(null)).status).toBe(400);
});
