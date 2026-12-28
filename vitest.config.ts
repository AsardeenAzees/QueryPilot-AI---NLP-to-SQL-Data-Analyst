import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname, "server-only": path.resolve(import.meta.dirname, "tests/server-only.ts") } },
  test: { environment: "node", include: ["tests/unit/**/*.test.ts"], coverage: { reporter: ["text", "html"] } },
});
