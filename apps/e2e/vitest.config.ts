import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.e2e.test.ts"],
    // Real CLIs, git and (for the stack tests) a server process: slower than unit tests.
    testTimeout: 180_000,
    hookTimeout: 120_000,
    // The stack tests share one database and one server; files run one after the other.
    fileParallelism: false,
  },
});
