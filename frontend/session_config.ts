import { DEFAULT_DECISION_MODEL } from "../shared/model_defaults";
// Browser session-scoped OpenRouter BYOK settings and session ID management.
// Stored exclusively in sessionStorage so credentials never persist across tabs
// or get written to SQLite.

const SESSION_ID_KEY = "pb_session_id_v1";
const SETTINGS_KEY = "pb_openrouter_settings_v1";

export interface OpenRouterUserSettings {
  adminKey?: string;
  decisionModel?: string;
  apiKey: string;
  model: string;
}

export const CURATED_OPENROUTER_MODELS: readonly { id: string; label: string }[] = [
  { id: "", label: "Default: DeepSeek V4.1 Flash" },
  { id: "openrouter/free", label: "openrouter/free — Automatic Free Router" },
  { id: "openai/gpt-4o-mini", label: "openai/gpt-4o-mini — Fast Structured JSON (your key)" },
  { id: "anthropic/claude-3.5-haiku", label: "anthropic/claude-3.5-haiku — Legal Drafting (your key)" },
  { id: "google/gemini-2.5-flash", label: "google/gemini-2.5-flash — Long-Context Contracts (your key)" },
  { id: "baidu/ernie-5.5-flash-preview:free", label: "baidu/ernie-5.5-flash-preview:free" },
];

type SettingsListener = () => void;
const listeners = new Set<SettingsListener>();

function emitSettingsChange(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeSettings(fn: SettingsListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function generateFallbackId(): string {
  const rand = () => Math.random().toString(36).slice(2, 10);
  return `sess_${Date.now().toString(36)}_${rand()}_${rand()}`;
}

export function getSessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) {
      return existing;
    }
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : generateFallbackId();
    window.sessionStorage.setItem(SESSION_ID_KEY, created);
    return created;
  } catch {
    return generateFallbackId();
  }
}

export function loadOpenRouterSettings(): OpenRouterUserSettings {
  try {
    const raw = window.sessionStorage.getItem(SETTINGS_KEY);
    if (!raw) return { apiKey: "", model: "" };
    const parsed = JSON.parse(raw) as Partial<OpenRouterUserSettings>;
    return {
      adminKey: typeof parsed.adminKey === "string" ? parsed.adminKey.trim() : "",
      decisionModel: parsed.decisionModel || DEFAULT_DECISION_MODEL,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "",
      model: typeof parsed.model === "string" ? parsed.model.trim() : "",
    };
  } catch {
    return { apiKey: "", model: "" };
  }
}

export function saveOpenRouterSettings(next: OpenRouterUserSettings): OpenRouterUserSettings {
  const cleaned: OpenRouterUserSettings = {
    adminKey: next.adminKey?.trim() || "",
    decisionModel: next.decisionModel?.trim() || DEFAULT_DECISION_MODEL,
    apiKey: next.apiKey.trim(),
    model: next.model.trim(),
  };
  try {
    window.sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(cleaned));
  } catch {
    // ignore storage quota errors
  }
  emitSettingsChange();
  return cleaned;
}

export function clearOpenRouterSettings(): void {
  try {
    window.sessionStorage.removeItem(SETTINGS_KEY);
  } catch {
    // ignore
  }
  emitSettingsChange();
}

export function hasByokApiKey(): boolean {
  return loadOpenRouterSettings().apiKey.length > 0;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••••••";
  return `${trimmed.slice(0, 8)}••••${trimmed.slice(-4)}`;
}

export function buildSessionHeaders(
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(extra ?? {}),
    "X-Session-Id": getSessionId(),
  };
  const settings = loadOpenRouterSettings();
  headers["X-Decision-Model"] = settings.decisionModel || DEFAULT_DECISION_MODEL;
  if (settings.apiKey) {
    headers["X-OpenRouter-Api-Key"] = settings.apiKey;
  }
  if (settings.model) {
    headers["X-OpenRouter-Model"] = settings.model;
  }
  return headers;
}
