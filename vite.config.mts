import { demoFixtures } from "./shared/demo_fixtures";
import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  root: "frontend",
  oxc: { jsx: { runtime: "classic", pragma: "h", pragmaFrag: "Fragment" } },
  plugins: [tailwindcss(), {
    name: "frontend-entry-paths",
    generateBundle() {
      for (const name of demoFixtures) {
        this.emitFile({ type: "asset", fileName: `fixtures/${name}`, source: readFileSync(`fixtures/${name}`) });
      }
      for (const [name, source] of [
        ["preact", "preact/dist/preact.mjs"],
        ["hooks", "preact/hooks/dist/hooks.mjs"],
      ]) {
        this.emitFile({ type: "asset", fileName: `vendor/${name}.mjs`, source: readFileSync(`node_modules/${source}`) });
      }
    },
    transformIndexHtml: {
      order: "pre",
      handler: html => html
        .replace('https://esm.sh/preact@11.2.0"', '/vendor/preact.mjs"')
        .replace('"preact/": "https://esm.sh/preact@11.2.0/"', '"preact/hooks": "/vendor/hooks.mjs"')
        .replace('<script src="https://cdn.twind.style" crossorigin></script>', '')
        .replaceAll('="/frontend/', '="./'),
    },
  }],
  resolve: { alias: { "jubarte-wasm/node": "jubarte-wasm/web", "./obfuscation_lab.tsx": new URL("./frontend/inspection_lab.tsx", import.meta.url).pathname, "https://esm.sh/docx@9.5.1?bundle": "docx" } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rolldownOptions: {
      external: [/^preact(?:\/|$)/],
    },
  },
});
