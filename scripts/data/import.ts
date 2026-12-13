import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { neon } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import type { DatasetConfig } from "../../lib/data/types";
import { importFile } from "./import-file";

async function main(): Promise<void> {
  loadEnvConfig(process.cwd());
  const databaseUrl = process.env.DATABASE_ADMIN_URL;
  if (!databaseUrl) throw new Error("DATABASE_ADMIN_URL is required for data import.");
  const datasetId = process.argv[2] ?? "ipl";
  const configPath = path.resolve(process.cwd(), `config/datasets/${datasetId}.json`);
  const config = JSON.parse(await readFile(configPath, "utf8")) as DatasetConfig;

  const missing: string[] = [];
  for (const file of config.files) {
    try { await access(path.resolve(process.cwd(), file.path)); } catch { missing.push(file.path); }
  }
  if (missing.length > 0) throw new Error(`Missing dataset files:\n- ${missing.join("\n- ")}`);

  const sql = neon(databaseUrl);
  console.log(`Importing ${config.name}...`);
  for (const file of config.files) {
    const imported = await importFile(file, async (statement, values) => (await sql.query(statement, values)).length);
    console.log(`${file.table}: ${imported.toLocaleString()} new rows imported`);
  }
  console.log("Import complete. Existing primary-key records were left unchanged.");
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
