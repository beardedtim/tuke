import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import { browserTests } from "../../vitest.browser.config.mts";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
      exclude: ["node_modules/**", "dist/**"],
      ...browserTests(playwright()),
    },
  }),
);
