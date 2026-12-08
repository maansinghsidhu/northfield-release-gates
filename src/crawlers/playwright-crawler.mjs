import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";
import { resolveBrowserExecutable } from "./shopify-harness.mjs";

const ERROR_BOUNDARY_RE =
  /\bencountered an error\b|Unexpected Server Error|Unexpected Application Error|Internal Server Error|Minified React error/i;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

function startStaticDirServer(staticDir) {
  const srv = http.createServer((req, res) => {
    const cleanPath = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    let filePath = path.join(staticDir, cleanPath === "/" ? "index.html" : cleanPath);
    if (!filePath.startsWith(staticDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      const indexCandidate = path.join(filePath, "index.html");
      filePath = fs.existsSync(indexCandidate) ? indexCandidate : path.join(staticDir, "index.html");
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      resolve({
        baseUrl: `http://127.0.0.1:${srv.address().port}`,
        close: () => new Promise((r) => srv.close(r)),
      });
    });
  });
}

export async function runGenericWebCrawl(targetDir) {
  const failures = [];
  let actionsExecuted = 0;

  // 1. If the repo defines its own Playwright E2E config, execute it first
  const hasPlaywrightConfig =
    fs.existsSync(path.join(targetDir, "playwright.config.ts")) ||
    fs.existsSync(path.join(targetDir, "playwright.config.js")) ||
    fs.existsSync(path.join(targetDir, "playwright.config.mjs"));

  if (hasPlaywrightConfig) {
    const pw = spawnSync("npx", ["playwright", "test"], {
      cwd: targetDir,
      shell: true,
      encoding: "utf8",
      timeout: 180_000,
    });
    if (pw.status !== 0) {
      failures.push({
        kind: "REPO_PLAYWRIGHT_E2E_FAIL",
        url: "playwright.config",
        detail: `Repo Playwright suite exited with code ${pw.status}: ${(pw.stderr || pw.stdout || "").slice(-400)}`,
      });
    }
  }

  // 2. Locate built static frontend bundle if available (dist/, build/client/, static/*/build)
  const staticCandidates = [
    path.join(targetDir, "dist"),
    path.join(targetDir, "build"),
    path.join(targetDir, "public"),
  ];
  const staticRoot = path.join(targetDir, "static");
  if (fs.existsSync(staticRoot)) {
    for (const sub of fs.readdirSync(staticRoot)) {
      staticCandidates.push(path.join(staticRoot, sub, "build"), path.join(staticRoot, sub, "dist"));
    }
  }

  const bundleDir = staticCandidates.find((d) => fs.existsSync(path.join(d, "index.html")));
  if (!bundleDir) {
    return { ok: failures.length === 0, routesVisited: [], actionsExecuted, webhooksTested: 0, failures };
  }

  const srv = await startStaticDirServer(bundleDir);
  const executablePath = resolveBrowserExecutable();
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Lightweight host-bridge shims for Monday / Zendesk / Forge Custom UI so standalone bundles boot cleanly
    await context.addInitScript(`
      window.ZAFClient = window.ZAFClient || { init: () => ({ get: async () => ({}), set: async () => ({}), request: async () => ({}), invoke: async () => ({}), on: () => {} }) };
      window.monday = window.monday || (() => ({ get: async () => ({ data: "mock_token" }), listen: () => {}, execute: async () => ({}), api: async () => ({ data: {} }) }));
    `);

    const page = await context.newPage();
    page.on("pageerror", (err) => {
      failures.push({ kind: "PAGE_ERROR", url: page.url(), detail: err.message });
    });
    page.on("response", (resp) => {
      if (resp.url().startsWith(srv.baseUrl) && resp.status() >= 400) {
        failures.push({
          kind: "HTTP_ERROR",
          url: resp.url().replace(srv.baseUrl, ""),
          status: resp.status(),
          detail: `HTTP ${resp.status()} on ${resp.url()}`,
        });
      }
    });

    await page.goto(srv.baseUrl, { waitUntil: "networkidle", timeout: 15000 });
    const bodyTxt = (await page.textContent("body")) || "";
    if (ERROR_BOUNDARY_RE.test(bodyTxt)) {
      failures.push({ kind: "ERROR_BOUNDARY_DOM", url: "/", detail: bodyTxt.slice(0, 140) });
    }

    const buttons = await page.locator("button:visible, [role='button']:visible, input[type='submit']:visible").all();
    for (const btn of buttons.slice(0, 8)) {
      try {
        if (await btn.isDisabled()) continue;
        actionsExecuted++;
        await btn.click({ timeout: 2500 });
        await page.waitForTimeout(150);
        const postTxt = (await page.textContent("body")) || "";
        if (ERROR_BOUNDARY_RE.test(postTxt)) {
          failures.push({ kind: "ERROR_BOUNDARY_DOM", url: page.url(), detail: postTxt.slice(0, 140) });
        }
      } catch {
        // ignore transient UI close
      }
    }

    await context.close();
  } finally {
    await browser.close();
    await srv.close();
  }

  return { ok: failures.length === 0, routesVisited: ["/"], actionsExecuted, webhooksTested: 0, failures };
}
