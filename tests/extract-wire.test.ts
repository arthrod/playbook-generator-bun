import { expect, test } from "bun:test";
import { extractPlaybook } from "../backend/llm";
import { demoPlaybook } from "../shared/demo_playbook";
import { EXTRACT_SCHEMA } from "../shared/catalog";

test("SDK sends the strict extraction schema on both attempts and rejects unknown raw fields", async () => {
  const sample = demoPlaybook();
  const output = {
    agreement_type: sample.agreement_type, party_vocabulary: sample.party_vocabulary,
    summary: sample.summary, ai_notes: sample.ai_notes, rules: sample.rules,
    intent_suggestion: null, intent_suggestion_reason: null,
  };
  let calls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json();
    calls++;
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: EXTRACT_SCHEMA });
    expect(body.provider.require_parameters).toBe(true);
    expect(body.messages[0].content).toContain(JSON.stringify(EXTRACT_SCHEMA.schema));
    const result = calls === 1 ? { ...output, unexpected: true } : output;
    return Response.json({choices: [{message: {content: JSON.stringify(result)}}]});
  }});
  try {
    const result = await extractPlaybook(sample.brief, [sample.source_excerpt], {
      apiKey: "fixture", baseURL: server.url.href, maxRetries: 0,
    });
    expect(calls).toBe(2);
    expect(result.rules.length).toBe(sample.rules.length);
  } finally { server.stop(true); }
});

test("multipart extraction reviews every part and grounds quotes in the joined document", async () => {
  const sample = demoPlaybook();
  const first = sample.source_excerpt;
  const second = "IN WITNESS WHEREOF the parties have signed this agreement.";
  const output = {
    agreement_type: sample.agreement_type, party_vocabulary: sample.party_vocabulary,
    summary: sample.summary, ai_notes: sample.ai_notes, rules: sample.rules,
    intent_suggestion: null, intent_suggestion_reason: null,
  };
  const seen: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json() as { messages: { content: string }[] };
    const user = body.messages.at(-1)?.content ?? "";
    seen.push(user);
    const result = user.includes(second)
      ? { ...output, summary: "Signature page.", rules: [] }
      : output;
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  }});
  try {
    const result = await extractPlaybook(sample.brief, [first, second], {
      apiKey: "fixture", baseURL: server.url.href, maxRetries: 0,
    });
    expect(seen).toHaveLength(2);
    expect(seen.filter((message) => message.includes(first))).toHaveLength(1);
    expect(seen.filter((message) => message.includes(second))).toHaveLength(1);
    expect(result.rules.map((rule) => rule.id)).toEqual(sample.rules.map((rule) => rule.id));
    const joined = `${first}${second}`;
    expect(result.rules.every((rule) => !rule.source_quote || joined.includes(rule.source_quote))).toBe(true);
    expect(result.rules.every((rule) => rule.source_quote_verification?.status === "exact" || rule.source_quote_verification?.status === "normalized")).toBe(true);
  } finally { server.stop(true); }
});

test("multipart extraction keeps a distinct rule from each part", async () => {
  const sample = demoPlaybook();
  const first = sample.rules[0]!;
  const second = sample.rules[1]!;
  const output = {
    agreement_type: sample.agreement_type, party_vocabulary: sample.party_vocabulary,
    summary: sample.summary, ai_notes: sample.ai_notes,
    intent_suggestion: null, intent_suggestion_reason: null,
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json() as { messages: { content: string }[] };
    const user = body.messages.at(-1)?.content ?? "";
    const rules = user.includes(second.source_quote) ? [second] : [first];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ ...output, rules }) } }] });
  }});
  try {
    const result = await extractPlaybook(sample.brief, [first.source_quote, second.source_quote], {
      apiKey: "fixture", baseURL: server.url.href, maxRetries: 0,
    });
    expect(result.rules.map((rule) => rule.id).sort()).toEqual([first.id, second.id].sort());
  } finally { server.stop(true); }
});
