import OpenAI from "openai";
import { traceModelCall } from "../server/model-trace.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
export const OPENROUTER_FALLBACK_MODELS = [
  "baidu/ernie-5.5-flash-preview:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "particle-ai/particle-1:free",
] as const;

export interface OpenRouterClientOptions {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  siteUrl?: string;
  appTitle?: string;
  timeoutMs?: number;
  maxRetries?: number;
  envPaths?: string[];
}

export interface OpenRouterConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  fallbackModels: readonly string[];
  defaultHeaders: Record<string, string>;
}

const REPO_ROOT = join(import.meta.dir, "..", "..");

/**
 * Reads a single key from a dotenv-formatted file without mutating process.env
 * or logging any secret values.
 */
export function readEnvKeyFromFile(filePath: string, key: string): string {
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return "";
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIndex = stripped.indexOf("=");
    if (eqIndex <= 0) continue;
    const k = stripped.slice(0, eqIndex).trim();
    if (k !== key) continue;
    let val = stripped.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    return val.trim();
  }

  return "";
}

/**
 * Resolves the OpenRouter API key from explicit override, process.env,
 * repo-local `.env`, or home `~/.env`. `OPENAI_API_KEY` is deliberately not a
 * fallback: an OpenAI credential must never be sent to OpenRouter.
 * Never logs or returns secret values in errors.
 */
export function resolveOpenRouterApiKey(
  override?: string,
  envPaths?: string[],
): string {
  const fromOverride = override?.trim();
  if (fromOverride) return fromOverride;

  const fromEnv = process.env.OPENROUTER_API_KEY?.trim();
  if (fromEnv) return fromEnv;

  const candidatePaths = envPaths ?? [
    join(REPO_ROOT, ".env"),
    join(homedir(), ".env"),
  ];
  for (const filePath of candidatePaths) {
    const val = readEnvKeyFromFile(filePath, "OPENROUTER_API_KEY");
    if (val) return val;
  }

  return "";
}

/**
 * Returns the configured OpenRouter model (default `openrouter/free`).
 */
export function getOpenRouterModel(override?: string): string {
  return (
    override?.trim() ||
    process.env.OPENROUTER_MODEL?.trim() ||
    DEFAULT_OPENROUTER_MODEL
  );
}

/**
 * Builds the resolved OpenRouter configuration (baseURL, model, headers, fallbacks).
 */
export function getOpenRouterConfig(
  opts?: OpenRouterClientOptions,
): OpenRouterConfig {
  const apiKey = resolveOpenRouterApiKey(opts?.apiKey, opts?.envPaths);
  const baseURL =
    opts?.baseURL?.trim() ||
    process.env.OPENROUTER_BASE_URL?.trim() ||
    DEFAULT_OPENROUTER_BASE_URL;
  const model = getOpenRouterModel(opts?.model);
  const defaultHeaders: Record<string, string> = {
    "HTTP-Referer":
      opts?.siteUrl ||
      process.env.OPENROUTER_SITE_URL ||
      "http://localhost:3000",
    "X-Title":
      opts?.appTitle ||
      process.env.OPENROUTER_APP_TITLE ||
      "Playbook Generator & Processor",
  };

  return {
    apiKey,
    baseURL,
    model,
    fallbackModels: OPENROUTER_FALLBACK_MODELS,
    defaultHeaders,
  };
}

/**
 * Creates an OpenAI SDK client pointed at OpenRouter's OpenAI-compatible API.
 */
export function createOpenRouterClient(opts?: OpenRouterClientOptions): OpenAI {
  const config = getOpenRouterConfig(opts);
  if (!config.apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is not configured in environment or .env",
    );
  }
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    defaultHeaders: config.defaultHeaders,
    timeout: opts?.timeoutMs ?? 60_000,
    maxRetries: opts?.maxRetries ?? 1,
  });
  // Every chat completion is recorded in full in the caller's session log
  // when it runs inside withModelTrace() (src/server/model-trace.ts).
  const completions = client.chat.completions;
  const create = completions.create.bind(completions);
  completions.create = ((body: Parameters<typeof create>[0], options?: Parameters<typeof create>[1]) =>
    traceModelCall(body, () => create(body, options))) as typeof completions.create;
  return client;
}

/**
 * Parses JSON content returned by an LLM, unwrapping one markdown code fence
 * (```json ... ```) when a free model wraps its JSON in one. The fence may sit
 * on its own lines or on the same line as the JSON. Linear time: only the
 * leading and trailing fence markers are stripped, no backtracking search.
 */
export function parseJsonContent(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (originalError) {
    const trimmed = raw.trim();
    if (trimmed.length >= 6 && trimmed.startsWith("```") && trimmed.endsWith("```")) {
      let inner = trimmed.slice(3, -3);
      if (/^json/i.test(inner)) inner = inner.slice(4);
      return JSON.parse(inner);
    }
    throw originalError;
  }
}
