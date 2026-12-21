import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.{ts,tsx}"],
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
      browser: {
        provider: playwright({ actionTimeout: 1_200 }),
        enabled: true,
        headless: true,
        screenshotFailures: false,
        instances: [{ browser: "chromium" }],
      },
      api: { strictPort: false },
    },
  }),
);
