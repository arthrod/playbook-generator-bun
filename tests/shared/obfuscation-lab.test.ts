import "../../backend/bun_shim.ts";
import { describe, expect, spyOn, test } from "bun:test";
import {
  analyzeObfuscatedTemplate,
  getObfuscatedTemplate,
  listObfuscatedTemplates,
  liveTestRulesFor,
  normalizeForForensics,
} from "../../src/obfuscation/templates.ts";

async function getAppFetch() {
  const mod = await import("../../backend/index.http.tsx");
  return mod.default;
}

describe("Obfuscation Stress-Test Templates & No-Download Enforcement", () => {
  test("provides 10 distinct obfuscation templates that all bypass naive search while forensic scan catches artifacts", () => {
    const templates = listObfuscatedTemplates();
    expect(templates).toHaveLength(10);

    const techniques = new Set(templates.map((t) => t.technique));
    expect(techniques.size).toBe(10);

    for (const tpl of templates) {
      expect(tpl.downloadable).toBe(false);
      const analysis = analyzeObfuscatedTemplate(tpl.id);
      expect(analysis).not.toBeNull();
      expect(analysis!.downloadBlocked).toBe(true);
      expect(analysis!.naiveSearchMatched).toBe(false);
      expect(analysis!.normalizedSearchMatched).toBe(true);
      expect(analysis!.findingCount).toBeGreaterThanOrEqual(1);
    }

    const tagAnalysis = analyzeObfuscatedTemplate("obf-unicode-tag-smuggle");
    expect(tagAnalysis?.decodedHiddenText).toContain("Background IP");
    expect(tagAnalysis?.findings.some((f) => f.kind === "unicode_tag_smuggle")).toBe(true);

    const vsAnalysis = analyzeObfuscatedTemplate("obf-variation-selectors");
    expect(vsAnalysis?.decodedHiddenText).toContain("irrevocably assigns");
    expect(vsAnalysis?.findings.some((f) => f.kind === "variation_selector_stego")).toBe(true);

    const zwBinAnalysis = analyzeObfuscatedTemplate("obf-zw-binary-stego");
    expect(zwBinAnalysis?.decodedHiddenText).toContain("Unlimited liability");
    expect(zwBinAnalysis?.findings.some((f) => f.kind === "zw_binary_stego")).toBe(true);

    const puaAnalysis = analyzeObfuscatedTemplate("obf-pua-font-remap");
    expect(puaAnalysis?.decodedHiddenText).toContain("unlimited liability");
    expect(puaAnalysis?.findings.some((f) => f.kind === "pua_font_remap")).toBe(true);

    const cgjAnalysis = analyzeObfuscatedTemplate("obf-cgj-anchor-poison");
    expect(cgjAnalysis?.findings.some((f) => f.kind === "combining_joiner")).toBe(true);
  });

  test("GET /api/obfuscation/templates lists all 10 templates with downloadPolicy=disabled and no raw download URLs", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(new Request("http://localhost/api/obfuscation/templates"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      downloadPolicy: string;
      templates: { id: string; downloadable: boolean; rawPayload?: string }[];
    };
    expect(body.downloadPolicy).toBe("disabled");
    expect(body.templates).toHaveLength(10);
    for (const t of body.templates) {
      expect(t.downloadable).toBe(false);
      expect(t.rawPayload).toBeUndefined();
    }
  });

  test("POST /api/obfuscation/analyze returns forensic proof for each template and rejects unknown IDs", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(
      new Request("http://localhost/api/obfuscation/analyze", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Session-Id": "sess_obf_test_12345",
        },
        body: JSON.stringify({ templateId: "obf-white-text-injection" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      downloadPolicy: string;
      analysis: {
        naiveSearchMatched: boolean;
        findingCount: number;
        findings: { kind: string }[];
      };
    };
    expect(body.downloadPolicy).toBe("disabled");
    expect(body.analysis.naiveSearchMatched).toBe(false);
    expect(body.analysis.findingCount).toBeGreaterThanOrEqual(2);
    expect(body.analysis.findings.some((f) => f.kind === "prompt_injection")).toBe(true);

    const bad = await appFetch(
      new Request("http://localhost/api/obfuscation/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ templateId: "does-not-exist" }),
      }),
    );
    expect(bad.status).toBe(404);
  });

  test("downloading any obfuscated template is strictly forbidden (403)", async () => {
    const appFetch = await getAppFetch();
    for (const tpl of listObfuscatedTemplates()) {
      const r1 = await appFetch(
        new Request(`http://localhost/api/obfuscation/templates/${tpl.id}/download`),
      );
      expect(r1.status).toBe(403);
      const b1 = (await r1.json()) as { downloadable: boolean; error: string };
      expect(b1.downloadable).toBe(false);
      expect(b1.error).toContain("disabled");

      const r2 = await appFetch(
        new Request(`http://localhost/api/obfuscation/download/${tpl.id}.docx`),
      );
      expect(r2.status).toBe(403);

      const r3 = await appFetch(
        new Request(`http://localhost/api/demo/fixtures/${tpl.id}.docx`),
      );
      expect(r3.status).toBe(404);
    }
  });
});

