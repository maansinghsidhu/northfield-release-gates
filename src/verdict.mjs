import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { computeTreeFingerprint } from "./fingerprint.mjs";

function readGitHead(dir) {
  try {
    return execSync("git rev-parse HEAD", { cwd: dir, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .trim();
  } catch {
    return null;
  }
}

export function writeVerdict(targetDir, payload) {
  const absDir = path.resolve(targetDir);
  const gateDir = path.join(absDir, ".release-gate");
  fs.mkdirSync(gateDir, { recursive: true });

  const fp = computeTreeFingerprint(absDir);
  const nowIso = new Date().toISOString();
  const verdict = {
    schemaVersion: 1,
    status: payload.status || "FAIL",
    timestamp: nowIso,
    epochMs: Date.now(),
    gitHead: readGitHead(absDir),
    treeFingerprint: fp.hash,
    fileCount: fp.fileCount,
    surfaces: payload.surfaces || {},
    gates: payload.gates || {},
    liveProbe: payload.liveProbe || null,
    metrics: payload.metrics || {},
    findings: payload.findings || [],
    summary: payload.summary || "",
  };

  const verdictPath = path.join(gateDir, "verdict.json");
  fs.writeFileSync(verdictPath, `${JSON.stringify(verdict, null, 2)}\n`, "utf8");

  const reportLines = [
    `# Northfield Release Gate Report`,
    ``,
    `- **Status:** \`${verdict.status}\``,
    `- **Timestamp:** \`${verdict.timestamp}\``,
    `- **Git HEAD:** \`${verdict.gitHead || "uncommitted"}\``,
    `- **Tree Fingerprint:** \`${verdict.treeFingerprint}\` (${verdict.fileCount} files)`,
    `- **Surfaces:** ${Object.entries(verdict.surfaces)
      .map(([k, v]) => `\`${k}=${v}\``)
      .join(", ") || "none"}`,
    verdict.liveProbe ? `- **Live Probe:** \`${verdict.liveProbe.status}\` (${verdict.liveProbe.url || ""})` : null,
    ``,
    `## Summary`,
    verdict.summary || "Gate run completed.",
    ``,
  ].filter((x) => x !== null);

  if (verdict.findings.length > 0) {
    reportLines.push(`## Findings (${verdict.findings.length})`, ``);
    for (const f of verdict.findings) {
      reportLines.push(`- **[${f.severity || "ERROR"}]** \`${f.ruleId || f.kind || "CHECK"}\` (${f.file || f.url || "repo"}): ${f.message || f.detail}`);
    }
    reportLines.push(``);
  }

  fs.writeFileSync(path.join(gateDir, "report.md"), reportLines.join("\n"), "utf8");
  return verdictPath;
}

export function verifyVerdict(
  targetDir,
  { requiredSurface = null, requireLiveProbe = false, maxAgeMs = 7_200_000 } = {},
) {
  const absDir = path.resolve(targetDir);
  const verdictPath = path.join(absDir, ".release-gate", "verdict.json");
  if (!fs.existsSync(verdictPath)) {
    return { ok: false, reason: `Missing ${verdictPath}. Run 'nf-gate full' first.`, verdict: null };
  }

  let verdict;
  try {
    verdict = JSON.parse(fs.readFileSync(verdictPath, "utf8"));
  } catch (err) {
    return { ok: false, reason: `Corrupt verdict.json: ${err.message}`, verdict: null };
  }

  if (requiredSurface) {
    const surfaceStatus = verdict.surfaces?.[requiredSurface];
    if (surfaceStatus !== "PASS") {
      return {
        ok: false,
        reason: `Required surface '${requiredSurface}' is '${surfaceStatus || "MISSING"}' (expected PASS).`,
        verdict,
      };
    }
  } else if (verdict.status !== "PASS") {
    return { ok: false, reason: `Overall verdict status is '${verdict.status}' (expected PASS).`, verdict };
  }

  const gates = verdict.gates || {};
  if (gates.audit !== "PASS" || gates.build !== "PASS") {
    return {
      ok: false,
      reason: `Incomplete gate execution (audit=${gates.audit || "MISSING"}, build=${gates.build || "MISSING"}). Run 'nf-gate full' (audit-only or --skip-build verdicts cannot authorize deploys).`,
      verdict,
    };
  }
  const CrawlRequiredSurfaces = new Set(["shopify", "web-firebase", "monday", "wix", "zendesk", "atlassian-forge", "node-web"]);
  const needsCrawl = requiredSurface
    ? CrawlRequiredSurfaces.has(requiredSurface)
    : Object.entries(verdict.surfaces || {}).some(([s, st]) => st === "PASS" && CrawlRequiredSurfaces.has(s));
  if (needsCrawl && gates.crawl !== "PASS") {
    return {
      ok: false,
      reason: `Runtime Playwright crawl gate was '${gates.crawl || "MISSING"}' (expected PASS). Run 'nf-gate full'.`,
      verdict,
    };
  }

  const ageMs = Date.now() - Number(verdict.epochMs || 0);
  if (!Number.isFinite(ageMs) || ageMs > maxAgeMs) {
    return { ok: false, reason: `Verdict is expired (${Math.round(ageMs / 60000)}m old). Re-run 'nf-gate full'.`, verdict };
  }

  const currentFp = computeTreeFingerprint(absDir);
  if (currentFp.hash !== verdict.treeFingerprint) {
    return {
      ok: false,
      reason: `Source tree changed since verdict was recorded (treeFingerprint mismatch). Re-run 'nf-gate full'.`,
      verdict,
    };
  }

  if (requireLiveProbe) {
    if (verdict.liveProbe?.status !== "PASS") {
      return {
        ok: false,
        reason: `Missing passing liveProbe in verdict.json. Run 'nf-gate probe --url <https://...>' before final marketplace deploy.`,
        verdict,
      };
    }
  }

  return { ok: true, reason: "PASS", verdict };
}
