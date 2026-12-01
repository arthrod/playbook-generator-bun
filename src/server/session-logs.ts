import {
  redactSecretText,
  redactSecrets as redactSharedSecrets,
  sanitizeErrorText,
} from "../../shared/secret_redaction.ts";

export type SessionLogLevel = "info" | "warn" | "error";

export interface ServerSessionLogEntry {
  /** Monotonic per-process sequence number; clients poll with `after`. */
  seq: number;
  timestamp: string;
  source: "server";
  level: SessionLogLevel;
  event: string;
  detail?: Record<string, unknown>;
}

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;

// Entries keep model prompts and replies in full, so the store is bounded by
// bytes rather than by truncating entries: a session keeps its newest entries
// up to maxBytesPerSession, and least-recently-active sessions are dropped
// once the whole store passes maxTotalBytes.
const MAX_ENTRIES_PER_SESSION = 2_000;
const MAX_SESSIONS = 200;
const DEFAULT_MAX_BYTES_PER_SESSION = 8 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 96 * 1024 * 1024;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function normalizeSessionId(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!SESSION_ID_RE.test(trimmed)) return null;
  return trimmed;
}

export { redactSecretText, sanitizeErrorText };

export function redactSecrets(value: unknown): unknown {
  return redactSharedSecrets(value, 6);
}

interface SessionBucket {
  updatedAt: number;
  entries: ServerSessionLogEntry[];
  sizes: number[];
  bytes: number;
}

export interface SessionLogStoreOptions {
  maxBytesPerSession?: number;
  maxTotalBytes?: number;
}

let nextSeq = 1;

export class SessionLogStore {
  private readonly buckets = new Map<string, SessionBucket>();
  private readonly maxBytesPerSession: number;
  private readonly maxTotalBytes: number;
  private totalBytes = 0;

  constructor(opts: SessionLogStoreOptions = {}) {
    this.maxBytesPerSession = opts.maxBytesPerSession ?? DEFAULT_MAX_BYTES_PER_SESSION;
    this.maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  }

  private dropBucket(sid: string): void {
    const bucket = this.buckets.get(sid);
    if (!bucket) return;
    this.totalBytes -= bucket.bytes;
    this.buckets.delete(sid);
  }

  private dropOldestEntry(bucket: SessionBucket): void {
    bucket.entries.shift();
    const size = bucket.sizes.shift() ?? 0;
    bucket.bytes -= size;
    this.totalBytes -= size;
  }

  private prune(now = Date.now()): void {
    for (const [sid, bucket] of this.buckets.entries()) {
      if (now - bucket.updatedAt > SESSION_TTL_MS) {
        this.dropBucket(sid);
      }
    }
    while (this.buckets.size > MAX_SESSIONS || (this.totalBytes > this.maxTotalBytes && this.buckets.size > 1)) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [sid, bucket] of this.buckets.entries()) {
        if (bucket.updatedAt < oldestTime) {
          oldestTime = bucket.updatedAt;
          oldestKey = sid;
        }
      }
      if (!oldestKey) break;
      this.dropBucket(oldestKey);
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
      bucket = { updatedAt: now, entries: [], sizes: [], bytes: 0 };
      this.buckets.set(sessionId, bucket);
    }
    bucket.updatedAt = now;

    const entry: ServerSessionLogEntry = {
      seq: nextSeq++,
      timestamp: new Date(now).toISOString(),
      source: "server",
      level,
      event: redactSecretText(event),
    };
    if (detail && Object.keys(detail).length > 0) {
      entry.detail = redactSecrets(detail) as Record<string, unknown>;
    }

    const size = JSON.stringify(entry).length;
    bucket.entries.push(entry);
    bucket.sizes.push(size);
    bucket.bytes += size;
    this.totalBytes += size;
    while (
      bucket.entries.length > 1 &&
      (bucket.entries.length > MAX_ENTRIES_PER_SESSION || bucket.bytes > this.maxBytesPerSession)
    ) {
      this.dropOldestEntry(bucket);
    }
    this.prune(now);
  }

  /** Entries for a session, oldest first; with `afterSeq`, only newer ones. */
  list(rawSessionId: string | undefined | null, afterSeq = 0): ServerSessionLogEntry[] {
    const sessionId = normalizeSessionId(rawSessionId);
    if (!sessionId) return [];
    this.prune();
    const bucket = this.buckets.get(sessionId);
    if (!bucket) return [];
    return bucket.entries.filter((e) => e.seq > afterSeq).map((e) => ({
      ...e,
      ...(e.detail ? { detail: { ...e.detail } } : {}),
    }));
  }

  clear(rawSessionId: string | undefined | null): void {
    const sessionId = normalizeSessionId(rawSessionId);
    if (!sessionId) return;
    this.dropBucket(sessionId);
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
  afterSeq = 0,
): ServerSessionLogEntry[] {
  return defaultSessionLogs.list(sessionId, afterSeq);
}

export function clearSessionLogs(
  sessionId: string | undefined | null,
): void {
  defaultSessionLogs.clear(sessionId);
}
