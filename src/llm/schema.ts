export interface StrictJsonSchemaWrapper {
  readonly name: string;
  readonly strict: true;
  readonly schema: Record<string, unknown>;
}

export const CLASSIFICATION_SCHEMA: StrictJsonSchemaWrapper = {
  name: "DocumentClassification",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "category",
      "matched_playbook_id",
      "detected_document_type",
      "confidence",
      "rationale",
    ],
    properties: {
      category: {
        type: "string",
        enum: [
          "matched_playbook",
          "other_agreement",
          "other_legal_document",
          "not_a_legal_document",
        ],
      },
      matched_playbook_id: {
        type: ["string", "null"],
      },
      detected_document_type: {
        type: "string",
      },
      confidence: {
        type: "number",
      },
      rationale: {
        type: "string",
      },
    },
  },
};

export const EDIT_OPS_SCHEMA: StrictJsonSchemaWrapper = {
  name: "EditOpsResponse",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["ops"],
    properties: {
      ops: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "op",
            "paragraphId",
            "anchor",
            "newText",
            "internal_comment",
            "comment_in_redline",
            "ruleId",
          ],
          properties: {
            op: {
              type: "string",
              enum: ["replace", "insert", "delete", "comment"],
            },
            paragraphId: {
              type: "string",
            },
            anchor: {
              type: "string",
            },
            newText: {
              type: ["string", "null"],
            },
            internal_comment: {
              type: "string",
            },
            comment_in_redline: {
              type: ["string", "null"],
            },
            ruleId: {
              type: ["string", "null"],
            },
          },
        },
      },
    },
  },
};

export const SUMMARY_SCHEMA: StrictJsonSchemaWrapper = {
  name: "ReviewSummary",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["general_comment"],
    properties: {
      general_comment: {
        type: "string",
      },
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObjectSchemaNode(node: Record<string, unknown>): boolean {
  if (node.type === "object") return true;
  if (Array.isArray(node.type) && node.type.includes("object")) return true;
  if (node.properties !== undefined) return true;
  return false;
}

function validateNode(node: unknown, path: string, errors: string[]): void {
  if (!isRecord(node)) {
    errors.push(`${path}: schema node must be a plain object`);
    return;
  }

  if (isObjectSchemaNode(node)) {
    if (node.additionalProperties !== false) {
      errors.push(`${path}: object schema must set additionalProperties: false`);
    }

    if (!isRecord(node.properties)) {
      errors.push(`${path}: object schema must define a properties object`);
    } else {
      const propKeys = Object.keys(node.properties);
      if (!Array.isArray(node.required)) {
        errors.push(`${path}: object schema must define a required array`);
      } else {
        const reqSet = new Set<string>();
        for (const key of node.required) {
          if (typeof key !== "string") {
            errors.push(`${path}: required array entries must be strings`);
          } else {
            reqSet.add(key);
          }
        }

        for (const propKey of propKeys) {
          if (!reqSet.has(propKey)) {
            errors.push(
              `${path}: property '${propKey}' is missing from required array`,
            );
          }
        }

        for (const reqKey of reqSet) {
          if (!Object.prototype.hasOwnProperty.call(node.properties, reqKey)) {
            errors.push(
              `${path}: required key '${reqKey}' is not defined in properties`,
            );
          }
        }
      }

      for (const [propKey, propSchema] of Object.entries(node.properties)) {
        validateNode(propSchema, `${path}.properties.${propKey}`, errors);
      }
    }
  }

  if (node.items !== undefined) {
    if (Array.isArray(node.items)) {
      node.items.forEach((item, idx) =>
        validateNode(item, `${path}.items[${idx}]`, errors),
      );
    } else {
      validateNode(node.items, `${path}.items`, errors);
    }
  }

  for (const compositeKey of ["anyOf", "oneOf", "allOf"] as const) {
    const branches = node[compositeKey];
    if (Array.isArray(branches)) {
      branches.forEach((branch, idx) =>
        validateNode(branch, `${path}.${compositeKey}[${idx}]`, errors),
      );
    }
  }
}

/**
 * Recursively verifies that a `json_schema` wrapper conforms to OpenAI/OpenRouter
 * strict structured-output rules (`strict === true`, `additionalProperties === false`
 * on every object node, and `required` matching every key in `properties`).
 * Returns an empty array when valid, or a list of human-readable violation messages.
 */
export function validateStrictJsonSchema(wrapper: {
  name: string;
  strict: boolean;
  schema: unknown;
}): string[] {
  const errors: string[] = [];

  if (typeof wrapper.name !== "string" || wrapper.name.trim().length === 0) {
    errors.push("root: schema wrapper must have a non-empty name");
  }
  if (wrapper.strict !== true) {
    errors.push("root: schema wrapper must set strict: true");
  }

  validateNode(wrapper.schema, "root.schema", errors);
  return errors;
}
