import fs from "node:fs";
import path from "node:path";
import { IGNORED_DIRS } from "../fingerprint.mjs";

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".kt", ".java", ".json", ".toml", ".yml", ".yaml"]);

export function walkSourceFiles(rootDir, { includeTests = false } = {}) {
  const results = [];
  function walk(curr, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      const full = path.join(curr, e.name);
      if (e.isDirectory()) {
        if (IGNORED_DIRS.has(e.name)) continue;
        if (!includeTests && (e.name === "tests" || e.name === "test" || e.name === "__tests__" || e.name === "e2e" || e.name === "docs")) {
          continue;
        }
        walk(full, rel);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!CODE_EXTENSIONS.has(ext)) continue;
        if (!includeTests && /\.(test|spec)\.[a-z]+$/i.test(e.name)) continue;
        if (e.name === "package-lock.json") continue;
        results.push({ rel, full });
      }
    }
  }
  walk(rootDir, "");
  return results;
}

const SECRET_PATTERNS = [
  { id: "stripe_live", re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { id: "shopify_secret", re: /\bshpss_[0-9a-fA-F]{24,}\b/ },
  { id: "shopify_token", re: /\bshpat_[0-9a-fA-F]{24,}\b/ },
  { id: "github_pat", re: /\bghp_[A-Za-z0-9]{30,}\b/ },
  { id: "aws_akia", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "private_key_pem", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export function auditCommon(targetDir) {
  const findings = [];
  const files = walkSourceFiles(targetDir, { includeTests: false });
  for (const f of files) {
    if (f.rel.startsWith("scripts/") || f.rel.endsWith(".example")) continue;
    let content;
    try {
      content = fs.readFileSync(f.full, "utf8");
    } catch {
      continue;
    }
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(content)) {
        findings.push({
          severity: "ERROR",
          surface: "common",
          ruleId: "COMMON_HARDCODED_SECRET",
          file: f.rel,
          message: `Potential hardcoded live credential (${pat.id}) detected in production source file.`,
        });
      }
    }
  }
  return findings;
}
