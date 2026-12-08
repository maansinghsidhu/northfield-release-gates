#!/usr/bin/env node
/**
 * Launches 8 dedicated top-level Antigravity product-audit & fix conversations
 * across Northfield Software LTD's active workspaces via ConversationService/CreateConversation.
 *
 * Quota & Model Discipline:
 *   - 0 chats on Carbon / Opus.
 *   - 4 chats on `flash_lite` (Gemini 4 Hydrogen — ~20x cheaper) for mechanical/actor/mobile/SDK audits.
 *   - 3 chats on `flash` (Gemini 4 Neon — lean mid-tier) for Forge, Wix, and AccessLedger.
 *   - 1 single short surgical chat on `MODEL_PLACEHOLDER_M403` (Claude Sonnet 5.5 Low) for DutyLedger,
 *     strictly reading pre-computed `.release-gate/report.md` so Claude quota is barely touched.
 */
import fs from "node:fs";
import path from "node:path";

const LS_ADDR = process.env.ANTIGRAVITY_LS_ADDRESS;
const CSRF = process.env.ANTIGRAVITY_CSRF_TOKEN;

if (!LS_ADDR || !CSRF) {
  throw new Error("Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN environment variables.");
}

const CHATS = [
  {
    title: "[Release Gate QA] Shopify — DutyLedger",
    projectId: "a17717ba-352e-44eb-8d54-7720ec193b19",
    model: "MODEL_PLACEHOLDER_M403",
    modelLabel: "Claude Sonnet 5.5 (Low) — Surgical Quota-Capped",
    targetDir: "D:\\shopify\\dutyledger",
    prompt: `TOKEN-DISCIPLINE & RELEASE GATE AUDIT for DutyLedger (\`D:\\shopify\\dutyledger\`):
Do NOT scan the whole repository broadly (conserve quota). Follow \`release-readiness-gate\`:
1. Run \`nf-gate full --dir "D:\\shopify\\dutyledger"\` (0 LLM tokens) and read \`D:\\shopify\\dutyledger\\.release-gate\\report.md\`.
2. Pay special attention to PackLedger-twin bugs: embedded iframe Bearer-only auth (zero native \`<form method="post">\`, zero HTTP 400/500 on client-navigated sub-routes without \`?id_token=\`), ErrorBoundary handling, dual-Prisma \`schema.prisma\` vs \`schema.postgresql.prisma\` parity, Cloud Run \`/api/health\` vs \`/healthz\`, and idempotent HMAC webhooks.
3. Surgically fix every blocking error found, add regression coverage, and re-run \`nf-gate full --dir "D:\\shopify\\dutyledger"\` until \`.release-gate/verdict.json\` is \`PASS\`. (Note: inspect \`git status\` before touching git — do not discard pre-existing WIP changes.)`,
  },
  {
    title: "[Release Gate QA] Shopify — AccessLedger",
    projectId: "a17717ba-352e-44eb-8d54-7720ec193b19",
    model: "flash",
    modelLabel: "Gemini 4 Neon (flash)",
    targetDir: "D:\\shopify\\accessledger",
    prompt: `Run a complete Northfield Release Gate verification & fix pass on AccessLedger (\`D:\\shopify\\accessledger\`) using the \`release-readiness-gate\` skill:
1. Run \`nf-gate full --dir "D:\\shopify\\accessledger"\` and also probe the live Cloud Run URL from \`shopify.app.toml\` via \`nf-gate probe --url "https://accessledger-663985572040.us-central1.run.app" --dir "D:\\shopify\\accessledger"\`.
2. Read \`D:\\shopify\\accessledger\\.release-gate\\report.md\`. Verify every embedded route, button, form action (with zero cookies and zero \`?id_token=\` on sub-navigations), Admin GraphQL sync call, dual-Prisma schema, and HMAC webhook idempotency.
3. Fix every HTTP 4xx/5xx, ErrorBoundary, or compliance failure found and re-run \`nf-gate full\` until \`.release-gate/verdict.json\` is \`PASS\`.`,
  },
  {
    title: "[Release Gate QA] Atlassian Forge — PolicyVault & Change Freeze Gate",
    projectId: "3157c1c0-908d-441f-a903-4d0dbd61757d",
    model: "flash",
    modelLabel: "Gemini 4 Neon (flash)",
    targetDir: "D:\\Atlassian",
    prompt: `Audit and verify both Atlassian Forge products (\`D:\\Atlassian\\policyvault\` and \`D:\\Atlassian\\change-freeze-gate\`) using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate full --dir "D:\\Atlassian\\policyvault"\` and \`nf-gate full --dir "D:\\Atlassian\\change-freeze-gate"\`.
2. Check \`manifest.yml\` scopes/egress, Custom UI bundles (\`static/*\`), \`@forge/bridge\` \`invoke()\` error/empty-state handling, unit tests, and Marketplace legal docs (\`PRIVACY.md\`, \`SECURITY.md\`, \`TERMS.md\`).
3. Fix any broken UI controls, unhandled resolver errors, or compliance gaps and re-run \`nf-gate full\` on both apps until both \`.release-gate/verdict.json\` files record \`PASS\`. (Respect any uncommitted WIP in \`change-freeze-gate\`.)`,
  },
  {
    title: "[Release Gate QA] Wix — BookingsFlow",
    projectId: "3b224c88-73d7-42a2-bdbd-c6e0425311b9",
    model: "flash",
    modelLabel: "Gemini 4 Neon (flash)",
    targetDir: "D:\\wix",
    prompt: `Audit and verify our Wix apps under \`D:\\wix\` (\`bookings-flow\`, \`site-portal\`) using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate full --dir "D:\\wix"\` (and repo build/test commands).
2. Check every dashboard/widget UI control, empty-install state, server-side Wix instance/OAuth token validation, and ensure zero un-intercepted \`<form method="post">\` or HTTP 4xx/5xx responses.
3. Fix every error uncovered and re-run \`nf-gate full --dir "D:\\wix"\` until \`.release-gate/verdict.json\` is \`PASS\`.`,
  },
  {
    title: "[Release Gate QA] monday.com — StageGate",
    projectId: "2dffe6d4-8b66-47c7-ac65-c7cf254bbe16",
    model: "flash_lite",
    modelLabel: "Gemini 4 Hydrogen (flash_lite)",
    targetDir: "D:\\MONDAY\\stagegate",
    prompt: `Audit and verify StageGate (\`D:\\MONDAY\\stagegate\`) using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate full --dir "D:\\MONDAY" --target "stagegate"\`.
2. Verify \`monday.get("sessionToken")\` Bearer JWT auth (zero cookie reliance in board/item iframes), webhook \`{ challenge }\` echo handling, empty-board states, and all interactive buttons/forms (zero HTTP 4xx/5xx or uncaught UI crashes).
3. Fix any failures found and re-run \`nf-gate full --dir "D:\\MONDAY" --target "stagegate"\` until \`.release-gate/verdict.json\` is \`PASS\`.`,
  },
  {
    title: "[Release Gate QA] Zendesk — VaultFlow",
    projectId: "e21e7d2e-0d01-47d8-b8bf-a03657432941",
    model: "flash_lite",
    modelLabel: "Gemini 4 Hydrogen (flash_lite)",
    targetDir: "D:\\zendesk",
    prompt: `Audit and verify VaultFlow (\`D:\\zendesk\`) using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate full --dir "D:\\zendesk"\` plus workspace typecheck, unit tests, and Zendesk manifest/ZAF validation.
2. Verify \`manifest.json\` secure settings (\`secure: true\` / \`client.request\`), iframe UI empty/error states, and zero HTTP 4xx/5xx or broken controls across all packages.
3. Fix any issues found and re-run \`nf-gate full --dir "D:\\zendesk"\` until \`.release-gate/verdict.json\` is \`PASS\`.`,
  },
  {
    title: "[Release Gate QA] Apify — All Published & Wave-3 Actors",
    projectId: "50bd178e-3921-4310-a4c1-634d23821d5f",
    model: "flash_lite",
    modelLabel: "Gemini 4 Hydrogen (flash_lite)",
    targetDir: "D:\\apify",
    prompt: `Audit all Apify Actors under \`D:\\apify\` using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate full --dir "D:\\apify"\` to audit every actor directory's \`.actor/actor.json\`, \`input_schema.json\`, \`README.md\`, build/typecheck, and unit tests.
2. Verify every actor has valid default/prefill inputs so a 1-click "Start" run in Apify Console never crashes with unhandled exceptions on empty optional inputs.
3. Fix any schema, build, or test failures across the actors and re-run \`nf-gate full --dir "D:\\apify"\` until every actor target records \`PASS\`.`,
  },
  {
    title: "[Release Gate QA] Google Play & Mobile — App Factory Fleet",
    projectId: "4d686d7b-984a-4cf6-b2a9-3f325a1cd82c",
    model: "flash_lite",
    modelLabel: "Gemini 4 Hydrogen (flash_lite)",
    targetDir: "D:\\App Factory\\apps",
    prompt: `Audit our Google Play & F-Droid mobile apps under \`D:\\App Factory\\apps\` using \`release-readiness-gate\` and \`marketplace-review-checklists\`:
1. Run \`nf-gate audit --dir "D:\\App Factory"\` first (0 tokens) to check every app's Gradle namespace, policy compliance, and secrets scan.
2. Check unit tests / lint / broken buttons / offline empty-state crash risks across the shipped/active apps under \`D:\\App Factory\\apps\`, using \`Model="flash_lite"\` subagents if fanning out.
3. Fix any broken builds, failing unit tests, or Play policy issues found and summarize the pass/fail table per app.`,
  },
];

