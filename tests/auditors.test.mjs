import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runStaticAudit } from "../src/auditors/index.mjs";

function mkTempDir(prefix = "nf-audit-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("Shopify auditor flags native <form method='post'>, missing write_app_proxy, missing GDPR webhooks, dual-Prisma drift, and Cloud Run /healthz trap", async () => {
  const dir = mkTempDir("nf-shopify-bad-");
  fs.writeFileSync(
    path.join(dir, "shopify.app.toml"),
    [
      'name = "BadLedger"',
      'client_id = "12345"',
      'application_url = "https://badledger-123.us-central1.run.app"',
      "",
      "[access_scopes]",
      'scopes = "read_products"',
      "",
      "[app_proxy]",
      'url = "https://badledger-123.us-central1.run.app/apps/proxy"',
      'subpath = "proxy"',
      'prefix = "apps"',
      "",
      "[webhooks]",
      'api_version = "2026-01"',
    ].join("\n"),
  );

  fs.mkdirSync(path.join(dir, "app", "routes"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "app", "routes", "app.packaging.tsx"),
    `export default function Packaging() { return <form method="post"><button type="submit">Save</button></form>; }`,
  );
  fs.writeFileSync(path.join(dir, "Dockerfile"), 'HEALTHCHECK CMD curl -f https://badledger-123.us-central1.run.app/healthz\n');

  fs.mkdirSync(path.join(dir, "prisma"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "prisma", "schema.prisma"),
    `model ShopSettings {\n  id String @id\n  shop String @unique\n  newColumn String?\n}\n`,
  );
  fs.writeFileSync(
    path.join(dir, "prisma", "schema.postgresql.prisma"),
    `model ShopSettings {\n  id String @id\n  shop String @unique\n}\n`,
  );

  const res = await runStaticAudit({ dir, surfaces: ["shopify"] });
  assert.equal(res.ok, false);
  const rules = new Set(res.findings.filter((f) => f.severity === "ERROR").map((f) => f.ruleId));
  assert.ok(rules.has("SHOPIFY_NATIVE_FORM_POST"), `missing SHOPIFY_NATIVE_FORM_POST in ${[...rules]}`);
  assert.ok(rules.has("SHOPIFY_PROXY_SCOPE_MISSING"), `missing SHOPIFY_PROXY_SCOPE_MISSING in ${[...rules]}`);
  assert.ok(rules.has("SHOPIFY_GDPR_WEBHOOKS_MISSING"), `missing SHOPIFY_GDPR_WEBHOOKS_MISSING in ${[...rules]}`);
  assert.ok(rules.has("SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT"), `missing SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT in ${[...rules]}`);
  assert.ok(rules.has("SHOPIFY_CLOUDRUN_HEALTHZ_TRAP"), `missing SHOPIFY_CLOUDRUN_HEALTHZ_TRAP in ${[...rules]}`);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("Shopify auditor passes a compliant embedded React Router app", async () => {
  const dir = mkTempDir("nf-shopify-good-");
  fs.writeFileSync(
    path.join(dir, "shopify.app.toml"),
    [
      'name = "CleanLedger"',
      'client_id = "12345"',
      'application_url = "https://cleanledger-123.us-central1.run.app"',
      "",
      "[access_scopes]",
      'scopes = "read_products,write_app_proxy"',
      "",
      "[app_proxy]",
      'url = "https://cleanledger-123.us-central1.run.app/apps/proxy"',
      'subpath = "proxy"',
      'prefix = "apps"',
      "",
      "[webhooks]",
      'api_version = "2026-01"',
      "[[webhooks.subscriptions]]",
      'compliance_topics = ["customers/data_request", "customers/redact", "shop/redact"]',
      'uri = "/webhooks/compliance"',
    ].join("\n"),
  );
  fs.mkdirSync(path.join(dir, "app", "routes"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "app", "root.tsx"),
    `<head><meta name="shopify-api-key" content={apiKey} /><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js" /></head>`,
  );
  fs.writeFileSync(
    path.join(dir, "app", "routes", "app.packaging.tsx"),
    `import { Form } from "react-router"; export default function P() { return <Form method="post"><button type="submit">Save</button></Form>; }`,
  );
  fs.writeFileSync(path.join(dir, "app", "routes", "api.health.tsx"), `export const loader = () => Response.json({ok:true});`);
  fs.mkdirSync(path.join(dir, "prisma"), { recursive: true });
  const schema = `model ShopSettings {\n  id String @id\n  shop String @unique\n}\n`;
  fs.writeFileSync(path.join(dir, "prisma", "schema.prisma"), schema);
  fs.writeFileSync(path.join(dir, "prisma", "schema.postgresql.prisma"), schema);

  const res = await runStaticAudit({ dir, surfaces: ["shopify"] });
  assert.equal(res.ok, true, JSON.stringify(res.findings));

  fs.rmSync(dir, { recursive: true, force: true });
});

test("Atlassian Forge, Firestore, Apify, and Common secret auditors catch critical compliance bugs", async () => {
  const forgeDir = mkTempDir("nf-forge-bad-");
  fs.writeFileSync(path.join(forgeDir, "manifest.yml"), "modules:\n  macro: []\n");
  const fRes = await runStaticAudit({ dir: forgeDir, surfaces: ["atlassian-forge"] });
  assert.equal(fRes.ok, false);
  assert.ok(fRes.findings.some((f) => f.ruleId === "FORGE_LEGAL_OR_MANIFEST_MISSING"));

  const webDir = mkTempDir("nf-web-bad-");
  fs.writeFileSync(
    path.join(webDir, "firestore.rules"),
    "rules_version = '2';\nservice cloud.firestore { match /databases/{db}/documents { match /{document=**} { allow read, write: if true; } } }",
  );
  fs.mkdirSync(path.join(webDir, "src"), { recursive: true });
  const syntheticStripeToken = ["sk", "live", "99887766554433221100aabbcc"].join("_");
  fs.writeFileSync(path.join(webDir, "src", "config.ts"), `export const KEY = "${syntheticStripeToken}";\n`);
  const wRes = await runStaticAudit({ dir: webDir, surfaces: ["web-firebase"] });
  assert.equal(wRes.ok, false);
  const wRules = new Set(wRes.findings.map((f) => f.ruleId));
  assert.ok(wRules.has("FIRESTORE_OPEN_WILDCARD"));
  assert.ok(wRules.has("COMMON_HARDCODED_SECRET"));

  const apifyDir = mkTempDir("nf-apify-bad-");
  fs.mkdirSync(path.join(apifyDir, ".actor"), { recursive: true });
  fs.writeFileSync(path.join(apifyDir, ".actor", "actor.json"), "{ invalid json");
  const aRes = await runStaticAudit({ dir: apifyDir, surfaces: ["apify"] });
  assert.equal(aRes.ok, false);
  assert.ok(aRes.findings.some((f) => f.ruleId === "APIFY_SCHEMA_INVALID"));

  fs.rmSync(forgeDir, { recursive: true, force: true });
  fs.rmSync(webDir, { recursive: true, force: true });
  fs.rmSync(apifyDir, { recursive: true, force: true });
});
