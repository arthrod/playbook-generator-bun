/**
 * Ephemeral in-memory runtime context for async review jobs.
 * Holds optional per-request BYOK OpenRouter credentials and sessionId ONLY
 * while a review job is queued/running — never persisted to SQLite or disk.
 *
 * Lifecycle: the pipeline clears a context after a successful review; the
 * worker releases it on a terminal failure (releaseRuntimeContextIfTerminal),
 * so every retry of a job reuses the caller's key and model. The idle TTL is
 * only a memory backstop: it counts from the last use, so time spent queued
 * behind other jobs does not expire a context that is still being read.
 */

export interface ReviewRuntimeContext {
  sessionId?: string;
  apiKey?: string;
  model?: string;
  /** Last time the context was stored or read (ms since epoch). */
  createdAt: number;
}

/**
 * A context unused for this long is dropped. A review that has not started by
 * then runs with the server default provider (and without session logging).
 */
const CONTEXT_IDLE_TTL_MS = 2 * 60 * 60 * 1000;
const reviewContexts = new Map<string, ReviewRuntimeContext>();

function pruneExpired(now = Date.now()): void {
  for (const [id, ctx] of reviewContexts.entries()) {
    if (now - ctx.createdAt > CONTEXT_IDLE_TTL_MS) {
      reviewContexts.delete(id);
    }
  }
}

export function setReviewRuntimeContext(
  reviewId: string,
  ctx: Omit<ReviewRuntimeContext, "createdAt">,
): void {
  pruneExpired(Date.now());
  const cleaned: ReviewRuntimeContext = {
    createdAt: Date.now(),
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    ...(ctx.apiKey?.trim() ? { apiKey: ctx.apiKey.trim() } : {}),
    ...(ctx.model?.trim() ? { model: ctx.model.trim() } : {}),
  };
  if (cleaned.sessionId || cleaned.apiKey || cleaned.model) {
    reviewContexts.set(reviewId, cleaned);
  }
}

export function getReviewRuntimeContext(
  reviewId: string,
): ReviewRuntimeContext | undefined {
  const now = Date.now();
  pruneExpired(now);
  const ctx = reviewContexts.get(reviewId);
  if (ctx) ctx.createdAt = now;
  return ctx;
}

export function clearReviewRuntimeContext(reviewId: string): void {
  reviewContexts.delete(reviewId);
}

/**
 * Worker hook: drops a review's context once its job has failed for the last
 * time. A requeued job (status "queued") keeps it for the next attempt.
 */
export function releaseRuntimeContextIfTerminal(
  job: { status: string; review_id: string } | null | undefined,
): void {
  if (job?.status === "failed") reviewContexts.delete(job.review_id);
}
