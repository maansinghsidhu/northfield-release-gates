import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { runLiveProbe } from "../src/crawlers/live-probe.mjs";
import { crawlShopifyServer } from "../src/crawlers/shopify-harness.mjs";

const TEST_API_KEY = "nf_test_client_id";
const TEST_API_SECRET = "shpss_test_secret_for_release_gate_12345";

function verifyBearerOrQueryJwt(req, urlObj) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ") && auth.slice(7).split(".").length === 3) {
    return true;
  }
  const idToken = urlObj.searchParams.get("id_token") || "";
  if (idToken.split(".").length === 3) {
    return true;
  }
  return false;
}

function startFixtureShopifyApp({ brokenNativeForm = false, brokenErrorBoundary = false, brokenWebhookIdempotency = false } = {}) {
  const seenWebhookIds = new Set();

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, "http://127.0.0.1");

    if (urlObj.pathname === "/api/health" || urlObj.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (urlObj.pathname === "/privacy" || urlObj.pathname === "/terms" || urlObj.pathname === "/support") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body><h1>${urlObj.pathname}</h1></body></html>`);
      return;
    }

    if (urlObj.pathname.startsWith("/webhooks/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks);
      const sentHmac = req.headers["x-shopify-hmac-sha256"] || "";
      const expected = createHmac("sha256", TEST_API_SECRET).update(rawBody).digest("base64");
      if (sentHmac !== expected) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("Unauthorized HMAC");
        return;
      }
      const whId = req.headers["x-shopify-webhook-id"] || "";
      if (whId && seenWebhookIds.has(whId) && brokenWebhookIdempotency) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("PrismaClientKnownRequestError: Unique constraint failed P2002");
        return;
      }
      if (whId) seenWebhookIds.add(whId);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ received: true }));
      return;
    }

    // Embedded /app* routes: initial GET /app has ?id_token=..., sub-routes and POSTs MUST carry Authorization: Bearer!
    // Notably, cookies are completely ignored (simulating 3rd-party cookie block inside admin.shopify.com iframe).
    if (urlObj.pathname.startsWith("/app")) {
      res.setHeader("Content-Security-Policy", "frame-ancestors https://*.myshopify.com https://admin.shopify.com;");
      if (!verifyBearerOrQueryJwt(req, urlObj)) {
        res.writeHead(400, { "content-type": "text/html" });
        res.end("<html><body><h2>PackLedger encountered an error</h2><p>Unexpected Server Error</p></body></html>");
        return;
      }

      if (req.method === "POST" && urlObj.pathname === "/app/settings") {
        if (brokenErrorBoundary) {
          // Simulates HTTP 200 HTML rendering an ErrorBoundary!
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<html><body><h2>PackLedger encountered an error</h2><p>Unexpected Server Error</p></body></html>");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ saved: true }));
        return;
      }

      const formHtml = brokenNativeForm
        ? `<form method="post" action="/app/packaging"><input name="boxName" value="Mailer" /><button type="submit">Save Box</button></form>`
        : `<form id="clean-form" onsubmit="event.preventDefault(); fetch('/app/settings', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({box:'Mailer'}) }).then(r => r.json()).then(() => { document.getElementById('result').textContent = 'Saved OK'; });"><input name="boxName" value="Mailer" /><button type="submit">Save Settings</button></form>`;

      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html>
        <html>
          <head>
            <meta name="shopify-api-key" content="${TEST_API_KEY}" />
            <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>
          </head>
          <body>
            <nav>
              <a href="/app" onclick="event.preventDefault(); fetch('/app/packaging').then(r=>r.text()).then(()=>{history.pushState({},'','/app/packaging');});">Packaging</a>
              <a href="/app/settings" onclick="event.preventDefault(); history.pushState({},'','/app/settings');">Settings</a>
            </nav>
            <h1>Embedded Command Center (${urlObj.pathname})</h1>
            ${formHtml}
            <div id="result"></div>
          </body>
        </html>`);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("Shopify iframe harness catches PackLedger-class native <form method='post'> HTTP 400 without Bearer token", async () => {
  const srv = await startFixtureShopifyApp({ brokenNativeForm: true });
  try {
    const res = await crawlShopifyServer({
      baseUrl: srv.baseUrl,
      apiKey: TEST_API_KEY,
      apiSecret: TEST_API_SECRET,
      routes: ["/app", "/app/packaging"],
      webhookPaths: ["/webhooks/compliance"],
    });
    assert.equal(res.ok, false);
    assert.ok(
      res.failures.some((f) => f.status === 400 || /encountered an error|Unexpected Server Error/i.test(f.detail)),
      `Expected HTTP 400 or ErrorBoundary failure, got: ${JSON.stringify(res.failures)}`,
    );
  } finally {
    await srv.close();
  }
});

