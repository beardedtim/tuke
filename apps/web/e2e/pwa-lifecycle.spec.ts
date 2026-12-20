import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures.ts";

const distSwPath = resolve(import.meta.dirname, "../dist/sw.js");

test.describe("PWA update & offline lifecycle", () => {
  test("prompts with a Chakra toast when a new service worker arrives and reloads onto the new worker", async ({
    page,
    uiAudit,
  }) => {
    const originalSw = readFileSync(distSwPath, "utf8");

    try {
      await page.goto("/");
      await expect(page.getByText("API: ok")).toBeVisible();

      // Ensure v1 service worker is active and controlling this client
      const isControlled = await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        return navigator.serviceWorker.controller !== null;
      });
      if (!isControlled) {
        await page.reload();
        await expect(page.getByText("API: ok")).toBeVisible();
      }

      // Publish a byte-updated sw.js on disk, simulating a newly deployed PWA build
      writeFileSync(
        distSwPath,
        `${originalSw}\n/* tuke-e2e-sw-v2-${Date.now()} */\n`,
        "utf8",
      );

      // Trigger PwaUpdatePrompt's automatic `online` update check
      await page.evaluate(() => {
        window.dispatchEvent(new Event("online"));
      });

      await expect(page.getByText("Update available")).toBeVisible();
      await expect(
        page.getByText("A new version of tuke is ready."),
      ).toBeVisible();
      const reloadButton = page.getByRole("button", { name: "Reload" });
      await expect(reloadButton).toBeVisible();

      // Verify toast portal passes WCAG & mobile viewport ergonomics
      await uiAudit.checkAll("pwa update toast");

      // Clicking Reload sends SKIP_WAITING to the waiting worker and reloads the page
      const reloaded = page.waitForEvent("load");
      await reloadButton.click();
      await reloaded;

      await expect(page.getByText("API: ok")).toBeVisible();
    } finally {
      writeFileSync(distSwPath, originalSw, "utf8");
    }
  });

  test("boots the precached PWA shell cleanly while completely offline", async ({
    context,
    diagnostics,
    page,
    uiAudit,
  }) => {
    await page.goto("/");
    await expect(page.getByText("API: ok")).toBeVisible();

    const hasController = await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      return navigator.serviceWorker.controller !== null;
    });
    if (!hasController) {
      await page.reload();
      await expect(page.getByText("API: ok")).toBeVisible();
    }

    diagnostics.allowOfflineFailures();
    await context.setOffline(true);

    try {
      await page.reload();
      await expect(page.getByRole("heading", { name: "tuke" })).toBeVisible();
      await expect(page.getByText("API: offline")).toBeVisible();
      await uiAudit.checkAll("offline app shell");
    } finally {
      await context.setOffline(false);
    }
  });
});
