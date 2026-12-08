import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runStaticAudit } from "./auditors/index.mjs";
import { runLiveProbe } from "./crawlers/live-probe.mjs";
import { runGenericWebCrawl } from "./crawlers/playwright-crawler.mjs";
import { runShopifyTargetCrawl } from "./crawlers/shopify-harness.mjs";
import { detectProject } from "./detect.mjs";
import { computeTreeFingerprint } from "./fingerprint.mjs";
import { writeVerdict } from "./verdict.mjs";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runShellStep(cwd, cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: 300_000,
    env: { ...process.env, CI: "true" },
  });
  return {
    ok: res.status === 0,
    code: res.status,
    output: `${res.stdout || ""}\n${res.stderr || ""}`.trim().slice(-1200),
  };
}

function runBuildAndUnitTests(target, activeSurfaces) {
  const findings = [];
  const pkgPath = path.join(target.dir, "package.json");
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : null;
  const scripts = pkg?.scripts || {};

  if (pkg && activeSurfaces.some((s) => s !== "android")) {
    if (scripts.setup && !process.env.DATABASE_URL_PG) {
      const s = runShellStep(target.dir, "npm", ["run", "setup"]);
      if (!s.ok) findings.push({ severity: "ERROR", ruleId: "BUILD_SETUP_FAIL", file: "package.json", message: s.output });
    }
    if (scripts.typecheck) {
      const tc = runShellStep(target.dir, "npm", ["run", "typecheck"]);
      if (!tc.ok) findings.push({ severity: "ERROR", ruleId: "TYPECHECK_FAIL", file: "tsconfig.json", message: tc.output });
    }
    if (scripts.test) {
      const ut = runShellStep(target.dir, "npm", ["test"]);
      if (!ut.ok) findings.push({ severity: "ERROR", ruleId: "UNIT_TEST_FAIL", file: "package.json", message: ut.output });
    }
    if (scripts.build) {
      const b = runShellStep(target.dir, "npm", ["run", "build"]);
      if (!b.ok) findings.push({ severity: "ERROR", ruleId: "PROD_BUILD_FAIL", file: "package.json", message: b.output });
    }
    if (scripts["db:validate:pg"]) {
      const pgv = runShellStep(target.dir, "npm", ["run", "db:validate:pg"]);
      if (!pgv.ok) findings.push({ severity: "ERROR", ruleId: "PG_SCHEMA_INVALID", file: "prisma/schema.postgresql.prisma", message: pgv.output });
    }
  }

  if (activeSurfaces.includes("android")) {
    const androidDir = fs.existsSync(path.join(target.dir, "android")) ? path.join(target.dir, "android") : target.dir;
    const gradlew = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
    if (fs.existsSync(path.join(androidDir, process.platform === "win32" ? "gradlew.bat" : "gradlew"))) {
      const gt = runShellStep(androidDir, gradlew, ["testDebugUnitTest"]);
      if (!gt.ok) findings.push({ severity: "ERROR", ruleId: "ANDROID_UNIT_TEST_FAIL", file: "build.gradle", message: gt.output });
    }
  }

  return { ok: findings.length === 0, findings };
}

export function initRepoWorkflow(rootDir) {
  const detected = detectProject(rootDir);
  const allSurfaces = [...new Set(detected.targets.flatMap((t) => t.surfaces))];
  let tplName = "web-release-gate.yml";
  if (allSurfaces.includes("shopify")) tplName = "shopify-release-gate.yml";
  else if (allSurfaces.includes("atlassian-forge")) tplName = "forge-release-gate.yml";
  else if (allSurfaces.includes("apify")) tplName = "apify-release-gate.yml";
  else if (allSurfaces.length === 1 && allSurfaces[0] === "android") tplName = "android-release-gate.yml";

  const tplSrc = path.join(PKG_ROOT, "templates", tplName);
  const wfDir = path.join(rootDir, ".github", "workflows");
  fs.mkdirSync(wfDir, { recursive: true });
  const destWf = path.join(wfDir, "release-gate.yml");
  fs.copyFileSync(tplSrc, destWf);

  const giPath = path.join(rootDir, ".gitignore");
  const giTxt = fs.existsSync(giPath) ? fs.readFileSync(giPath, "utf8") : "";
  if (!giTxt.split(/\r?\n/).some((l) => l.trim() === ".release-gate" || l.trim() === ".release-gate/")) {
    fs.writeFileSync(giPath, `${giTxt.replace(/\s*$/, "")}\n.release-gate/\n`, "utf8");
  }

  return { workflowPath: destWf, template: tplName, surfaces: allSurfaces };
}

