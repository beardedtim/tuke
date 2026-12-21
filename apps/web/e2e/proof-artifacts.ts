import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { Page } from "@playwright/test";

export interface VisualCaptureRecord {
  readonly id: string;
  readonly evidenceId: string;
  readonly device: "desktop" | "mobile";
  readonly theme: "light" | "dark";
  readonly route: string;
  readonly label: string;
  readonly artifactPath: string;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

export interface UiAuditRecord {
  readonly id: string;
  readonly evidenceId: string;
  readonly project: string;
  readonly name: string;
  readonly label: string;
  readonly status: string;
  readonly tone: "pass" | "warn" | "fail";
  readonly violations: readonly string[];
}

function sanitizeSegment(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return cleaned || "item";
}

function getProofArtifactsDir(): string | null {
  const raw = process.env.TUKE_PROOF_ARTIFACTS_DIR;
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  return resolve(raw.trim());
}

function resolveContainedArtifactPath(
  baseDir: string,
  relPath: string,
): string {
  const resolvedBase = resolve(baseDir);
  const destPath = resolve(resolvedBase, relPath);
  const rel = relative(resolvedBase, destPath);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`Proof artifact path escapes base directory: "${relPath}"`);
  }
  return destPath;
}

export function writeProofJson(
  relPath: string,
  payload: unknown,
): string | null {
  const baseDir = getProofArtifactsDir();
  if (!baseDir) {
    return null;
  }
  const destPath = resolveContainedArtifactPath(baseDir, relPath);
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return `artifacts/${relPath.replaceAll("\\", "/")}`;
}

export function upsertProofJsonArray<T extends { readonly id: string }>(
  relPath: string,
  entry: T,
): void {
  const baseDir = getProofArtifactsDir();
  if (!baseDir) {
    return;
  }
  const destPath = resolveContainedArtifactPath(baseDir, relPath);
  mkdirSync(dirname(destPath), { recursive: true });
  let existing: T[] = [];
  if (existsSync(destPath)) {
    const raw = readFileSync(destPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(
        `Expected JSON array in proof artifact "${relPath}", got ${typeof parsed}.`,
      );
    }
    existing = parsed as T[];
  }
  const idx = existing.findIndex((item) => item.id === entry.id);
  if (idx >= 0) {
    existing[idx] = entry;
  } else {
    existing.push(entry);
  }
  writeFileSync(destPath, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
}

async function detectPageTheme(page: Page): Promise<"light" | "dark"> {
  return page.evaluate(() => {
    const html = document.documentElement;
    if (
      html.classList.contains("dark") ||
      html.getAttribute("data-theme") === "dark"
    ) {
      return "dark";
    }
    if (
      html.classList.contains("light") ||
      html.getAttribute("data-theme") === "light"
    ) {
      return "light";
    }
    const scheme = window.getComputedStyle(html).colorScheme;
    return scheme.includes("dark") ? "dark" : "light";
  });
}

export async function captureProofScreenshot(
  page: Page,
  options: {
    readonly projectName: string;
    readonly slug: string;
    readonly label: string;
    readonly route: string;
    readonly theme?: "light" | "dark";
  },
): Promise<VisualCaptureRecord | null> {
  const baseDir = getProofArtifactsDir();
  if (!baseDir) {
    return null;
  }

  const device: "desktop" | "mobile" = options.projectName.includes("mobile")
    ? "mobile"
    : "desktop";
  const theme = options.theme ?? (await detectPageTheme(page));
  const slug = sanitizeSegment(options.slug);
  const id = `${device}-${theme}-${slug}`;
  const relPath = `playwright/${id}.png`;
  const destPath = resolveContainedArtifactPath(baseDir, relPath);
  mkdirSync(dirname(destPath), { recursive: true });

  const buffer = await page.screenshot({ path: destPath, fullPage: true });
  const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
  const sha256 = createHash("sha256").update(buffer).digest("hex");

  const record: VisualCaptureRecord = {
    id,
    evidenceId: `preview:${id}`,
    device,
    theme,
    route: options.route,
    label: options.label,
    artifactPath: `artifacts/${relPath}`,
    width: viewport.width,
    height: viewport.height,
    sha256,
  };

  upsertProofJsonArray("playwright/captures.json", record);
  return record;
}
