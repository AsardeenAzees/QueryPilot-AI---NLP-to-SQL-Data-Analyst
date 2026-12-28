import { createHash } from "node:crypto";
import semanticModel from "@/config/semantic/ipl.json";

const semanticRevision = createHash("sha256").update(JSON.stringify(semanticModel)).digest("hex").slice(0, 16);

export function getQueryRateLimit(): number {
  const configured = Number(process.env.QUERY_RATE_LIMIT);
  return Number.isInteger(configured) && configured > 0 ? configured : 10;
}

export function cacheKey(question: string): string {
  const digest = createHash("sha256").update(question.trim()).digest("hex");
  return `querypilot:cache:ipl:v2:${semanticRevision}:${process.env.DATASET_REVISION ?? "2008-2025-v1"}:${digest}`;
}
