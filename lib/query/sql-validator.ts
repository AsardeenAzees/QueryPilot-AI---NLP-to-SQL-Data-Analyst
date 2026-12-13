import { parse, type SelectFromStatement } from "pgsql-ast-parser";
import type { SemanticModel } from "@/lib/data/types";

const FORBIDDEN = /\b(?:insert|update|delete|merge|drop|alter|create|truncate|copy|grant|revoke|call|do|execute|prepare|deallocate|begin|commit|rollback|savepoint|vacuum|analyze|refresh|listen|notify|load|security|dblink|lo_import|lo_export|pg_read_file|pg_ls_dir|pg_sleep)\b/i;
const SYSTEM_ACCESS = /\b(?:information_schema|pg_catalog|pg_toast|pg_temp|pg_[a-z0-9_]+)\b/i;
const FUNCTIONS = new Set("count sum avg min max round lower upper trim coalesce nullif abs floor ceil rank dense_rank row_number lag lead greatest least date_part date_trunc".split(" "));
const TYPES = new Set("numeric decimal int integer bigint float real text date boolean".split(" "));
const NODES = new Set("select|with|union|union all|table|statement|call|ref|binary|unary|ternary|list|case|cast|extract|string|integer|numeric|boolean|null|INNER JOIN|LEFT JOIN|RIGHT JOIN|FULL JOIN".split("|"));

export class SqlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlValidationError";
  }
}

// More complex namespaces (derived tables and correlated references) are
// resolved by PostgreSQL. Check direct references before spending a round trip.
function checkBaseColumns(select: SelectFromStatement, model: SemanticModel) {
  if (select.from?.length !== 1 || select.from[0].type !== "table") return;
  const table = model.tables[select.from[0].name.name];
  if (!table) return;
  const aliases = new Set(select.columns?.map(column => column.alias?.name));

  function check(part: unknown, allowAlias = false) {
    if (!part || typeof part !== "object") return;
    const item = part as Record<string, unknown>;
    if (["select","with","union","union all"].includes(String(item.type))) return;
    if (item.type === "ref" && typeof item.name === "string" && item.name !== "*"
      && !Object.hasOwn(table.columns, item.name) && !(allowAlias && aliases.has(item.name))) {
      throw new UnknownColumnError();
    }
    Object.values(item).forEach(child => check(child, allowAlias));
  }
  check(select.columns);
  check(select.where);
  check(select.groupBy, true);
  check(select.orderBy, true);
  check(select.having);
}

function checkTree(statement: ReturnType<typeof parse>[number], model: SemanticModel) {
  const allowed = new Set(Object.keys(model.tables));
  let tables = 0;

  function visit(value: unknown, scope: Set<string>) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(child => visit(child, scope)); return; }
    const node = value as Record<string, unknown>;
    if (typeof node.type === "string" && !NODES.has(node.type)) throw new SqlValidationError("Unsupported SQL construct.");
    if (node.opSchema || node.into || node.for || node.skip) throw new SqlValidationError("Unsupported SQL clause.");
    if (node.type === "with") {
      const local = new Set(scope);
      const cte = node as unknown as Extract<typeof statement, { type: "with" }>;
      for (const binding of cte.bind) {
        visit(binding.statement, local);
        local.add(binding.alias.name);
      }
      visit(cte.in, local);
      return;
    }
    if (node.type === "select" && Array.isArray(node.from)) {
      for (const source of node.from.slice(1)) {
        if (!source.join?.on && !source.join?.using) throw new SqlValidationError("A join condition is required.");
      }
    }
    if (node.type === "table") {
      const { name, schema } = node.name as { name: string; schema?: string };
      if (schema && schema !== "public") throw new SqlValidationError("Unknown schema.");
      if (schema || !scope.has(name)) {
        if (!allowed.has(name)) throw new SqlValidationError("Unknown table.");
        tables++;
      }
    }
    if (node.type === "call") {
      const fn = node.function as { name: string; schema?: string };
      if (fn.schema || !FUNCTIONS.has(fn.name)) throw new SqlValidationError("Unsupported function.");
    }
    if (node.type === "cast") {
      const target = node.to as { name: string; schema?: string };
      if (target.schema || !TYPES.has(target.name)) throw new SqlValidationError("Unsupported cast.");
    }
    Object.values(node).forEach(child => visit(child, scope));
  }

  visit(statement, new Set());
  if (!tables) throw new SqlValidationError("A dataset table is required.");
}

export class UnknownColumnError extends Error { readonly code = "42703"; }

export class IntentMismatchError extends Error {}

function verifyTimeFilter(statement: ReturnType<typeof parse>[number], question: string) {
  const years = question.match(/\b(?:19|20)\d{2}\b/g);
  if (!years || !/\b(in|during|between|from|since|before|after|season)\b/i.test(question)) return;
  const evidence: string[] = [];
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string,unknown>;
    if (record.where || record.having || record.on) evidence.push(JSON.stringify([record.where, record.having, record.on]));
    Object.values(record).forEach(visit);
  }
  visit(statement);
  const predicates = evidence.join(" ");
  if (!/season_id|match_date/i.test(predicates) || years.some(year => !predicates.includes(year))) {
    throw new IntentMismatchError("The requested period could not be verified.");
  }
}

export function validateSql(sql: string, model: SemanticModel, question?: string): string {
  const normalized = sql.trim().replace(/;+\s*$/, "");
  if (normalized.length > 12000) throw new SqlValidationError("SQL is too long.");
  if (!normalized) throw new SqlValidationError("SQL is empty.");
  if (/--|\/\*|\*\//.test(normalized)) throw new SqlValidationError("SQL comments are not allowed.");
  if (FORBIDDEN.test(normalized)) throw new SqlValidationError("SQL contains a forbidden operation.");
  if (SYSTEM_ACCESS.test(normalized)) throw new SqlValidationError("System schemas and functions are not allowed.");

  let statements: ReturnType<typeof parse>;
  try {
    statements = parse(normalized);
  } catch {
    throw new SqlValidationError("SQL could not be parsed as PostgreSQL.");
  }
  if (statements.length !== 1) throw new SqlValidationError("Exactly one SQL statement is required.");
  const statement = statements[0];
  if (!statement || !["select","with","union","union all"].includes(statement.type)) throw new SqlValidationError("A SELECT query is required.");
  checkTree(statement, model);
  if (statement.type === "select") checkBaseColumns(statement, model);
  if (question) verifyTimeFilter(statement, question);
  return normalized;
}

export function enforceRowLimit(sql: string, maximum = 200): string {
  const normalized = sql.trim().replace(/;+\s*$/, "");
  const finalLimit = normalized.match(/\blimit\s+(\d+)\s*(?:offset\s+\d+)?\s*$/i);
  if (finalLimit && Number(finalLimit[1]) <= maximum) return normalized;
  return `SELECT * FROM (${normalized}) AS querypilot_result LIMIT ${maximum}`;
}
