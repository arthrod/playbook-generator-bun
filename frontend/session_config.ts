// Browser session-scoped OpenRouter BYOK settings and session ID management.
// Stored exclusively in sessionStorage so credentials never persist across tabs
// or get written to SQLite.

const SESSION_ID_KEY = "pb_session_id_v1";
const SETTINGS_KEY = "pb_openrouter_settings_v1";

export interface OpenRouterUserSettings {
  apiKey: string;
  model: string;
}

export const CURATED_OPENROUTER_MODELS: readonly { id: string; label: string }[] = [
  { id: "", label: "Server Default (openrouter/free)" },
  { id: "openrouter/free", label: "openrouter/free — Automatic Free Router" },
  { id: "openai/gpt-4o-mini", label: "openai/gpt-4o-mini — Fast Structured JSON" },
  { id: "anthropic/claude-3.5-haiku", label: "anthropic/claude-3.5-haiku — Legal Drafting" },
  { id: "google/gemini-2.5-flash", label: "google/gemini-2.5-flash — Long-Context Contracts" },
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
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "",
      model: typeof parsed.model === "string" ? parsed.model.trim() : "",
    };
  } catch {
    return { apiKey: "", model: "" };
  }
}

export function validateOpenRouterSettings(next: OpenRouterUserSettings): OpenRouterUserSettings {
  const cleaned: OpenRouterUserSettings = {
    apiKey: next.apiKey.trim(),
    model: next.model.trim(),
  };
  const printableAscii = /^[\x21-\x7E]+$/;
  if (cleaned.apiKey && !printableAscii.test(cleaned.apiKey)) {
    throw new Error("The OpenRouter API key must contain only printable ASCII characters without spaces.");
  }
  if (cleaned.model && !printableAscii.test(cleaned.model)) {
    throw new Error("The OpenRouter model must contain only printable ASCII characters without spaces.");
  }
  return cleaned;
}

export function saveOpenRouterSettings(next: OpenRouterUserSettings): OpenRouterUserSettings {
  const cleaned = validateOpenRouterSettings(next);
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
  base?: Record<string, string>,
  opts?: { withLlmCredentials?: boolean },
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(base ?? {}),
    "X-Session-Id": getSessionId(),
  };
  if (!opts?.withLlmCredentials) return headers;

  const settings = loadOpenRouterSettings();
  if (settings.apiKey) {
    headers["X-OpenRouter-Api-Key"] = settings.apiKey;
  }
  if (settings.model) {
    headers["X-OpenRouter-Model"] = settings.model;
  }
  return headers;
}
