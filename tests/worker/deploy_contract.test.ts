import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("Worker deploy contract", () => {
  const wrangler = read("wrangler.jsonc");
  const workerIndex = read("worker/index.ts");

  it("uses the container-less Worker entry, not the container Worker", () => {
    expect(wrangler).toContain('"main": "worker/index.ts"');
    expect(wrangler).not.toContain("cloudflare/worker.ts");
    expect(wrangler).not.toContain("PlaybookDemoContainer");
    expect(wrangler).not.toContain('"containers"');
  });

  it("keeps the live D1 database id and AI binding", () => {
    expect(wrangler).toContain('"database_id": "b33997cd-712e-437b-be20-6c2c2a7a58ac"');
    expect(wrangler).toContain('"binding": "DB"');
    expect(wrangler).toContain('"ai": { "binding": "AI" }');
    expect(wrangler).toContain('"binding": "ASSETS"');
  });

  it("keeps both custom domains from main", () => {
    expect(wrangler).toContain('"pattern": "playbooks.arthur.law"');
    expect(wrangler).toContain('"pattern": "www.playbooks.arthur.law"');
    expect(wrangler).toContain('"custom_domain": true');
  });

  it("exports ModelGateway from the Worker entry", () => {
    expect(workerIndex).toContain('export { ModelGateway } from "./model_gateway"');
    expect(read("worker/model_gateway.ts")).toContain("export class ModelGateway");
  });
});
