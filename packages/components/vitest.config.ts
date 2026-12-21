import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["**/*.test.ts", "**/*.test.tsx"],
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
    testTimeout: 5_000,
    expect: {
      poll: {
        timeout: 1_200,
      },
    },
    api: { strictPort: false },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({ actionTimeout: 1_200 }),
      instances: [{ browser: "chromium" }],
    },
  },
});
