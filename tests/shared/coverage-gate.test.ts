import { describe, expect, it } from "bun:test";
import { ratio, sumLcov } from "../../scripts/coverage-gate.ts";

describe("scripts/coverage-gate.ts", () => {
  it("sums lcov totals across files", () => {
    const lcov = [
      "SF:a.ts", "FNF:4", "FNH:3", "LF:10", "LH:8", "end_of_record",
      "SF:b.ts", "FNF:2", "FNH:0", "LF:10", "LH:2", "end_of_record",
    ].join("\n");
    expect(sumLcov(lcov)).toEqual({ linesFound: 20, linesHit: 10, functionsFound: 6, functionsHit: 3 });
  });

  it("treats an empty denominator as fully covered", () => {
    expect(ratio(0, 0)).toBe(1);
    expect(ratio(1, 4)).toBe(0.25);
  });
});
