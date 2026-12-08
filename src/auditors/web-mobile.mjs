import fs from "node:fs";
import path from "node:path";

export function auditWebMobile(targetDir, surface) {
  const findings = [];

  if (surface === "web-firebase") {
    const rulesPath = path.join(targetDir, "firestore.rules");
    if (fs.existsSync(rulesPath)) {
      const rules = fs.readFileSync(rulesPath, "utf8");
      if (/allow\s+read\s*,\s*write\s*:\s*if\s+true\s*;/i.test(rules) || /allow\s+write\s*:\s*if\s+true\s*;/i.test(rules)) {
        findings.push({
          severity: "ERROR",
          surface: "web-firebase",
          ruleId: "FIRESTORE_OPEN_WILDCARD",
          file: "firestore.rules",
          message: "Unauthenticated open write wildcard ('allow [read,] write: if true;') detected in firestore.rules.",
        });
      }
    }
  }

  if (surface === "android") {
    const gradleCandidates = [
      path.join(targetDir, "app", "build.gradle.kts"),
      path.join(targetDir, "app", "build.gradle"),
      path.join(targetDir, "android", "app", "build.gradle.kts"),
      path.join(targetDir, "android", "app", "build.gradle"),
    ];
    const gradlePath = gradleCandidates.find((p) => fs.existsSync(p));
    if (gradlePath) {
      const g = fs.readFileSync(gradlePath, "utf8");
      if (/applicationId\s*[=(]\s*["']com\.example\./.test(g)) {
        findings.push({
          severity: "ERROR",
          surface: "android",
          ruleId: "ANDROID_EXAMPLE_APP_ID",
          file: path.relative(targetDir, gradlePath).split(path.sep).join("/"),
          message: "Android applicationId still uses placeholder 'com.example.*' namespace (rejected by Google Play).",
        });
      }
    }
  }

  return findings;
}
