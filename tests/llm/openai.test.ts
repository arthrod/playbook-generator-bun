import { describe, expect, it } from "bun:test";
import type {
  ClassificationResult,
  Paragraph,
  PriorDraftAssessment,
} from "../../shared/processing_types.ts";
import {
  getCatalogPlaybookById,
  getDecisionCatalogSummaries,
} from "../../playbooks/catalog.ts";
import {
  createOpenRouterLlmProvider,
  LlmApiError,
  LlmParseError,
  OpenAiLlmProvider,
  OpenRouterLlmProvider,
} from "../../src/llm/openai.ts";

interface CapturedRequest {
  auth: string;
  referer: string;
  title: string;
  body: {
    model?: string;
    response_format?: {
      type?: string;
      json_schema?: {
        name?: string;
        strict?: boolean;
      };
    };
  };
}

const CATALOG = getDecisionCatalogSummaries();
const NDA_PLAYBOOK = getCatalogPlaybookById("pb-mutual-nda")!;

const PARAGRAPHS: Paragraph[] = [
  {
    id: "p5",
    index: 5,
    text: "Confidentiality obligations shall survive for five (5) years.",
    sectionPath: ["Term"],
  },
];

const CLEAN_DRAFT: PriorDraftAssessment = {
  sourceKind: "docx",
  isCounterpartyResponse: false,
  hasTrackChanges: false,
  changeCount: 0,
  insertionCount: 0,
  deletionCount: 0,
  hasComments: false,
  commentCount: 0,
  authors: [],
  existingChangesSummary: [],
  existingCommentsSummary: [],
  assessmentNote: "Clean draft.",
};

const CLASSIFICATION: ClassificationResult = {
  category: "matched_playbook",
  matched_playbook_id: "pb-mutual-nda",
  detected_document_type: "Mutual Non-Disclosure Agreement",
  confidence: 0.94,
  rationale: "Contains bilateral confidentiality obligations.",
};

function completionResponse(content: string, model = "openrouter/free"): Response {
  return Response.json({
    id: "chatcmpl-mock-1",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
  });
}

