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
