import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import { type UiAuditRecord, upsertProofJsonArray } from "./proof-artifacts.ts";

export interface BrowserDiagnostics {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly serverErrors: string[];
  readonly failedRequests: string[];
  readonly allowOfflineFailures: () => void;
}

export interface UiAudit {
  readonly checkAccessibility: (label?: string) => Promise<void>;
  readonly checkLayoutErgonomics: (label?: string) => Promise<void>;
  readonly checkAll: (label?: string) => Promise<void>;
}

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"];

function sanitizeAuditSlug(input: string): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "") || "check"
  );
}

async function runAccessibilityCheck(
  page: Page,
  projectName: string,
  label?: string,
): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const formatted = results.violations.map((v) => {
    const targets = v.nodes.map((n) => n.target.join(" ")).join(", ");
    return `[${v.impact ?? "unknown"}] ${v.id}: ${v.help} (${targets})`;
  });
  const slug = sanitizeAuditSlug(label ?? "page");
  const record: UiAuditRecord = {
    id: `axe-${projectName}-${slug}`,
    evidenceId: `audit:axe-${projectName}-${slug}`,
    project: projectName,
    name: "axe-core WCAG 2.1 AA",
    label: label ?? "page",
    status:
      formatted.length === 0
        ? "0 violations"
        : `${formatted.length} violation(s)`,
    tone: formatted.length === 0 ? "pass" : "fail",
    violations: formatted,
  };
  upsertProofJsonArray(`playwright/ui-audit-${projectName}.json`, record);
  expect(
    formatted,
    `Accessibility violations${label ? ` (${label})` : ""}`,
  ).toEqual([]);
}

async function runLayoutErgonomicsCheck(
  page: Page,
  projectName: string,
  label?: string,
): Promise<void> {
  const issues = await page.evaluate(() => {
    const problems: string[] = [];
    const vw = window.innerWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    if (scrollWidth > vw) {
      problems.push(
        `Horizontal overflow detected: scrollWidth=${scrollWidth}px > innerWidth=${vw}px`,
      );
    }

    const isMobile = vw < 600;
    const interactive = document.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, [role="button"]',
    );

    for (const el of interactive) {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity) === 0
      ) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;

      const desc =
        (el.getAttribute("aria-label") || el.textContent || el.tagName)
          .trim()
          .slice(0, 40) || el.tagName;

      if (rect.left < -1 || rect.right > vw + 1) {
        problems.push(
          `Interactive element "${desc}" clipped outside horizontal viewport (left=${Math.round(rect.left)}, right=${Math.round(rect.right)}, vw=${vw})`,
        );
      }

      // WCAG 2.2 SC 2.5.8 minimum target size (24x24 CSS px), plus 32px height for mobile buttons
      if (rect.width < 24 || rect.height < 24) {
        problems.push(
          `Interactive element "${desc}" smaller than 24x24px minimum target (${Math.round(rect.width)}x${Math.round(rect.height)})`,
        );
      } else if (
        isMobile &&
        el.tagName === "BUTTON" &&
        !el.hasAttribute("data-part") &&
        rect.height < 32
      ) {
        problems.push(
          `Mobile button "${desc}" shorter than 32px touch height (${Math.round(rect.height)}px)`,
        );
      }
    }

    return problems;
  });

  const slug = sanitizeAuditSlug(label ?? "page");
  const record: UiAuditRecord = {
    id: `layout-${projectName}-${slug}`,
    evidenceId: `audit:layout-${projectName}-${slug}`,
    project: projectName,
    name: "Layout & touch targets",
    label: label ?? "page",
    status: issues.length === 0 ? "0 issues" : `${issues.length} issue(s)`,
    tone: issues.length === 0 ? "pass" : "fail",
    violations: issues,
  };
  upsertProofJsonArray(`playwright/ui-audit-${projectName}.json`, record);
  expect(
    issues,
    `Layout / mobile ergonomics issues${label ? ` (${label})` : ""}`,
  ).toEqual([]);
}

export const test = base.extend<{
  diagnostics: BrowserDiagnostics;
  uiAudit: UiAudit;
}>({
  diagnostics: [
    async ({ page }, use) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const serverErrors: string[] = [];
      const failedRequests: string[] = [];
      let offlineAllowed = false;

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          if (
            offlineAllowed &&
            msg.text().includes("ERR_INTERNET_DISCONNECTED")
          ) {
            return;
          }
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
        if (failure.includes("ERR_ABORTED")) {
          return;
        }
        if (offlineAllowed && failure.includes("ERR_INTERNET_DISCONNECTED")) {
          return;
        }
        failedRequests.push(`${req.method()} ${req.url()} (${failure})`);
      });

      await use({
        consoleErrors,
        pageErrors,
        serverErrors,
        failedRequests,
        allowOfflineFailures: () => {
          offlineAllowed = true;
        },
      });

      expect(pageErrors, "Unexpected uncaught page errors").toEqual([]);
      expect(consoleErrors, "Unexpected console.error messages").toEqual([]);
      expect(serverErrors, "Unexpected HTTP 5xx responses").toEqual([]);
      expect(failedRequests, "Unexpected failed network requests").toEqual([]);
    },
    { auto: true },
  ],

  uiAudit: async ({ page }, use, testInfo) => {
    const projectName = testInfo.project.name;
    await use({
      checkAccessibility: (label) =>
        runAccessibilityCheck(page, projectName, label),
      checkLayoutErgonomics: (label) =>
        runLayoutErgonomicsCheck(page, projectName, label),
      checkAll: async (label) => {
        await runAccessibilityCheck(page, projectName, label);
        await runLayoutErgonomicsCheck(page, projectName, label);
      },
    });
  },
});

export { expect };
