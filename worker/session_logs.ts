import type { D1Database } from "@cloudflare/workers-types";
import {
  redactSecretText,
  redactSecrets,
  sanitizeErrorText,
} from "../shared/secret_redaction";

export type SessionLogLevel = "info" | "warn" | "error";

export interface ServerSessionLogEntry {
  seq: number;
  timestamp: string;
  source: "server";
  level: SessionLogLevel;
  event: string;
  detail?: Record<string, unknown>;
}

export class SessionLogUnavailable extends Error {
  constructor(message = "Session logs are unavailable.") {
    super(message);
    this.name = "SessionLogUnavailable";
  }
}

const PAGE_SIZE = 100;
const MAX_ENTRY_BYTES = 1_800_000;
const MAX_SESSION_BYTES = 8 * 1024 * 1024;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).length;
}

function isMissingTable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /no such table:\s*session_logs/i.test(message);
}

async function withTable<T>(db: D1Database | undefined, run: (db: D1Database) => Promise<T>): Promise<T> {
  if (!db) throw new SessionLogUnavailable();
  try {
    return await run(db);
  } catch (err) {
    if (err instanceof SessionLogUnavailable) throw err;
    if (isMissingTable(err)) throw new SessionLogUnavailable();
    throw new SessionLogUnavailable(err instanceof Error ? err.message : String(err));
  }
}

function cutoffIso(now = Date.now()): string {
  return new Date(now - SESSION_TTL_MS).toISOString();
}

async function pruneSession(db: D1Database, sessionKey: string, now = Date.now()): Promise<void> {
  await db.prepare(
    "DELETE FROM session_logs WHERE session_key = ? AND created_at < ?",
  ).bind(sessionKey, cutoffIso(now)).run();

  const sized = await db.prepare(
    "SELECT id, length(COALESCE(detail, '')) + length(event) + length(level) + length(created_at) AS bytes FROM session_logs WHERE session_key = ? ORDER BY id ASC",
  ).bind(sessionKey).all<{ id: number; bytes: number }>();
  const rows = sized.results ?? [];
  let total = rows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0);
  for (const row of rows) {
    if (total <= MAX_SESSION_BYTES) break;
    await db.prepare("DELETE FROM session_logs WHERE session_key = ? AND id = ?").bind(sessionKey, row.id).run();
    total -= Number(row.bytes ?? 0);
  }
}

function omitOversized(detail: Record<string, unknown> | undefined, bytes: number): Record<string, unknown> {
  const meta: Record<string, unknown> = { bodyOmitted: true, omittedBytes: bytes };
  if (!detail) return meta;
  for (const key of ["callId", "model", "schema", "reviewId", "finishReason", "usage", "durationMs"] as const) {
    if (detail[key] !== undefined) meta[key] = detail[key];
  }
  if (typeof detail.error === "string") meta.error = detail.error.slice(0, 500);
  return meta;
}

export async function recordSessionLog(
  db: D1Database | undefined,
  sessionKey: string | null | undefined,
  level: SessionLogLevel,
  event: string,
  detail?: Record<string, unknown>,
  exactKey?: string,
): Promise<void> {
  if (!sessionKey) return;
  await withTable(db, async (database) => {
    await pruneSession(database, sessionKey);
    const createdAt = new Date().toISOString();
    const safeEvent = redactSecretText(event);
    let safeDetail = detail && Object.keys(detail).length > 0
      ? redactSecrets(detail) as Record<string, unknown>
      : undefined;
    if (safeDetail && typeof safeDetail.error === "string") {
      safeDetail = { ...safeDetail, error: sanitizeErrorText(safeDetail.error, exactKey) };
    }
    let detailJson = safeDetail ? JSON.stringify(safeDetail) : null;
    const size = byteLength(safeEvent) + byteLength(detailJson ?? "");
    if (size > MAX_ENTRY_BYTES) {
      safeDetail = omitOversized(safeDetail, size);
      detailJson = JSON.stringify(safeDetail);
    }
    await database.prepare(
      "INSERT INTO session_logs (session_key, created_at, level, event, detail) VALUES (?, ?, ?, ?, ?)",
    ).bind(sessionKey, createdAt, level, safeEvent, detailJson).run();
    await pruneSession(database, sessionKey);
  });
}

export async function listSessionLogs(
  db: D1Database | undefined,
  sessionKey: string,
  afterSeq = 0,
): Promise<ServerSessionLogEntry[]> {
  return withTable(db, async (database) => {
    await pruneSession(database, sessionKey);
    const after = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
    const rows = await database.prepare(
      "SELECT id, created_at, level, event, detail FROM session_logs WHERE session_key = ? AND id > ? ORDER BY id ASC LIMIT ?",
    ).bind(sessionKey, after, PAGE_SIZE).all<{
      id: number;
      created_at: string;
      level: SessionLogLevel;
      event: string;
      detail: string | null;
    }>();
    return (rows.results ?? []).map((row) => {
      const entry: ServerSessionLogEntry = {
        seq: row.id,
        timestamp: row.created_at,
        source: "server",
        level: row.level,
        event: row.event,
      };
      if (row.detail) {
        try {
          entry.detail = JSON.parse(row.detail) as Record<string, unknown>;
        } catch {
          entry.detail = { bodyOmitted: true };
        }
      }
      return entry;
    });
  });
}

export async function clearSessionLogs(
  db: D1Database | undefined,
  sessionKey: string,
): Promise<void> {
  await withTable(db, async (database) => {
    await pruneSession(database, sessionKey);
    await database.prepare("DELETE FROM session_logs WHERE session_key = ?").bind(sessionKey).run();
  });
}

export { PAGE_SIZE, MAX_ENTRY_BYTES, MAX_SESSION_BYTES };
