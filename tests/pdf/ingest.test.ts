import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as jubarte from "jubarte-wasm/node";
import { createDocxEngine } from "../../src/docx/engine.ts";
import {
  createPdfIngest,
  normalizeExtractedPdfTextToMarkdown,
  PdfNoTextError,
} from "../../src/pdf/ingest.ts";

const ROOT = resolve(import.meta.dir, "../..");
const TEXT_PDF = new Uint8Array(
  readFileSync(resolve(ROOT, "fixtures/text.pdf")),
);
const SCANNED_PDF = new Uint8Array(
  readFileSync(resolve(ROOT, "fixtures/scanned.pdf")),
);

describe("PDF Ingest", () => {
  const docxEngine = createDocxEngine();
  const pdfIngest = createPdfIngest(docxEngine);

  it("normalizes extracted PDF text into double-newline Markdown paragraphs", () => {
    const raw = "TITLE\r\n\r\nFirst line\n\fSecond page\u0000 line\n   \nThird line";
    const md = normalizeExtractedPdfTextToMarkdown(raw);
    expect(md).toBe("TITLE\n\nFirst line\n\nSecond page line\n\nThird line");
  });

  it("preserves literal Markdown and CriticMarkup in reconstructed DOCX text", async () => {
    const lines = [
      "# Contract terms",
      "Use code *X* verbatim. {++Added++} {--Removed--} {==Marked==}{>>note<<}",
      "[reference](https://example.test) \\ path &copy;",
    ];
    const ingest = createPdfIngest(docxEngine, {
      primary: async () => lines.join("\n"),
    });

    const { docx } = await ingest.pdfToDocx(TEXT_PDF);
    const paragraphs = await docxEngine.readParagraphs(docx);
    expect(paragraphs.map((p) => p.text)).toEqual(lines);
    expect(await docxEngine.listChanges(docx)).toEqual([]);
    expect(await docxEngine.listComments(docx)).toEqual([]);
  });

  it("reconstructs fixtures/text.pdf into a valid DOCX with expected NDA text and reconstructed warning", async () => {
    const { docx, warnings } = await pdfIngest.pdfToDocx(TEXT_PDF);

    expect(docx.byteLength).toBeGreaterThan(0);
    expect(
      warnings.some((w) => w.toLowerCase().includes("reconstructed")),
    ).toBe(true);

    const validationIssues = JSON.parse(
      jubarte.validateDocument(docx),
    ) as unknown[];
    expect(validationIssues).toEqual([]);

    const paragraphs = await docxEngine.readParagraphs(docx);
    expect(paragraphs.length).toBeGreaterThanOrEqual(6);

    const fullText = paragraphs.map((p) => p.text).join("\n");
    expect(fullText).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");
    expect(fullText).toContain("five (5) years");
    expect(fullText).toContain("Delaware");
  });

  it("throws PdfNoTextError (code === PDF_NO_TEXT) on fixtures/scanned.pdf", async () => {
    let caught: unknown;
    try {
      await pdfIngest.pdfToDocx(SCANNED_PDF);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PdfNoTextError);
    expect((caught as PdfNoTextError).code).toBe("PDF_NO_TEXT");
  });

  it("throws PdfNoTextError on empty byte buffer", async () => {
    let caught: unknown;
    try {
      await pdfIngest.pdfToDocx(new Uint8Array(0));
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PdfNoTextError);
    expect((caught as PdfNoTextError).code).toBe("PDF_NO_TEXT");
  });

  it("falls back to unpdf when primary extractor throws", async () => {
    let primaryCalled = false;
    const ingestWithFailingPrimary = createPdfIngest(docxEngine, {
      primary: async () => {
        primaryCalled = true;
        throw new Error("Simulated primary extractor failure");
      },
    });

    const { docx, warnings } =
      await ingestWithFailingPrimary.pdfToDocx(TEXT_PDF);
    expect(primaryCalled).toBe(true);
    expect(docx.byteLength).toBeGreaterThan(0);
    expect(
      warnings.some((w) => w.toLowerCase().includes("reconstructed")),
    ).toBe(true);

    const paragraphs = await docxEngine.readParagraphs(docx);
    const fullText = paragraphs.map((p) => p.text).join("\n");
    expect(fullText).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");
    expect(fullText).toContain("Delaware");
  });

  it("falls back to unpdf when primary extractor returns whitespace-only text", async () => {
    const ingestWithEmptyPrimary = createPdfIngest(docxEngine, {
      primary: async () => "   \n\t  ",
    });

    const { docx, warnings } = await ingestWithEmptyPrimary.pdfToDocx(TEXT_PDF);
    expect(docx.byteLength).toBeGreaterThan(0);
    expect(
      warnings.some((w) => w.toLowerCase().includes("reconstructed")),
    ).toBe(true);

    const paragraphs = await docxEngine.readParagraphs(docx);
    expect(paragraphs.length).toBeGreaterThanOrEqual(6);
  });
});
