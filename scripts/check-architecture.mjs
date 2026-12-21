import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const APPROVED_PACKAGE_LAYERS = new Set([
  "api-contract",
  "components",
  "widgets",
  "features",
]);

const WORKSPACE_IMPORT_ALLOWLIST = {
  "api-contract": new Set(),
  components: new Set(),
  widgets: new Set(["@tuke/components"]),
  features: new Set(["@tuke/components", "@tuke/widgets"]),
  apps: new Set([
    "@tuke/api-contract",
    "@tuke/components",
    "@tuke/widgets",
    "@tuke/features",
  ]),
  services: new Set(["@tuke/api-contract"]),
};

const UI_PACKAGES = new Set([
  "react",
  "react-dom",
  "@types/react",
  "@types/react-dom",
  "@chakra-ui/react",
  "@emotion/react",
  "next-themes",
  "vitest-browser-react",
  "@vitest/browser-playwright",
]);

const ROUTER_PACKAGES = new Set([
  "wouter",
  "react-router",
  "react-router-dom",
  "@tanstack/react-router",
]);

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/u;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const CONFIG_FILE = /(?:^|\/)(?:vite|vitest|playwright)\.config\.[cm]?[jt]s$/u;
const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".cache",
  ".stryker-tmp",
  ".turbo",
  "coverage",
  "reports",
  "playwright-report",
  "test-results",
  "blob-report",
  "data",
]);

const SUPPRESSIONS_FILE = ".suppressions.txt";
const BIOME_SUPPRESSION =
  /(?:\/\/|\/\*)\s*biome-ignore(?:-start|-all)?\s+(?<rule>[^\s:*]+)/gu;
const TS_SUPPRESSION =
  /(?:\/\/|\/\*)\s*(?<rule>@ts-(?:expect-error|ignore|nocheck))\b/gu;

function walkSourceFiles(rootDir, currentDir = rootDir, out = []) {
  if (!existsSync(currentDir)) return out;
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(rootDir, full, out);
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
      out.push(relative(rootDir, full).replaceAll("\\", "/"));
    }
  }
  return out;
}

function listSubdirs(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();
}

/**
 * Strips comments and string/template literal contents (replacing non-newline characters
 * with spaces so line numbers stay exact), while returning all module specifiers from
 * static import/export declarations and dynamic `import("...")` calls.
 */
