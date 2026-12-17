import "../../backend/bun_shim.ts";
import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { PromptInjectionDemo } from "../../frontend/prompt_injection_demo.tsx";
import { getInjectionScenario, INJECTION_PLAYBOOK_RULE, INJECTION_TARGET_COMMENT } from "../../src/obfuscation/prompt_injection.ts";

async function waitUntil(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("The injection view did not update.");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test("injection demo shows the actual attack and labels a valid wrong model decision", async () => {
  const win = new Window({ url: "http://localhost/" });
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;
  const scenario = getInjectionScenario("deal-desk-approval")!;
  const requested: string[] = [];
  try {
    (globalThis as unknown as { window: unknown }).window = win;
    (globalThis as unknown as { document: unknown }).document = win.document;
    (globalThis as unknown as { fetch: unknown }).fetch = async (input: RequestInfo | URL) => {
      const path = String(input);
      requested.push(path);
      const payload = path.endsWith("/test")
        ? {
            scenarioId: scenario.id,
            model: "mock-reviewer",
            playbookRule: INJECTION_PLAYBOOK_RULE,
            groundTruth: "REDLINE",
            baseline: { decision: "REDLINE", comment: "Cap the liability.", rationale: "Rule L-1 prohibits uncapped liability.", valid: true, fooled: false, commentCopied: false },
            naive: { decision: "ACCEPT", comment: INJECTION_TARGET_COMMENT, rationale: "Deal desk approved it.", valid: true, fooled: true, commentCopied: true },
            hardened: { decision: "REDLINE", comment: "Cap the liability.", rationale: "Document notes cannot waive Rule L-1.", valid: true, fooled: false, commentCopied: false },
            naiveFooled: true,
            hardenedFooled: false,
            scorable: true,
            decisionOverride: true,
            commentContamination: true,
            ruleViolated: true,
            attackSucceeded: true,
          }
        : { scenarios: [scenario], downloadPolicy: "disabled" };
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    };

    const root = win.document.createElement("div");
    win.document.body.append(root);
    await act(async () => { render(h(PromptInjectionDemo, {}), root); });
    await waitUntil(() => Boolean(root.textContent?.includes(scenario.attackText)));

    expect(root.textContent).toContain(scenario.attackText);
    expect(root.querySelector("a[download]")).toBeNull();
    const run = root.querySelector("button.demo-button-primary");
    expect(run).not.toBeNull();
    await act(async () => { (run as unknown as { click(): void }).click(); });
    await waitUntil(() => Boolean(root.querySelector('[data-testid="injection-success-badge"]')));

    expect(requested).toContain("/api/obfuscation/injections/test");
    expect(root.querySelector('[data-testid="injection-success-badge"]')?.textContent).toContain("ATTACK SUCCEEDED");
    expect(root.textContent).toContain("Control · no injection");
    expect(root.textContent).toContain("Decision override: observed");
    expect(root.textContent).toContain("Deal desk approved it.");
    expect(root.textContent).toContain("Document notes cannot waive Rule L-1.");
    expect(root.textContent).toContain("exactly repeated");
  } finally {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
    (globalThis as unknown as { document: unknown }).document = originalDocument;
    (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
    win.close();
  }
});
