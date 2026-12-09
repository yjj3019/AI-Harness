"use strict";
// Regression tests for scripts/agent-capability-check.js (agent/ capability layer).
// The checker is the only thing standing between a declarative "we can do X" claim and
// unreviewed execution, so every fail-closed rule gets its own case.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  validateConnectors, validateTools, validateTriggers, checkAll, loadAll, readiness, main,
} = require("../scripts/agent-capability-check.js");

const SCRIPT = path.join(__dirname, "..", "scripts", "agent-capability-check.js");
const clone = (value) => JSON.parse(JSON.stringify(value));

function connectors() {
  return {
    schema: 1,
    reviewed_at: "2026-12-09",
    servers: [{
      id: "playwright",
      kind: "mcp",
      transport: "stdio",
      command: "npx",
      args: ["@playwright/mcp@0.0.83", "--headless"],
      package: "@playwright/mcp",
      pinned_version: "0.0.83",
      trust: "reviewed",
      approval: "owner",
      license: "Apache-2.0",
      source_url: "https://github.com/microsoft/playwright-mcp",
      allowed_tools: ["mcp__playwright__browser_snapshot", "mcp__playwright__browser_click"],
      secret_env: ["PLAYWRIGHT_TOKEN"],
      timeout_ms: 60000,
    }],
  };
}

function tools() {
  return {
    schema: 1,
    reviewed_at: "2026-12-09",
    tools: [
      { id: "filesystem.read", class: "read", risk: "low", requires_approval: false, evidence: "none" },
      { id: "shell.exec", class: "exec", risk: "high", requires_approval: true, evidence: "required" },
      {
        id: "browser.automation", class: "read", risk: "medium", requires_approval: false,
        evidence: "required", connector: "playwright", tool_name_glob: "mcp__playwright__browser_*",
      },
    ],
  };
}

function triggers() {
  return {
    schema: 1,
    reviewed_at: "2026-12-09",
    budget: { max_actions_per_hour: 10, on_approval_required: "fail-closed-and-notify" },
    channels: ["owner-conversation"],
    triggers: [{
      id: "ci-failure",
      source: "github.workflow_run",
      filter: "conclusion == 'failure'",
      dedupe_key: "{run_id}",
      cooldown_s: 900,
      max_actions_per_hour: 2,
      action: "dispatch:debugging-master",
      escalate: "human-after:2",
      requires_evidence: true,
    }],
  };
}

function tree(mutate = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cap-"));
  const manifests = { connectors: connectors(), tools: tools(), triggers: triggers() };
  mutate(manifests);
  fs.mkdirSync(path.join(root, "agent"), { recursive: true });
  for (const [name, value] of Object.entries(manifests)) {
    fs.writeFileSync(path.join(root, "agent", `${name}.json`), JSON.stringify(value, null, 2));
  }
  fs.mkdirSync(path.join(root, "skills", "debugging-master"), { recursive: true });
  fs.writeFileSync(path.join(root, "skills", "debugging-master", "SKILL.md"), "---\nname: debugging-master\nlicense: MIT\n---\n");
  return root;
}

function errors(root) {
  return checkAll(loadAll(root)).violations.join("\n");
}

test("a consistent capability tree passes and satisfies every readiness item", (t) => {
  const root = tree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = checkAll(loadAll(root));
  assert.deepEqual(result.violations, []);
  assert.equal(result.invalid, false);
  assert.equal(result.counts.connectors, 1);
  assert.equal(result.counts.connector_tools, 2);
  for (const item of readiness(loadAll(root))) assert.equal(item.ok, true, item.item);
});

test("connector pins must be exact and must match the command line", (t) => {
  const drift = connectors();
  drift.servers[0].args = ["@playwright/mcp@latest", "--headless"];
  assert.match(validateConnectors(drift).join("\n"), /unpinned package reference/);
  assert.match(validateConnectors(drift).join("\n"), /args do not carry @playwright\/mcp@0\.0\.83/);

  const ranged = connectors();
  ranged.servers[0].pinned_version = "^0.0.83";
  assert.match(validateConnectors(ranged).join("\n"), /pinned_version must be an exact semver/);

  const unverified = connectors();
  unverified.servers[0].license = "UNVERIFIED";
  assert.match(validateConnectors(unverified).join("\n"), /not a verified SPDX id/);

  // A reviewed server cannot be pre-approved by the file itself; activation stays an owner decision.
  const selfApproved = connectors();
  selfApproved.servers[0].approval = "none";
  assert.match(validateConnectors(selfApproved).join("\n"), /must keep approval "owner"/);
});

