import { afterEach, it, expect, vi } from "vitest";

const redis = vi.hoisted(() => ({get:vi.fn(),set:vi.fn()}));
const limit = vi.hoisted(() => vi.fn());
vi.mock("@upstash/redis", () => ({ Redis: class { get=redis.get; set=redis.set; } }));
vi.mock("@upstash/ratelimit", () => ({ Ratelimit: class { static fixedWindow = vi.fn(); limit=limit; } }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); vi.clearAllMocks(); });
it("discards corrupt cache entries and hashes exact question literals", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL","testing"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN","testing");
  redis.get.mockResolvedValue({rows:[null]});
  const {getCachedResult} = await import("@/lib/rate-limit/upstash");
  expect(await getCachedResult("Team A")).toBeNull();
  expect(await getCachedResult("team a")).toBeNull();
  expect(redis.get.mock.calls[0][0]).not.toBe(redis.get.mock.calls[1][0]);
  expect(redis.get.mock.calls[0][0]).not.toContain("Team A");
});
it("fails closed when Redis credentials are absent in production", async () => {
  vi.stubEnv("NODE_ENV","production"); vi.stubEnv("QUERY_RATE_LIMIT_ENABLED","false"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN","");
  const api = await import("@/lib/rate-limit/upstash");
  expect(api.isQueryRateLimitEnabled()).toBe(true);
  await expect(api.checkRateLimit("test")).rejects.toThrow();
});
it("recognizes an SDK limiter timeout even when the SDK reports success", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL","testing"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN","testing");
  limit.mockResolvedValue({success:true,reason:"timeout"});
  const {checkRateLimit} = await import("@/lib/rate-limit/upstash");
  await expect(checkRateLimit("test")).rejects.toThrow("timed out");
});
