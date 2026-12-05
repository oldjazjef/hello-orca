import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // esbuild unterstützt emitDecoratorMetadata nicht, das Nest-DI braucht es.
  plugins: [
    swc.vite({
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    // Die e2e-Tests teilen sich eine Datenbank und leeren sie zwischen den Tests.
    fileParallelism: false,
  },
});
