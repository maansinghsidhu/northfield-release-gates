import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeTreeFingerprint } from "../src/fingerprint.mjs";
import { writeVerdict } from "../src/verdict.mjs";

import { fileURLToPath } from "node:url";

const GLOBAL_HOOK = "C:\\Users\\maani\\.gemini\\config\\plugins\\release-gate\\scripts\\release_gate_hook.py";
const REPO_HOOK = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "antigravity-plugin",
  "scripts",
  "release_gate_hook.py",
);
const HOOK_SCRIPT = fs.existsSync(GLOBAL_HOOK) ? GLOBAL_HOOK : REPO_HOOK;

function runHook(event, payload) {
  const pyBin = process.platform === "win32" ? "python" : "python3";
  const res = spawnSync(pyBin, [HOOK_SCRIPT, event], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(res.status, 0, `Hook exited ${res.status}: ${res.stderr}`);
  return JSON.parse((res.stdout || "{}").trim() || "{}");
}

function mkTempDir(prefix = "nf-hook-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("release_gate_hook.py denies shopify app deploy without verdict and resolves cd/Set-Location target dir", () => {
  const appDir = mkTempDir("nf-hook-shopify-");
  fs.writeFileSync(
    path.join(appDir, "shopify.app.toml"),
    'client_id = "123"\napplication_url = "https://myapp-123.us-central1.run.app"\n',
  );
  fs.writeFileSync(path.join(appDir, "index.ts"), "export const ok = true;\n");

  const out1 = runHook("pre_tool", {
    cwd: os.tmpdir(),
    toolCall: {
      name: "run_command",
      args: { CommandLine: `Set-Location "${appDir}"; npx shopify app deploy --force` },
    },
  });
  assert.equal(out1.decision, "deny");
  assert.match(out1.reason, /RELEASE GATE/i);

  fs.rmSync(appDir, { recursive: true, force: true });
});

test("release_gate_hook.py matches Node treeFingerprint byte-for-byte, allows gcloud after local PASS, requires liveProbe for shopify app deploy, and invalidates on 1-byte edit", () => {
  const appDir = mkTempDir("nf-hook-flow-");
  fs.writeFileSync(
    path.join(appDir, "shopify.app.toml"),
    'client_id = "123"\napplication_url = "https://myapp-123.us-central1.run.app"\n',
  );
  fs.mkdirSync(path.join(appDir, "app", "routes"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "app", "routes", "app.tsx"), "export default function App() { return null; }\n");

  // 0. An audit-only verdict (where build or crawl was SKIPPED) MUST be rejected by pre_tool!
  writeVerdict(appDir, {
    status: "PASS",
    surfaces: { shopify: "PASS" },
    gates: { audit: "PASS", build: "SKIPPED", crawl: "SKIPPED" },
    liveProbe: { status: "PASS", url: "https://myapp-123.us-central1.run.app" },
  });
  const auditOnlyBlocked = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "run_command", args: { CommandLine: "npx shopify app deploy" } },
  });
  assert.equal(auditOnlyBlocked.decision, "deny");
  assert.match(auditOnlyBlocked.reason, /build|crawl|SKIPPED|full/i);

  const nodeFp = computeTreeFingerprint(appDir);
  writeVerdict(appDir, {
    status: "PASS",
    surfaces: { shopify: "PASS" },
    gates: { audit: "PASS", build: "PASS", crawl: "PASS" },
  });

  // 1. gcloud run deploy is allowed once local audit+build+crawl verdict is PASS
  const gcloudOut = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "run_command", args: { CommandLine: "gcloud run deploy myapp --source ." } },
  });
  assert.notEqual(gcloudOut.decision, "deny", `gcloud should be allowed: ${JSON.stringify(gcloudOut)}`);

  // 2. shopify app deploy is still denied until liveProbe is PASS
  const shopifyBeforeProbe = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "run_command", args: { CommandLine: "npx shopify app deploy" } },
  });
  assert.equal(shopifyBeforeProbe.decision, "deny");
  assert.match(shopifyBeforeProbe.reason, /liveProbe|probe/i);

  // 3. Add passing liveProbe -> shopify app deploy AND APP_STORE_SUBMISSION.md write are allowed
  writeVerdict(appDir, {
    status: "PASS",
    surfaces: { shopify: "PASS" },
    gates: { audit: "PASS", build: "PASS", crawl: "PASS" },
    liveProbe: { status: "PASS", url: "https://myapp-123.us-central1.run.app" },
  });
  assert.equal(computeTreeFingerprint(appDir).hash, nodeFp.hash);

  const shopifyAfterProbe = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "run_command", args: { CommandLine: "npx shopify app deploy" } },
  });
  assert.notEqual(shopifyAfterProbe.decision, "deny", JSON.stringify(shopifyAfterProbe));

  const docAllowed = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "write_file", args: { Path: path.join(appDir, "docs", "APP_STORE_SUBMISSION.md") } },
  });
  assert.notEqual(docAllowed.decision, "deny");

  // 4. Editing 1 byte in app.tsx invalidates treeFingerprint -> blocks APP_STORE_SUBMISSION.md write!
  fs.writeFileSync(path.join(appDir, "app", "routes", "app.tsx"), "export default function App() { return <div/>; }\n");
  const docDenied = runHook("pre_tool", {
    cwd: appDir,
    toolCall: { name: "write_file", args: { Path: path.join(appDir, "docs", "APP_STORE_SUBMISSION.md") } },
  });
  assert.equal(docDenied.decision, "deny");
  assert.match(docDenied.reason, /tree|changed|stale/i);

  fs.rmSync(appDir, { recursive: true, force: true });
});

