export type SessionLogLevel = "info" | "warn" | "error";

export interface ServerSessionLogEntry {
  timestamp: string;
  source: "server";
  level: SessionLogLevel;
  event: string;
  detail?: Record<string, unknown>;
}

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;
const SECRET_KEY_RE = /(api[_-]?key|authorization|token|secret|password)/i;
const SECRET_VALUE_RE = /\b(sk-or-v1-[a-zA-Z0-9_-]{8,}|sk-[a-zA-Z0-9_-]{16,}|Bearer\s+[a-zA-Z0-9._-]{10,})\b/gi;

const MAX_ENTRIES_PER_SESSION = 300;
const MAX_SESSIONS = 200;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function normalizeSessionId(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!SESSION_ID_RE.test(trimmed)) return null;
  return trimmed;
}

export function redactSecretText(input: string): string {
  return input.replace(SECRET_VALUE_RE, "[REDACTED]");
}

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") {
    return redactSecretText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSecrets(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

interface SessionBucket {
  updatedAt: number;
  entries: ServerSessionLogEntry[];
}

export class SessionLogStore {
  private readonly buckets = new Map<string, SessionBucket>();

  private prune(now = Date.now()): void {
    for (const [sid, bucket] of this.buckets.entries()) {
      if (now - bucket.updatedAt > SESSION_TTL_MS) {
        this.buckets.delete(sid);
      }
    }
    while (this.buckets.size > MAX_SESSIONS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [sid, bucket] of this.buckets.entries()) {
        if (bucket.updatedAt < oldestTime) {
          oldestTime = bucket.updatedAt;
          oldestKey = sid;
        }
      }
      if (!oldestKey) break;
      this.buckets.delete(oldestKey);
    }
  }

  record(
    rawSessionId: string | undefined | null,
    level: SessionLogLevel,
    event: string,
    detail?: Record<string, unknown>,
  ): void {
    const sessionId = normalizeSessionId(rawSessionId);
    if (!sessionId) return;

    const now = Date.now();
    this.prune(now);

    let bucket = this.buckets.get(sessionId);
    if (!bucket) {
      bucket = { updatedAt: now, entries: [] };
      this.buckets.set(sessionId, bucket);
    }
    bucket.updatedAt = now;

    const entry: ServerSessionLogEntry = {
      timestamp: new Date(now).toISOString(),
      source: "server",
      level,
      event: redactSecretText(event),
    };
    if (detail && Object.keys(detail).length > 0) {
      entry.detail = redactSecrets(detail) as Record<string, unknown>;
    }

    bucket.entries.push(entry);
    if (bucket.entries.length > MAX_ENTRIES_PER_SESSION) {
      bucket.entries.splice(0, bucket.entries.length - MAX_ENTRIES_PER_SESSION);
    }
  }

  list(rawSessionId: string | undefined | null): ServerSessionLogEntry[] {
    const sessionId = normalizeSessionId(rawSessionId);
    if (!sessionId) return [];
    this.prune();
    const bucket = this.buckets.get(sessionId);
    if (!bucket) return [];
    return bucket.entries.map((e) => ({
      ...e,
      ...(e.detail ? { detail: { ...e.detail } } : {}),
    }));
  }

  clear(rawSessionId: string | undefined | null): void {
    const sessionId = normalizeSessionId(rawSessionId);
    if (!sessionId) return;
    this.buckets.delete(sessionId);
  }
}

export const defaultSessionLogs = new SessionLogStore();

export function recordSessionLog(
  sessionId: string | undefined | null,
  level: SessionLogLevel,
  event: string,
  detail?: Record<string, unknown>,
): void {
  defaultSessionLogs.record(sessionId, level, event, detail);
}

export function getSessionLogs(
  sessionId: string | undefined | null,
): ServerSessionLogEntry[] {
  return defaultSessionLogs.list(sessionId);
}

export function clearSessionLogs(
  sessionId: string | undefined | null,
): void {
  defaultSessionLogs.clear(sessionId);
}
