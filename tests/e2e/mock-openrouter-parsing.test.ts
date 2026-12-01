import { expect, spyOn, test } from "bun:test";
import { classifyDocumentPrompt, createMockOpenRouterServer } from "./mock-openrouter-server.ts";

async function reviewPrompt(prompt: string) {
  // Exercise the actual HTTP handler in process, without binding a loopback port.
  const server = { port: 12345 } as ReturnType<typeof Bun.serve>;
  const serve = spyOn(Bun, "serve").mockReturnValue(server);
  let fetchHandler;
  try {
    createMockOpenRouterServer();
    fetchHandler = serve.mock.calls[0]?.[0].fetch;
  } finally {
    serve.mockRestore();
  }
  if (!fetchHandler) throw new Error("Mock OpenRouter did not register a fetch handler");

  const req = new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      response_format: { type: "json_schema", json_schema: { name: "ChunkReviewOps" } },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  const start = performance.now();
  const response = await fetchHandler.call(server, req, server);
  const elapsedMs = performance.now() - start;
  expect(response?.status).toBe(200);
  const result = await response?.json();
  const { ops } = JSON.parse(result.choices[0].message.content) as {
    ops: Array<{ paragraphId: string }>;
  };
  return { elapsedMs, ops };
}

test("mock OpenRouter parses fenced paragraphs despite a long unclosed fence", async () => {
  const { elapsedMs, ops } = await reviewPrompt(
    '```JsOn\n[{"id":"p-fenced","text":"This paragraph was parsed."}]\n```\n' +
      "```json" + " ".repeat(80_000),
  );
  expect(ops[0]?.paragraphId).toBe("p-fenced");
  expect(elapsedMs).toBeLessThan(500);
});

async function expectLineMarkerAfterMalformed(marker: string) {
  const { elapsedMs, ops } = await reviewPrompt(
    `${marker}${" ".repeat(80_000)}x\u2028y\n${marker} This paragraph was parsed.`,
  );
  expect(ops[0]?.paragraphId).toBe("p7");
  expect(elapsedMs).toBeLessThan(500);
}

test("mock OpenRouter parses bracketed IDs after a malformed line", async () => {
  await expectLineMarkerAfterMalformed("[p7]");
});

test("mock OpenRouter parses parenthesized IDs after a malformed line", async () => {
  await expectLineMarkerAfterMalformed("(p7)");
});

test("mock OpenRouter parses colon-delimited IDs after a malformed line", async () => {
  await expectLineMarkerAfterMalformed("p7:");
});

test("mock OpenRouter parses id= markers after a malformed line", async () => {
  await expectLineMarkerAfterMalformed("id=p7");
});

test("mock classifier prefers the cue nearest the top of the document over rule order", () => {
  const nda = classifyDocumentPrompt(
    "Document sample:\nMUTUAL NON-DISCLOSURE AGREEMENT\nBetween Acme Consulting LLC and Beta Data Processor Inc.\nConfidential Information means...",
  );
  expect(nda.matched_playbook_id).toBe("pb-mutual-nda");

  const consulting = classifyDocumentPrompt(
    "Document sample:\nCONSULTING AGREEMENT\nThe consultant keeps all Confidential Information secret and signs an NDA.",
  );
  expect(consulting.matched_playbook_id).toBe("pb-consulting-ica");
});

test("mock classifier isolates the document section in linear time", () => {
  const hostile = "\n" + "document sample".repeat(1) + " \n".repeat(40_000) + "x";
  const start = performance.now();
  classifyDocumentPrompt(hostile);
  expect(performance.now() - start).toBeLessThan(500);
  expect(
    classifyDocumentPrompt("Catalog: pb-saas-msa\nDocument sample:\nMUTUAL NON-DISCLOSURE AGREEMENT").matched_playbook_id,
  ).toBe("pb-mutual-nda");
});
