#!/usr/bin/env node
/**
 * Safely installs .github/workflows/release-gate.yml and .release-gate/ in .gitignore
 * across active Northfield portfolio repositories.
 *
 * Clean-Tree Push Rule:
 *   - Skips D:\shopify\packledger while another chat is actively fixing it.
 *   - If repo is a clean git working tree AND has an 'origin' remote -> commits & pushes CI workflow.
 *   - If repo has uncommitted WIP changes OR no 'origin' remote -> writes workflow & .gitignore on disk
 *     without committing or pushing unrelated WIP.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { initRepoWorkflow } from "../src/runner.mjs";

const PORTFOLIO_REPOS = [
  "D:\\shopify\\dutyledger",
  "D:\\shopify\\accessledger",
  "D:\\Atlassian\\policyvault",
  "D:\\Atlassian\\change-freeze-gate",
  "D:\\MONDAY",
  "D:\\wix",
  "D:\\zendesk",
  "D:\\projects\\footprint-pro",
  "D:\\projects\\tile-planner-pro",
];

// Also discover individual git-backed Apify actor repos under D:\apify (excluding umbrella root)
const apifyRoot = "D:\\apify";
if (fs.existsSync(apifyRoot)) {
  for (const entry of fs.readdirSync(apifyRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const sub = path.join(apifyRoot, entry.name);
    if (fs.existsSync(path.join(sub, ".actor", "actor.json")) || fs.existsSync(path.join(sub, "actor.json"))) {
      PORTFOLIO_REPOS.push(sub);
    }
  }
}

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

const results = [];

for (const repoDir of PORTFOLIO_REPOS) {
  if (!fs.existsSync(repoDir)) continue;
  const hasGit = fs.existsSync(path.join(repoDir, ".git"));
  let wasClean = false;
  let hasOrigin = false;

  if (hasGit) {
    const st = git(repoDir, ["status", "--porcelain"]);
    wasClean = st.status === 0 && st.stdout.trim().length === 0;
    const rem = git(repoDir, ["remote", "get-url", "origin"]);
    hasOrigin = rem.status === 0 && rem.stdout.trim().length > 0;
  }

  const initRes = initRepoWorkflow(repoDir);
  let action = "written-on-disk";

  if (hasGit && wasClean && hasOrigin) {
    const postSt = git(repoDir, ["status", "--porcelain"]);
    if (postSt.stdout.trim().length > 0) {
      git(repoDir, ["add", ".github/workflows/release-gate.yml", ".gitignore"]);
      const c = git(repoDir, ["commit", "-m", "ci: add northfield-release-gates reusable workflow"]);
      if (c.status === 0) {
        const p = git(repoDir, ["push"]);
        action = p.status === 0 ? "committed-and-pushed" : "committed-push-failed";
      }
    } else {
      action = "already-up-to-date";
    }
  } else if (!hasGit) {
    action = "written-no-git";
  } else if (!wasClean) {
    action = "written-skipped-commit-dirty-tree";
  } else if (!hasOrigin) {
    action = "written-skipped-push-no-origin";
  }

  results.push({
    repoDir,
    template: initRes.template,
    surfaces: initRes.surfaces,
    action,
  });
}

console.log(JSON.stringify(results, null, 2));
