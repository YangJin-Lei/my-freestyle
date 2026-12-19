import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/module-item-parser/test/**/*.test.ts", "tests/e2e-mirror-flow.test.ts"],
    setupFiles: ["packages/module-item-parser/test/offline-dns.ts"],
  },
});
