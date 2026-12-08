#!/usr/bin/env node
import path from "node:path";
import { detectProject } from "../src/detect.mjs";
import { verifyVerdict } from "../src/verdict.mjs";

function parseArgs(argv) {
  const first = argv[2] || "help";
  const initialCmd =
    first === "--version" || first === "-v"
      ? "version"
      : first === "--help" || first === "-h"
        ? "help"
        : first;
  const args = { cmd: initialCmd, dir: process.cwd(), target: null, surface: null, url: null, skipBuild: false };
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir" && argv[i + 1]) args.dir = path.resolve(argv[++i]);
    else if (a === "--target" && argv[i + 1]) args.target = argv[++i];
    else if (a === "--surface" && argv[i + 1]) args.surface = argv[++i];
    else if (a === "--url" && argv[i + 1]) args.url = argv[++i];
    else if (a === "--skip-build") args.skipBuild = true;
    else if (a === "--help" || a === "-h") args.cmd = "help";
    else if (a === "--version" || a === "-v") args.cmd = "version";
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.cmd === "version") {
    console.log("nf-gate 1.0.0");
    return;
  }
  if (args.cmd === "help") {
    console.log(
      [
        "nf-gate — Northfield Global Release & Marketplace Readiness Gate",
        "",
        "Usage:",
        "  nf-gate detect [--dir <path>] [--target <subdir>]",
        "  nf-gate audit  [--dir <path>] [--target <subdir>]",
        "  nf-gate crawl  [--dir <path>] [--target <subdir>]",
        "  nf-gate probe  --url <https://...> [--dir <path>]",
        "  nf-gate full   [--dir <path>] [--target <subdir>] [--surface <name>] [--url <https://...>] [--skip-build]",
        "  nf-gate verify [--dir <path>] [--surface <name>]",
        "  nf-gate init   [--dir <path>]",
      ].join("\n"),
    );
    return;
  }

  if (args.cmd === "detect") {
    const res = detectProject(args.dir, { targetSubdir: args.target });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (args.cmd === "verify") {
    const res = verifyVerdict(args.dir, { requiredSurface: args.surface });
    console.log(JSON.stringify(res, null, 2));
    process.exitCode = res.ok ? 0 : 1;
    return;
  }

  const { runCliCommand } = await import("../src/runner.mjs");
  const ok = await runCliCommand(args);
  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  console.error(`[nf-gate] Fatal: ${err?.stack || err?.message || err}`);
  process.exitCode = 1;
});
