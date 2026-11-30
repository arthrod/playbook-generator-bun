import "../../backend/bun_shim.ts";
import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

it("serves TS and TSX and distinguishes invalid assets from missing files", async () => {
  const { serveFile } = await import("https://esm.town/v/std/utils/index.ts");
  const repoRoot = join(import.meta.dir, "../..");
  const directory = mkdtempSync(join(import.meta.dir, ".serve-file-"));
  const logError = spyOn(console, "error").mockImplementation(() => {});

  try {
    writeFileSync(join(directory, "valid.ts"), "export const value = <number>42;");
    writeFileSync(join(directory, "valid.tsx"), "export const view = <div />;");
    writeFileSync(join(directory, "invalid.ts"), "export const value = ;");

    const asset = (name: string) => `/${relative(repoRoot, join(directory, name))}`;
    const ts = await serveFile(asset("valid.ts"), import.meta.url);
    const tsx = await serveFile(asset("valid.tsx"), import.meta.url);
    const invalid = await serveFile(asset("invalid.ts"), import.meta.url);
    const missing = await serveFile(asset("missing.ts"), import.meta.url);

    expect([ts.status, tsx.status, invalid.status, missing.status]).toEqual([200, 200, 500, 404]);
    expect(await ts.text()).toContain("export const value = 42");
    expect(await tsx.text()).toContain('h("div", null)');
    expect(await invalid.text()).toBe("Internal Server Error");
    expect(logError).toHaveBeenCalledTimes(1);
  } finally {
    logError.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
