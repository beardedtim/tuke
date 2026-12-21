import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**", ".stryker-tmp/**"],
    coverage: {
      exclude: [
        "**/*.json",
        "**/*.test.{ts,tsx}",
        "**/*.spec.ts",
        "test/**",
        "e2e/**",
        "dist/**",
        ".stryker-tmp/**",
      ],
    },
    environment: "node",
  },
});
