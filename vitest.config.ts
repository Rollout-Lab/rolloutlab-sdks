import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@rolloutlab/core": r("./packages/core/src/index.ts"),
      "@rolloutlab/js": r("./packages/js/src/index.ts"),
    },
  },
  test: { include: ["packages/*/test/**/*.test.ts"] },
});
