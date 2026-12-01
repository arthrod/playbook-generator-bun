import { describe, expect, it } from "bun:test";
import { redactSecretText, redactSecrets, sanitizeErrorText } from "../../shared/secret_redaction.ts";
import { redactSecretText as serverRedact } from "../../src/server/session-logs.ts";

// Key-shaped values are assembled at runtime so secret scanners do not flag fixtures.
const orKey = ["sk", "or", "v1", "abcdEFGH1234-tail-"].join("-");
const bearer = `Bearer ${"tok.en_value-".repeat(2)}`;

describe("shared secret redaction", () => {
  it("consumes the whole token even when it ends in '-' or '.'", () => {
    expect(redactSecretText(`key=${orKey} next`)).toBe("key=[REDACTED] next");
    expect(redactSecretText(`${bearer}.`)).toBe("[REDACTED]");
    expect(serverRedact(`key=${orKey}`)).toBe("key=[REDACTED]");
  });

  it("redacts secret-named keys and nested values", () => {
    expect(redactSecrets({ apiKey: "anything", note: `x ${orKey}` })).toEqual({
      apiKey: "[REDACTED]",
      note: "x [REDACTED]",
    });
  });

  it("removes the exact caller key first, whatever its format", () => {
    const oddKey = "custom-format-key-0042";
    expect(sanitizeErrorText(`401 invalid key ${oddKey} (${orKey})`, oddKey)).toBe(
      "401 invalid key [REDACTED] ([REDACTED])",
    );
    expect(sanitizeErrorText("plain failure", undefined)).toBe("plain failure");
  });
  it("keeps token counts while blanking token-valued fields", () => {
    expect(
      redactSecrets({ usage: { prompt_tokens: 11, total_tokens: 18 }, token: "t", access_token: "a", password: "p" }),
    ).toEqual({ usage: { prompt_tokens: 11, total_tokens: 18 }, token: "[REDACTED]", access_token: "[REDACTED]", password: "[REDACTED]" });
  });
});
