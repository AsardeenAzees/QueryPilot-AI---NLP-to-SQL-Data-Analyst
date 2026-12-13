import type { QueryRow } from "./schemas";

export function createLocalSummary(rows: QueryRow[], columns: string[]): string {
  if (!rows.length) return "No matching records were found in the IPL dataset.";
  const describe = (row: QueryRow) => columns.map(column => `${column.replaceAll("_", " ")}: ${row[column] ?? "unavailable"}`).join(", ");
  const fields = describe(rows[0]);
  if (rows.length === 2 && columns[0] === "batter") return `IPL dataset results — ${fields}. ${describe(rows[1])}.`;
  if (rows.length === 1) return `IPL dataset result — ${fields}.`;
  const limit = rows.length === 200 ? " The 200-row display limit was reached." : "";
  return `${rows.length} rows returned from the IPL dataset. First row — ${fields}.${limit}`;
}
