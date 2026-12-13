import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import iconv from "iconv-lite";
import { parse } from "csv-parse";
import type { DatasetFileConfig } from "../../lib/data/types";

type CsvRow = Record<string, string | undefined>;
type ImportValue = string | number | boolean | null;

const NULL_VALUES = new Set(["", "null", "n/a", "na", "none", "undefined", "\\n"]);
const BOOLEAN_COLUMNS = new Set(["is_umpire", "is_wicket"]);
const DATE_COLUMNS = new Set(["date_of_birth", "match_date"]);
const NUMBER_COLUMNS = new Set([
  "team_id", "player_id", "match_id", "season_id", "innings_no", "over_no", "ball_no", "result_margin",
  "batter_runs", "extra_runs", "total_runs", "wides", "no_balls", "byes", "leg_byes", "penalty_runs",
]);
const REQUIRED_BY_TABLE: Record<string, string[]> = {
  teams: ["team_id", "team_name"],
  player_info: ["player_id", "player_name"],
  ipl_match: ["match_id", "season_id", "team1", "team2"],
  ball_by_ball: ["match_id", "season_id", "innings_no", "over_no", "ball_no", "batter", "bowler", "team_batting", "team_bowling", "batter_runs", "extra_runs", "is_wicket", "dismissal_kind", "wides", "no_balls", "byes", "leg_byes", "penalty_runs"],
};

function identifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw new Error(`Unsafe SQL identifier in dataset config: ${value}`);
  return `"${value}"`;
}

function parseDate(value: string): string | null {
  const dayFirst = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dayFirst) {
    const [, day, month, year] = dayFirst;
    const candidate = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    const parsed = new Date(`${candidate}T00:00:00Z`);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== candidate) throw new Error("Invalid calendar date in dataset.");
    return candidate;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) throw new Error("Invalid date in dataset.");
  return parsed.toISOString().slice(0, 10);
}

function convert(column: string, raw: string | undefined): ImportValue {
  if (raw === undefined) return null;
  const value = raw.trim();
  if (NULL_VALUES.has(value.toLowerCase())) return null;
  if (BOOLEAN_COLUMNS.has(column)) {
    if (/^(?:true|t|yes|y|1)$/i.test(value)) return true;
    if (/^(?:false|f|no|n|0)$/i.test(value)) return false;
    throw new Error(`Invalid Boolean in ${column}.`);
  }
  if (DATE_COLUMNS.has(column)) return parseDate(value);
  if (NUMBER_COLUMNS.has(column)) {
    const number = Number(value.replaceAll(",", ""));
    if (!Number.isSafeInteger(number)) throw new Error(`Invalid integer in ${column}.`);
    return number;
  }
  return value.normalize("NFC");
}

function resolveHeaders(headers: string[], config: DatasetFileConfig): Record<string, string> {
  const lookup = new Map(headers.map((header) => [header.trim().toLowerCase(), header]));
  const resolved: Record<string, string> = {};
  for (const [target, aliases] of Object.entries(config.columns)) {
    const source = aliases.map((alias) => lookup.get(alias.toLowerCase())).find(Boolean);
    if (source) resolved[target] = source;
  }
  const missing = (REQUIRED_BY_TABLE[config.table] ?? []).filter((column) => !resolved[column]);
  if (missing.length > 0) {
    throw new Error(`${config.path} is missing required columns: ${missing.join(", ")}. Found headers: ${headers.join(", ")}`);
  }
  return resolved;
}

export async function importFile(config: DatasetFileConfig, insert: (statement: string, values: ImportValue[]) => Promise<number>): Promise<number> {
  const parser = parse({ columns: true, bom: true, skip_empty_lines: true, relax_column_count: false, trim: false });
  let mapping: Record<string, string> | null = null;
  let columns: string[] = [];
  let batch: ImportValue[][] = [];
  let batchSize = 500;
  let imported = 0;

  async function flush(): Promise<void> {
    if (batch.length === 0) return;
    const values = batch.flat();
    const tuples = batch.map((_, rowIndex) =>
      `(${columns.map((__, columnIndex) => `$${rowIndex * columns.length + columnIndex + 1}`).join(", ")})`,
    );
    const conflict = config.conflictColumns.map(identifier).join(", ");
    const statement = `INSERT INTO ${identifier(config.table)} (${columns.map(identifier).join(", ")}) VALUES ${tuples.join(", ")} ON CONFLICT (${conflict}) DO NOTHING RETURNING 1`;
    imported += await insert(statement, values);
    batch = [];
  }

  async function consume(records: AsyncIterable<CsvRow>) {
    for await (const record of records) {
      if (!mapping) {
        mapping = resolveHeaders(Object.keys(record), config);
        columns = Object.keys(mapping);
        if (config.table === "ball_by_ball" && !mapping.total_runs) columns.push("total_runs");
        batchSize = Math.max(1, Math.min(1_000, Math.floor(30_000 / columns.length)));
      }
      const converted = columns.map((column) => convert(column, record[mapping?.[column] ?? ""]));
      const valueFor = (column: string) => converted[columns.indexOf(column)];
      if (config.table === "ball_by_ball" && valueFor("total_runs") === null) {
        const index = columns.indexOf("total_runs");
        if (index >= 0) converted[index] = Number(valueFor("batter_runs") ?? 0) + Number(valueFor("extra_runs") ?? 0);
      }
      batch.push(converted);
      if (batch.length >= batchSize) await flush();
    }
  }
  const source = createReadStream(path.resolve(process.cwd(), config.path));
  const decoder = iconv.decodeStream(config.encoding);
  await pipeline(source, decoder, parser, consume);
  if (!mapping) throw new Error(`${config.path} contains no data records.`);
  await flush();
  return imported;
}

