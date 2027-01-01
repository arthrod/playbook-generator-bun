import { expect, mock, test } from "bun:test";
import { countTokens, splitDocument } from "../../src/tokens";

mock.module("../../worker/tokens", () => ({
  countTokens: async (text: string) => countTokens(text),
  splitDocument: async (text: string, budget?: number) => splitDocument(text, budget),
}));
const { agreement, DECISION_PART_TOKENS } = await import("../../worker/agreement");

const reviewCompletion = () => Response.json({
  choices: [{ message: { content: JSON.stringify({ summary: "ok", assessments: [] }) }, finish_reason: "stop" }],
});

const env = {
  OPENROUTER_API_KEY: "deployment-key",
  AI: { gateway: () => ({ run: async () => reviewCompletion() }) },
};

test("an explicit playbook skips the paid decision-model check", async () => {
  const realFetch = globalThis.fetch;
  let decisions = 0;
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes("/decisions")) decisions++;
    throw new Error("explicit playbook selection must not call the decision model");
  }) as unknown as typeof fetch;
  try {
    const res = await agreement.request("/agreement/review", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "agree-1",
        "X-Decision-Model": "openai/gpt-4o",
      },
      body: JSON.stringify({
        agreement: "The parties shall keep confidential information secret for five years after disclosure.",
        playbookId: "pb-mutual-nda",
      }),
    }, env);
    expect(res.status).toBe(200);
    expect(decisions).toBe(0);
    const body = await res.json() as { playbook?: string; review?: { summary?: string } };
    expect(body.playbook).toBe("Mutual Non-Disclosure Agreement");
    expect(body.review?.summary).toBe("ok");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("automatic selection splits the agreement to the decision-model budget", async () => {
  const seen: number[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).includes("/decisions")) {
      const body = JSON.parse(String(init?.body)) as { state: string };
      seen.push(countTokens(body.state));
      return Response.json({ answers: { playbook: { type: "choice", choice: "pb-mutual-nda", confidence: 0.9 } } });
    }
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: "ok", assessments: [] }) }, finish_reason: "stop" }],
    });
  }) as unknown as typeof fetch;
  try {
    const agreementText = Array.from({ length: 8_000 }, (_, i) => `Clause ${i}. The recipient shall protect confidential information.\n`).join("");
    expect(countTokens(agreementText)).toBeGreaterThan(DECISION_PART_TOKENS);
    const res = await agreement.request("/agreement/review", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "agree-2",
        "X-OpenRouter-Api-Key": "visitor-key",
      },
      body: JSON.stringify({ agreement: agreementText }),
    }, env);
    expect(res.status).toBe(200);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((tokens) => tokens <= DECISION_PART_TOKENS)).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});
