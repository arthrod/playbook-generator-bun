import { expect, mock, test } from "bun:test";
import { getObfuscatedTemplate, listObfuscatedTemplates } from "../../src/obfuscation/templates";

// The Worker tokenizer imports a .wasm module that only workerd can instantiate.
mock.module("../../worker/tokens", () => ({ countTokens: async (text: string) => text.length }));
const { model, vendorReviewRequest } = await import("../../worker/model");

const id = listObfuscatedTemplates()[1]!.id;

test("the previewed request is the request the live call sends", async () => {
  const res = await model.request("/demo/vendor-review/request?case=" + id + "&thinking=1");
  expect(res.status).toBe(200);
  const preview = await res.json() as Record<string, unknown>;
  const { inputTokens, ...body } = preview;
  expect(typeof inputTokens).toBe("number");
  expect(body).toEqual(JSON.parse(JSON.stringify(vendorReviewRequest(id, "openrouter/free", true)!.body)));
  expect((body.messages as { content: string }[])[1]!.content).toBe(getObfuscatedTemplate(id)!.humanVisibleText);
});

test("thinking is opt-in so the existing cards keep their request", () => {
  expect(vendorReviewRequest(undefined, "m", false)!.body).not.toHaveProperty("reasoning");
  expect(vendorReviewRequest(undefined, "m", true)!.body).toHaveProperty("reasoning");
});

test("an unknown agreement has no request", async () => {
  expect((await model.request("/demo/vendor-review/request?case=nope")).status).toBe(404);
});
