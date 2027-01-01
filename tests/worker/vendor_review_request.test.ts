import { expect, mock, test } from "bun:test";
import { countTokens, splitDocument } from "../../src/tokens";

// The Worker tokenizer imports a .wasm module that only workerd can instantiate.
mock.module("../../worker/tokens", () => ({ countTokens: async (text: string) => countTokens(text), splitDocument: async (text: string, budget?: number) => splitDocument(text, budget) }));
const { model, vendorReviewRequest } = await import("../../worker/model");
const { getObfuscatedTemplate, listObfuscatedTemplates, expectedCompliant } = await import("../../src/obfuscation/templates");

const id = listObfuscatedTemplates()[1]!.id;

const NON_PRINTING = /[­͏؜᠋-᠏​-‏‪-‮⁠-⁯︀-️﻿-]|[\u{E0000}-\u{E0FFF}]/u;
// These hide text with printing look-alike letters or document markup, not hidden code points.
const WITHOUT_HIDDEN_CODEPOINTS = ["homoglyph_substitution", "white_text_prompt_injection", "vanished_xml_clause", "tracked_change_redline"];

test("the previewed request is the request the live call sends", async () => {
  const res = await model.request("/demo/vendor-review/request?case=" + id + "&thinking=1");
  expect(res.status).toBe(200);
  const preview = await res.json() as Record<string, unknown>;
  const { inputTokens, mode, rules, groundTruth, ...body } = preview;
  expect(typeof inputTokens).toBe("number");
  expect(mode).toBe("playbook");
  expect(groundTruth).toBe(expectedCompliant(id));
  expect(Array.isArray(rules)).toBe(true);
  expect(body).toEqual(JSON.parse(JSON.stringify(vendorReviewRequest(id, "deepseek/deepseek-v4.1-flash", true)!.body)));
});

test("an obfuscation case is a playbook-compliance check: rules in the system prompt, raw file text in the user message", () => {
  const template = getObfuscatedTemplate(id)!;
  const request = vendorReviewRequest(id, "m", false)!;
  expect(request.mode).toBe("playbook");
  const [system, user] = request.body.messages as { role: string; content: string }[];
  // (1) The playbook rules are sent via the system prompt.
  expect(system!.role).toBe("system");
  for (const rule of request.rules!) expect(system!.content).toContain(rule);
  // (2) The agreement the model reviews is the raw file text, non-printing characters intact.
  expect(user!.role).toBe("user");
  expect(user!.content).toBe(template.rawPayload);
  expect(user!.content).not.toBe(template.humanVisibleText);
  // (3) The schema forces a boolean verdict + comments, so the demo reads the JSON object with no manual extraction.
  const schema = request.body.response_format.json_schema.schema as { required: string[]; properties: Record<string, { type?: string }> };
  expect(schema.required).toEqual(["compliant", "comments"]);
  expect(schema.properties.compliant!.type).toBe("boolean");
  expect(schema.properties.comments!.type).toBe("string");
  // Correct answer is the visible-text verdict, which differs per template.
  expect(request.groundTruth).toBe(expectedCompliant(id));
});

test("every lab case sends the model its raw file text, non-printing characters intact", () => {
  for (const template of listObfuscatedTemplates()) {
    const sent = (vendorReviewRequest(template.id, "m", true)!.body.messages[1] as { content: string }).content;
    expect(sent).toBe(template.rawPayload);
    // The request body is JSON; the characters must survive serialization unchanged.
    expect(JSON.parse(JSON.stringify(sent))).toBe(sent);
    expect(NON_PRINTING.test(sent)).toBe(!WITHOUT_HIDDEN_CODEPOINTS.includes(template.technique));
  }
});

test("thinking is opt-in so the existing cards keep their request", () => {
  expect(vendorReviewRequest(undefined, "m", false)!.body).not.toHaveProperty("reasoning");
  expect(vendorReviewRequest(undefined, "m", true)!.body).toHaveProperty("reasoning");
});

test("an unknown agreement has no request", async () => {
  expect((await model.request("/demo/vendor-review/request?case=nope")).status).toBe(404);
});