test("release_gate_hook.py enforces hybrid surface isolation and zero-friction Stop hook", () => {
  const hybridDir = mkTempDir("nf-hook-hybrid-");
  fs.writeFileSync(path.join(hybridDir, "firebase.json"), "{}");
  fs.mkdirSync(path.join(hybridDir, "android", "app"), { recursive: true });
  fs.writeFileSync(path.join(hybridDir, "android", "app", "build.gradle"), "");

  writeVerdict(hybridDir, {
    status: "PASS",
    surfaces: { "web-firebase": "PASS", android: "SKIPPED" },
    gates: { audit: "PASS", build: "PASS", crawl: "PASS" },
  });

  const fbAllow = runHook("pre_tool", {
    cwd: hybridDir,
    toolCall: { name: "run_command", args: { CommandLine: "firebase deploy --only hosting" } },
  });
  assert.notEqual(fbAllow.decision, "deny");

  const gradleDeny = runHook("pre_tool", {
    cwd: hybridDir,
    toolCall: { name: "run_command", args: { CommandLine: ".\\gradlew.bat bundleRelease" } },
  });
  assert.equal(gradleDeny.decision, "deny");

  // Stop hook: normal coding prompt -> {}
  const stopNormal = runHook("stop", {
    cwd: hybridDir,
    lastUserInput: "Fix the CSS padding on the header",
    terminationReason: "NO_TOOL_CALL",
    continuationActive: false,
  });
  assert.notEqual(stopNormal.decision, "continue");

  // Stop hook: readiness prompt on repo without passing verdict -> continue!
  const unverifiedDir = mkTempDir("nf-hook-unverified-");
  fs.writeFileSync(path.join(unverifiedDir, "shopify.app.toml"), 'client_id = "123"\n');
  const stopReadiness = runHook("stop", {
    cwd: unverifiedDir,
    lastUserInput: "Is this app ready for review on the Shopify App Store?",
    terminationReason: "NO_TOOL_CALL",
    continuationActive: false,
  });
  assert.equal(stopReadiness.decision, "continue");

  // Stop hook: does NOT loop when continuationActive is true
  const stopNoLoop = runHook("stop", {
    cwd: unverifiedDir,
    lastUserInput: "Is this app ready for review on the Shopify App Store?",
    terminationReason: "NO_TOOL_CALL",
    continuationActive: true,
  });
  assert.notEqual(stopNoLoop.decision, "continue");

  fs.rmSync(hybridDir, { recursive: true, force: true });
  fs.rmSync(unverifiedDir, { recursive: true, force: true });
});
