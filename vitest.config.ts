import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    // Hook tests spawn many real git processes, which takes several seconds per test on Windows.
    testTimeout: 30_000
  }
});
