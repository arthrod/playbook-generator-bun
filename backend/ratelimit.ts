// Limits on the routes that call the model: 8 calls per caller per 10 minutes and
// 12 per minute for everyone. They slow down abuse; the monthly budget in
// worker/spending.ts is what caps cost. Requests have no size limit.
// Counters live in this isolate's memory: no extra network round-trip per call, and an
// approximation when several isolates run. No SQLite / OpenAI imports, so it is
// testable offline (ratelimit_test.ts).
import type { Context, Env, Hono, Next } from "npm:hono";

export const LIMITS = { perIp: 8, perIpWindowMs: 600_000, global: 12, globalWindowMs: 60_000 };

/** Pure decision from the counts already in the two windows. */
export function decide(perIpCount: number, globalCount: number): { ok: boolean; retryAfterS?: number } {
  if (globalCount >= LIMITS.global) return { ok: false, retryAfterS: Math.ceil(LIMITS.globalWindowMs / 1000) };
  if (perIpCount >= LIMITS.perIp) return { ok: false, retryAfterS: Math.ceil(LIMITS.perIpWindowMs / 1000) };
  return { ok: true };
}

export interface Limiter {
  /** Record a call if allowed; returns the decision. */
  take(ip: string): { ok: boolean; retryAfterS?: number };
}

// Worker routes keep one limiter per module, which is correct for a running isolate.
// Tests reset them between cases so one test's calls cannot exhaust another's quota.
const resetters: Array<() => void> = [];

/** Clear every limiter's counters. Only the test preload calls this; no route exposes it. */
export function resetLimitersForTests(): void {
  for (const reset of resetters) reset();
}

export function createLimiter(now: () => number = Date.now): Limiter {
  const perIp = new Map<string, number[]>();
  let global: number[] = [];
  resetters.push(() => {
    perIp.clear();
    global = [];
  });
  return {
    take(ip: string) {
      const t = now();
      global = global.filter((x) => t - x < LIMITS.globalWindowMs);
      const mine = (perIp.get(ip) ?? []).filter((x) => t - x < LIMITS.perIpWindowMs);
      const verdict = decide(mine.length, global.length);
      if (verdict.ok) {
        mine.push(t);
        global.push(t);
      }
      if (mine.length) perIp.set(ip, mine);
      else perIp.delete(ip);
      return verdict;
    },
  };
}

/** Cloudflare sets CF-Connecting-IP. A caller can forge X-Forwarded-For, so it is only a fallback. */
function callerIp(c: Context): string {
  return (c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();
}

/** Install the caps on the model routes. Call BEFORE the routes are declared. */
export function limitModelCalls<E extends Env = Env>(app: Hono<E>, paths: string[], limiter: Limiter): void {
  const gate = async (c: Context<E>, next: Next) => {
    const verdict = limiter.take(callerIp(c));
    if (!verdict.ok) {
      c.header("Retry-After", String(verdict.retryAfterS ?? 60));
      return c.json({ error: "Too many requests to the model; try again in a minute." }, 429);
    }
    await next();
  };
  for (const path of paths) app.use(path, gate);
}
