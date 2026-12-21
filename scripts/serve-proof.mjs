#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { assertContainedPath, getVerificationRootDir } from "./proof-paths.mjs";
import { renderProofBundle } from "./proof-render.mjs";

export function refreshProofHtmlIfNeeded(htmlPath, rootDir = process.cwd()) {
  const bundleDir = dirname(htmlPath);
  const factsPath = join(bundleDir, "facts.json");
  if (!existsSync(factsPath)) {
    return false;
  }

  const htmlMtime = existsSync(htmlPath) ? statSync(htmlPath).mtimeMs : 0;
  const inputs = [
    factsPath,
    join(bundleDir, "walkthrough.json"),
    join(bundleDir, "attestation.json"),
    resolve(rootDir, ".cache/verify-receipt.json"),
  ];
  const needsRender =
    htmlMtime === 0 ||
    inputs.some((p) => existsSync(p) && statSync(p).mtimeMs > htmlMtime);

  if (needsRender) {
    renderProofBundle(rootDir, bundleDir);
    return true;
  }
  return false;
}

export function resolveProofHtmlPath(
  rootDir = process.cwd(),
  target = "latest",
) {
  const verificationRoot = getVerificationRootDir(rootDir);

  if (target && target !== "latest") {
    const bundleDir = resolve(verificationRoot, target);
    const candidate = resolve(bundleDir, "index.html");
    assertContainedPath(verificationRoot, candidate, "dashboardPath");
    if (!existsSync(candidate) && existsSync(join(bundleDir, "facts.json"))) {
      renderProofBundle(rootDir, bundleDir);
    }
    if (!existsSync(candidate)) {
      throw new Error(
        `Verification dashboard not found for "${target}": ${candidate}`,
      );
    }
    refreshProofHtmlIfNeeded(candidate, rootDir);
    return candidate;
  }

  const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
  if (existsSync(receiptPath)) {
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    const rel =
      receipt.proof?.dashboardPath ??
      (receipt.treeHash
        ? `.verification/${receipt.treeHash}/index.html`
        : null);
    if (rel) {
      const candidate = resolve(rootDir, rel);
      assertContainedPath(verificationRoot, candidate, "dashboardPath");
      if (
        !existsSync(candidate) &&
        existsSync(join(dirname(candidate), "facts.json"))
      ) {
        renderProofBundle(rootDir, dirname(candidate));
      }
      if (existsSync(candidate)) {
        refreshProofHtmlIfNeeded(candidate, rootDir);
        return candidate;
      }
    }
  }

  if (existsSync(verificationRoot)) {
    const candidates = readdirSync(verificationRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "history")
      .map((entry) => resolve(verificationRoot, entry.name, "index.html"))
      .filter((filePath) => existsSync(filePath))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (candidates[0]) {
      refreshProofHtmlIfNeeded(candidates[0], rootDir);
      return candidates[0];
    }
  }

  throw new Error(
    "No verification HTML found under .verification/. Run `task verify` first.",
  );
}

export function getNetworkUrls(port, ifaces = networkInterfaces()) {
  const urls = [`http://localhost:${port}/`];
  const seen = new Set();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal && !seen.has(info.address)) {
        seen.add(info.address);
        urls.push(`http://${info.address}:${port}/`);
      }
    }
  }
  return urls;
}

export function createProofServer(htmlPath, options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  return createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      (urlPath === "/" || urlPath === "/index.html")
    ) {
      refreshProofHtmlIfNeeded(htmlPath, rootDir);
      const html = readFileSync(htmlPath);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": html.byteLength,
        "cache-control": "no-store",
      });
      if (req.method === "HEAD") {
        res.end();
      } else {
        res.end(html);
      }
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
}

function parseArgs(argv) {
  let target = "latest";
  let port = Number(process.env.PROOF_PORT ?? process.env.PORT ?? "4321");
  let host = process.env.PROOF_HOST ?? "0.0.0.0";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[++i];
    } else if (!arg.startsWith("-")) {
      target = arg;
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  return { target, port, host };
}

function runCli() {
  const { target, port, host } = parseArgs(process.argv.slice(2));
  const htmlPath = resolveProofHtmlPath(process.cwd(), target);
  const server = createProofServer(htmlPath);

  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    const urls = getNetworkUrls(actualPort);
    process.stdout.write(`Serving verification HTML: ${htmlPath}\n`);
    for (const url of urls) {
      process.stdout.write(`  -> ${url}\n`);
    }
    process.stdout.write("Press Ctrl+C to stop.\n");
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  runCli();
}
