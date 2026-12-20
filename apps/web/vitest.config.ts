import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.{ts,tsx}"],
      browser: {
        provider: playwright(),
        enabled: true,
        headless: true,
        instances: [{ browser: "chromium" }],
      },
      api: { strictPort: false },
    },
  }),
);
