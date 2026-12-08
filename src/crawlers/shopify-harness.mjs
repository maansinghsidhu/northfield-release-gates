import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const ERROR_BOUNDARY_RE =
  /\bencountered an error\b|Unexpected Server Error|Unexpected Application Error|Internal Server Error|Minified React error/i;

const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

function base64Url(str) {
  return Buffer.from(str)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export function mintShopifyJwt({ shop, apiKey, apiSecret }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      iss: `https://${shop}/admin`,
      dest: `https://${shop}`,
      aud: apiKey,
      sub: "900100200",
      exp: now + 3600,
      nbf: now - 60,
      iat: now - 5,
      jti: randomUUID(),
      sid: "nf_gate_sid_01",
    }),
  );
  const unsigned = `${header}.${payload}`;
  const sig = createHmac("sha256", apiSecret)
    .update(unsigned)
    .digest("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `${unsigned}.${sig}`;
}

export function resolveBrowserExecutable() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHttpReady(baseUrl, timeoutMs = 25000) {
  const start = Date.now();
  const paths = ["/api/health", "/healthz", "/"];
  while (Date.now() - start < timeoutMs) {
    for (const p of paths) {
      try {
        const res = await fetch(`${baseUrl}${p}`);
        if (res.status < 500) return;
      } catch {
        // retry
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

function buildAppBridgeShimJs({ shop, apiKey, jwt }) {
  // Mirrors real App Bridge v4 inside admin.shopify.com:
  // ONLY patches window.fetch and XMLHttpRequest with Authorization: Bearer <jwt>.
  // Deliberately does NOT add tokens to native HTML <form method="post"> submits!
  return `
    (() => {
      const TOKEN = ${JSON.stringify(jwt)};
      const SHOP = ${JSON.stringify(shop)};
      const API_KEY = ${JSON.stringify(apiKey)};
      window.shopify = {
        config: { shop: SHOP, apiKey: API_KEY, locale: "en" },
        idToken: async () => TOKEN,
        toast: { show: () => {} },
        loading: () => {},
         modal: { show: () => {}, hide: () => {} },
      };
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const urlStr = typeof input === "string" ? input : (input instanceof URL ? input.href : (input && input.url) || "");
        const isSameOrigin = !urlStr.startsWith("http") || urlStr.startsWith(window.location.origin);
        if (isSameOrigin) {
          const headers = new Headers(init.headers || (typeof input === "object" && input ? input.headers : undefined) || {});
          if (!headers.has("Authorization")) {
            headers.set("Authorization", "Bearer " + TOKEN);
          }
          return origFetch(input, { ...init, headers, credentials: "omit" });
        }
        return origFetch(input, init);
      };
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url, ...rest) {
        this.__nfUrl = String(url || "");
        return origOpen.call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function(...args) {
        if (!this.__nfUrl.startsWith("http") || this.__nfUrl.startsWith(window.location.origin)) {
          try { this.setRequestHeader("Authorization", "Bearer " + TOKEN); } catch {}
        }
        return origSend.apply(this, args);
      };
    })();
  `;
}

async function testShopifyWebhooks({ baseUrl, shop, apiSecret, webhookPaths }) {
  const failures = [];
  let tested = 0;

  for (const whPath of webhookPaths) {
    tested++;
    const topic = whPath.includes("refund")
      ? "refunds/create"
      : whPath.includes("fulfillment")
        ? "fulfillments/create"
        : whPath.includes("product")
          ? "products/update"
          : whPath.includes("subscription")
            ? "app_subscriptions/update"
            : "customers/data_request";

    const payload = JSON.stringify({
      id: 9911223344,
      shop_id: 1001,
      shop_domain: shop,
      customer: { id: 123, email: "privacy@example.com" },
      orders_requested: [],
      line_items: [],
    });

    // 1. Invalid HMAC MUST return 401
    const badRes = await fetch(`${baseUrl}${whPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Topic": topic,
        "X-Shopify-Shop-Domain": shop,
        "X-Shopify-Hmac-Sha256": "invalidsignature==",
        "X-Shopify-Webhook-Id": randomUUID(),
      },
      body: payload,
    });
    if (badRes.status !== 401 && badRes.status !== 403 && badRes.status !== 400) {
      failures.push({
        kind: "WEBHOOK_HMAC_BYPASS",
        url: whPath,
        status: badRes.status,
        detail: `Tampered HMAC on ${whPath} returned HTTP ${badRes.status} (expected 401 Unauthorized).`,
      });
      continue;
    }

    // 2. Valid HMAC MUST return 2xx AND duplicate delivery with identical Webhook-Id MUST be idempotent (no P2002 500!)
    const validHmac = createHmac("sha256", apiSecret).update(Buffer.from(payload, "utf8")).digest("base64");
    const sharedWebhookId = `nf-wh-${randomUUID()}`;
    const headers = {
      "Content-Type": "application/json",
      "X-Shopify-Topic": topic,
      "X-Shopify-Shop-Domain": shop,
      "X-Shopify-Hmac-Sha256": validHmac,
      "X-Shopify-Webhook-Id": sharedWebhookId,
      "X-Shopify-API-Version": "2026-01",
    };

    const res1 = await fetch(`${baseUrl}${whPath}`, { method: "POST", headers, body: payload });
    if (res1.status >= 400) {
      const errTxt = (await res1.text()).slice(0, 240);
      failures.push({
        kind: "WEBHOOK_VALID_FAIL",
        url: whPath,
        status: res1.status,
        detail: `Valid signed webhook ${topic} on ${whPath} failed with HTTP ${res1.status}: ${errTxt}`,
      });
      continue;
    }

    const res2 = await fetch(`${baseUrl}${whPath}`, { method: "POST", headers, body: payload });
    if (res2.status >= 400) {
      const errTxt = (await res2.text()).slice(0, 240);
      failures.push({
        kind: "WEBHOOK_IDEMPOTENCY_FAIL",
        url: whPath,
        status: res2.status,
        detail: `Duplicate delivery of webhook ${topic} (${sharedWebhookId}) crashed with HTTP ${res2.status}: ${errTxt}`,
      });
    }
  }

  return { tested, failures };
}

export async function crawlShopifyServer({
  baseUrl,
  shop = "nf-review-gate.myshopify.com",
  apiKey = "nf_gate_client_key",
  apiSecret = "shpss_nf_gate_secret_key_2026_verify",
  routes = ["/app"],
  webhookPaths = [],
  scenariosFn = null,
}) {
  const failures = [];
  const routesVisited = [];
  let actionsExecuted = 0;

  const jwt = mintShopifyJwt({ shop, apiKey, apiSecret });
  const hostParam = Buffer.from(`admin.shopify.com/store/${shop.replace(".myshopify.com", "")}`).toString("base64");
  const entryQuery = `embedded=1&shop=${encodeURIComponent(shop)}&host=${encodeURIComponent(hostParam)}&id_token=${encodeURIComponent(jwt)}`;

  const executablePath = resolveBrowserExecutable();
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

  try {
    const context = await browser.newContext({
      userAgent: DESKTOP_CHROME_UA,
      viewport: { width: 1440, height: 900 },
    });

    const shimJs = buildAppBridgeShimJs({ shop, apiKey, jwt });
    await context.addInitScript(shimJs);
    await context.route("**/shopifycloud/app-bridge.js*", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: shimJs }),
    );
    // Block cookies on same-origin requests to strictly simulate 3rd-party cookie blocking in admin.shopify.com iframe
    await context.route(`${baseUrl}/**`, async (route) => {
      const headers = { ...route.request().headers() };
      delete headers.cookie;
      await route.continue({ headers });
    });

    const page = await context.newPage();
    const pendingReads = [];
    page.on("pageerror", (err) => {
      failures.push({
        kind: "PAGE_ERROR",
        url: page.url(),
        detail: `Uncaught browser exception: ${err.message}`,
      });
    });

    page.on("response", (resp) => {
      const p = (async () => {
        const u = resp.url();
        if (!u.startsWith(baseUrl)) return;
        const status = resp.status();
        if (status >= 400) {
          failures.push({
            kind: "HTTP_ERROR",
            url: u.replace(baseUrl, ""),
            status,
            detail: `${resp.request().method()} ${u.replace(baseUrl, "")} returned HTTP ${status}`,
          });
          return;
        }
        const ct = (resp.headers()["content-type"] || "").toLowerCase();
        if (ct.includes("text/html") || ct.includes("application/json") || ct.includes("text/x-script")) {
          try {
            const body = await resp.text();
            if (body.length < 512_000 && ERROR_BOUNDARY_RE.test(body)) {
              failures.push({
                kind: "ERROR_BOUNDARY_RESPONSE",
                url: u.replace(baseUrl, ""),
                status,
                detail: `Response from ${resp.request().method()} ${u.replace(baseUrl, "")} contained ErrorBoundary crash text.`,
              });
            }
          } catch {
            // ignore streaming/disposed body reads
          }
        }
      })();
      pendingReads.push(p);
    });

    // 1. Entry navigation with ?id_token=...
    const entryUrl = `${baseUrl}/app?${entryQuery}`;
    await page.goto(entryUrl, { waitUntil: "networkidle", timeout: 20000 });
    routesVisited.push("/app");

    const checkDomCrash = async (labelUrl) => {
      const bodyTxt = (await page.textContent("body")) || "";
      if (ERROR_BOUNDARY_RE.test(bodyTxt)) {
        failures.push({
          kind: "ERROR_BOUNDARY_DOM",
          url: labelUrl,
          detail: `Rendered DOM on ${labelUrl} displayed an ErrorBoundary ('${bodyTxt.slice(0, 140).trim()}').`,
        });
      }
      if (/Refreshing Shopify session/i.test(bodyTxt)) {
        failures.push({
          kind: "AUTH_LOOP_HANG",
          url: labelUrl,
          detail: `Rendered DOM on ${labelUrl} hung on 'Refreshing Shopify session…'`,
        });
      }
    };

    await checkDomCrash("/app");

    // Discover additional internal /app/* links rendered in NavMenu or body
    const domLinks = await page.$$eval("a[href]", (els) =>
      els.map((a) => a.getAttribute("href") || "").filter((h) => h.startsWith("/app")),
    );
    const allRoutes = [...new Set([...routes, ...domLinks.map((h) => h.split("?")[0])])];

    const exerciseCurrentPageControls = async (routePath) => {
      // Fill empty text/number inputs inside forms with safe synthetic data before submitting
      const inputs = await page.locator("form input:visible:not([type='hidden']):not([type='submit']):not([type='checkbox']):not([type='radio'])").all();
      for (const inp of inputs.slice(0, 8)) {
        try {
          const curVal = await inp.inputValue();
          if (!curVal) {
            const typeAttr = ((await inp.getAttribute("type")) || "text").toLowerCase();
            if (typeAttr === "number") await inp.fill("12");
            else if (typeAttr === "email") await inp.fill("qa@northfieldsoftware.co.uk");
            else if (typeAttr === "url") await inp.fill("https://northfieldsoftware.co.uk");
            else await inp.fill("NF-QA-Sample");
          }
        } catch {
          // ignore detached inputs
        }
      }

      // Click safe submit/action buttons (skip external OAuth/billing redirects or destructive deletes on first pass)
      const buttons = await page.locator("button:visible, [role='button']:visible, input[type='submit']:visible").all();
      for (const btn of buttons.slice(0, 10)) {
        try {
          const label = ((await btn.textContent()) || "").trim();
          if (/delete\s+account|uninstall|revoke|upgrade\s+to|subscribe|manage\s+billing\s+on\s+shopify/i.test(label)) {
            continue;
          }
          const isDisabled = await btn.isDisabled();
          if (isDisabled) continue;
          actionsExecuted++;
          await btn.click({ timeout: 3500 });
          await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
          await page.waitForTimeout(150);
          await checkDomCrash(routePath);
          // If native form navigated away or hit an error page, return to /app entry so remaining routes can be tested
          if (!page.url().startsWith(`${baseUrl}/app`)) {
            await page.goto(entryUrl, { waitUntil: "networkidle", timeout: 15000 });
            break;
          }
        } catch {
          // button may have closed modal or re-rendered
        }
      }
    };

    // Exercise controls on /app first
    await exerciseCurrentPageControls("/app");

    // Navigate across every sub-route via client-side history/Link click WITHOUT ?id_token= in URL!
    for (const rPath of allRoutes) {
      if (rPath === "/app") continue;
      if (!page.url().startsWith(`${baseUrl}/app`)) {
        await page.goto(entryUrl, { waitUntil: "networkidle", timeout: 15000 });
      }
      const linkLoc = page.locator(`a[href="${rPath}"], a[href^="${rPath}?"]`).first();
      if ((await linkLoc.count()) > 0) {
        await linkLoc.click({ timeout: 4000 }).catch(async () => {
          await page.evaluate((p) => {
            window.history.pushState({}, "", p);
            window.dispatchEvent(new PopStateEvent("popstate"));
          }, rPath);
        });
      } else {
        // Trigger React Router client navigation via synthetic shopify:navigate event (used in AppShellLayout!)
        await page.evaluate((p) => {
          const a = document.createElement("a");
          a.setAttribute("href", p);
          document.body.appendChild(a);
          a.dispatchEvent(new CustomEvent("shopify:navigate", { bubbles: true }));
          a.remove();
        }, rPath);
      }
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(250);
      routesVisited.push(rPath);
      await checkDomCrash(rPath);
      await exerciseCurrentPageControls(rPath);
    }

    if (typeof scenariosFn === "function") {
      await scenariosFn({ page, baseUrl, shop, entryUrl });
    }

    await Promise.allSettled(pendingReads);
    await context.close();
  } finally {
    await browser.close();
  }

  // Run signed, tampered, and duplicate-idempotent webhook contract tests
  const whRes = await testShopifyWebhooks({ baseUrl, shop, apiSecret, webhookPaths });
  failures.push(...whRes.failures);

  return {
    ok: failures.length === 0,
    routesVisited: [...new Set(routesVisited)],
    actionsExecuted,
    webhooksTested: whRes.tested,
    failures,
  };
}

function discoverShopifyRoutesAndWebhooks(targetDir) {
  const routesDir = path.join(targetDir, "app", "routes");
  const routes = ["/app"];
  const webhookPaths = [];
  if (!fs.existsSync(routesDir)) return { routes, webhookPaths };

  for (const file of fs.readdirSync(routesDir)) {
    if (!/\.(tsx|ts|jsx|js)$/.test(file)) continue;
    const base = file.replace(/\.(tsx|ts|jsx|js)$/, "");
    if (base === "app" || base === "app._index") continue;
    if (base.startsWith("app.")) {
      const sub = base
        .slice(4)
        .split(".")
        .filter((seg) => !seg.startsWith("$") && seg !== "_index")
        .join("/");
      if (sub) routes.push(`/app/${sub}`);
    } else if (base.startsWith("webhooks.")) {
      const wh = "/" + base.split(".").join("/");
      webhookPaths.push(wh);
    }
  }
  return { routes: [...new Set(routes)], webhookPaths: [...new Set(webhookPaths)] };
}

export async function runShopifyTargetCrawl(targetDir) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const shop = "nf-review-gate.myshopify.com";
  const apiKey = "nf_gate_client_key_2026";
  const apiSecret = "shpss_nf_gate_secret_key_2026_verify";

  const tomlPath = path.join(targetDir, "shopify.app.toml");
  const toml = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : "";
  const scopesMatch = toml.match(/^\s*scopes\s*=\s*"([^"]*)"/m);
  const scopes = scopesMatch?.[1] || "read_products";

  // Seed offline session if Prisma client exists in target repo
  const prismaClientEntry = path.join(targetDir, "node_modules", "@prisma", "client", "index.js");
  if (fs.existsSync(prismaClientEntry)) {
    const { PrismaClient } = await import(pathToFileURL(prismaClientEntry).href);
    const prisma = new PrismaClient();
    try {
      await prisma.session.upsert({
        where: { id: `offline_${shop}` },
        create: {
          id: `offline_${shop}`,
          shop,
          state: "verified",
          isOnline: false,
          scope: scopes,
          expires: new Date(Date.now() + 7 * 86400_000),
          accessToken: "shpat_nf_gate_offline_token",
        },
        update: {
          scope: scopes,
          expires: new Date(Date.now() + 7 * 86400_000),
          accessToken: "shpat_nf_gate_offline_token",
        },
      });
    } finally {
      await prisma.$disconnect();
    }
  }

  const loaderPath = pathToFileURL(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "graphql-mock-loader.mjs"),
  ).href;

  const serveCli = path.join(targetDir, "node_modules", "@react-router", "serve", "dist", "cli.js");
  const buildEntry = path.join(targetDir, "build", "server", "index.js");
  if (!fs.existsSync(serveCli) || !fs.existsSync(buildEntry)) {
    return {
      ok: false,
      routesVisited: [],
      actionsExecuted: 0,
      webhooksTested: 0,
      failures: [{ kind: "BUILD_MISSING", url: "/", detail: "Missing build/server/index.js or @react-router/serve." }],
    };
  }

  const serverProc = spawn(process.execPath, ["--import", loaderPath, serveCli, buildEntry], {
    cwd: targetDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      SHOPIFY_API_KEY: apiKey,
      SHOPIFY_API_SECRET: apiSecret,
      SHOPIFY_APP_URL: baseUrl,
      SCOPES: scopes,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHttpReady(baseUrl, 25000);
    const { routes, webhookPaths } = discoverShopifyRoutesAndWebhooks(targetDir);
    let scenariosFn = null;
    const scenariosFile = path.join(targetDir, ".release-gate", "scenarios.mjs");
    if (fs.existsSync(scenariosFile)) {
      const mod = await import(pathToFileURL(scenariosFile).href);
      scenariosFn = mod.default || mod.runScenarios || null;
    }

    return await crawlShopifyServer({
      baseUrl,
      shop,
      apiKey,
      apiSecret,
      routes,
      webhookPaths,
      scenariosFn,
    });
  } finally {
    serverProc.kill("SIGTERM");
  }
}
