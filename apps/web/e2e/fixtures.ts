import { test as base, expect } from "@playwright/test";

export interface BrowserDiagnostics {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly serverErrors: string[];
  readonly failedRequests: string[];
}

export const test = base.extend<{
  diagnostics: BrowserDiagnostics;
}>({
  diagnostics: [
    async ({ page }, use) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const serverErrors: string[] = [];
      const failedRequests: string[] = [];

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });

      page.on("pageerror", (err) => {
        pageErrors.push(err.stack ?? err.message);
      });

      page.on("response", (res) => {
        if (res.status() >= 500) {
          serverErrors.push(
            `${res.status()} ${res.request().method()} ${res.url()}`,
          );
        }
      });

      page.on("requestfailed", (req) => {
        const failure = req.failure()?.errorText ?? "unknown failure";
        // Navigating away or closing a page legitimately aborts in-flight beacons
        if (failure.includes("ERR_ABORTED")) {
          return;
        }
        failedRequests.push(`${req.method()} ${req.url()} (${failure})`);
      });

      await use({
        consoleErrors,
        pageErrors,
        serverErrors,
        failedRequests,
      });

      expect(pageErrors, "Unexpected uncaught page errors").toEqual([]);
      expect(consoleErrors, "Unexpected console.error messages").toEqual([]);
      expect(serverErrors, "Unexpected HTTP 5xx responses").toEqual([]);
      expect(failedRequests, "Unexpected failed network requests").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
