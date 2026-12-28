import "server-only";

import { z } from "zod";
import ipl from "@/config/datasets/ipl.json";
import iplModel from "@/config/semantic/ipl.json";
import type { DatasetConfig, SemanticModel } from "./types";

// Static imports include both contracts in the Worker bundle.
const files = z.array(z.object({
  path: z.string(),
  table: z.string(),
  encoding: z.enum(["utf8", "win1252"]),
  conflictColumns: z.array(z.string()),
  columns: z.record(z.string(), z.array(z.string())),
})).parse(ipl.files);

export async function loadDatasetConfig(datasetId = "ipl"): Promise<DatasetConfig> {
  if (datasetId !== ipl.id) throw new Error("Unknown dataset.");
  return { ...ipl, files };
}

export async function loadSemanticModel(datasetId = "ipl"): Promise<SemanticModel> {
  await loadDatasetConfig(datasetId);
  return iplModel;
}

export function allowedTables(model: SemanticModel): Map<string, Set<string>> {
  return new Map(
    Object.entries(model.tables).map(([table, definition]) => [table, new Set(Object.keys(definition.columns))]),
  );
}
