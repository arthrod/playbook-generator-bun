import { readFileSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { assessPriorDraft } from "../src/review/prior-draft.ts";

async function main(): Promise<void> {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error(
      "Usage: bun run scripts/assess-prior-draft.ts <path/to/file.docx|file.pdf>",
    );
    process.exit(1);
  }

  const ext = extname(filePath).toLowerCase();
  let sourceKind: "docx" | "pdf";
  if (ext === ".docx") {
    sourceKind = "docx";
  } else if (ext === ".pdf") {
    sourceKind = "pdf";
  } else {
    console.error(
      `Unsupported file extension "${ext || "(none)"}". Expected .docx or .pdf.`,
    );
    process.exit(1);
  }

  // Only read inside the working directory: the CLI may be driven by an agent
  // whose arguments come from model output.
  const cwd = resolve(process.cwd());
  const fullPath = resolve(cwd, filePath);
  if (!fullPath.startsWith(cwd + sep)) {
    console.error(`Refusing "${filePath}": it resolves outside the working directory.`);
    process.exit(1);
  }

  let bytes: Uint8Array;
  try {
    const buf = readFileSync(fullPath);
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Failed to read file "${filePath}": ${message}`);
    process.exit(1);
  }

  try {
    const assessment = await assessPriorDraft(bytes, sourceKind);
    console.log(JSON.stringify(assessment, null, 2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Failed to assess prior draft "${filePath}": ${message}`);
    process.exit(1);
  }
}

await main();
