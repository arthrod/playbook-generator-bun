import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createOpenRouterClient,
  DEFAULT_OPENROUTER_BASE_URL,
  DEFAULT_OPENROUTER_MODEL,
  getOpenRouterConfig,
  getOpenRouterModel,
  OPENROUTER_FALLBACK_MODELS,
  parseJsonContent,
  readEnvKeyFromFile,
  resolveOpenRouterApiKey,
} from "../../src/llm/client.ts";
import { explain } from "../../backend/llm.ts";

describe("OpenRouter client factory & backend/llm.ts wiring", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    "OPENROUTER_API_KEY",
    "OPENAI_API_KEY",
    "OPENROUTER_BASE_URL",
    "OPENAI_BASE_URL",
    "OPENROUTER_MODEL",
    "OPENROUTER_SITE_URL",
    "OPENROUTER_APP_TITLE",
  ];

  function stashEnv() {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
  }

  function restoreEnv() {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
  }

  afterEach(() => {
    restoreEnv();
  });

  it("exposes expected defaults and free fallback models", () => {
    stashEnv();
    for (const k of ENV_KEYS) delete process.env[k];

    expect(OPENROUTER_FALLBACK_MODELS).toEqual([
      "baidu/ernie-5.5-flash-preview:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "particle-ai/particle-1:free",
    ]);
    expect(getOpenRouterModel()).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(getOpenRouterModel("custom/model:free")).toBe("custom/model:free");

    const cfg = getOpenRouterConfig({ apiKey: "dummy-test-key", envPaths: [] });
    expect(cfg.baseURL).toBe(DEFAULT_OPENROUTER_BASE_URL);
    expect(cfg.model).toBe("openrouter/free");
    expect(cfg.defaultHeaders["HTTP-Referer"]).toBeTruthy();
    expect(cfg.defaultHeaders["X-Title"]).toBeTruthy();
    expect(cfg.fallbackModels).toEqual(OPENROUTER_FALLBACK_MODELS);
  });

  it("ignores OPENAI_BASE_URL when creating the OpenRouter client", () => {
    stashEnv();
    delete process.env.OPENROUTER_BASE_URL;
    process.env.OPENAI_BASE_URL = "https://proxy.example.com/v1";

    const client = createOpenRouterClient({ apiKey: "dummy-test-key" });
    expect(client.baseURL).toBe(DEFAULT_OPENROUTER_BASE_URL);
  });

  it("parses OPENROUTER_API_KEY from a temporary .env file without leaking secrets", () => {
    stashEnv();
    for (const k of ENV_KEYS) delete process.env[k];

    const dir = mkdtempSync(join(tmpdir(), "openrouter-env-test-"));
    try {
      const envFile = join(dir, ".env");
      writeFileSync(
        envFile,
        [
          "# comment line",
          "OTHER_VAR=ignored",
          'export OPENROUTER_API_KEY="sk-or-fake-unit-test-token"',
        ].join("\n"),
      );

      expect(readEnvKeyFromFile(envFile, "OPENROUTER_API_KEY")).toBe(
        "sk-or-fake-unit-test-token",
      );
      expect(resolveOpenRouterApiKey(undefined, [envFile])).toBe(
        "sk-or-fake-unit-test-token",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws a safe error when no API key is configured", () => {
    stashEnv();
    for (const k of ENV_KEYS) delete process.env[k];

    expect(() => createOpenRouterClient({ envPaths: [] })).toThrow(
      "OPENROUTER_API_KEY is not configured",
    );
  });

  it("never forwards an OPENAI_API_KEY to OpenRouter", () => {
    stashEnv();
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.OPENAI_API_KEY = "openai-credential-for-another-provider";

    expect(resolveOpenRouterApiKey(undefined, [])).toBe("");
    expect(() => createOpenRouterClient({ envPaths: [] })).toThrow(
      "OPENROUTER_API_KEY is not configured",
    );
  });

  it("unwraps a single-line fenced JSON reply", () => {
    expect(parseJsonContent('```json {"ok":true} ```')).toEqual({ ok: true });
    expect(parseJsonContent('```{"n":1}```')).toEqual({ n: 1 });
  });

  it("parses raw JSON and single-fenced JSON responses via parseJsonContent", () => {
    expect(parseJsonContent('{"ok":true}')).toEqual({ ok: true });
    expect(parseJsonContent('```json\n{"ok":true,"n":2}\n```')).toEqual({
      ok: true,
      n: 2,
    });
    expect(parseJsonContent('```JSON\r\n\r\n{"ok":true}\r\n```')).toEqual({
      ok: true,
    });
    expect(() => parseJsonContent("not valid json")).toThrow();
  });

  it("rejects a long unclosed JSON fence promptly", () => {
    const incomplete = "```json\n" + " \n".repeat(45_000) + "{";
    const start = performance.now();

    expect(() => parseJsonContent(incomplete)).toThrow(SyntaxError);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("routes backend/llm.ts calls through OpenRouter baseURL with required headers", async () => {
    stashEnv();
    for (const k of ENV_KEYS) delete process.env[k];
    let capturedAuth = "";
    let capturedReferer = "";
    let capturedTitle = "";
    let capturedModel = "";

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        capturedAuth = req.headers.get("authorization") ?? "";
        capturedReferer = req.headers.get("http-referer") ?? "";
        capturedTitle = req.headers.get("x-title") ?? "";
        const body = (await req.json()) as { model?: string };
        capturedModel = body.model ?? "";
        return Response.json({
          id: "chatcmpl-mock",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: capturedModel,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "Mock clarification from OpenRouter-compatible server.",
              },
              finish_reason: "stop",
            },
          ],
        });
      },
    });

    try {
      process.env.OPENROUTER_API_KEY = "sk-or-mock-key-for-local-server";
      process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${server.port}/v1`;
      process.env.OPENROUTER_MODEL = "nvidia/nemotron-3.5-super-vl:free";

      const answer = await explain(
        { name: "Test NDA", contract_type: "mutual NDA" },
        "What is a residuals clause?",
      );

      expect(answer).toContain("Mock clarification");
      expect(capturedAuth).toBe("Bearer sk-or-mock-key-for-local-server");
      expect(capturedReferer).toBe("http://localhost:3000");
      expect(capturedTitle).toBe("Playbook Generator & Processor");
      expect(capturedModel).toBe("nvidia/nemotron-3.5-super-vl:free");
    } finally {
      server.stop(true);
    }
  });
});
