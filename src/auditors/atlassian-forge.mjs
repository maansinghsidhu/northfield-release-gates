import fs from "node:fs";
import path from "node:path";

export function auditAtlassianForge(targetDir) {
  const findings = [];
  const manifestPath = path.join(targetDir, "manifest.yml");
  if (!fs.existsSync(manifestPath)) {
    findings.push({
      severity: "ERROR",
      surface: "atlassian-forge",
      ruleId: "FORGE_LEGAL_OR_MANIFEST_MISSING",
      file: "manifest.yml",
      message: "Missing manifest.yml in Atlassian Forge project.",
    });
    return findings;
  }

  const manifest = fs.readFileSync(manifestPath, "utf8");
  if (!/\bapp\s*:[\s\S]*?\bid\s*:\s*ari:cloud:ecosystem::app\//m.test(manifest)) {
    findings.push({
      severity: "ERROR",
      surface: "atlassian-forge",
      ruleId: "FORGE_LEGAL_OR_MANIFEST_MISSING",
      file: "manifest.yml",
      message: "manifest.yml is missing a valid 'app.id: ari:cloud:ecosystem::app/...' identifier.",
    });
  }

  for (const doc of ["PRIVACY.md", "SECURITY.md"]) {
    if (!fs.existsSync(path.join(targetDir, doc)) && !fs.existsSync(path.join(targetDir, "docs", doc))) {
      findings.push({
        severity: "ERROR",
        surface: "atlassian-forge",
        ruleId: "FORGE_LEGAL_OR_MANIFEST_MISSING",
        file: doc,
        message: `Atlassian Marketplace submission requires ${doc} (at repo root or docs/${doc}).`,
      });
    }
  }

  return findings;
}
