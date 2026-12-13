import "server-only";

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import semanticModel from "@/config/semantic/ipl.json";
import { createHash } from "node:crypto";
import { queryResponseSchema, type QueryResponse } from "@/lib/query/schemas";

let redis: Redis | null | undefined;
let limiter: Ratelimit | null | undefined;

const DEFAULT_QUERY_RATE_LIMIT = 10;
const semanticRevision = createHash("sha256").update(JSON.stringify(semanticModel)).digest("hex").slice(0, 16);

export function isQueryRateLimitEnabled(): boolean {
  return process.env.NODE_ENV === "production" || process.env.QUERY_RATE_LIMIT_ENABLED?.trim().toLowerCase() !== "false";
}

export function getQueryRateLimit(): number {
  const configured = Number(process.env.QUERY_RATE_LIMIT);
  return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_QUERY_RATE_LIMIT;
}

function getRedis(): Redis | null {
  if (redis !== undefined) return redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  redis = url && token ? new Redis({ url, token, retry: false, signal: () => AbortSignal.timeout(2000) }) : null;
  return redis;
}

function getLimiter(): Ratelimit | null {
  if (limiter !== undefined) return limiter;
  const store = getRedis();
  if (!store) return (limiter = null);
  const requests = getQueryRateLimit();
  const window = (process.env.QUERY_RATE_WINDOW ?? "24 h") as Parameters<typeof Ratelimit.fixedWindow>[1];
  limiter = new Ratelimit({
    redis: store,
    limiter: Ratelimit.fixedWindow(requests, window),
    prefix: "querypilot:rate",
    analytics: true,
  });
  return limiter;
}

export async function checkRateLimit(identifier: string): Promise<{ success: boolean; remaining: number; reset: number; limit: number }> {
  const limit = getQueryRateLimit();
  const rateLimit = getLimiter();
  if (!rateLimit && process.env.NODE_ENV === "production") throw new Error("Request protection is unavailable");
  if (!rateLimit) return { success: true, remaining: limit, reset: Date.now() + 86_400_000, limit };
  const result = await rateLimit.limit(identifier);
  if (result.reason === "timeout") throw new Error("Request protection timed out");
  return { success: result.success, remaining: result.remaining, reset: result.reset, limit };
}

function cacheKey(question: string): string {
  const digest = createHash("sha256").update(question.trim()).digest("hex");
  return `querypilot:cache:ipl:v2:${semanticRevision}:${process.env.DATASET_REVISION ?? "2008-2025-v1"}:${digest}`;
}

export async function getCachedResult(question: string): Promise<QueryResponse | null> {
  const store = getRedis();
  if (!store) return null;
  const entry = queryResponseSchema.safeParse(await store.get(cacheKey(question)));
  return entry.success && entry.data.outcome !== "partial" ? entry.data : null;
}

export async function cacheResult(question: string, result: QueryResponse): Promise<void> {
  const store = getRedis();
  if (store) await store.set(cacheKey(question), result, { ex: 3600 });
}
