import type { Context } from "hono";
import { normalizeSessionId } from "../src/server/session-logs";

const PG_SID_RE = /(?:^|;\s*)pg_sid=([A-Za-z0-9_-]{43})(?=;|$)/;
const resolvedSessions = new WeakMap<Request, string>();
const resolvedHashes = new WeakMap<Request, string>();

function mintSid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function cookieHeader(minted: string, c: Context): string {
  const secure = new URL(c.req.url).protocol === "https:" ||
    c.req.header("x-forwarded-proto") === "https";
  return `pg_sid=${minted}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? "; Secure" : ""}`;
}

/** Visitor secret from the HttpOnly pg_sid cookie. Minted when missing or malformed. */
export function visitorSession(c: Context): string {
  const cached = resolvedSessions.get(c.req.raw);
  if (cached) return cached;
  const existing = c.req.header("cookie")?.match(PG_SID_RE)?.[1];
  if (existing) {
    resolvedSessions.set(c.req.raw, existing);
    return existing;
  }
  const minted = mintSid();
  c.header("Set-Cookie", cookieHeader(minted, c), { append: true });
  resolvedSessions.set(c.req.raw, minted);
  return minted;
}

/** SHA-256 hex of the visitor secret. Only this hash is stored. */
export async function visitorHash(session: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(session));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function visitorHashFor(c: Context): Promise<string> {
  const cached = resolvedHashes.get(c.req.raw);
  if (cached) return cached;
  const hash = await visitorHash(visitorSession(c));
  resolvedHashes.set(c.req.raw, hash);
  return hash;
}

/**
 * Session-log key: cookie hash prefix plus the tab's X-Session-Id.
 * Knowing a session ID alone cannot read or clear that visitor's logs.
 */
export async function sessionLogKey(c: Context): Promise<string | null> {
  const tabId = normalizeSessionId(c.req.header("x-session-id"));
  if (!tabId) return null;
  const owner = (await visitorHashFor(c)).slice(0, 24);
  return normalizeSessionId(`${owner}_${tabId}`.slice(0, 128));
}

export function callerApiKey(c: Context): string | undefined {
  return c.req.header("x-openrouter-api-key")?.trim() || undefined;
}