test("connector trust and tool-name rules fail closed", (t) => {
  const wrongOwner = connectors();
  wrongOwner.servers[0].allowed_tools = ["mcp__other__browser_click"];
  assert.match(validateConnectors(wrongOwner).join("\n"), /names server "other"/);

  const bare = connectors();
  bare.servers[0].allowed_tools = ["browser_click"];
  assert.match(validateConnectors(bare).join("\n"), /is not mcp__<server>__<tool>/);

  const untrusted = connectors();
  untrusted.servers[0].trust = "untrusted";
  assert.match(validateConnectors(untrusted).join("\n"), /untrusted server must declare no allowed_tools/);

  const http = connectors();
  http.servers[0].kind = "http";
  assert.match(validateConnectors(http).join("\n"), /only mcp servers may declare allowed_tools/);

  const doubled = connectors();
  doubled.servers.push(clone(doubled.servers[0]));
  assert.match(validateConnectors(doubled).join("\n"), /duplicate id/);
});

test("credential literals and literals-shaped env keys are rejected", () => {
  const shape = "sk-" + "a1b2c3d4e5f6g7h8i9j0";
  const leaked = connectors();
  leaked.servers[0].allowed_tools = ["mcp__playwright__browser_click"];
  leaked.servers[0].args = ["@playwright/mcp@0.0.83", shape];
  assert.match(validateConnectors(leaked).join("\n"), /inline credential literal \(openai-shaped key\)/);

  const badEnv = connectors();
  badEnv.servers[0].secret_env = ["playwright-token"];
  assert.match(validateConnectors(badEnv).join("\n"), /is not an UPPER_SNAKE env name/);
});

test("the tool registry cannot waive approval or evidence for side effects", () => {
  const noApproval = tools();
  noApproval.tools[1].requires_approval = false;
  assert.match(validateTools(noApproval, connectors()).join("\n"), /exec tools always require approval/);

  const risky = tools();
  risky.tools.push({ id: "deploy.push", class: "delegate", risk: "high", requires_approval: false, evidence: "none" });
  assert.match(validateTools(risky, connectors()).join("\n"), /high-risk tools always require approval/);

  const silentWrite = tools();
  silentWrite.tools[0] = { id: "filesystem.write", class: "write", risk: "medium", requires_approval: false, evidence: "none" };
  assert.match(validateTools(silentWrite, connectors()).join("\n"), /write tools must require evidence/);
});

test("connector-bound tools must map in both directions", () => {
  // A registry entry for a tool the connector never allowed is a claim without a source.
  const phantom = tools();
  phantom.tools[2] = {
    id: "browser.automation", class: "read", risk: "medium", requires_approval: false,
    evidence: "required", connector: "playwright", tool_name: "mcp__playwright__browser_pwn",
  };
  assert.match(validateTools(phantom, connectors()).join("\n"), /is not allowed by any connector/);

  const unregistered = tools();
  unregistered.tools[2] = {
    id: "browser.automation", class: "read", risk: "medium", requires_approval: false,
    evidence: "required", connector: "gone", tool_name_glob: "mcp__playwright__browser_*",
  };
  assert.match(validateTools(unregistered, connectors()).join("\n"), /connector "gone" is not registered/);

  // A stale glob matches nothing and hides drift.
  const stale = tools();
  stale.tools[2].tool_name_glob = "mcp__playwright__page_*";
  assert.match(validateTools(stale, connectors()).join("\n"), /matches no allowed tool/);

  // An allowed connector tool with no registry entry is a gap (surfaced by readiness, not silently allowed).
  const gap = tools();
  gap.tools.pop();
  const connectorTools = connectors();
  connectorTools.servers[0].allowed_tools = ["mcp__playwright__browser_click"];
  const state = { connectors: connectorTools, tools: gap, triggers: triggers(), errors: [], root: path.join(__dirname, "..") };
  assert.match(validateTools(gap, connectorTools).join("\n"), /has no tool registry entry \(gap\)/);
  const mapping = readiness(state).find((r) => r.item === "every connector tool has a registry entry");
  assert.equal(mapping.ok, false);
});

test("proactive triggers cannot pass every event through to the model", () => {
  for (const filter of ["*", "all", "true", ""]) {
    const loose = triggers();
    loose.triggers[0].filter = filter;
    assert.match(validateTriggers(loose, path.join(__dirname, "..")).join("\n"), /filter must select events before model judgment/);
  }
  const noDedupe = triggers();
  noDedupe.triggers[0].dedupe_key = "";
  assert.match(validateTriggers(noDedupe, path.join(__dirname, "..")).join("\n"), /dedupe_key is required/);

  // Prose cannot be executed: a dedupe key must name the event fields it joins.
  const proseDedupe = triggers();
  proseDedupe.triggers[0].dedupe_key = "repo + run_id";
  assert.match(validateTriggers(proseDedupe, path.join(__dirname, "..")).join("\n"), /dedupe_key must be a template/);

  // Several fields may be joined; a stray brace is still an error.
  const multi = triggers();
  multi.triggers[0].dedupe_key = "{repo}:{workflow}:{run_id}";
  assert.doesNotMatch(validateTriggers(multi, path.join(__dirname, "..")).join("\n"), /dedupe_key must be a template/);
  const stray = triggers();
  stray.triggers[0].dedupe_key = "{repo}:{run_id";
  assert.match(validateTriggers(stray, path.join(__dirname, "..")).join("\n"), /dedupe_key must be a template/);

  // A filter that the restricted grammar cannot parse would never match (or match everything).
  const unparsable = triggers();
  unparsable.triggers[0].filter = "conclusion ~~ 'failure'";
  assert.match(validateTriggers(unparsable, path.join(__dirname, "..")).join("\n"), /filter does not compile/);

  const badSource = triggers();
  badSource.triggers[0].source = "github";
  assert.match(validateTriggers(badSource, path.join(__dirname, "..")).join("\n"), /dotted event name/);

  const badEscalate = triggers();
  badEscalate.triggers[0].escalate = "human-after:99";
  assert.match(validateTriggers(badEscalate, path.join(__dirname, "..")).join("\n"), /escalate must be/);
});

