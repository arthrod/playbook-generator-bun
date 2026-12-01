/**
 * Full model-call transcripts in the visitor's session logs.
 *
 * Request handlers and review jobs run inside withModelTrace(); every OpenAI
 * client made by createOpenRouterClient() records, for each chat completion
 * started inside a trace, a `model.request` entry with the exact messages,
 * model and response schema, then a `model.response` (raw reply text, finish
 * reason, token usage, duration) or a `model.error`. Nothing is truncated;
 * secret-shaped values are redacted by the log store as for every entry.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { recordSessionLog } from "./session-logs.ts";

export interface ModelTraceContext {
  /** Session-log key (X-Session-Id bound to the visitor cookie). */
  sessionKey: string | null | undefined;
  /** Set for calls made while processing a review. */
  reviewId?: string;
}

const traces = new AsyncLocalStorage<ModelTraceContext>();

/** Runs fn with model calls recorded under ctx.sessionKey. */
export function withModelTrace<T>(ctx: ModelTraceContext, fn: () => T): T {
  return traces.run(ctx, fn);
}

let nextCallId = 1;

interface ChatRequest {
  model?: unknown;
  messages?: unknown;
  response_format?: { type?: string; json_schema?: { name?: string } };
  temperature?: unknown;
}

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: unknown;
}

/**
 * Wraps one chat-completions call. Outside a trace, or without a session key,
 * the call runs unrecorded.
 */
export async function traceModelCall<T>(body: ChatRequest, call: () => Promise<T>): Promise<T> {
  const ctx = traces.getStore();
  if (!ctx?.sessionKey) return call();
  const sessionKey = ctx.sessionKey;
  const callId = nextCallId++;
  const tags = { callId, ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}) };
  recordSessionLog(sessionKey, "info", "model.request", {
    ...tags,
    model: body.model,
    schema: body.response_format?.json_schema?.name ?? body.response_format?.type ?? null,
    messages: body.messages,
  });
  const started = performance.now();
  try {
    const result = await call();
    const reply = result as ChatResponse;
    const choice = reply.choices?.[0];
    recordSessionLog(sessionKey, "info", "model.response", {
      ...tags,
      model: reply.model ?? body.model,
      content: choice?.message?.content ?? null,
      finishReason: choice?.finish_reason ?? null,
      usage: reply.usage ?? null,
      durationMs: Math.round(performance.now() - started),
    });
    return result;
  } catch (err) {
    recordSessionLog(sessionKey, "error", "model.error", {
      ...tags,
      model: body.model,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - started),
    });
    throw err;
  }
}
