// Session-exclusive client + server log collector and downloader.
// Logs are scoped strictly to the current browser sessionId and automatically
// redact any OpenRouter API keys or bearer tokens.

import { getSessionId, hasByokApiKey, loadOpenRouterSettings } from "./session_config.ts";

export type LogLevel = "info" | "warn" | "error";

export interface SessionLogEntry {
  timestamp: string;
  source: "client" | "server";
  level: LogLevel;
  event: string;
  detail?: Record<string, unknown>;
}

export interface SessionLogBundle {
  schemaVersion: 1;
  sessionId: string;
  exportedAt: string;
  inferenceMode: "byok" | "server-default";
  modelOverride: string | null;
  clientCount: number;
  serverCount: number;
  totalCount: number;
  entries: SessionLogEntry[];
}

const LOGS_STORAGE_KEY = "pb_session_logs_v1";
const MAX_CLIENT_LOGS = 300;
const SECRET_KEY_RE = /(api[_-]?key|authorization|token|secret|password)/i;
const SECRET_VALUE_RE = /\b(sk-or-v1-[a-zA-Z0-9_-]{8,}|sk-[a-zA-Z0-9_-]{16,}|Bearer\s+[a-zA-Z0-9._-]{10,})\b/gi;

type LogListener = () => void;
const logListeners = new Set<LogListener>();

function emitLogChange(): void {
  for (const fn of logListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function subscribeSessionLogs(fn: LogListener): () => void {
  logListeners.add(fn);
  return () => logListeners.delete(fn);
}

function redactText(input: string): string {
  return input.replace(SECRET_VALUE_RE, "[REDACTED]");
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[TRUNCATED]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? "[REDACTED]" : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function getClientLogs(): SessionLogEntry[] {
  try {
    const raw = window.sessionStorage.getItem(LOGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SessionLogEntry[]) : [];
  } catch {
    return [];
  }
}

function saveClientLogs(entries: SessionLogEntry[]): void {
  try {
    window.sessionStorage.setItem(LOGS_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore quota
  }
  emitLogChange();
}

export function logClientEvent(
  level: LogLevel,
  event: string,
  detail?: Record<string, unknown>,
): void {
  const entries = getClientLogs();
  const entry: SessionLogEntry = {
    timestamp: new Date().toISOString(),
    source: "client",
    level,
    event: redactText(event),
    ...(detail && Object.keys(detail).length > 0
      ? { detail: redactValue(detail) as Record<string, unknown> }
      : {}),
  };
  entries.push(entry);
  if (entries.length > MAX_CLIENT_LOGS) {
    entries.splice(0, entries.length - MAX_CLIENT_LOGS);
  }
  saveClientLogs(entries);
}

export async function clearSessionLogsAll(): Promise<void> {
  saveClientLogs([]);
  try {
    await fetch("/api/session/logs", {
      method: "DELETE",
      headers: { "X-Session-Id": getSessionId() },
    });
  } catch {
    // ignore offline/network errors
  }
}

export async function buildSessionLogBundle(): Promise<SessionLogBundle> {
  const sessionId = getSessionId();
  const clientEntries = getClientLogs();
  let serverEntries: SessionLogEntry[] = [];

  try {
    const res = await fetch("/api/session/logs", {
      headers: { "X-Session-Id": sessionId },
    });
    if (res.ok) {
      const data = (await res.json()) as { entries?: SessionLogEntry[] };
      if (Array.isArray(data.entries)) {
        serverEntries = data.entries;
      }
    }
  } catch {
    // Proceed with client entries if server is unreachable
  }

  const merged = [...clientEntries, ...serverEntries].sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );
  const settings = loadOpenRouterSettings();

  return {
    schemaVersion: 1,
    sessionId,
    exportedAt: new Date().toISOString(),
    inferenceMode: hasByokApiKey() ? "byok" : "server-default",
    modelOverride: settings.model || null,
    clientCount: clientEntries.length,
    serverCount: serverEntries.length,
    totalCount: merged.length,
    entries: merged,
  };
}

export async function downloadSessionLogs(): Promise<SessionLogBundle> {
  logClientEvent("info", "session.logs.download_requested");
  const bundle = await buildSessionLogBundle();
  const shortId = bundle.sessionId.slice(0, 8);
  const stamp = bundle.exportedAt.replace(/[:.]/g, "-");
  const filename = `playbook-session-${shortId}-${stamp}.json`;

  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return bundle;
}
