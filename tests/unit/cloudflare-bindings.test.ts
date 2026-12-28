import { expect, it } from "vitest";
import { preserveSettings } from "../../scripts/cloudflare/bindings";

const config = {
  name: "querypilot-ai",
  env: {
    ASSETS: { type: "assets" },
    DATABASE_URL: { type: "secret" },
    GEMINI_API_KEY: { type: "secret" },
    UPSTASH_REDIS_REST_TOKEN: { type: "secret" },
    QUERY_RATE_LIMIT_ENABLED: { type: "text", value: "false" },
    QUERY_RATE_WINDOW: { type: "text", value: "24h" },
  },
  observability: { enabled: true, logs: { enabled: true } },
};
const endpoint = { name: "UPSTASH_REDIS_REST_URL", type: "plain_text", text: "https://example.invalid" };

it("retains dashboard values, log settings and asset and secret references", () => {
  const merged = preserveSettings(config, [
    endpoint,
    { name: "QUERY_RATE_LIMIT_ENABLED", type: "plain_text", text: "true" },
    ...["DATABASE_URL", "GEMINI_API_KEY", "UPSTASH_REDIS_REST_TOKEN"]
      .map(name => ({ name, type: "secret_text", text: "never-copy" })),
  ]);
  expect(merged).toEqual({ ...config, env: {
    ...config.env,
    QUERY_RATE_LIMIT_ENABLED: { type: "text", value: "true" },
    UPSTASH_REDIS_REST_URL: { type: "text", value: endpoint.text },
  } });
  expect(config.env.QUERY_RATE_LIMIT_ENABLED.value).toBe("false");
});

it("stops on missing or unknown settings and changes to secret types", () => {
  expect(() => preserveSettings(config, [])).toThrow();
  expect(() => preserveSettings(config, [endpoint, { name: "OTHER", type: "secret_text" }])).toThrow();
  expect(() => preserveSettings(config, [endpoint, { ...endpoint, name: "DATABASE_URL" }])).toThrow();
  expect(() => preserveSettings({ ...config, name: "other" }, [endpoint])).toThrow();
});
