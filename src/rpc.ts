import { Rpc } from "@opencode/plugin/rpc";

const stringField = { type: "string" };
const numberField = { type: "number" };
const boolField = { type: "boolean" };
const nullableString = { type: ["string", "null"] };
const nullableNumber = { type: ["number", "null"] };

export const BraveUsage = Rpc.define({
  id: "brave-usage",
  methods: {
    status: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          configured: boolField,
          month: stringField,
          requests: numberField,
          queries: numberField,
          inputTokens: numberField,
          outputTokens: numberField,
          cap: numberField,
          remaining: numberField,
          estimatedCostUsd: numberField,
          freeAllowanceUsd: numberField,
          dataRefreshedAt: nullableString,
          fetchedAt: stringField,
          retryAfterMs: nullableNumber,
          plans: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: stringField,
                name: stringField,
                billingModel: stringField,
                billedOn: { type: "array", items: stringField },
              },
              required: ["id", "name", "billingModel", "billedOn"],
              additionalProperties: false,
            },
          },
          error: nullableString,
        },
        required: [
          "configured", "month", "requests", "queries", "inputTokens", "outputTokens",
          "cap", "remaining", "estimatedCostUsd", "freeAllowanceUsd",
          "dataRefreshedAt", "fetchedAt", "retryAfterMs", "plans", "error",
        ],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
