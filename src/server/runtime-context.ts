/**
 * Ephemeral in-memory runtime context for async review jobs.
 * Holds optional per-request BYOK OpenRouter credentials and sessionId ONLY
 * while a review job is queued/running — never persisted to SQLite or disk.
 */

export interface ReviewRuntimeContext {
  sessionId?: string;
  apiKey?: string;
  model?: string;
  createdAt: number;
}

const CONTEXT_TTL_MS = 30 * 60 * 1000; // 30 minutes safety cap
const reviewContexts = new Map<string, ReviewRuntimeContext>();

function pruneExpired(now = Date.now()): void {
  for (const [id, ctx] of reviewContexts.entries()) {
    if (now - ctx.createdAt > CONTEXT_TTL_MS) {
      reviewContexts.delete(id);
    }
  }
}

export function setReviewRuntimeContext(
  reviewId: string,
  ctx: Omit<ReviewRuntimeContext, "createdAt">,
): void {
  pruneExpired();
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
  pruneExpired();
  return reviewContexts.get(reviewId);
}

export function clearReviewRuntimeContext(reviewId: string): void {
  reviewContexts.delete(reviewId);
}
