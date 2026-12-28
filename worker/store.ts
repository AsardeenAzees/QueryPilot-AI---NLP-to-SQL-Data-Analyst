import { exports as worker } from "cloudflare:workers";
import { cacheKey, getQueryRateLimit } from "@/lib/rate-limit/settings";
import { queryResponseSchema, type QueryResponse } from "@/lib/query/schemas";

export function isQueryRateLimitEnabled() { return true; }

export function checkRateLimit(identifier: string) {
  return worker.QuestionLimit.getByName(identifier).consume(getQueryRateLimit());
}

function cacheUrl(question: string, url: string) {
  return new URL("/__querypilot/" + cacheKey(question), url).href;
}

export async function getCachedResult(question: string, url: string) {
  const response = await caches.default.match(cacheUrl(question, url));
  if (!response) return null;
  const parsed = queryResponseSchema.safeParse(await response.json());
  return parsed.success && parsed.data.outcome !== "partial" ? parsed.data : null;
}

export async function cacheResult(question: string, result: QueryResponse, url: string) {
  await caches.default.put(cacheUrl(question, url), Response.json(result, {
    headers: { "Cache-Control": "public, max-age=3600" },
  }));
}