export async function runFullGate(
  rootDir,
  { targetSubdir = null, surface = null, skipBuild = false, liveUrl = null, mode = "full" } = {},
) {
  const detected = detectProject(rootDir, { targetSubdir });
  if (detected.targets.length === 0) {
    throw new Error(`No recognized app targets detected under ${rootDir}`);
  }

  let overallOk = true;
  let lastVerdictPath = "";
  let lastVerdict = null;

  for (const target of detected.targets) {
    const activeSurfaces = surface ? target.surfaces.filter((s) => s === surface) : target.surfaces;
    if (activeSurfaces.length === 0) continue;

    const currentFp = computeTreeFingerprint(target.dir);
    const prevVerdictPath = path.join(target.dir, ".release-gate", "verdict.json");
    let prevSameTree = null;
    if (fs.existsSync(prevVerdictPath)) {
      try {
        const parsedPrev = JSON.parse(fs.readFileSync(prevVerdictPath, "utf8"));
        if (parsedPrev.treeFingerprint === currentFp.hash) prevSameTree = parsedPrev;
      } catch {
        // ignore corrupt prior verdict
      }
    }

    const allFindings = [];
    const surfaceStatuses = {};
    for (const s of target.surfaces) {
      if (activeSurfaces.includes(s)) surfaceStatuses[s] = "PASS";
      else if (prevSameTree?.surfaces?.[s]) surfaceStatuses[s] = prevSameTree.surfaces[s];
      else surfaceStatuses[s] = "SKIPPED";
    }

    // Gate 1: Static Audit
    const auditRes = await runStaticAudit({ dir: target.dir, surfaces: activeSurfaces });
    allFindings.push(...auditRes.findings);
    for (const [s, st] of Object.entries(auditRes.surfaceResults)) {
      if (st === "FAIL") surfaceStatuses[s] = "FAIL";
    }

    // Gate 2: Build & Unit Tests
    let buildStatus = "SKIPPED";
    if (mode === "full" && !skipBuild) {
      const buildRes = runBuildAndUnitTests(target, activeSurfaces);
      buildStatus = buildRes.ok ? "PASS" : "FAIL";
      allFindings.push(...buildRes.findings);
      if (!buildRes.ok) {
        for (const s of activeSurfaces) surfaceStatuses[s] = "FAIL";
      }
    }

    // Gate 3: Playwright Runtime Crawl & Webhook Sync
    let crawlStatus = "SKIPPED";
    let metrics = {};
    if ((mode === "full" || mode === "crawl") && buildStatus !== "FAIL") {
      if (activeSurfaces.includes("shopify")) {
        const cr = await runShopifyTargetCrawl(target.dir);
        crawlStatus = cr.ok ? "PASS" : "FAIL";
        metrics = { routesVisited: cr.routesVisited, actionsExecuted: cr.actionsExecuted, webhooksTested: cr.webhooksTested };
        for (const f of cr.failures) {
          allFindings.push({ severity: "ERROR", surface: "shopify", ruleId: f.kind, file: f.url, message: f.detail });
        }
        if (!cr.ok) surfaceStatuses.shopify = "FAIL";
      } else if (activeSurfaces.some((s) => ["web-firebase", "monday", "wix", "zendesk", "atlassian-forge", "node-web"].includes(s))) {
        const cr = await runGenericWebCrawl(target.dir);
        crawlStatus = cr.ok ? "PASS" : "FAIL";
        metrics = { routesVisited: cr.routesVisited, actionsExecuted: cr.actionsExecuted };
        for (const f of cr.failures) {
          allFindings.push({ severity: "ERROR", surface: activeSurfaces[0], ruleId: f.kind, file: f.url, message: f.detail });
        }
        if (!cr.ok) {
          for (const s of activeSurfaces) if (s !== "android") surfaceStatuses[s] = "FAIL";
        }
      }
    }

    // Gate 4: Optional Live URL Probe
    let liveProbe = null;
    if (liveUrl) {
      const pr = await runLiveProbe(liveUrl, { surface: activeSurfaces[0] || "web" });
      liveProbe = { status: pr.ok ? "PASS" : "FAIL", url: pr.url, checks: pr.checks };
      if (!pr.ok) {
        for (const c of pr.checks.filter((x) => !x.ok)) {
          allFindings.push({ severity: "ERROR", ruleId: "LIVE_PROBE_FAIL", file: c.url, message: c.detail });
        }
      }
    }

    const targetOk =
      Object.entries(surfaceStatuses)
        .filter(([s]) => activeSurfaces.includes(s))
        .every(([, st]) => st === "PASS") &&
      (!liveProbe || liveProbe.status === "PASS");

    const allSurfacesPassed = Object.values(surfaceStatuses).every((st) => st === "PASS");
    const isFullRun = mode === "full" && !skipBuild && allSurfacesPassed;

    if (!targetOk) overallOk = false;

    lastVerdictPath = writeVerdict(target.dir, {
      status: !targetOk ? "FAIL" : isFullRun ? "PASS" : "PARTIAL",
      surfaces: surfaceStatuses,
      gates: {
        audit: auditRes.ok ? "PASS" : "FAIL",
        build: buildStatus,
        crawl: crawlStatus,
      },
      liveProbe: liveProbe || prevSameTree?.liveProbe || null,
      metrics,
      findings: allFindings,
      summary: `${target.relDir}: ${!targetOk ? `${allFindings.filter((f) => f.severity === "ERROR").length} blocking error(s) found` : isFullRun ? "ALL GATES PASSED" : `PARTIAL PASS (mode=${mode})`}`,
    });
    lastVerdict = JSON.parse(fs.readFileSync(lastVerdictPath, "utf8"));
    console.log(`[nf-gate] ${target.relDir} -> ${lastVerdict.status} (${lastVerdictPath})`);
    if (!targetOk) {
      for (const f of allFindings.filter((x) => x.severity === "ERROR")) {
        console.error(`  [ERROR] ${f.ruleId} (${f.file}): ${f.message}`);
      }
    }
  }

  return { ok: overallOk, verdictPath: lastVerdictPath, verdict: lastVerdict };
}

