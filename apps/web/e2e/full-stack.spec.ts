import { expect, test } from "./fixtures.ts";
import {
  extractTraceIdFromTraceparent,
  waitForDistributedTrace,
  waitForLokiLogs,
} from "./telemetry.ts";

interface WebManifest {
  readonly name: string;
  readonly short_name: string;
  readonly display: string;
  readonly icons: ReadonlyArray<{
    readonly src: string;
    readonly sizes: string;
    readonly type: string;
  }>;
}

test.describe("tuke full-stack verification", () => {
  test("serves the UI, reaches ParadeDB readiness, toggles theme, passes WCAG + layout audits, and correlates traces & logs across LGTM", async ({
    page,
    request,
    uiAudit,
  }) => {
    const startedAtMs = Date.now();

    // 1. Verify API readiness against real ParadeDB Postgres (`SELECT 1`)
    const readyRes = await request.get("/.well-known/ready");
    expect(readyRes.status()).toBe(200);
    expect(await readyRes.json()).toEqual({ status: "ok" });

    // 2. Capture the browser's outgoing W3C traceparent header on `/.well-known/healthy`
    let capturedTraceId: string | undefined;
    page.on("request", (req) => {
      if (req.url().endsWith("/.well-known/healthy")) {
        const traceId = extractTraceIdFromTraceparent(
          req.headers().traceparent,
        );
        if (traceId) {
          capturedTraceId = traceId;
        }
      }
    });

    await page.goto("/");

    await expect(page.getByRole("heading", { name: "tuke" })).toBeVisible();
    await expect(page.getByText("API: ok")).toBeVisible();
    await uiAudit.checkAll("initial theme");

    // 3. Verify TukeStyleProvider / next-themes color-mode toggle mutates <html> class
    const html = page.locator("html");
    const themeToggle = page.getByRole("button", {
      name: /Dark mode|Light mode/u,
    });
    await expect(themeToggle).toBeVisible();
    const initialClass = (await html.getAttribute("class")) ?? "";
    await themeToggle.click();
    await expect(html).not.toHaveAttribute("class", initialClass);
    await uiAudit.checkAll("toggled theme");

    // 4. Verify distributed trace propagation from tuke-web -> tuke-api in Tempo
    expect(
      capturedTraceId,
      "Expected Faro TracingInstrumentation to attach W3C traceparent to /.well-known/healthy",
    ).toBeDefined();

    const traceSummary = await waitForDistributedTrace(capturedTraceId ?? "", [
      "tuke-web",
      "tuke-api",
    ]);
    expect(traceSummary.errorSpans).toEqual([]);

    // 5. Verify Faro RUM logs reached Loki labeled as service_name="tuke-web" with zero exceptions
    const faroLogs = await waitForLokiLogs({
      query: '{service_name="tuke-web"}',
      startMs: startedAtMs,
      minLines: 1,
    });
    expect(faroLogs.length).toBeGreaterThan(0);

    const exceptionLogs = await waitForLokiLogs({
      query: '{service_name="tuke-web"} |= "kind=exception"',
      startMs: startedAtMs,
      minLines: 0,
    });
    expect(exceptionLogs).toEqual([]);
  });

  test("registers the production PWA manifest, icon assets, and Workbox service worker", async ({
    page,
    request,
  }) => {
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as WebManifest;
    expect(manifest.name).toBe("tuke");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThanOrEqual(4);

    for (const icon of manifest.icons) {
      const iconRes = await request.get(`/${icon.src.replace(/^\//u, "")}`);
      expect(iconRes.status(), `Icon ${icon.src} failed to load`).toBe(200);
      expect((await iconRes.body()).byteLength).toBeGreaterThan(0);
    }

    const appleIconRes = await request.get("/apple-touch-icon.png");
    expect(appleIconRes.status()).toBe(200);

    await page.goto("/");
    await expect(page.getByText("API: ok")).toBeVisible();

    const swScriptUrl = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.active?.scriptURL ?? null;
    });
    expect(swScriptUrl).toMatch(/\/sw\.js$/u);
  });
});