async function callConvService(method, body) {
  const res = await fetch(`http://${LS_ADDR}/product.v1.ConversationService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": CSRF,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`${method} failed (${res.status}): ${txt}`);
  }
  return res.json();
}

const launched = [];

for (const c of CHATS) {
  const resp = await callConvService("CreateConversation", {
    projectId: c.projectId,
    title: c.title,
    model: c.model,
    tags: ["release-gate-audit", "portfolio-qa"],
    prompt: [{ text: c.prompt }],
  });
  const conv = resp.conversation;
  launched.push({
    id: conv.id,
    title: c.title,
    model: c.model,
    modelLabel: c.modelLabel,
    targetDir: c.targetDir,
    runState: conv.state?.runState || "RUN_STATE_RUNNING",
  });
  console.log(`[fleet] Launched ${c.title} -> ${conv.id} (${c.modelLabel})`);
}

const fleetDocPath = "d:\\general antigravity\\docs\\PORTFOLIO_AUDIT_FLEET.md";
fs.mkdirSync(path.dirname(fleetDocPath), { recursive: true });

const md = [
  `# Northfield Portfolio Release-Gate Audit Fleet`,
  ``,
  `**Launched:** \`${new Date().toISOString()}\`  `,
  `**Global Plugin:** \`~/.gemini/config/plugins/release-gate/\`  `,
  `**Central CI Engine:** \`https://github.com/maansinghsidhu/northfield-release-gates\``,
  ``,
  `| # | Product Chat (Click to Open) | Target Workspace | Assigned Model (Quota-Balanced) | Initial State |`,
  `|---|---|---|---|---|`,
  ...launched.map(
    (l, idx) =>
      `| ${idx + 1} | [${l.title}](conversation://${l.id}) | \`${l.targetDir}\` | ${l.modelLabel} | \`${l.runState}\` |`,
  ),
  ``,
  `> **Note on PackLedger (\`D:\\shopify\\packledger\`):** Left untouched while its active fix chat completes. Once done, run:`,
  `> \`\`\`powershell`,
  `> nf-gate init --dir "D:\\shopify\\packledger"`,
  `> nf-gate full --dir "D:\\shopify\\packledger"`,
  `> \`\`\``,
  ``,
].join("\n");

fs.writeFileSync(fleetDocPath, md, "utf8");
console.log(`[fleet] Wrote ${fleetDocPath}`);
