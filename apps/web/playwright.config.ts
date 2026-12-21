import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const repoRoot = resolve(import.meta.dirname, "../..");
const twinPort = Number(process.env.E2E_TWIN_PORT ?? "3102");
const apiPort = Number(process.env.E2E_API_PORT ?? "3101");
const webPort = Number(process.env.E2E_WEB_PORT ?? "4273");
const externalBaseUrl = process.env.E2E_BASE_URL;
const proofArtifactsDir = process.env.TUKE_PROOF_ARTIFACTS_DIR?.trim()
  ? resolve(process.env.TUKE_PROOF_ARTIFACTS_DIR.trim())
  : undefined;
const baseURL = externalBaseUrl ?? `http://localhost:${webPort}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 45_000,
  globalSetup: "./e2e/global-setup.ts",
  ...(proofArtifactsDir
    ? {
        outputDir: resolve(proofArtifactsDir, "playwright/test-results"),
        reporter: [
          ["list"],
          [
            "json",
            {
              outputFile: resolve(proofArtifactsDir, "playwright/report.json"),
            },
          ],
        ],
      }
    : {}),
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"] },
    },
  ],
  ...(externalBaseUrl
    ? {}
    : {
        webServer: [
          {
            name: "tuke-together-twin",
            cwd: repoRoot,
            command: "pnpm --filter @tuke/service-together-twin start",
            url: `http://localhost:${twinPort}/.well-known/ready`,
            reuseExistingServer: false,
            timeout: 30_000,
            env: {
              PORT: String(twinPort),
              AIMOCK_BASE_URL:
                process.env.AIMOCK_BASE_URL ?? "http://localhost:4010",
              OTEL_EXPORTER_OTLP_ENDPOINT:
                process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??
                "http://localhost:4318",
              OTEL_TRACES_EXPORTER: "otlp",
              OTEL_METRICS_EXPORTER: "otlp",
              OTEL_LOGS_EXPORTER: "otlp",
              OTEL_BSP_SCHEDULE_DELAY: "200",
              OTEL_BLRP_SCHEDULE_DELAY: "200",
              OTEL_METRIC_EXPORT_INTERVAL: "1000",
            },
          },
          {
            name: "tuke-api",
            cwd: repoRoot,
            command: "pnpm --filter @tuke/service-api start",
            url: `http://localhost:${apiPort}/.well-known/ready`,
            reuseExistingServer: false,
            timeout: 30_000,
            env: {
              PORT: String(apiPort),
              DATABASE_URL:
                process.env.DATABASE_URL ??
                "postgres://tuke:tuke@localhost:5432/tuke",
              REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379",
              ASSISTANT_PROVIDER: "twin",
              TOGETHER_BASE_URL: `http://localhost:${twinPort}/v1`,
              TOGETHER_API_KEY: "tuke-local-twin",
              TOGETHER_MODEL: "zai-org/GLM-5.3-Flash",
              OTEL_EXPORTER_OTLP_ENDPOINT:
                process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??
                "http://localhost:4318",
              OTEL_TRACES_EXPORTER: "otlp",
              OTEL_METRICS_EXPORTER: "otlp",
              OTEL_LOGS_EXPORTER: "otlp",
              OTEL_BSP_SCHEDULE_DELAY: "200",
              OTEL_BLRP_SCHEDULE_DELAY: "200",
              OTEL_METRIC_EXPORT_INTERVAL: "1000",
            },
          },
          {
            name: "tuke-web",
            cwd: import.meta.dirname,
            command: `pnpm build && pnpm preview --port ${webPort} --strictPort`,
            url: baseURL,
            reuseExistingServer: false,
            timeout: 60_000,
            env: {
              VITE_API_URL: baseURL,
              VITE_FARO_URL: `${baseURL}/faro/collect`,
              API_PROXY_TARGET: `http://localhost:${apiPort}`,
              FARO_PROXY_TARGET:
                process.env.FARO_PROXY_TARGET ?? "http://localhost:12347",
            },
          },
        ],
      }),
});
