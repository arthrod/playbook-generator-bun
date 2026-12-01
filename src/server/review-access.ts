import type { Context, MiddlewareHandler } from "hono";
import { safeEqual } from "../../backend/auth.ts";
import { normalizeSessionId } from "./session-logs.ts";

const PG_SID_RE = /(?:^|;\s*)pg_sid=([A-Za-z0-9_-]{43})(?=;|$)/;

/**
 * The visitor's server-issued secret from the HttpOnly pg_sid cookie. When the
 * request has none (or a malformed one), a fresh 256-bit value is minted and
 * set on the response. The browser cannot read or choose it.
 */
const resolvedSessions = new WeakMap<Request, string>();

export function visitorSession(c: Context): string {
  // Resolve once per request: middleware and handlers both ask, and a second
  // mint would set a second cookie and orphan whatever the first one owns.
  const cached = resolvedSessions.get(c.req.raw);
  if (cached) return cached;
  const existing = c.req.header("cookie")?.match(PG_SID_RE)?.[1];
  if (existing) {
    resolvedSessions.set(c.req.raw, existing);
    return existing;
  }
  const minted = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const secure = new URL(c.req.url).protocol === "https:" ||
    c.req.header("x-forwarded-proto") === "https";
  c.header(
    "Set-Cookie",
    `pg_sid=${minted}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? "; Secure" : ""}`,
    { append: true },
  );
  resolvedSessions.set(c.req.raw, minted);
  return minted;
}

/** SHA-256 hex of the visitor secret; only this hash is ever stored. */
export function visitorHash(session: string): string {
  return new Bun.CryptoHasher("sha256").update(session).digest("hex");
}

/**
 * Key for server session logs: the tab's X-Session-Id namespaced by the
 * visitor's cookie hash. Knowing a session ID alone (it appears in exported
 * bundles) is not enough to read or clear that session's logs.
 */
export function sessionLogKey(c: Context): string | null {
  const tabId = normalizeSessionId(c.req.header("x-session-id"));
  if (!tabId) return null;
  return sessionLogKeyFor(visitorSession(c), tabId);
}

/** sessionLogKey for a known visitor secret and tab ID. */
export function sessionLogKeyFor(session: string, tabId: string): string | null {
  const owner = visitorHash(session).slice(0, 24);
  return normalizeSessionId(`${owner}_${tabId}`.slice(0, 128));
}

export type ReviewAccessEnv = {
  Variables: { reviewOwnerHash: string | null };
};

export function reviewAccess(getAdminToken?: () => string | undefined): MiddlewareHandler<ReviewAccessEnv> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const authorization = c.req.header("authorization") ?? "";
    const hasBearer = /^Bearer(?:\s|$)/i.test(authorization);
    if (hasBearer) {
      const token = getAdminToken?.()?.trim();
      if (!token || !safeEqual(authorization, `Bearer ${token}`)) {
        c.header("WWW-Authenticate", 'Bearer realm="admin"');
        return c.json({ error: "unauthorized" }, 401);
      }
    }

    const session = visitorSession(c);

    c.set("reviewOwnerHash", hasBearer ? null : visitorHash(session));
    await next();
  };
}
