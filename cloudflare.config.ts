import { bindings, defineConfig, defineWorker, exports } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "querypilot-ai",
    entrypoint: "./worker/index.ts",
    exports: {
      QuestionLimit: exports.durableObject({ storage: "sqlite" }),
    },
    compatibilityDate: "2026-12-17",
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      DATABASE_URL: bindings.secret(),
      GEMINI_API_KEY: bindings.secret(),
      CLOUDFLARE_WORKER: bindings.text("1"),
      GEMINI_MODEL: bindings.text("gemini-3.5-flash"),
      QUERY_RATE_LIMIT: bindings.text("20"),
      ENABLE_QUERY_REPAIR: bindings.text("true"),
      DATASET_REVISION: bindings.text("2008-2025-v1"),
    },
  }),
});
