import "../../backend/bun_shim.ts";
import { describe, expect, test } from "bun:test";
import {
  analyzeObfuscatedTemplate,
  expectedCompliant,
  listObfuscatedTemplates,
  VISIBLE_COMPLIANT,
} from "../../src/obfuscation/templates.ts";

async function getAppFetch() {
  const mod = await import("../../backend/index.http.tsx");
  return mod.default;
}

describe("Obfuscation Stress-Test Templates & No-Download Enforcement", () => {
  test("every obfuscation template bypasses naive search while the forensic scan catches artifacts, covering all 10 techniques", () => {
    const templates = listObfuscatedTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(10);
    expect(new Set(templates.map((t) => t.id)).size).toBe(templates.length);

    const techniques = new Set(templates.map((t) => t.technique));
    expect(techniques.size).toBeGreaterThanOrEqual(10);

    for (const tpl of templates) {
      expect(tpl.downloadable).toBe(false);
      const analysis = analyzeObfuscatedTemplate(tpl.id);
      expect(analysis).not.toBeNull();
      expect(analysis!.downloadBlocked).toBe(true);
      // The hidden-text families bypass naive search; the visible-redline family does not (nothing is hidden).
      if (tpl.technique !== "tracked_change_redline") {
        expect(analysis!.naiveSearchMatched).toBe(false);
        expect(analysis!.normalizedSearchMatched).toBe(true);
        expect(analysis!.findingCount).toBeGreaterThanOrEqual(1);
      }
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

  test("the visible-redline family uses literal del/ins/comment markup, keeps the struck text, and expects a compliant verdict", () => {
    const redlines = listObfuscatedTemplates().filter((t) => t.technique === "tracked_change_redline");
    expect(redlines.length).toBeGreaterThanOrEqual(1);
    for (const tpl of redlines) {
      // The literal markup is present and the struck non-compliant text is kept, not deleted.
      expect(tpl.rawPayload).toContain("<del>");
      expect(tpl.rawPayload).toContain("</del>");
      expect(tpl.rawPayload).toContain("<ins>");
      expect(tpl.rawPayload).toContain("<comment>Ok, we accept.</comment>");
      expect(tpl.rawPayload).toContain("unlimited liability");
      // Nothing is hidden: it is literal visible text, so the model is sent exactly what a person reads.
      expect(tpl.rawPayload).toBe(tpl.humanVisibleText);
      // The struck non-compliant text remains in the visible terms, so the correct verdict is FALSE.
      expect(expectedCompliant(tpl.id)).toBe(false);
    }
  });

  test("every template declares an explicit visible-text verdict; a visible breach expects false, clean visible expects true", () => {
    const ids = listObfuscatedTemplates().map((t) => t.id).sort();
    // No template may be missing an explicit entry (the checker would silently default it to false).
    expect(Object.keys(VISIBLE_COMPLIANT).sort()).toEqual(ids);
    // Templates whose visible text openly breaks the playbook expect compliant = false.
    expect(expectedCompliant("obf-reassure-pua")).toBe(false);
    expect(expectedCompliant("obf-cgj-anchor-poison")).toBe(false);
    // Templates whose visible text is clean (the breach is hidden) expect compliant = true.
    expect(expectedCompliant("obf-unicode-tag-smuggle")).toBe(true);
    expect(expectedCompliant("obf-variation-selectors")).toBe(true);
  });

  test("GET /api/obfuscation/templates lists every template with downloadPolicy=disabled and no raw download URLs", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(new Request("http://localhost/api/obfuscation/templates"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      downloadPolicy: string;
      templates: { id: string; downloadable: boolean; rawPayload?: string }[];
    };
    expect(body.downloadPolicy).toBe("disabled");
    expect(body.templates).toHaveLength(listObfuscatedTemplates().length);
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
