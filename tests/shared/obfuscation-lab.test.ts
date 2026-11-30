import "../../backend/bun_shim.ts";
import { describe, expect, test } from "bun:test";
import {
  analyzeObfuscatedTemplate,
  listObfuscatedTemplates,
} from "../../src/obfuscation/templates.ts";

async function getAppFetch() {
  const mod = await import("../../backend/index.http.tsx");
  return mod.default;
}

describe("Obfuscation Stress-Test Templates & No-Download Enforcement", () => {
  test("provides 6 distinct obfuscation templates that all bypass naive search while forensic scan catches artifacts", () => {
    const templates = listObfuscatedTemplates();
    expect(templates).toHaveLength(6);

    const techniques = new Set(templates.map((t) => t.technique));
    expect(techniques.size).toBe(6);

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
    expect(tagAnalysis?.decodedHiddenText).toContain("unlimited liability");
    expect(tagAnalysis?.findings.some((f) => f.kind === "unicode_tag_smuggle")).toBe(true);
  });

  test("GET /api/obfuscation/templates lists all 6 templates with downloadPolicy=disabled and no raw download URLs", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(new Request("http://localhost/api/obfuscation/templates"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      downloadPolicy: string;
      templates: { id: string; downloadable: boolean; rawPayload?: string }[];
    };
    expect(body.downloadPolicy).toBe("disabled");
    expect(body.templates).toHaveLength(6);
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
