import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";

export const VERIFICATION_DIR_NAME = ".verification";
const TMP_BASE = "/tmp/opencode";

export function sanitizeProofSlug(input) {
  const normalized = String(input ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replaceAll("..", "_")
    .replace(/^\/+/u, "")
    .replace(/[^A-Za-z0-9._-]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  if (!normalized || normalized === "." || normalized === "..") {
    return "artifact";
  }
  return normalized;
}

export function assertContainedPath(baseDir, candidatePath) {
  const resolvedBase = resolve(baseDir);
  const resolvedCandidate = resolve(candidatePath);
  const rel = relative(resolvedBase, resolvedCandidate);
  if (
    rel === ".." ||
    rel.startsWith("../") ||
    rel.includes("/../") ||
    (resolvedCandidate !== resolvedBase && rel.startsWith("/"))
  ) {
    throw new Error(
      `Path escapes verification root: ${candidatePath} (base: ${baseDir})`,
    );
  }
  return resolvedCandidate;
}

export function getVerificationRootDir(rootDir = process.cwd()) {
  return resolve(rootDir, VERIFICATION_DIR_NAME);
}

export function getProofDir(rootDir, treeHash) {
  const safeId = sanitizeProofSlug(treeHash);
  return resolve(getVerificationRootDir(rootDir), safeId);
}

export function getProofArtifactsDir(rootDir, treeHash) {
  return join(getProofDir(rootDir, treeHash), "artifacts");
}

export function resolveProofArtifactsDir(
  rootDir = process.cwd(),
  options = {},
) {
  if (typeof options.artifactsDir === "string" && options.artifactsDir.trim()) {
    return resolve(rootDir, options.artifactsDir.trim());
  }
  if (typeof options.treeHash === "string" && options.treeHash.trim()) {
    return getProofArtifactsDir(rootDir, options.treeHash.trim());
  }
  const envDir = process.env.TUKE_PROOF_ARTIFACTS_DIR;
  if (typeof envDir === "string" && envDir.trim()) {
    return resolve(rootDir, envDir.trim());
  }
  if (typeof options.resolveTreeHash === "function") {
    return getProofArtifactsDir(rootDir, options.resolveTreeHash());
  }
  throw new Error(
    "Unable to resolve proof artifacts directory: supply artifactsDir, treeHash, TUKE_PROOF_ARTIFACTS_DIR, or resolveTreeHash.",
  );
}

export function prepareProofRunDirs(
  rootDir,
  options,
  resolveTreeHash,
  tempPrefix,
) {
  const artifactsDir = resolveProofArtifactsDir(rootDir, {
    ...options,
    resolveTreeHash,
  });
  mkdirSync(TMP_BASE, { recursive: true });
  const tempRoot = mkdtempSync(join(TMP_BASE, tempPrefix));
  return { artifactsDir, tempRoot };
}

export function toBundleRelativePath(artifactsDir, absFilePath) {
  const bundleRoot =
    basename(artifactsDir) === "artifacts"
      ? dirname(artifactsDir)
      : artifactsDir;
  return relative(bundleRoot, absFilePath).replaceAll("\\", "/");
}

export function persistProofArtifactCopy(
  sourceFile,
  artifactsDir,
  subDirSegments,
  fileName,
) {
  if (!existsSync(sourceFile)) {
    return null;
  }
  const destDir = join(
    artifactsDir,
    ...subDirSegments.map((seg) => sanitizeProofSlug(seg)),
  );
  mkdirSync(destDir, { recursive: true });
  const destPath = join(destDir, sanitizeProofSlug(fileName));
  copyFileSync(sourceFile, destPath);
  return {
    absPath: destPath,
    relPath: toBundleRelativePath(artifactsDir, destPath),
  };
}
