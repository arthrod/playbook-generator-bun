/**
 * Full model-call transcripts in the visitor's D1 session logs.
 * ModelGateway never enters this trace, so other demos cannot write a visitor transcript.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { D1Database } from "@cloudflare/workers-types";
import { recordSessionLog } from "./session_logs";

export interface ModelTraceContext {
  db: D1Database | undefined;
  sessionKey: string | null | undefined;
  apiKey?: string;
  reviewId?: string;
}

const traces = new AsyncLocalStorage<ModelTraceContext>();

export function withModelTrace<T>(ctx: ModelTraceContext, fn: () => T): T {
  return traces.run(ctx, fn);
}

export function currentTrace(): ModelTraceContext | undefined {
  return traces.getStore();
}

function randomCallId(): number {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return (bytes[0]! % 1_000_000_000) + 1;
}

interface ChatRequest {
  model?: unknown;
  messages?: unknown;
  stream?: unknown;
  response_format?: { type?: string; json_schema?: { name?: string } };
}

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: unknown;
}

async function safeRecord(
  ctx: ModelTraceContext,
  level: "info" | "error",
  event: string,
  detail: Record<string, unknown>,
): Promise<void> {
  try {
    await recordSessionLog(ctx.db, ctx.sessionKey, level, event, detail, ctx.apiKey);
  } catch {
    // A log write must never fail the model call, including oversized bodies.
  }
}

async function recordRequest(ctx: ModelTraceContext, callId: number, body: ChatRequest): Promise<void> {
  await safeRecord(ctx, "info", "model.request", {
    callId,
    ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}),
    model: body.model,
    schema: body.response_format?.json_schema?.name ?? body.response_format?.type ?? null,
    messages: body.messages,
  });
}

export async function traceModelCall<T>(body: ChatRequest, call: () => Promise<T>): Promise<T> {
  const ctx = traces.getStore();
  if (!ctx?.sessionKey) return call();
  const callId = randomCallId();
  await recordRequest(ctx, callId, body);
  const started = performance.now();
  try {
    const result = await call();
    if (body.stream) {
      return wrapTracedStream(result, ctx, callId, body, started) as T;
    }
    const reply = result as ChatResponse;
    const choice = reply.choices?.[0];
    await safeRecord(ctx, "info", "model.response", {
      callId,
      ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}),
      model: reply.model ?? body.model,
      content: choice?.message?.content ?? null,
      finishReason: choice?.finish_reason ?? null,
      usage: reply.usage ?? null,
      durationMs: Math.round(performance.now() - started),
    });
    return result;
  } catch (err) {
    await safeRecord(ctx, "error", "model.error", {
      callId,
      ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}),
      model: body.model,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - started),
    });
    throw err;
  }
}

function wrapTracedStream<T>(
  stream: T,
  ctx: ModelTraceContext,
  callId: number,
  body: ChatRequest,
  started: number,
): T {
  if (!stream || typeof stream !== "object" || !(Symbol.asyncIterator in stream)) return stream;
  const iterable = stream as AsyncIterable<{
    choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
    usage?: unknown;
    model?: string;
  }> & { controller?: { abort: () => void } };

  const wrapped = {
    controller: iterable.controller,
    async *[Symbol.asyncIterator]() {
      let assembled = "";
      let finishReason: string | null = null;
      let usage: unknown = null;
      let model = typeof body.model === "string" ? body.model : undefined;
      try {
        for await (const chunk of iterable) {
          const choice = chunk.choices?.[0];
          if (typeof choice?.delta?.content === "string") assembled += choice.delta.content;
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          if (chunk.usage) usage = chunk.usage;
          if (chunk.model) model = chunk.model;
          yield chunk;
        }
        await safeRecord(ctx, "info", "model.response", {
          callId,
          ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}),
          model,
          content: assembled,
          finishReason,
          usage,
          durationMs: Math.round(performance.now() - started),
        });
      } catch (err) {
        await safeRecord(ctx, "error", "model.error", {
          callId,
          ...(ctx.reviewId ? { reviewId: ctx.reviewId } : {}),
          model: body.model,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Math.round(performance.now() - started),
        });
        throw err;
      }
    },
  };
  return wrapped as T;
}

export async function traceDecisionCall<T>(
  request: { model: string; state: string; questions: unknown },
  call: () => Promise<T>,
): Promise<T> {
  const ctx = traces.getStore();
  if (!ctx?.sessionKey) return call();
  const callId = randomCallId();
  const messages = [
    { role: "system", content: "Select the negotiating playbook applicable to this agreement." },
    { role: "user", content: JSON.stringify({ state: request.state, questions: request.questions }) },
  ];
  await recordRequest(ctx, callId, { model: request.model, messages, response_format: { type: "decision" } });
  const started = performance.now();
  try {
    const result = await call();
    const response = result as Response;
    const cloned = response.clone();
    const text = await cloned.text();
    await safeRecord(ctx, response.ok ? "info" : "error", response.ok ? "model.response" : "model.error", {
      callId,
      model: request.model,
      content: text,
      finishReason: response.ok ? "stop" : null,
      usage: null,
      durationMs: Math.round(performance.now() - started),
      ...(response.ok ? {} : { error: `Decision provider returned HTTP ${response.status}.` }),
    });
    return result;
  } catch (err) {
    await safeRecord(ctx, "error", "model.error", {
      callId,
      model: request.model,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - started),
    });
    throw err;
  }
}