export function scanTypeScriptSource(source) {
  const chars = Array.from(source);
  const stripped = new Array(chars.length);
  const literals = [];
  const comments = [];

  let i = 0;
  const len = chars.length;

  const blank = (start, end) => {
    for (let k = start; k < end; k++) {
      stripped[k] = chars[k] === "\n" ? "\n" : " ";
    }
  };

  while (i < len) {
    const ch = chars[i];
    const next = chars[i + 1];

    // Line comment
    if (ch === "/" && next === "/") {
      const start = i;
      i += 2;
      while (i < len && chars[i] !== "\n") i++;
      comments.push(source.slice(start, i));
      blank(start, i);
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < len && !(chars[i] === "*" && chars[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      comments.push(source.slice(start, i));
      blank(start, i);
      continue;
    }

    // Single or double quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let value = "";
      while (i < len && chars[i] !== quote && chars[i] !== "\n") {
        if (chars[i] === "\\" && i + 1 < len) {
          value += chars[i + 1];
          i += 2;
        } else {
          value += chars[i];
          i++;
        }
      }
      const end = i < len && chars[i] === quote ? i + 1 : i;
      const tokenIndex = literals.length;
      literals.push(value);
      blank(start, end);
      // Put a marker quote in stripped so regexes can match `__LIT_<idx>__`
      const placeholder = `"__LIT_${tokenIndex}__"`;
      if (end - start >= placeholder.length) {
        for (let p = 0; p < placeholder.length; p++) {
          stripped[start + p] = placeholder[p];
        }
      }
      i = end;
      continue;
    }

    // Template literal (blank static text; keep `${...}` expressions minimally neutralized)
    if (ch === "`") {
      const start = i;
      i++;
      let depth = 0;
      while (i < len) {
        if (chars[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (depth === 0 && chars[i] === "`") {
          i++;
          break;
        }
        if (chars[i] === "$" && chars[i + 1] === "{") {
          depth++;
          i += 2;
          continue;
        }
        if (depth > 0 && chars[i] === "{") {
          depth++;
        } else if (depth > 0 && chars[i] === "}") {
          depth--;
        }
        i++;
      }
      blank(start, i);
      continue;
    }

    stripped[i] = ch;
    i++;
  }

  const codeWithPlaceholders = stripped.join("");
  const lineAt = (offset) => {
    let line = 1;
    for (let k = 0; k < offset; k++) {
      if (codeWithPlaceholders[k] === "\n") line++;
    }
    return line;
  };

  // Replace remaining `"__LIT_n__"` markers when extracting imports, then produce pure code
  const resolvePlaceholder = (raw) => {
    const m = /^__LIT_(?<id>\d+)__$/u.exec(raw);
    if (m?.groups?.id !== undefined) {
      return literals[Number(m.groups.id)] ?? "";
    }
    return raw;
  };

  const imports = [];
  const staticImportRe =
    /\b(?:import|export)\s+(?:type\s+)?(?:[^;"']*?\s+from\s+)?(?:"(?<q1>[^"]+)"|'(?<q2>[^']+)')/gu;
  const dynamicImportRe =
    /\bimport\s*\(\s*(?:"(?<q1>[^"]+)"|'(?<q2>[^']+)')\s*\)/gu;

  for (const re of [staticImportRe, dynamicImportRe]) {
    for (const match of codeWithPlaceholders.matchAll(re)) {
      const raw = match.groups?.q1 ?? match.groups?.q2 ?? "";
      const specifier = resolvePlaceholder(raw);
      if (specifier) {
        imports.push({
          specifier,
          line: lineAt(match.index ?? 0),
        });
      }
    }
  }

  const codeOnly = codeWithPlaceholders.replace(/"__LIT_\d+__"/gu, '""');

  return {
    imports,
    literals,
    comments,
    codeOnly,
    lineAt,
  };
}

function readJson(filePath, errors, relLabel) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    errors.push(`${relLabel}: invalid JSON (${err.message})`);
    return undefined;
  }
}

function isUiDependency(dep) {
  return (
    UI_PACKAGES.has(dep) ||
    dep.startsWith("@chakra-ui/") ||
    dep.startsWith("@emotion/") ||
    dep.startsWith("@tiptap/")
  );
}

function isEffectDependency(dep) {
  return dep === "effect" || dep.startsWith("@effect/");
}

function checkPackageDependencies(pkgInfo, pkgJson, errors) {
  const { relDir, layerKind, layerName } = pkgInfo;
  const relPkg = `${relDir}/package.json`;
  const sections = ["dependencies", "devDependencies", "peerDependencies"];
  const allowedWorkspace = WORKSPACE_IMPORT_ALLOWLIST[layerKind];

  for (const section of sections) {
    const deps = pkgJson[section];
    if (!deps || typeof deps !== "object") continue;

    for (const [dep, version] of Object.entries(deps)) {
      if (dep.startsWith("@tuke/")) {
        if (version !== "workspace:*") {
          errors.push(
            `${relPkg}: workspace dependency "${dep}" in ${section} must use "workspace:*", got "${version}".`,
          );
        }
        if (!allowedWorkspace.has(dep)) {
          errors.push(
            `${relPkg}: layer "${layerName}" must not depend on "${dep}" (.docs/ARCHITECTURE.md import matrix).`,
          );
        }
        continue;
      }

      if (
        typeof version !== "string" ||
        !(version === "catalog:" || version.startsWith("catalog:"))
      ) {
        errors.push(
          `${relPkg}: third-party dependency "${dep}" in ${section} must use "catalog:", got "${version}" (.docs/ARCHITECTURE.md).`,
        );
      }

      // Per-layer third-party restrictions
      if (layerKind === "api-contract") {
        if (section === "dependencies" && dep !== "effect") {
          errors.push(
            `${relPkg}: api-contract runtime dependencies may only include "effect", found "${dep}" (.docs/ARCHITECTURE.md).`,
          );
        }
        if (isUiDependency(dep)) {
          errors.push(
            `${relPkg}: api-contract is UI-free and must not depend on "${dep}".`,
          );
        }
      }

      if (
        layerKind === "components" ||
        layerKind === "widgets" ||
        layerKind === "features"
      ) {
        if (isEffectDependency(dep)) {
          errors.push(
            `${relPkg}: UI layer "${layerName}" must not depend on Effect package "${dep}" (.docs/ARCHITECTURE.md).`,
          );
        }
        if (ROUTER_PACKAGES.has(dep)) {
          errors.push(
            `${relPkg}: routing belongs to apps; "${layerName}" must not depend on "${dep}" (.docs/ARCHITECTURE.md).`,
          );
        }
      }

      if (layerKind === "services" && isUiDependency(dep)) {
        errors.push(
          `${relPkg}: service "${pkgJson.name}" must not depend on React or UI library "${dep}" (.docs/ARCHITECTURE.md).`,
        );
      }
    }
  }
}

function verifyContractHalf(
  relFile,
  line,
  ctxName,
  ifaceName,
  hookName,
  rawSource,
  codeOnly,
  errors,
) {
  const ifaceRe = new RegExp(
    `export\\s+(?:interface|type)\\s+${ifaceName}\\b`,
    "u",
  );
  const hookRe = new RegExp(`export\\s+function\\s+${hookName}\\s*\\(`, "u");
  if (!ifaceRe.test(codeOnly)) {
    errors.push(
      `${relFile}:${line}: "${ctxName}" requires exported "${ifaceName}" (.docs/ARCHITECTURE.md Context contracts).`,
    );
  }
  if (!hookRe.test(codeOnly)) {
    errors.push(
      `${relFile}:${line}: "${ctxName}" requires exported "${hookName}()" (.docs/ARCHITECTURE.md Context contracts).`,
    );
  }
  const expectedMsgRe = new RegExp(
    `${hookName} must be used inside an? <${ctxName}> provider`,
    "u",
  );
  if (!expectedMsgRe.test(rawSource)) {
    errors.push(
      `${relFile}:${line}: "${hookName}()" must throw "${hookName} must be used inside a <${ctxName}> provider" when missing (.docs/ARCHITECTURE.md).`,
    );
  }
}

function checkContextContracts(relFile, rawSource, scanned, errors) {
  const createCtxRe =
    /export\s+const\s+(?<ctxName>[A-Za-z0-9_]+)\s*=\s*createContext\b(?<tail>[^;]*)/gu;
  const matches = Array.from(scanned.codeOnly.matchAll(createCtxRe));
  if (matches.length === 0) return;

  for (const match of matches) {
    const ctxName = match.groups?.ctxName ?? "";
    const tail = match.groups?.tail ?? "";
    const line = scanned.lineAt(match.index ?? 0);

    if (!/\(\s*null\s*,?\s*\)/u.test(tail)) {
      errors.push(
        `${relFile}:${line}: "${ctxName}" must be initialized with null (` +
          "`createContext<...>(null)`), with no usable default value (.docs/ARCHITECTURE.md).",
      );
    }

    if (ctxName.endsWith("ActionsContext")) {
      const base = ctxName.slice(0, -"ActionsContext".length);
      verifyContractHalf(
        relFile,
        line,
        ctxName,
        `${base}Actions`,
        `use${base}Actions`,
        rawSource,
        scanned.codeOnly,
        errors,
      );
    } else if (ctxName.endsWith("Context")) {
      const base = ctxName.slice(0, -"Context".length);
      verifyContractHalf(
        relFile,
        line,
        ctxName,
        `${base}Contract`,
        `use${base}`,
        rawSource,
        scanned.codeOnly,
        errors,
      );
    } else {
      errors.push(
        `${relFile}:${line}: context "${ctxName}" must be named "<Name>Context" or "<Name>ActionsContext" (.docs/ARCHITECTURE.md).`,
      );
    }
  }
}

function checkSourceFile(rootDir, pkgInfo, relFile, errors) {
  const fullPath = resolve(rootDir, relFile);
  const rawSource = readFileSync(fullPath, "utf8");
  const scanned = scanTypeScriptSource(rawSource);
  const isTest = TEST_FILE.test(relFile);
  const isConfig = CONFIG_FILE.test(relFile);
  const { relDir, layerKind, layerName } = pkgInfo;
  const allowedWorkspace = WORKSPACE_IMPORT_ALLOWLIST[layerKind];
  const pkgAbsDir = resolve(rootDir, relDir);

  for (const { specifier, line } of scanned.imports) {
    // 1. Workspace @tuke/* imports & deep-import ban
    if (specifier.startsWith("@tuke/")) {
      const parts = specifier.split("/");
      const targetPkg = `${parts[0]}/${parts[1] ?? ""}`;
      if (parts.length > 2) {
        errors.push(
          `${relFile}:${line}: deep import "${specifier}" is forbidden; import from "${targetPkg}" entry only (.docs/ARCHITECTURE.md).`,
        );
      }
      if (targetPkg.startsWith("@tuke/app-")) {
        errors.push(
          `${relFile}:${line}: importing app "${targetPkg}" is forbidden (.docs/ARCHITECTURE.md).`,
        );
      } else if (targetPkg.startsWith("@tuke/service-")) {
        errors.push(
          `${relFile}:${line}: importing service "${targetPkg}" is forbidden; reach services over HTTP (.docs/ARCHITECTURE.md).`,
        );
      } else if (!allowedWorkspace.has(targetPkg)) {
        errors.push(
          `${relFile}:${line}: "${layerName}" may not import "${targetPkg}" (.docs/ARCHITECTURE.md import matrix).`,
        );
      }
      continue;
    }

    // 2. Relative imports: cross-package & intra-layer isolation
    if (specifier.startsWith(".")) {
      const resolvedTarget = resolve(dirname(fullPath), specifier);
      const relToPkg = relative(pkgAbsDir, resolvedTarget).replaceAll(
        "\\",
        "/",
      );
      if (relToPkg.startsWith("..") || relToPkg.startsWith("/")) {
        // Allow vitest.config.ts to import root vitest.browser.config.mts
        if (
          !(
            isConfig &&
            relative(rootDir, resolvedTarget)
              .replaceAll("\\", "/")
              .startsWith("vitest.browser.config")
          )
        ) {
          errors.push(
            `${relFile}:${line}: relative import "${specifier}" crosses workspace package boundary "${relDir}" (.docs/ARCHITECTURE.md).`,
          );
        }
        continue;
      }

      // Intra-layer isolation: widgets/<unit>, features/<unit>, apps/<app>/src/screens/<screen>
      if (
        (layerKind === "widgets" || layerKind === "features") &&
        relFile !== `${relDir}/index.ts`
      ) {
        const importerSub = relative(pkgAbsDir, fullPath)
          .replaceAll("\\", "/")
          .split("/");
        const targetSub = relToPkg.split("/");
        if (
          importerSub.length > 1 &&
          targetSub.length >= 1 &&
          targetSub[0] !== importerSub[0]
        ) {
          const singular = layerKind === "widgets" ? "widget" : "feature";
          errors.push(
            `${relFile}:${line}: ${singular} "${importerSub[0]}" must not import from "${targetSub[0]}"; composing ${layerKind} belongs to the layer above (.docs/ARCHITECTURE.md).`,
          );
        }
      }

      if (layerKind === "apps") {
        const screenMatch =
          /^apps\/[^/]+\/src\/screens\/(?<screen>[^/]+)\//u.exec(relFile);
        if (screenMatch?.groups?.screen) {
          const currentScreen = screenMatch.groups.screen;
          const targetRelRoot = relative(rootDir, resolvedTarget).replaceAll(
            "\\",
            "/",
          );
          const targetScreenMatch =
            /^apps\/[^/]+\/src\/screens\/(?<screen>[^/]+)(?:\/|$)/u.exec(
              targetRelRoot,
            );
          if (
            targetScreenMatch?.groups?.screen &&
            targetScreenMatch.groups.screen !== currentScreen
          ) {
            errors.push(
              `${relFile}:${line}: screen "${currentScreen}" must not import screen "${targetScreenMatch.groups.screen}"; shared composition belongs in a feature (.docs/ARCHITECTURE.md).`,
            );
          }
        }
      }
      continue;
    }

    // 3. Node built-ins in browser / pure layers
    if (
      !isTest &&
      !isConfig &&
      (specifier.startsWith("node:") ||
        specifier === "fs" ||
        specifier === "path" ||
        specifier === "child_process")
    ) {
      if (
        layerKind === "api-contract" ||
        layerKind === "components" ||
        layerKind === "widgets" ||
        layerKind === "features" ||
        (layerKind === "apps" && relFile.startsWith(`${relDir}/src/`))
      ) {
        errors.push(
          `${relFile}:${line}: Node module "${specifier}" is forbidden in "${layerName}" browser/contract code (.docs/ARCHITECTURE.md).`,
        );
      }
    }

    // 4. Third-party imports per layer
    const barePkg = specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : (specifier.split("/")[0] ?? specifier);

    if (
      (layerKind === "components" ||
        layerKind === "widgets" ||
        layerKind === "features") &&
      isEffectDependency(barePkg)
    ) {
      errors.push(
        `${relFile}:${line}: "${layerName}" must not import Effect package "${specifier}" (.docs/ARCHITECTURE.md).`,
      );
    }

    if (layerKind === "services" && isUiDependency(barePkg)) {
      errors.push(
        `${relFile}:${line}: service "${relDir}" must not import UI package "${specifier}" (.docs/ARCHITECTURE.md).`,
      );
    }

    if (ROUTER_PACKAGES.has(barePkg)) {
      if (layerKind !== "apps") {
        errors.push(
          `${relFile}:${line}: router "${specifier}" may only be imported inside apps (.docs/ARCHITECTURE.md).`,
        );
      } else if (
        !isTest &&
        !relFile.endsWith("/src/routes.tsx") &&
        !relFile.endsWith("/src/main.tsx") &&
        !relFile.includes("/src/shell/") &&
        !relFile.includes("/src/screens/")
      ) {
        errors.push(
          `${relFile}:${line}: only routes, shells, and screens may import router "${specifier}" (.docs/ARCHITECTURE.md).`,
        );
      }
    }
  }

  // 5. ChakraProvider encapsulation behind TukeStyleProvider
  if (!relFile.startsWith("packages/components/tuke-style-provider/")) {
    const chakraMatch = /\bChakraProvider\b/u.exec(scanned.codeOnly);
    if (chakraMatch) {
      const line = scanned.lineAt(chakraMatch.index);
      errors.push(
        `${relFile}:${line}: use TukeStyleProvider from "@tuke/components" instead of ChakraProvider directly.`,
      );
    }
  }

  // 6. Components must not declare or consume React context
  if (!isTest && !isConfig && layerKind === "components") {
    const ctxCall = /\b(?:createContext|useContext)\s*\(/u.exec(
      scanned.codeOnly,
    );
    if (ctxCall) {
      const line = scanned.lineAt(ctxCall.index);
      errors.push(
        `${relFile}:${line}: components must not declare or consume React context (.docs/ARCHITECTURE.md).`,
      );
    }
  }

  // 7. Widgets & features Context Contract 3/6-symbol invariant
  if (
    !isTest &&
    !isConfig &&
    (layerKind === "widgets" || layerKind === "features")
  ) {
    checkContextContracts(relFile, rawSource, scanned, errors);
  }

  // 8. Apps must read VITE_API_URL rather than falling back to window.location.origin
  if (
    !isTest &&
    !isConfig &&
    layerKind === "apps" &&
    relFile.startsWith(`${relDir}/src/`)
  ) {
    const originMatch = /\bwindow\.location\.origin\b/u.exec(scanned.codeOnly);
    if (originMatch) {
      const line = scanned.lineAt(originMatch.index);
      errors.push(
        `${relFile}:${line}: read API URL from VITE_API_URL instead of window.location.origin.`,
      );
    }
  }

  // 9. Services must use Effect typed error channel instead of throwing
  if (
    !isTest &&
    !isConfig &&
    layerKind === "services" &&
    relFile.startsWith(`${relDir}/src/`)
  ) {
    const throwMatch = /\bthrow\s+/u.exec(scanned.codeOnly);
    if (throwMatch) {
      const line = scanned.lineAt(throwMatch.index);
      errors.push(
        `${relFile}:${line}: do not \`throw\` in Effect services; model expected failures in the Effect error channel (Schema.TaggedError / Data.TaggedError) or use Effect.die for defects (.docs/ARCHITECTURE.md).`,
      );
    }
  }
}

function checkSuppressions(rootDir, allSourceFiles, errors) {
  const listPath = resolve(rootDir, SUPPRESSIONS_FILE);
  if (!existsSync(listPath)) {
    errors.push(`${SUPPRESSIONS_FILE}: missing suppression allowlist file.`);
    return;
  }

  const allowed = new Map();
  const lines = readFileSync(listPath, "utf8").split(/\r?\n/u);
  for (const [idx, raw] of lines.entries()) {
    const trimmed = raw.replace(/#.*$/u, "").trim();
    if (!trimmed) continue;
    const [filePath, rule, countStr = "1", ...extra] = trimmed.split(/\s+/u);
    const count = Number(countStr);
    if (
      !filePath ||
      !rule ||
      extra.length > 0 ||
      !Number.isInteger(count) ||
      count < 1
    ) {
      errors.push(
        `${SUPPRESSIONS_FILE}:${idx + 1}: expected "<path> <rule> [count]", got "${raw}".`,
      );
      continue;
    }
    allowed.set(`${filePath} ${rule}`, count);
  }

  const actual = new Map();
  for (const relFile of allSourceFiles) {
    const text = readFileSync(resolve(rootDir, relFile), "utf8");
    const { comments } = scanTypeScriptSource(text);
    for (const commentText of comments) {
      for (const pattern of [BIOME_SUPPRESSION, TS_SUPPRESSION]) {
        for (const match of commentText.matchAll(pattern)) {
          const rule = match.groups?.rule;
          if (!rule) continue;
          const key = `${relFile} ${rule}`;
          actual.set(key, (actual.get(key) ?? 0) + 1);
        }
      }
    }
  }

  for (const [key, count] of actual) {
    const limit = allowed.get(key) ?? 0;
    if (count > limit) {
      errors.push(
        `Unlisted suppression (${key}: ${count} in code, ${limit} allowed in ${SUPPRESSIONS_FILE}). Fix the underlying issue instead of suppressing it.`,
      );
    }
  }

  for (const [key, limit] of allowed) {
    const count = actual.get(key) ?? 0;
    if (count < limit) {
      errors.push(
        `Stale suppression entry in ${SUPPRESSIONS_FILE} (${key}: ${limit} listed, ${count} in code). Lower or remove it.`,
      );
    }
  }
}

export function checkArchitecture(rootDir = process.cwd()) {
  const errors = [];

  // Root package.json catalog check
  const rootPkgPath = resolve(rootDir, "package.json");
  if (existsSync(rootPkgPath)) {
    const rootPkg = readJson(rootPkgPath, errors, "package.json");
    if (rootPkg) {
      for (const section of ["dependencies", "devDependencies"]) {
        const deps = rootPkg[section];
        if (!deps || typeof deps !== "object") continue;
        for (const [dep, ver] of Object.entries(deps)) {
          if (
            typeof ver !== "string" ||
            !(ver === "catalog:" || ver.startsWith("catalog:"))
          ) {
            errors.push(
              `package.json: third-party dependency "${dep}" in ${section} must use "catalog:", got "${ver}".`,
            );
          }
        }
      }
    }
  }

  const workspacePackages = [];

  const loadWorkspacePackage = (relDir, expectedName) => {
    const pkgPath = resolve(rootDir, relDir, "package.json");
    if (!existsSync(pkgPath)) {
      errors.push(`${relDir}: missing package.json.`);
      return undefined;
    }
    const pkgJson = readJson(pkgPath, errors, `${relDir}/package.json`);
    if (!pkgJson) return undefined;
    if (pkgJson.name !== expectedName) {
      errors.push(
        `${relDir}/package.json: expected name "${expectedName}", got "${pkgJson.name}".`,
      );
    }
    return pkgJson;
  };

  // 1. Validate packages/*
  for (const dirName of listSubdirs(resolve(rootDir, "packages"))) {
    const relDir = `packages/${dirName}`;
    if (!APPROVED_PACKAGE_LAYERS.has(dirName)) {
      errors.push(
        `${relDir}: unapproved workspace package "${dirName}". Stop and ask the user before creating packages outside api-contract, components, widgets, features, apps, and services (.docs/ARCHITECTURE.md).`,
      );
      continue;
    }
    const pkgJson = loadWorkspacePackage(relDir, `@tuke/${dirName}`);
    if (!pkgJson) continue;

    const dotExport = pkgJson.exports?.["."];
    if (
      pkgJson.exports === undefined ||
      dotExport !== "./index.ts" ||
      Object.keys(pkgJson.exports).length !== 1
    ) {
      errors.push(
        `${relDir}/package.json: packages must expose a single public entry \`"exports": { ".": "./index.ts" }\` (.docs/ARCHITECTURE.md).`,
      );
    }
    if (!existsSync(resolve(rootDir, relDir, "index.ts"))) {
      errors.push(`${relDir}: missing public entry file index.ts.`);
    }

    workspacePackages.push({
      relDir,
      layerKind: dirName,
      layerName: dirName,
      pkgJson,
    });
  }

  // 2. Validate apps/* and services/*
  for (const [group, prefix] of [
    ["apps", "@tuke/app-"],
    ["services", "@tuke/service-"],
  ]) {
    for (const dirName of listSubdirs(resolve(rootDir, group))) {
      const relDir = `${group}/${dirName}`;
      const pkgJson = loadWorkspacePackage(relDir, `${prefix}${dirName}`);
      if (!pkgJson) continue;

      workspacePackages.push({
        relDir,
        layerKind: group,
        layerName: relDir,
        pkgJson,
      });
    }
  }

  // 4. Validate dependencies and source files in every workspace package
  for (const pkgInfo of workspacePackages) {
    checkPackageDependencies(pkgInfo, pkgInfo.pkgJson, errors);
    const pkgAbs = resolve(rootDir, pkgInfo.relDir);
    const files = walkSourceFiles(rootDir, pkgAbs);
    for (const relFile of files) {
      checkSourceFile(rootDir, pkgInfo, relFile, errors);
    }
  }

  // 5. Validate suppressions across the whole repo
  const allSourceFiles = walkSourceFiles(rootDir);
  checkSuppressions(rootDir, allSourceFiles, errors);

  return {
    ok: errors.length === 0,
    errors,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const result = checkArchitecture(process.cwd());
  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`✗ ${err}\n`);
    }
    process.stderr.write(
      `\nArchitecture check failed with ${result.errors.length} violation(s).\n`,
    );
    process.exit(1);
  }
  process.stdout.write("Architecture check passed.\n");
}
