/**
 * One secret-redaction implementation for the browser (frontend/session_logs.ts)
 * and the server (src/server/session-logs.ts), so the two cannot drift.
 *
 * The value pattern ends in a negative lookahead rather than `\b`: a token that
 * ends in `-`, `.` or `_` is consumed whole instead of leaving its tail behind.
 */
// Field names that hold a credential. "token" must end the name (accessToken,
// id_token), so counts such as prompt_tokens / max_tokens are kept.
export const SECRET_KEY_RE = /(api[_-]?key|authorization|token$|secret|password)/i;
export const SECRET_VALUE_RE =
  /(?<![A-Za-z0-9._-])(sk-or-v1-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{10,})(?![A-Za-z0-9._-])/gi;

const REDACTED = "[REDACTED]";

/** Replaces key-shaped values (OpenRouter/OpenAI keys, bearer tokens). */
export function redactSecretText(input: string): string {
  return input.replace(SECRET_VALUE_RE, REDACTED);
}

/**
 * Redacts strings recursively and blanks any property whose name looks like a
 * credential. Nesting deeper than `maxDepth` becomes "[TRUNCATED]".
 */
export function redactSecrets(value: unknown, maxDepth = 6, depth = 0): unknown {
  if (depth > maxDepth) return "[TRUNCATED]";
  if (typeof value === "string") return redactSecretText(value);
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, maxDepth, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? REDACTED : redactSecrets(v, maxDepth, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Sanitizes an upstream error message before it is logged or returned: removes
 * every occurrence of the caller's exact key first (BYOK keys are free-form, so
 * the pattern alone may miss them), then applies the pattern redaction.
 */
export function sanitizeErrorText(message: string, exactKey: string | undefined): string {
  const key = exactKey?.trim();
  const withoutKey = key ? message.split(key).join(REDACTED) : message;
  return redactSecretText(withoutKey);
}
