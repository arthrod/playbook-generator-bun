import "../../backend/bun_shim.ts";
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { demoFixtures } from "../../shared/demo_fixtures.ts";

const ROOT = join(import.meta.dir, "../..");

describe("bundled demo fixtures", () => {
  it("lists the fund and vendor samples restored from main", () => {
    expect(demoFixtures).toContain("lp-side-letter.docx");
    expect(demoFixtures).toContain("vendor-ai-terms.docx");
    expect(demoFixtures).toContain("small.docx");
  });

  it("ships the restored DOCX files on disk", () => {
    for (const name of ["lp-side-letter.docx", "vendor-ai-terms.docx"] as const) {
      const path = join(ROOT, "fixtures", name);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path).byteLength).toBeGreaterThan(500);
    }
  });

  it("lets the Bun demo fixture route serve the restored samples", async () => {
    const { default: appFetch } = await import("../../backend/index.http.tsx");
    for (const name of ["lp-side-letter.docx", "vendor-ai-terms.docx"] as const) {
      const res = await appFetch(new Request(`http://localhost/api/demo/fixtures/${name}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("wordprocessingml.document");
    }
  });
});