describe("OpenRouterLlmProvider offline HTTP tests (src/llm/openai.ts)", () => {
  it("exports OpenAiLlmProvider alias and createOpenRouterLlmProvider factory", () => {
    expect(OpenAiLlmProvider).toBe(OpenRouterLlmProvider);
    const provider = createOpenRouterLlmProvider({
      apiKey: "sk-or-test-key",
      baseURL: "http://127.0.0.1:9999/v1",
      fallbackModels: [],
      maxRetries: 0,
    });
    expect(provider).toBeInstanceOf(OpenRouterLlmProvider);
  });

  it("sends OpenRouter headers and strict json_schema for classifyDocument, reviewChunk, and summarize (with markdown fence + null normalization)", async () => {
    const captured: CapturedRequest[] = [];

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as CapturedRequest["body"];
        captured.push({
          auth: req.headers.get("authorization") ?? "",
          referer: req.headers.get("http-referer") ?? "",
          title: req.headers.get("x-title") ?? "",
          body,
        });

        const schemaName = body.response_format?.json_schema?.name;
        if (schemaName === "DocumentClassification") {
          return completionResponse(
            '```json\n{"category":"matched_playbook","matched_playbook_id":"pb-mutual-nda","detected_document_type":"Mutual NDA","confidence":0.95,"rationale":"Disclosing and Receiving Party NDA."}\n```',
          );
        }
        if (schemaName === "EditOpsResponse") {
          return completionResponse(
            JSON.stringify({
              ops: [
                {
                  op: "replace",
                  paragraphId: "p5",
                  anchor: "five (5) years",
                  newText: "three (3) years",
                  internal_comment: "Shorten term to 3 years.",
                  comment_in_redline: null,
                  ruleId: "nda-term-survival",
                },
                {
                  op: "comment",
                  paragraphId: "p5",
                  anchor: "Confidentiality obligations",
                  newText: null,
                  internal_comment: "Verify trade secret carve-out.",
                  comment_in_redline: "Please confirm trade secret carve-out survives indefinitely.",
                  ruleId: null,
                },
              ],
            }),
          );
        }
        if (schemaName === "ReviewSummary") {
          return completionResponse(
            JSON.stringify({
              general_comment:
                "Reviewed Mutual NDA against pb-mutual-nda; proposed 2 targeted items.",
            }),
          );
        }
        return new Response("Unexpected schema", { status: 400 });
      },
    });

    try {
      const provider = new OpenRouterLlmProvider({
        apiKey: "sk-or-local-mock-token",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        model: "openrouter/free",
        siteUrl: "https://example.local",
        appTitle: "Playbook Test Suite",
        fallbackModels: [],
        maxRetries: 0,
      });

      const cls = await provider.classifyDocument(
        "MUTUAL NON-DISCLOSURE AGREEMENT",
        "nda.docx",
        CATALOG,
      );
      expect(cls.category).toBe("matched_playbook");
      expect(cls.matched_playbook_id).toBe("pb-mutual-nda");

      const ops = await provider.reviewChunk(
        PARAGRAPHS,
        NDA_PLAYBOOK,
        CLEAN_DRAFT,
      );
      expect(ops.length).toBe(2);
      expect(ops[0].newText).toBe("three (3) years");
      expect(ops[0].ruleId).toBe("nda-term-survival");
      // null normalized to undefined
      expect(ops[1].newText).toBeUndefined();
      expect(ops[1].ruleId).toBeUndefined();

      const summary = await provider.summarize(
        ops,
        NDA_PLAYBOOK,
        CLEAN_DRAFT,
        CLASSIFICATION,
      );
      expect(summary).toContain("Reviewed Mutual NDA");

      expect(captured.length).toBe(3);
      for (const req of captured) {
        expect(req.auth).toBe("Bearer sk-or-local-mock-token");
        expect(req.referer).toBe("https://example.local");
        expect(req.title).toBe("Playbook Test Suite");
        expect(req.body.response_format?.type).toBe("json_schema");
        expect(req.body.response_format?.json_schema?.strict).toBe(true);
      }
      expect(captured[0].body.response_format?.json_schema?.name).toBe(
        "DocumentClassification",
      );
      expect(captured[1].body.response_format?.json_schema?.name).toBe(
        "EditOpsResponse",
      );
      expect(captured[2].body.response_format?.json_schema?.name).toBe(
        "ReviewSummary",
      );
    } finally {
      server.stop(true);
    }
  });

  it("throws LlmApiError on HTTP 500 and 401 when fallbackModels is empty", async () => {
    let statusToReturn = 500;
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json(
          { error: { message: "Upstream error" } },
          { status: statusToReturn },
        );
      },
    });

    try {
      const provider = new OpenRouterLlmProvider({
        apiKey: "sk-or-secret-never-leak",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        fallbackModels: [],
        maxRetries: 0,
      });

      let err500: unknown;
      try {
        await provider.reviewChunk(PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);
      } catch (err) {
        err500 = err;
      }
      expect(err500).toBeInstanceOf(LlmApiError);
      expect((err500 as LlmApiError).code).toBe("LLM_API_ERROR");
      expect((err500 as LlmApiError).status).toBe(500);
      expect((err500 as LlmApiError).message).not.toContain(
        "sk-or-secret-never-leak",
      );

      statusToReturn = 401;
      let err401: unknown;
      try {
        await provider.summarize([], NDA_PLAYBOOK, CLEAN_DRAFT, CLASSIFICATION);
      } catch (err) {
        err401 = err;
      }
      expect(err401).toBeInstanceOf(LlmApiError);
      expect((err401 as LlmApiError).status).toBe(401);
    } finally {
      server.stop(true);
    }
  });

  it("throws LlmParseError on malformed JSON or invalid payload structure", async () => {
    let responseText = "this is not valid json at all";
    const server = Bun.serve({
      port: 0,
      fetch() {
        return completionResponse(responseText);
      },
    });

    try {
      const provider = new OpenRouterLlmProvider({
        apiKey: "sk-or-test-key",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        fallbackModels: [],
        maxRetries: 0,
      });

      let jsonErr: unknown;
      try {
        await provider.reviewChunk(PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);
      } catch (err) {
        jsonErr = err;
      }
      expect(jsonErr).toBeInstanceOf(LlmParseError);
      expect((jsonErr as LlmParseError).code).toBe("LLM_PARSE_ERROR");

      responseText = JSON.stringify({ ops: "not-an-array" });
      let structErr: unknown;
      try {
        await provider.reviewChunk(PARAGRAPHS, NDA_PLAYBOOK, CLEAN_DRAFT);
      } catch (err) {
        structErr = err;
      }
      expect(structErr).toBeInstanceOf(LlmParseError);
    } finally {
      server.stop(true);
    }
  });

  it("fails over to fallbackModels on transient HTTP 429 and 503", async () => {
    const requestedModels: string[] = [];

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { model?: string };
        const model = body.model ?? "";
        requestedModels.push(model);

        if (requestedModels.length === 1) {
          return Response.json(
            { error: { message: "Rate limited" } },
            { status: 429 },
          );
        }
        if (requestedModels.length === 2) {
          return Response.json(
            { error: { message: "Service unavailable" } },
            { status: 503 },
          );
        }
        return completionResponse(
          JSON.stringify({ general_comment: "Succeeded on third model." }),
          model,
        );
      },
    });

    try {
      const provider = new OpenRouterLlmProvider({
        apiKey: "sk-or-test-key",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        model: "primary/model:free",
        fallbackModels: ["fallback/one:free", "fallback/two:free"],
        maxRetries: 0,
      });

      const summary = await provider.summarize(
        [],
        NDA_PLAYBOOK,
        CLEAN_DRAFT,
        CLASSIFICATION,
      );
      expect(summary).toBe("Succeeded on third model.");
      expect(requestedModels).toEqual([
        "primary/model:free",
        "fallback/one:free",
        "fallback/two:free",
      ]);
    } finally {
      server.stop(true);
    }
  });
  it("falls back to the next model when a reply is empty, unparseable or off-schema", async () => {
    for (const badReply of ["", "not json at all", JSON.stringify({ wrong: true })]) {
      const requestedModels: string[] = [];
      const server = Bun.serve({
        port: 0,
        async fetch(req) {
          const body = (await req.json()) as { model?: string };
          requestedModels.push(body.model ?? "");
          return requestedModels.length === 1
            ? completionResponse(badReply, body.model)
            : completionResponse(JSON.stringify({ general_comment: "Recovered." }), body.model);
        },
      });
      try {
        const provider = new OpenRouterLlmProvider({
          apiKey: "sk-or-test-key",
          baseURL: `http://127.0.0.1:${server.port}/v1`,
          model: "primary/model:free",
          fallbackModels: ["fallback/one:free"],
          maxRetries: 0,
        });
        const summary = await provider.summarize([], NDA_PLAYBOOK, CLEAN_DRAFT, CLASSIFICATION);
        expect(summary).toBe("Recovered.");
        expect(requestedModels).toEqual(["primary/model:free", "fallback/one:free"]);
      } finally {
        server.stop(true);
      }
    }
  });

  it("can be constructed without an API key and fails only when a request is made", async () => {
    const saved = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      const provider = new OpenRouterLlmProvider({ envPaths: [], fallbackModels: [], maxRetries: 0 });
      await expect(
        provider.summarize([], NDA_PLAYBOOK, CLEAN_DRAFT, CLASSIFICATION),
      ).rejects.toThrow("OPENROUTER_API_KEY is not configured");
    } finally {
      if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = saved;
    }
  });
});
