/**
 * Aggregate coverage gate for CI.
 *
 * Bun's `coverageThreshold` is applied per file, which would fail on any
 * legacy module with few tests. This gate enforces the project-wide totals
 * instead, read from an lcov report, and exits non-zero below the minimums.
 * The default floor (35%) holds on every layer of the stack; the top of the
 * stack, where the suite is complete, passes stricter flags in test:ci.
 *
 * Usage: bun scripts/coverage-gate.ts <lcov.info> [--lines 0.35] [--functions 0.35]
 */
import { readFileSync } from "node:fs";

export interface CoverageTotals {
  linesFound: number;
  linesHit: number;
  functionsFound: number;
  functionsHit: number;
}

/** Sums the LF/LH/FNF/FNH records of every file in an lcov report. */
export function sumLcov(lcov: string): CoverageTotals {
  const totals: CoverageTotals = { linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0 };
  for (const raw of lcov.split("\n")) {
    const line = raw.trim();
    const sep = line.indexOf(":");
    if (sep === -1) continue;
    const value = Number(line.slice(sep + 1));
    if (!Number.isFinite(value)) continue;
    switch (line.slice(0, sep)) {
      case "LF": totals.linesFound += value; break;
      case "LH": totals.linesHit += value; break;
      case "FNF": totals.functionsFound += value; break;
      case "FNH": totals.functionsHit += value; break;
    }
  }
  return totals;
}

/** Ratio of hit to found, treating an empty denominator as fully covered. */
export function ratio(hit: number, found: number): number {
  return found === 0 ? 1 : hit / found;
}

function readFlag(args: string[], name: string, fallback: number): number {
  const i = args.indexOf(name);
  const value = i === -1 ? undefined : Number(args[i + 1]);
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const path = args[0];
  if (!path) {
    console.error("usage: bun scripts/coverage-gate.ts <lcov.info> [--lines N] [--functions N]");
    process.exit(2);
  }
  const minLines = readFlag(args, "--lines", 0.35);
  const minFunctions = readFlag(args, "--functions", 0.35);
  const totals = sumLcov(readFileSync(path, "utf8"));
  const lines = ratio(totals.linesHit, totals.linesFound);
  const functions = ratio(totals.functionsHit, totals.functionsFound);
  const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
  console.log(`coverage: lines ${pct(lines)} (min ${pct(minLines)}), functions ${pct(functions)} (min ${pct(minFunctions)})`);
  if (lines < minLines || functions < minFunctions) {
    console.error("coverage gate FAILED");
    process.exit(1);
  }
}