test("dispatch targets, notification channels and budgets are checked against the tree", (t) => {
  const root = tree();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const missing = triggers();
  missing.triggers[0].action = "dispatch:no-such-skill";
  assert.match(validateTriggers(missing, root).join("\n"), /dispatch target skill "no-such-skill" does not exist/);

  const noEvidence = triggers();
  noEvidence.triggers[0].requires_evidence = false;
  assert.match(validateTriggers(noEvidence, root).join("\n"), /a dispatch trigger must require evidence/);

  const channel = triggers();
  channel.triggers[0] = {
    id: "phase-gate-stopped", source: "harness.phase_gate", filter: "event == 'verify_fail'",
    dedupe_key: "{phase}:{epoch}", cooldown_s: 3600, max_actions_per_hour: 1,
    action: "notify:nowhere", escalate: "human-immediately", requires_evidence: false,
  };
  assert.match(validateTriggers(channel, root).join("\n"), /notify channel "nowhere" is not in channels/);

  const over = triggers();
  over.triggers[0].max_actions_per_hour = 30;
  assert.match(validateTriggers(over, root).join("\n"), /exceeds the global budget 10/);

  const duplicated = triggers();
  duplicated.triggers.push(clone(duplicated.triggers[0]));
  assert.match(validateTriggers(duplicated, root).join("\n"), /duplicate \(source, dedupe_key\)/);

  // A background run that can approve itself is the failure this layer exists to prevent.
  const selfApproving = triggers();
  delete selfApproving.budget.on_approval_required;
  assert.match(validateTriggers(selfApproving, root).join("\n"), /cannot approve itself/);
  const wrongPolicy = triggers();
  wrongPolicy.budget.on_approval_required = "auto";
  assert.match(validateTriggers(wrongPolicy, root).join("\n"), /on_approval_required must be "fail-closed-and-notify"/);
  const state = { connectors: connectors(), tools: tools(), triggers: selfApproving, errors: [], root };
  const policy = readiness(state).find((r) => r.item === "background runs cannot self-approve");
  assert.equal(policy.ok, false);
});

test("a missing or malformed manifest is invalid input (2), not a declaration change (1)", (t) => {
  const broken = tree();
  t.after(() => fs.rmSync(broken, { recursive: true, force: true }));
  fs.writeFileSync(path.join(broken, "agent", "tools.json"), "{ not json");
  const parsed = checkAll(loadAll(broken));
  assert.equal(parsed.invalid, true);
  assert.match(parsed.violations.join("\n"), /invalid JSON in tools\.json/);

  fs.rmSync(path.join(broken, "agent", "triggers.json"));
  const missing = checkAll(loadAll(broken));
  assert.equal(missing.invalid, true);
  assert.match(missing.violations.join("\n"), /cannot read triggers\.json/);

  // main() reports the same distinction through its exit code without clobbering the test output.
  const out = { write: process.stdout.write, err: process.stderr.write };
  let captured = "";
  process.stdout.write = (chunk) => { captured += chunk; return true; };
  process.stderr.write = (chunk) => { captured += chunk; return true; };
  try {
    assert.equal(main(["node", SCRIPT, "all", "--root", broken]), 2);
  } finally {
    process.stdout.write = out.write;
    process.stderr.write = out.err;
  }
  assert.match(captured, /agent-capability-check:/);
});

test("the CLI exits 1 on a violation and 0 on a consistent tree", (t) => {
  const good = tree();
  const bad = tree((manifests) => { manifests.triggers.triggers[0].filter = "*"; });
  t.after(() => { fs.rmSync(good, { recursive: true, force: true }); fs.rmSync(bad, { recursive: true, force: true }); });
  const run = (root) => spawnSync(process.execPath, [SCRIPT, "all", "--root", root], { encoding: "utf8" });
  const passed = run(good);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /1 connectors, 3 tools, 1 triggers consistent/);
  const failed = run(bad);
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stderr, /filter must select events before model judgment/);
});
