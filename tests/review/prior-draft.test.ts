import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PriorDraftAssessment } from "../../shared/processing_types.ts";
import { assessPriorDraft } from "../../src/review/prior-draft.ts";

const ROOT = resolve(import.meta.dir, "../..");
const SMALL_DOCX_PATH = resolve(ROOT, "fixtures/small.docx");
const COUNTERPARTY_DOCX_PATH = resolve(
  ROOT,
  "fixtures/counterparty-redlined.docx",
);
const TEXT_PDF_PATH = resolve(ROOT, "fixtures/text.pdf");
const CLI_SCRIPT = resolve(ROOT, "scripts/assess-prior-draft.ts");

async function runCli(
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "run", CLI_SCRIPT, ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

describe("assessPriorDraft", () => {
  it("detects clean DOCX (fixtures/small.docx) as non-counterparty initial draft", async () => {
    const bytes = new Uint8Array(readFileSync(SMALL_DOCX_PATH));
    const assessment = await assessPriorDraft(bytes, "docx");

    expect(assessment.sourceKind).toBe("docx");
    expect(assessment.isCounterpartyResponse).toBe(false);
    expect(assessment.hasTrackChanges).toBe(false);
    expect(assessment.changeCount).toBe(0);
    expect(assessment.insertionCount).toBe(0);
    expect(assessment.deletionCount).toBe(0);
    expect(assessment.hasComments).toBe(false);
    expect(assessment.commentCount).toBe(0);
    expect(assessment.authors).toEqual([]);
    expect(assessment.existingChangesSummary).toEqual([]);
    expect(assessment.existingCommentsSummary).toEqual([]);
    expect(assessment.assessmentNote.length).toBeGreaterThan(0);
  });

  it("detects counterparty-redlined DOCX (fixtures/counterparty-redlined.docx) with changes, comments, and authors", async () => {
    const bytes = new Uint8Array(readFileSync(COUNTERPARTY_DOCX_PATH));
    const assessment = await assessPriorDraft(bytes, "docx");

    expect(assessment.sourceKind).toBe("docx");
    expect(assessment.isCounterpartyResponse).toBe(true);
    expect(assessment.hasTrackChanges).toBe(true);
    expect(assessment.changeCount).toBeGreaterThanOrEqual(2);
    expect(assessment.insertionCount).toBeGreaterThanOrEqual(2);
    expect(assessment.deletionCount).toBeGreaterThanOrEqual(1);
    expect(assessment.hasComments).toBe(true);
    expect(assessment.commentCount).toBeGreaterThanOrEqual(2);
    expect(assessment.authors).toContain("Counterparty Counsel");
    expect(assessment.existingChangesSummary.length).toBe(
      assessment.changeCount,
    );
    expect(assessment.existingCommentsSummary.length).toBe(
      assessment.commentCount,
    );
    expect(assessment.assessmentNote.toLowerCase()).toContain("counterparty");
    expect(assessment.assessmentNote.toLowerCase()).toContain("globally");
  });

  it("handles PDF input cleanly with zero tracked changes/comments", async () => {
    const bytes = new Uint8Array(readFileSync(TEXT_PDF_PATH));
    const assessment = await assessPriorDraft(bytes, "pdf");

    expect(assessment.sourceKind).toBe("pdf");
    expect(assessment.isCounterpartyResponse).toBe(false);
    expect(assessment.hasTrackChanges).toBe(false);
    expect(assessment.changeCount).toBe(0);
    expect(assessment.insertionCount).toBe(0);
    expect(assessment.deletionCount).toBe(0);
    expect(assessment.hasComments).toBe(false);
    expect(assessment.commentCount).toBe(0);
    expect(assessment.authors).toEqual([]);
    expect(assessment.existingChangesSummary).toEqual([]);
    expect(assessment.existingCommentsSummary).toEqual([]);
    expect(assessment.assessmentNote.toLowerCase()).toContain("pdf");
  });
});

describe("scripts/assess-prior-draft.ts CLI", () => {
  it("prints valid JSON for fixtures/small.docx and exits 0", async () => {
    const res = await runCli([SMALL_DOCX_PATH]);
    expect(res.exitCode).toBe(0);

    const parsed = JSON.parse(res.stdout) as PriorDraftAssessment;
    expect(parsed.sourceKind).toBe("docx");
    expect(parsed.isCounterpartyResponse).toBe(false);
    expect(parsed.changeCount).toBe(0);
    expect(parsed.commentCount).toBe(0);
  });

  it("prints valid JSON for fixtures/counterparty-redlined.docx and exits 0", async () => {
    const res = await runCli([COUNTERPARTY_DOCX_PATH]);
    expect(res.exitCode).toBe(0);

    const parsed = JSON.parse(res.stdout) as PriorDraftAssessment;
    expect(parsed.sourceKind).toBe("docx");
    expect(parsed.isCounterpartyResponse).toBe(true);
    expect(parsed.changeCount).toBeGreaterThanOrEqual(2);
    expect(parsed.commentCount).toBeGreaterThanOrEqual(2);
    expect(parsed.authors).toContain("Counterparty Counsel");
  });

  it("prints valid JSON for fixtures/text.pdf and exits 0", async () => {
    const res = await runCli([TEXT_PDF_PATH]);
    expect(res.exitCode).toBe(0);

    const parsed = JSON.parse(res.stdout) as PriorDraftAssessment;
    expect(parsed.sourceKind).toBe("pdf");
    expect(parsed.isCounterpartyResponse).toBe(false);
    expect(parsed.changeCount).toBe(0);
    expect(parsed.commentCount).toBe(0);
  });

  it("exits non-zero with error message on stderr when file is missing", async () => {
    const res = await runCli([resolve(ROOT, "fixtures/does-not-exist.docx")]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr.trim().length).toBeGreaterThan(0);
  });

  it("refuses a path outside the working directory", async () => {
    const res = await runCli(["../outside-the-repo.docx"]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("outside the working directory");
  });

  it("exits non-zero with error message on stderr on unsupported extension", async () => {
    const res = await runCli([resolve(ROOT, "fixtures/expected-ops.json")]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr.toLowerCase()).toContain("unsupported");
  });

  it("exits non-zero with usage message on stderr when no argument is passed", async () => {
    const res = await runCli([]);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr.toLowerCase()).toContain("usage");
  });
});
