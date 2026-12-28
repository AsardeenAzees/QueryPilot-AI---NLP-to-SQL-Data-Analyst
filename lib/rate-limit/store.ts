// The Workers build resolves this module to worker/store.ts.
import * as upstash from "./upstash";
import type { QueryResponse } from "@/lib/query/schemas";

export const { checkRateLimit, isQueryRateLimitEnabled } = upstash;
export const getCachedResult: (question: string, url: string) => Promise<QueryResponse | null> = upstash.getCachedResult;
export const cacheResult: (question: string, result: QueryResponse, url: string) => Promise<void> = upstash.cacheResult;
