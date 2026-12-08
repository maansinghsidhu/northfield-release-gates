import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectProject } from "../src/detect.mjs";
import { computeTreeFingerprint } from "../src/fingerprint.mjs";
import { verifyVerdict, writeVerdict } from "../src/verdict.mjs";

function mkTempDir(prefix = "nf-gate-core-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("detectProject identifies single, hybrid, and nested monorepo targets", () => {
  const shopifyDir = mkTempDir("nf-shopify-");
  fs.writeFileSync(path.join(shopifyDir, "shopify.app.toml"), 'client_id = "abc"\n');
  const s = detectProject(shopifyDir);
  assert.equal(s.targets.length, 1);
  assert.deepEqual(s.targets[0].surfaces, ["shopify"]);

  const hybridDir = mkTempDir("nf-hybrid-");
  fs.writeFileSync(path.join(hybridDir, "firebase.json"), '{"hosting":{}}');
  fs.mkdirSync(path.join(hybridDir, "android", "app"), { recursive: true });
  fs.writeFileSync(path.join(hybridDir, "android", "app", "build.gradle"), "apply plugin: 'com.android.application'");
  const h = detectProject(hybridDir);
  assert.equal(h.targets.length, 1);
  assert.deepEqual(h.targets[0].surfaces, ["web-firebase", "android"]);

  const monoDir = mkTempDir("nf-mono-");
  fs.mkdirSync(path.join(monoDir, "stagegate"), { recursive: true });
  fs.writeFileSync(
    path.join(monoDir, "stagegate", "package.json"),
    JSON.stringify({ name: "stagegate", dependencies: { "monday-sdk-js": "^0.5.0" } }),
  );
  fs.mkdirSync(path.join(monoDir, "packages", "vaultflow"), { recursive: true });
  fs.writeFileSync(
    path.join(monoDir, "packages", "vaultflow", "manifest.json"),
    JSON.stringify({ defaultLocale: "en", location: { support: { ticket_sidebar: "assets/iframe.html" } } }),
  );
  const m = detectProject(monoDir);
  const rels = m.targets.map((t) => ({ relDir: t.relDir, surfaces: t.surfaces })).sort((a, b) => a.relDir.localeCompare(b.relDir));
  assert.deepEqual(rels, [
    { relDir: "packages/vaultflow", surfaces: ["zendesk"] },
    { relDir: "stagegate", surfaces: ["monday"] },
  ]);

  fs.rmSync(shopifyDir, { recursive: true, force: true });
  fs.rmSync(hybridDir, { recursive: true, force: true });
  fs.rmSync(monoDir, { recursive: true, force: true });
});

test("computeTreeFingerprint ignores .release-gate and sqlite journals and invalidates on 1-byte source change", () => {
  const dir = mkTempDir("nf-fp-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 1;\n");

  const fp1 = computeTreeFingerprint(dir);
  assert.equal(fp1.fileCount, 1);
  assert.match(fp1.hash, /^[0-9a-f]{64}$/);

  fs.mkdirSync(path.join(dir, ".release-gate"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".release-gate", "verdict.json"), '{"status":"PASS"}');
  fs.writeFileSync(path.join(dir, "dev.sqlite-journal"), "noise");
  fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "pkg", "index.js"), "module.exports = {}");

  const fp2 = computeTreeFingerprint(dir);
  assert.equal(fp2.hash, fp1.hash);

  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 2;\n");
  const fp3 = computeTreeFingerprint(dir);
  assert.notEqual(fp3.hash, fp1.hash);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("writeVerdict and verifyVerdict enforce hybrid surface isolation, liveProbe, and tree freshness", () => {
  const dir = mkTempDir("nf-verdict-");
  fs.writeFileSync(path.join(dir, "firebase.json"), "{}");
  fs.writeFileSync(path.join(dir, "app.ts"), "console.log('ok');\n");

  writeVerdict(dir, {
    status: "PARTIAL",
    surfaces: { "web-firebase": "PASS", android: "SKIPPED" },
    gates: { audit: "PASS", build: "PASS", crawl: "PASS" },
    summary: "Web surface verified",
  });

  const webCheck = verifyVerdict(dir, { requiredSurface: "web-firebase" });
  assert.equal(webCheck.ok, true);

  const wildcardCheck = verifyVerdict(dir);
  assert.equal(wildcardCheck.ok, false);

  const androidCheck = verifyVerdict(dir, { requiredSurface: "android" });
  assert.equal(androidCheck.ok, false);
  assert.match(androidCheck.reason, /android/i);

  const probeCheck = verifyVerdict(dir, { requiredSurface: "web-firebase", requireLiveProbe: true });
  assert.equal(probeCheck.ok, false);
  assert.match(probeCheck.reason, /liveProbe/i);

  // 1-byte source modification invalidates verdict immediately
  fs.writeFileSync(path.join(dir, "app.ts"), "console.log('modified');\n");
  const staleCheck = verifyVerdict(dir, { requiredSurface: "web-firebase" });
  assert.equal(staleCheck.ok, false);
  assert.match(staleCheck.reason, /treeFingerprint|changed|stale/i);

  fs.rmSync(dir, { recursive: true, force: true });
});
