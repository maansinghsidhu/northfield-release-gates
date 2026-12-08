import fs from "node:fs";
import path from "node:path";

export function auditApify(targetDir) {
  const findings = [];
  const actorJsonPath = fs.existsSync(path.join(targetDir, ".actor", "actor.json"))
    ? path.join(targetDir, ".actor", "actor.json")
    : path.join(targetDir, "actor.json");

  if (!fs.existsSync(actorJsonPath)) {
    findings.push({
      severity: "ERROR",
      surface: "apify",
      ruleId: "APIFY_ACTOR_JSON_MISSING",
      file: ".actor/actor.json",
      message: "Missing .actor/actor.json.",
    });
    return findings;
  }

  let actorConfig;
  try {
    actorConfig = JSON.parse(fs.readFileSync(actorJsonPath, "utf8"));
  } catch (err) {
    findings.push({
      severity: "ERROR",
      surface: "apify",
      ruleId: "APIFY_SCHEMA_INVALID",
      file: path.relative(targetDir, actorJsonPath).split(path.sep).join("/"),
      message: `Invalid JSON in actor.json: ${err.message}`,
    });
    return findings;
  }

  if (!actorConfig.name || !actorConfig.version) {
    findings.push({
      severity: "ERROR",
      surface: "apify",
      ruleId: "APIFY_SCHEMA_INVALID",
      file: path.relative(targetDir, actorJsonPath).split(path.sep).join("/"),
      message: "actor.json must include 'name' and 'version'.",
    });
  }

  const inputRel = actorConfig.input || "./input_schema.json";
  const inputPath = path.resolve(path.dirname(actorJsonPath), inputRel);
  if (!fs.existsSync(inputPath)) {
    findings.push({
      severity: "ERROR",
      surface: "apify",
      ruleId: "APIFY_SCHEMA_INVALID",
      file: ".actor/input_schema.json",
      message: `Referenced input schema not found at ${inputRel}.`,
    });
  } else {
    try {
      const schema = JSON.parse(fs.readFileSync(inputPath, "utf8"));
      if (!schema.properties || typeof schema.properties !== "object") {
        findings.push({
          severity: "ERROR",
          surface: "apify",
          ruleId: "APIFY_SCHEMA_INVALID",
          file: path.relative(targetDir, inputPath).split(path.sep).join("/"),
          message: "input_schema.json must define a 'properties' object.",
        });
      }
    } catch (err) {
      findings.push({
        severity: "ERROR",
        surface: "apify",
        ruleId: "APIFY_SCHEMA_INVALID",
        file: path.relative(targetDir, inputPath).split(path.sep).join("/"),
        message: `Invalid JSON in input_schema.json: ${err.message}`,
      });
    }
  }

  if (!fs.existsSync(path.join(targetDir, "README.md")) && !fs.existsSync(path.join(targetDir, ".actor", "README.md"))) {
    findings.push({
      severity: "ERROR",
      surface: "apify",
      ruleId: "APIFY_README_MISSING",
      file: "README.md",
      message: "Apify Store publishing requires a comprehensive README.md.",
    });
  }

  return findings;
}
