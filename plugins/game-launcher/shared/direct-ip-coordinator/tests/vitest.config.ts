import { defineConfig } from "vitest/config";

// One coordinator (wrangler) per test file, and real sockets - slow next to
// unit tests, so generous timeouts and no file parallelism.
export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
