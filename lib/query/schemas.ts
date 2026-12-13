import { z } from "zod";

const maliciousPattern = /(?:\b(?:drop|delete|insert|update|alter|truncate|create|copy|grant|revoke|call)\b\s+(?:table|from|into|database|schema|role)\b|ignore\s+(?:all\s+)?(?:previous|system)|reveal\s+(?:the\s+)?(?:prompt|secret)|(?:pg_catalog|information_schema)|--|\/\*)/i;

export const questionSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, "Please enter a question with at least 3 characters.")
    .max(500, "Questions must be 500 characters or fewer.")
    .refine((value) => !maliciousPattern.test(value), "That request cannot be processed safely."),
});

export const chartConfigSchema = z
  .object({
    type: z.enum(["bar", "line", "pie", "scatter", "none"]),
    xKey: z.string().min(1).nullable(),
    yKey: z.string().min(1).nullable(),
  })
  .superRefine((chart, context) => {
    if (chart.type !== "none" && (!chart.xKey || !chart.yKey)) {
      context.addIssue({ code: "custom", message: "Chart axes are required for charted results." });
    }
  });

export const generatedQuerySchema = z.object({
  sql: z.string().trim().min(1).max(12000),
  title: z.string().trim().min(1).max(120),
  shortAnswerInstruction: z.string().trim().min(1).max(300),
  chart: chartConfigSchema,
});

export type ChartConfig = z.infer<typeof chartConfigSchema>;
export type GeneratedQuery = z.infer<typeof generatedQuerySchema>;

export type QueryValue = string | number | boolean | null;
export type QueryRow = Record<string, QueryValue>;

export const queryResponseSchema = generatedQuerySchema.extend({
  summary: z.string().min(1),
  outcome: z.enum(["success", "empty", "partial"]).optional(),
  warnings: z.array(z.string()).optional(),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).max(200),
  rowCount: z.number().int().nonnegative(),
  executionTimeMs: z.number().nonnegative(),
  cached: z.boolean(),
}).refine(result => (result.outcome !== "partial" || Boolean(result.warnings?.length))
  && (result.outcome !== "empty" || result.rows.length === 0)
  && result.rowCount === result.rows.length
  && new Set(result.columns).size === result.columns.length
  && result.rows.every(row => Object.keys(row).length === result.columns.length && result.columns.every(key => Object.hasOwn(row, key))),
  "Inconsistent result dimensions");

export type QueryResponse = z.infer<typeof queryResponseSchema>;

export function chartForResult(chart: ChartConfig, columns: string[], rows: QueryRow[]): ChartConfig {
  const { xKey, yKey } = chart;
  const none: ChartConfig = { type: "none", xKey: null, yKey: null };
  if (chart.type === "none" || rows.length < 2 || !xKey || !yKey || xKey === yKey
    || !columns.includes(xKey) || !columns.includes(yKey)) return none;
  const numeric = (value: QueryValue) => (typeof value === "number" || (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value))) && Number.isFinite(Number(value));
  return rows.every(row => row[xKey] != null && numeric(row[yKey])
    && (chart.type !== "pie" || Number(row[yKey]) >= 0)
    && (chart.type !== "scatter" || numeric(row[xKey]))) ? chart : none;
}
