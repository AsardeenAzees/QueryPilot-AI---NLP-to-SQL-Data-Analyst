import { z } from "zod";

const remoteBindings = z.array(z.object({
  name: z.string(),
  type: z.string(),
  text: z.string().optional().nullable(),
}));

// Only copy the existing Worker settings. Never load secret values into the
// build output. Cloudflare resolves secret references during deployment.
export function preserveSettings(config: unknown, bindings: unknown) {
  const output = z.object({
    name: z.literal("querypilot-ai"),
    env: z.record(z.string(), z.object({ type: z.string() }).passthrough()),
  }).passthrough().parse(config);
  const live = remoteBindings.parse(bindings);
  for (const { name, type, text } of live) {
    if (type === "secret_text") {
      if (output.env[name]?.type !== "secret") throw new Error("Unexpected remote secret");
      continue;
    }
    if (type !== "plain_text") continue;
    if (name !== "UPSTASH_REDIS_REST_URL" && output.env[name]?.type !== "text") {
      throw new Error("Unexpected dashboard variable");
    }
    if (typeof text !== "string") throw new Error("Missing variable value");
    output.env[name] = { type: "text", value: text };
  }
  if (output.env.UPSTASH_REDIS_REST_URL?.type !== "text") {
    throw new Error("Missing dashboard URL");
  }
  return output;
}
