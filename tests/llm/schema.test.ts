import { describe, expect, it } from "bun:test";
import {
  CLASSIFICATION_SCHEMA,
  EDIT_OPS_SCHEMA,
  SUMMARY_SCHEMA,
  validateStrictJsonSchema,
} from "../../src/llm/schema.ts";
import { ELICIT_BRIEF_SCHEMA, EXTRACT_SCHEMA } from "../../shared/catalog.ts";
import { COUNTER_SCHEMA } from "../../shared/counter.ts";

describe("Strict OpenAI/OpenRouter JSON schemas (src/llm/schema.ts)", () => {
  it("the schemas backend/llm.ts sends also pass strict validation", () => {
    expect(validateStrictJsonSchema(EXTRACT_SCHEMA)).toEqual([]);
    expect(validateStrictJsonSchema(ELICIT_BRIEF_SCHEMA)).toEqual([]);
    expect(validateStrictJsonSchema(COUNTER_SCHEMA)).toEqual([]);
  });

  it("CLASSIFICATION_SCHEMA passes recursive strict validation", () => {
    expect(CLASSIFICATION_SCHEMA.name).toBe("DocumentClassification");
    expect(CLASSIFICATION_SCHEMA.strict).toBe(true);
    expect(validateStrictJsonSchema(CLASSIFICATION_SCHEMA)).toEqual([]);
  });

  it("EDIT_OPS_SCHEMA passes recursive strict validation including nested item object", () => {
    expect(EDIT_OPS_SCHEMA.name).toBe("EditOpsResponse");
    expect(EDIT_OPS_SCHEMA.strict).toBe(true);
    expect(validateStrictJsonSchema(EDIT_OPS_SCHEMA)).toEqual([]);
  });

  it("SUMMARY_SCHEMA passes recursive strict validation", () => {
    expect(SUMMARY_SCHEMA.name).toBe("ReviewSummary");
    expect(SUMMARY_SCHEMA.strict).toBe(true);
    expect(validateStrictJsonSchema(SUMMARY_SCHEMA)).toEqual([]);
  });

  it("validateStrictJsonSchema catches missing strict, missing additionalProperties: false, and required mismatches", () => {
    const broken = {
      name: "BrokenSchema",
      strict: false,
      schema: {
        type: "object",
        additionalProperties: true,
        required: ["a", "extra"],
        properties: {
          a: { type: "string" },
          b: {
            type: "array",
            items: {
              type: "object",
              required: ["nestedA"],
              properties: {
                nestedA: { type: "string" },
                nestedB: { type: "number" },
              },
            },
          },
        },
      },
    };

    const errors = validateStrictJsonSchema(broken);
    expect(errors.length).toBeGreaterThanOrEqual(5);
    expect(errors.some((e) => e.includes("strict: true"))).toBe(true);
    expect(errors.some((e) => e.includes("additionalProperties: false"))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes("missing from required"))).toBe(true);
    expect(errors.some((e) => e.includes("not defined in properties"))).toBe(
      true,
    );
    expect(errors.some((e) => e.includes("nestedB"))).toBe(true);
  });
});
