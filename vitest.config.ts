import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The app's `@/…` import alias (tsconfig paths), so modules that use it
    // can be loaded in tests.
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "") },
  },
  test: {
    include: ["lib/**/*.test.ts"],
    environment: "node",
  },
});
