import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as jubarte from "jubarte-wasm/node";
import DocExtract from "@alexstep/doc-extract";
import { extractText as unpdfExtractText } from "unpdf";
import type { EditOp } from "../../shared/processing_types.ts";

const FIXTURES_DIR = join(import.meta.dir, "..", "..", "fixtures");

function readFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES_DIR, name)));
}

describe("jubarte-wasm/node, PDF extractors & fixtures/ smoke tests", () => {
  it("loads jubarte-wasm/node in Bun with wasm runtime", () => {
    const caps = JSON.parse(jubarte.capabilities()) as { runtime: string };
    expect(caps.runtime).toBe("wasm");
  });

  it("validates fixtures/small.docx as clean (0 changes, 0 comments, valid OOXML)", () => {
    const bytes = readFixture("small.docx");
    const snap = JSON.parse(jubarte.readJson(bytes)) as {
      paragraphs: Array<{ id: string; text: string }>;
    };
    expect(snap.paragraphs.length).toBeGreaterThanOrEqual(6);
    const fullText = snap.paragraphs.map((p) => p.text).join("\n");
    expect(fullText).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");
    expect(fullText).toContain("five (5) years");

    expect(JSON.parse(jubarte.listChanges(bytes)).length).toBe(0);
    expect(JSON.parse(jubarte.listComments(bytes)).length).toBe(0);
    expect(JSON.parse(jubarte.validateDocument(bytes)).length).toBe(0);
  });

  it("validates fixtures/counterparty-redlined.docx has >=2 changes and >=2 comments by Counterparty Counsel", () => {
    const bytes = readFixture("counterparty-redlined.docx");
    const changes = JSON.parse(jubarte.listChanges(bytes)) as Array<{
      author?: string;
    }>;
    const comments = JSON.parse(jubarte.listComments(bytes)) as Array<{
      author: string;
    }>;
    expect(changes.length).toBeGreaterThanOrEqual(2);
    expect(comments.length).toBeGreaterThanOrEqual(2);
    for (const ch of changes) {
      expect(ch.author).toBe("Counterparty Counsel");
    }
    for (const cm of comments) {
      expect(cm.author).toBe("Counterparty Counsel");
    }
    expect(JSON.parse(jubarte.validateDocument(bytes)).length).toBe(0);

    // Verify existing_revisions: "keep" preserves counterparty changes when adding a comment
    const snap = JSON.parse(jubarte.readJson(bytes)) as {
      paragraphs: Array<{ id: string; text: string }>;
    };
    const p4 = snap.paragraphs.find((p) => p.text.includes("protective order"));
    expect(p4).toBeDefined();
    const out = jubarte.applyEditPlan(
      bytes,
      JSON.stringify({
        schema_version: 1,
        author: "Playbook Reviewer",
        existing_revisions: "keep",
        operations: [
          {
            kind: "comment",
            paragraph: p4!.id,
            find: "protective order",
            text: "Acknowledged prior counterparty redlines.",
          },
        ],
      }),
    );
    try {
      expect(out.ok).toBe(true);
      expect(out.redline).toBeDefined();
      const keptChanges = JSON.parse(
        jubarte.listChanges(new Uint8Array(out.redline!)),
      ) as Array<{ author?: string }>;
      expect(keptChanges.length).toBeGreaterThanOrEqual(changes.length);
    } finally {
      out.free();
    }
  });

  it("validates fixtures/non-agreement-legal.docx and fixtures/not-legal.docx", () => {
    const legalMemo = readFixture("non-agreement-legal.docx");
    const memoSnap = JSON.parse(jubarte.readJson(legalMemo)) as {
      paragraphs: Array<{ text: string }>;
    };
    expect(memoSnap.paragraphs.length).toBeGreaterThanOrEqual(3);
    expect(memoSnap.paragraphs.map((p) => p.text).join("\n")).toContain(
      "Lanham Act",
    );
    expect(JSON.parse(jubarte.validateDocument(legalMemo)).length).toBe(0);

    const notLegal = readFixture("not-legal.docx");
    const recipeSnap = JSON.parse(jubarte.readJson(notLegal)) as {
      paragraphs: Array<{ text: string }>;
    };
    expect(recipeSnap.paragraphs.length).toBeGreaterThanOrEqual(3);
    expect(recipeSnap.paragraphs.map((p) => p.text).join("\n")).toContain(
      "Chocolate Cake",
    );
    expect(JSON.parse(jubarte.validateDocument(notLegal)).length).toBe(0);
  });

  it(
    "extracts text from fixtures/text.pdf and empty text from fixtures/scanned.pdf using unpdf",
    async () => {
      const textPdfBytes = readFixture("text.pdf");
      const scannedPdfBytes = readFixture("scanned.pdf");

      const unpdfText = await unpdfExtractText(new Uint8Array(textPdfBytes), {
        mergePages: true,
      });
      expect(unpdfText.text).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");
      expect(unpdfText.text).toContain("Delaware");

      const unpdfScanned = await unpdfExtractText(
        new Uint8Array(scannedPdfBytes),
        { mergePages: true },
      );
      expect(unpdfScanned.text.trim()).toBe("");
    },
    15_000,
  );

  it(
    "extracts text from fixtures/text.pdf and empty text from fixtures/scanned.pdf using @alexstep/doc-extract",
    async () => {
      const textPdfBytes = readFixture("text.pdf");
      const scannedPdfBytes = readFixture("scanned.pdf");

      const docExtractText = await DocExtract.extractText(
        Buffer.from(textPdfBytes),
        "pdf",
      );
      expect(docExtractText).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");
      expect(docExtractText).toContain("Delaware");

      const docExtractScanned = await DocExtract.extractText(
        Buffer.from(scannedPdfBytes),
        "pdf",
      );
      expect(docExtractScanned.trim()).toBe("");
    },
    15_000,
  );

  it("applies fixtures/expected-ops.json cleanly to fixtures/small.docx producing valid redlined DOCX", () => {
    const smallBytes = readFixture("small.docx");
    const snap = JSON.parse(jubarte.readJson(smallBytes)) as {
      paragraphs: Array<{ id: string; text: string }>;
    };
    const paraMap = new Map(snap.paragraphs.map((p) => [p.id, p.text]));

    const ops = JSON.parse(
      readFileSync(join(FIXTURES_DIR, "expected-ops.json"), "utf8"),
    ) as EditOp[];
    expect(ops.length).toBeGreaterThanOrEqual(3);

    for (const op of ops) {
      const text = paraMap.get(op.paragraphId);
      expect(text).toBeDefined();
      const first = text!.indexOf(op.anchor);
      const last = text!.lastIndexOf(op.anchor);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first).toBe(last); // exact-once anchor
    }

    const plan = {
      schema_version: 1,
      author: "Playbook Reviewer",
      operations: ops.map((op) => {
        if (op.op === "replace") {
          return {
            kind: "replace",
            paragraph: op.paragraphId,
            find: op.anchor,
            replacement: op.newText ?? "",
            ...(op.comment_in_redline ? { comment: op.comment_in_redline } : {}),
          };
        }
        if (op.op === "insert") {
          return {
            kind: "insert",
            paragraph: op.paragraphId,
            after: op.anchor,
            text: op.newText ?? "",
            ...(op.comment_in_redline ? { comment: op.comment_in_redline } : {}),
          };
        }
        if (op.op === "delete") {
          return {
            kind: "delete",
            paragraph: op.paragraphId,
            find: op.anchor,
            ...(op.comment_in_redline ? { comment: op.comment_in_redline } : {}),
          };
        }
        return {
          kind: "comment",
          paragraph: op.paragraphId,
          find: op.anchor,
          text: op.comment_in_redline ?? "",
        };
      }),
    };

    const out = jubarte.applyEditPlan(smallBytes, JSON.stringify(plan));
    try {
      expect(out.ok).toBe(true);
      expect(out.redline).toBeDefined();
      const redlineBytes = new Uint8Array(out.redline!);
      expect(redlineBytes.byteLength).toBeGreaterThan(0);
      expect(JSON.parse(jubarte.validateDocument(redlineBytes)).length).toBe(0);
      expect(JSON.parse(jubarte.listChanges(redlineBytes)).length).toBeGreaterThanOrEqual(2);
      // 2 of 3 ops carry external comment_in_redline; the clean replace op has null comment_in_redline
      expect(JSON.parse(jubarte.listComments(redlineBytes)).length).toBe(2);
    } finally {
      out.free();
    }
  });
});