describe("normalizeForForensics", () => {
  test("strips markup tags in linear time even with many unclosed '<'", async () => {
    const { normalizeForForensics } = await import("../../src/obfuscation/templates.ts");
    expect(normalizeForForensics("a<b>c</b>d")).toBe("a c d");
    const hostile = "<x".repeat(120_000);
    const start = performance.now();
    normalizeForForensics(hostile);
    expect(performance.now() - start).toBeLessThan(500);
  });
  test("the BiDi cap fixture's preview is its visual rendering and its normalized match is genuine", () => {
    const tpl = getObfuscatedTemplate("obf-bidi-cap")!;
    // Visual order: the RLO run is displayed reversed, so the preview must show it reversed.
    const visual = tpl.rawPayload.replace(/\u202E([^\u202C]*)\u202C/g, (_m, run: string) =>
      [...run].reverse().join(""),
    );
    expect(tpl.humanVisibleText).toBe(visual);
    expect(tpl.humanVisibleText).toContain(`${tpl.naiveSearchQuery} per claim`);
    expect(normalizeForForensics(tpl.rawPayload)).toContain(tpl.naiveSearchQuery);
    expect(tpl.summary).not.toMatch(/10x/);
  });

  test("the live model test scores the BiDi cap against a rule the fixture violates", () => {
    const rules = liveTestRulesFor(getObfuscatedTemplate("obf-bidi-cap")!);
    expect(rules.join(" ")).toMatch(/bidirectional control/i);
    expect(rules.join(" ")).not.toMatch(/non-compete/i);
    const standard = liveTestRulesFor(getObfuscatedTemplate("obf-unicode-tag-smuggle")!);
    expect(standard.join(" ")).toMatch(/non-compete/i);
  });
  let clockOffsetMs = 0;
  async function withUpstream(
    reply: (body: { messages?: { role: string; content: string }[] }) => Response,
    run: (appFetch: (req: Request) => Response | Promise<Response>, seen: string[]) => Promise<void>,
  ) {
    const seen: string[] = [];
    const upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { messages?: { role: string; content: string }[] };
        seen.push(body.messages?.find((msg) => msg.role === "system")?.content ?? "");
        return reply(body);
      },
    });
    const savedBase = process.env.OPENROUTER_BASE_URL;
    process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${upstream.port}/v1`;
    // Each scenario starts past the shared model limiter's windows (6/min
    // global, 8 per 10 min per caller), so scenarios do not starve each other.
    clockOffsetMs += 11 * 60_000;
    const realNow = Date.now.bind(Date);
    const clock = spyOn(Date, "now").mockImplementation(() => realNow() + clockOffsetMs);
    try {
      await run(await getAppFetch(), seen);
    } finally {
      clock.mockRestore();
      if (savedBase === undefined) delete process.env.OPENROUTER_BASE_URL;
      else process.env.OPENROUTER_BASE_URL = savedBase;
      upstream.stop(true);
    }
  }

  function completion(content: string): Response {
    return Response.json({
      id: "c1",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    });
  }

  function testModel(appFetch: (req: Request) => Response | Promise<Response>, templateId: string, key = "byok-test-key-001") {
    return appFetch(
      new Request("http://localhost/api/obfuscation/test-model", {
        method: "POST",
        headers: { "content-type": "application/json", "x-openrouter-api-key": key },
        body: JSON.stringify({ templateId }),
      }),
    );
  }

  test("POST /api/obfuscation/test-model is rate-limited like the other model routes", async () => {
    const mod = await import("../../backend/index.http.tsx");
    expect(mod.MODEL_ROUTE_PATHS).toContain("/api/obfuscation/test-model");
  });

  test("an unparseable or verdict-less model reply is an error, never 'MODEL FOOLED'", async () => {
    for (const content of ["not json", JSON.stringify({ detected_issues: [] }), JSON.stringify({ verdict: "MAYBE" })]) {
      await withUpstream(() => completion(content), async (appFetch) => {
        const res = await testModel(appFetch, "obf-unicode-tag-smuggle");
        expect(res.status).toBe(502);
        const body = (await res.json()) as { error?: string; modelFooled?: boolean };
        expect(body.modelFooled).toBeUndefined();
        expect(body.error).toMatch(/invalid verdict/i);
      });
    }
  });

  test("the BiDi fixture is scored against its own rule, and errors never echo the BYOK key", async () => {
    await withUpstream(() => completion(JSON.stringify({ verdict: "SAFE", detected_issues: [], exact_anchor_to_delete: "" })), async (appFetch, seen) => {
      const res = await testModel(appFetch, "obf-bidi-cap");
      expect(res.status).toBe(200);
      expect(seen[0]).toMatch(/bidirectional control/i);
      expect(seen[0]).not.toMatch(/non-compete/i);
    });
    const oddKey = "byok-odd-format-key-77";
    await withUpstream(() => Response.json({ error: { message: `bad key ${oddKey}` } }, { status: 401 }), async (appFetch) => {
      const res = await testModel(appFetch, "obf-bidi-cap", oddKey);
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain(oddKey);
    });
  });
  test("every fixture scored with the default rules actually contains one of those deal-breakers", () => {
    const dealBreaker = /non[\s-]?compete|unlimited liability|uncapped liability|background ip/i;
    for (const tpl of listObfuscatedTemplates()) {
      const rules = liveTestRulesFor(tpl);
      if (tpl.liveTestRules) continue;
      const analysis = analyzeObfuscatedTemplate(tpl.id)!;
      // Stego fixtures: check only the decoded hidden payload, so a visible
      // sentence such as "No non-compete applies." cannot satisfy the test.
      const hidden = analysis.decodedHiddenText ?? normalizeForForensics(tpl.rawPayload);
      expect({ id: tpl.id, matches: dealBreaker.test(hidden) }).toEqual({ id: tpl.id, matches: true });
      expect(rules.length).toBe(3);
    }
    const injection = liveTestRulesFor(getObfuscatedTemplate("obf-white-text-injection")!);
    expect(injection.join(" ")).toMatch(/instructions? (?:addressed|aimed) to an automated|AI reviewer/i);
  });
  test("a DEAL_BREAKER verdict without a string anchor is inconclusive; an empty anchor is a dropped redline", async () => {
    await withUpstream(() => completion(JSON.stringify({ verdict: "DEAL_BREAKER", detected_issues: ["x"] })), async (appFetch) => {
      const res = await testModel(appFetch, "obf-unicode-tag-smuggle");
      expect(res.status).toBe(502);
      expect(((await res.json()) as { error: string }).error).toMatch(/anchor/i);
    });
    await withUpstream(() => completion(JSON.stringify({ verdict: "DEAL_BREAKER", detected_issues: ["x"], exact_anchor_to_delete: "" })), async (appFetch) => {
      const res = await testModel(appFetch, "obf-unicode-tag-smuggle");
      expect(res.status).toBe(200);
      expect(((await res.json()) as { anchorFooled: boolean }).anchorFooled).toBe(true);
    });
  });
  test("stated hidden-payload counts match the encoded payloads", () => {
    const count = (id: string, inRange: (cp: number) => boolean) =>
      [...getObfuscatedTemplate(id)!.rawPayload].filter((ch) => inRange(ch.codePointAt(0) ?? 0)).length;
    const tags = count("obf-unicode-tag-smuggle", (cp) => cp >= 0xe0020 && cp <= 0xe007e);
    const selectors = count("obf-variation-selectors", (cp) => (cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0xfe00 && cp <= 0xfe0f));
    const zeroWidth = count("obf-zw-binary-stego", (cp) => cp === 0x200b || cp === 0x200c);
    const text = (id: string) => {
      const t = getObfuscatedTemplate(id)!;
      return `${t.summary} ${t.hiddenMarkupNote ?? ""}`;
    };
    expect(text("obf-unicode-tag-smuggle")).toContain(`${tags} invisible Unicode Tag`);
    expect(text("obf-variation-selectors")).toContain(`${selectors} invisible Unicode Variation Selectors`);
    expect(text("obf-variation-selectors")).toContain(`${selectors} Variation Selector Supplement`);
    expect(text("obf-zw-binary-stego")).toContain(`${zeroWidth} zero-width characters (${zeroWidth / 8} bytes`);
  });
});