test("Shopify iframe harness catches HTTP 200 ErrorBoundary ('Unexpected Server Error') and duplicate webhook P2002 crash", async () => {
  const srv = await startFixtureShopifyApp({ brokenErrorBoundary: true, brokenWebhookIdempotency: true });
  try {
    const res = await crawlShopifyServer({
      baseUrl: srv.baseUrl,
      apiKey: TEST_API_KEY,
      apiSecret: TEST_API_SECRET,
      routes: ["/app", "/app/settings"],
      webhookPaths: ["/webhooks/fulfillments/create"],
    });
    assert.equal(res.ok, false);
    assert.ok(
      res.failures.some((f) => f.kind === "ERROR_BOUNDARY_RESPONSE" || f.kind === "ERROR_BOUNDARY_DOM"),
      `Expected ERROR_BOUNDARY failure in ${JSON.stringify(res.failures)}`,
    );
    assert.ok(res.failures.some((f) => f.kind === "WEBHOOK_IDEMPOTENCY_FAIL"), JSON.stringify(res.failures));
  } finally {
    await srv.close();
  }
});

test("nf-gate probe refuses to re-stamp a stale verdict after source files changed (Critical #2)", async () => {
  const fsMod = await import("node:fs");
  const osMod = await import("node:os");
  const pathMod = await import("node:path");
  const { writeVerdict, verifyVerdict } = await import("../src/verdict.mjs");
  const { runCliCommand } = await import("../src/runner.mjs");

  const srv = await startFixtureShopifyApp({});
  const dir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), "nf-probe-stale-"));
  try {
    fsMod.writeFileSync(pathMod.join(dir, "shopify.app.toml"), 'client_id = "123"\n');
    fsMod.writeFileSync(pathMod.join(dir, "app.tsx"), "export const v = 1;\n");
    writeVerdict(dir, {
      status: "PASS",
      surfaces: { shopify: "PASS" },
      gates: { audit: "PASS", build: "PASS", crawl: "PASS" },
    });

    // Edit source file AFTER nf-gate full
    fsMod.writeFileSync(pathMod.join(dir, "app.tsx"), "export const v = 2;\n");

    // Running nf-gate probe MUST NOT re-stamp PASS over a modified source tree!
    const probeOk = await runCliCommand({ cmd: "probe", dir, url: srv.baseUrl, surface: "shopify" });
    assert.equal(probeOk, false, "nf-gate probe must fail when existing verdict treeFingerprint is stale");
    const check = verifyVerdict(dir, { requiredSurface: "shopify", requireLiveProbe: true });
    assert.equal(check.ok, false);
  } finally {
    await srv.close();
    fsMod.rmSync(dir, { recursive: true, force: true });
  }
});

test("Shopify iframe harness and liveProbe pass clean fetch-authenticated actions and idempotent HMAC webhooks", async () => {
  const srv = await startFixtureShopifyApp({});
  try {
    const res = await crawlShopifyServer({
      baseUrl: srv.baseUrl,
      apiKey: TEST_API_KEY,
      apiSecret: TEST_API_SECRET,
      routes: ["/app", "/app/settings"],
      webhookPaths: ["/webhooks/compliance", "/webhooks/fulfillments/create"],
    });
    assert.equal(res.ok, true, JSON.stringify(res.failures));
    assert.ok(res.actionsExecuted >= 1);
    assert.ok(res.webhooksTested >= 2);

    const probe = await runLiveProbe(srv.baseUrl, { surface: "shopify", webhookPath: "/webhooks/compliance" });
    assert.equal(probe.ok, true, JSON.stringify(probe.checks));
  } finally {
    await srv.close();
  }
});