export async function runCliCommand(args) {
  if (args.cmd === "init") {
    const res = initRepoWorkflow(args.dir);
    console.log(JSON.stringify(res, null, 2));
    return true;
  }
  if (args.cmd === "probe") {
    if (!args.url) throw new Error("--url <https://...> is required for 'nf-gate probe'");
    const pr = await runLiveProbe(args.url, { surface: args.surface || "shopify" });
    const existingPath = path.join(args.dir, ".release-gate", "verdict.json");
    if (fs.existsSync(existingPath)) {
      const prev = JSON.parse(fs.readFileSync(existingPath, "utf8"));
      const liveFp = computeTreeFingerprint(args.dir);
      if (prev.treeFingerprint !== liveFp.hash) {
        console.error(
          "[nf-gate] Source files changed since last 'nf-gate full' run (treeFingerprint mismatch). Refusing to stamp liveProbe over stale verdict — re-run 'nf-gate full' first.",
        );
        return false;
      }
      writeVerdict(args.dir, {
        ...prev,
        status: prev.status === "PASS" && pr.ok ? "PASS" : prev.status === "PARTIAL" && pr.ok ? "PARTIAL" : "FAIL",
        liveProbe: { status: pr.ok ? "PASS" : "FAIL", url: pr.url, checks: pr.checks },
      });
    }
    console.log(JSON.stringify(pr, null, 2));
    return pr.ok;
  }
  if (args.cmd === "audit" || args.cmd === "crawl" || args.cmd === "full") {
    const res = await runFullGate(args.dir, {
      targetSubdir: args.target,
      surface: args.surface,
      skipBuild: args.skipBuild,
      liveUrl: args.url,
      mode: args.cmd,
    });
    return res.ok;
  }
  throw new Error(`Unknown command: ${args.cmd}`);
}
