import "server-only";

import { neon } from "@neondatabase/serverless";
import type { QueryRow, QueryValue } from "@/lib/query/schemas";

interface ExecutionResult {
  rows: QueryRow[];
  columns: string[];
  executionTimeMs: number;
}

function toJsonValue(value: unknown): QueryValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

export async function executeReadOnlyQuery(query: string, signal?: AbortSignal): Promise<ExecutionResult> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not configured.");
  const sql = neon(databaseUrl, { fullResults: true });
  const started = performance.now();
  const timeout = AbortSignal.timeout(7000);
  const [, result] = await sql.transaction([
    sql.query("SELECT set_config('statement_timeout','5000',true), set_config('search_path','pg_catalog, public',true)"),
    sql.query(query, []),
  ], { readOnly: true, fetchOptions: { signal: signal ? AbortSignal.any([signal, timeout]) : timeout } });
  if (new Set(result.fields.map(field => field.name)).size !== result.fields.length) throw new Error("Duplicate result column names.");
  const executionTimeMs = Math.round((performance.now() - started) * 10) / 10;
  const rows = result.rows.slice(0, 200).map((row) =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, toJsonValue(value)])),
  );
  const columns = result.fields.map(field => field.name);
  return { rows, columns, executionTimeMs };
}
