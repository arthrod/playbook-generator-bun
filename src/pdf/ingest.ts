import DocExtract from "@alexstep/doc-extract";
import { extractText as unpdfExtractText } from "unpdf";
import type { DocxEngine, PdfIngest } from "../../shared/processing_types.ts";
import { createDocxEngine } from "../docx/engine.ts";

export class PdfNoTextError extends Error {
  readonly code = "PDF_NO_TEXT" as const;

  constructor(
    message = "PDF_NO_TEXT: PDF contains no extractable text layer (scanned or image-only PDF).",
  ) {
    super(message);
    this.name = "PdfNoTextError";
  }
}

export interface PdfTextExtractors {
  primary?: (bytes: Uint8Array) => Promise<string>;
  fallback?: (bytes: Uint8Array) => Promise<string>;
}

const RECONSTRUCTED_WARNING =
  "Document was reconstructed from PDF; original layout and native track-changes fidelity may differ.";

async function defaultPrimaryExtractor(bytes: Uint8Array): Promise<string> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return DocExtract.extractText(buf, "pdf");
}

async function defaultFallbackExtractor(bytes: Uint8Array): Promise<string> {
  // Copy bytes so PDF.js cannot detach the caller's underlying ArrayBuffer.
  const copy = new Uint8Array(bytes);
  const result = await unpdfExtractText(copy, { mergePages: true });
  return result.text ?? "";
}

export function normalizeExtractedPdfTextToMarkdown(text: string): string {
  const cleaned = text
    .replace(/\f/g, "\n\n")
    .replace(/[\u0000-\u0008\u000B\u000E-\u001F]/g, "")
    .replace(/\r\n?/g, "\n");

  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    // CommonMark backslash escapes keep ASCII punctuation literal, including CriticMarkup delimiters.
    .map((line) => line.replace(/[!-\/:-@\[-`{-~]/g, "\\$&"));

  return lines.join("\n\n");
}

export class DefaultPdfIngest implements PdfIngest {
  private readonly docxEngine: DocxEngine;
  private readonly primary: (bytes: Uint8Array) => Promise<string>;
  private readonly fallback: (bytes: Uint8Array) => Promise<string>;

  constructor(
    docxEngine: DocxEngine = createDocxEngine(),
    extractors?: PdfTextExtractors,
  ) {
    this.docxEngine = docxEngine;
    this.primary = extractors?.primary ?? defaultPrimaryExtractor;
    this.fallback = extractors?.fallback ?? defaultFallbackExtractor;
  }

  async pdfToDocx(
    bytes: Uint8Array,
  ): Promise<{ docx: Uint8Array; warnings: string[] }> {
    if (bytes.byteLength === 0) {
      throw new PdfNoTextError("PDF file is empty and contains no extractable text.");
    }

    let extracted = "";
    try {
      extracted = await this.primary(bytes);
    } catch {
      extracted = "";
    }

    if (extracted.trim().length === 0) {
      try {
        extracted = await this.fallback(bytes);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new PdfNoTextError(
          `PDF contains no extractable text (fallback failed: ${reason}).`,
        );
      }
    }

    if (extracted.trim().length === 0) {
      throw new PdfNoTextError();
    }

    const markdown = normalizeExtractedPdfTextToMarkdown(extracted);
    if (markdown.trim().length === 0) {
      throw new PdfNoTextError();
    }

    const docx = await this.docxEngine.markdownToDocx(markdown);
    return {
      docx,
      warnings: [RECONSTRUCTED_WARNING],
    };
  }
}

export function createPdfIngest(
  docxEngine: DocxEngine = createDocxEngine(),
  extractors?: PdfTextExtractors,
): PdfIngest {
  return new DefaultPdfIngest(docxEngine, extractors);
}
