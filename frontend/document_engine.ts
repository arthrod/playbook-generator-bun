import init from "jubarte-wasm/web";
import { createDocxEngine } from "../src/docx/engine";

export async function loadDocumentEngine() {
  await init();
  return createDocxEngine();
}
