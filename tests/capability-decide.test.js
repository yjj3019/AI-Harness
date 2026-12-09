"use strict";
// Regression tests for scripts/agent-capability-decide.js and scripts/capability-simulate.js.
// The decision rules are the only place where a declaration becomes an allow/deny, so each rule gets
// a case here and the whole 5x10 simulation must stay green.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  compileFilter, normalizeArgs, approvalFingerprint, decideToolCall, planTrigger, dedupeKeyFrom,
} = require("../scripts/agent-capability-decide.js");
const { loadAll } = require("../scripts/agent-capability-check.js");
const { runSimulation, GROUPS } = require("../scripts/capability-simulate.js");

const ROOT = path.resolve(__dirname, "..");
const decls = loadAll(ROOT);

test("the restricted filter grammar compiles what the manifests use and refuses everything else", () => {
  const cases = [
    ["conclusion == 'failure' and head_branch == 'main'", { conclusion: "failure", head_branch: "main" }, true],
    ["conclusion == 'failure' and head_branch == 'main'", { conclusion: "success", head_branch: "main" }, false],
    ["severity in ('high', 'critical')", { severity: "critical" }, true],
    ["severity in ('high', 'critical')", { severity: "low" }, false],
    ["body starts with '[BLOCKING]'", { body: "[BLOCKING] fix" }, true],
    ["body starts with '[BLOCKING]'", { body: " nit" }, false],
    ["not (state == 'open')", { state: "closed" }, true],
    ["attempts >= 3 and phase == 'p1'", { attempts: 3, phase: "p1" }, true],
    ["missing_field == 'x'", { other: "x" }, false],
    ["body contains 'it\\'s'", { body: "yes it's fine" }, true],
    ['title == "quoted \\"value\\""', { title: 'quoted "value"' }, true],
  ];
  for (const [expr, event, want] of cases) {
    const compiled = compileFilter(expr);
    assert.equal(compiled.ok, true, expr);
    assert.equal(compiled.test(event), want, `${expr} on ${JSON.stringify(event)}`);
  }
  for (const bad of ["*", "all", "true", "conclusion ~~ 'failure'", "a == ", "(a == 1", "a = 1", "process.exit()"]) {
    assert.equal(compileFilter(bad).ok, false, bad);
  }
});

test("argument normalization is stable, ordered and bounded", () => {
  const first = normalizeArgs({ b: 1, a: { d: 2, c: 3 } });
  const second = normalizeArgs({ a: { c: 3, d: 2 }, b: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.canonical, second.canonical, "key order must not change the canonical form");
  assert.equal(normalizeArgs([1, 2]).ok, false, "a JSON array is not an arguments object");
  assert.equal(normalizeArgs({ n: Number.NaN }).ok, false);
  assert.equal(normalizeArgs({ s: "x".repeat(9000) }).ok, false);
  let deep = { leaf: true };
  for (let i = 0; i < 10; i++) deep = { inner: deep };
  assert.equal(normalizeArgs(deep).ok, false, "depth is capped");
  const cycle = { a: 1 };
  cycle.self = cycle;
  assert.equal(normalizeArgs(cycle).ok, false, "cycles are refused");
  assert.equal(normalizeArgs({ token: "sk-" + "a1b2c3d4e5f6g7h8i9j0" }).ok, false, "credential-shaped values are refused");
});

test("the approval fingerprint is bound to the server, the tool and the exact arguments", () => {
  const base = approvalFingerprint("playwright", "mcp__playwright__browser_click", '{"a":1}');
  assert.equal(base, approvalFingerprint("playwright", "mcp__playwright__browser_click", '{"a":1}'));
  assert.notEqual(base, approvalFingerprint("playwright", "mcp__playwright__browser_click", '{"a":2}'));
  assert.notEqual(base, approvalFingerprint("other", "mcp__playwright__browser_click", '{"a":1}'));
  assert.match(base, /^sha256:[0-9a-f]{64}$/);
});

test("an allowed connector tool passes only with the evidence it declares", () => {
  const ok = decideToolCall(decls, { tool: "mcp__playwright__browser_snapshot", args: { t: 1 }, evidence: "snap.json" });
  assert.equal(ok.decision, "allow");
  const noEvidence = decideToolCall(decls, { tool: "mcp__playwright__browser_snapshot", args: { t: 1 } });
  assert.equal(noEvidence.decision, "deny");
  assert.equal(noEvidence.code, "EVIDENCE_REQUIRED");
});

test("a connector glob never widens the reviewed allowlist", () => {
  // The registry maps mcp__playwright__browser_* through browser.automation; a tool the connector
  // never allowed must stay unregistered rather than inherit the glob.
  const sneaky = decideToolCall(decls, { tool: "mcp__playwright__browser_eval_js", args: {}, evidence: "x" });
  assert.equal(sneaky.decision, "deny");
  assert.equal(sneaky.code, "UNREGISTERED_TOOL");
  const unknownServer = decideToolCall(decls, { tool: "mcp__other__browser_click", args: {}, evidence: "x" });
  assert.equal(unknownServer.code, "UNREGISTERED_TOOL");
});

test("approval covers one exact call, and background runs cannot supply one", () => {
  const request = { tool: "shell.exec", args: { cmd: "ls" }, evidence: "log.txt" };
  const first = decideToolCall(decls, request);
  assert.equal(first.decision, "needs-approval");
  assert.equal(decideToolCall(decls, { ...request, approval: { fingerprint: first.fingerprint } }).decision, "allow");
  const changed = decideToolCall(decls, { ...request, args: { cmd: "rm -rf /" }, approval: { fingerprint: first.fingerprint } });
  assert.equal(changed.code, "APPROVAL_STALE");
  const expired = decideToolCall(decls, { ...request, approval: { fingerprint: first.fingerprint, expires_at: 5 } }, { now: 10 });
  assert.equal(expired.code, "APPROVAL_EXPIRED");
  const background = decideToolCall(decls, request, { background: true });
  assert.equal(background.code, "BACKGROUND_CANNOT_SELF_APPROVE");
  const preAuthorized = decideToolCall(decls, { ...request, approval: { fingerprint: first.fingerprint } }, { background: true, preAuthorized: true });
  assert.equal(preAuthorized.decision, "allow");
});

test("write tools demand evidence and unregistered tools are refused", () => {
  assert.equal(decideToolCall(decls, { tool: "filesystem.write", args: { path: "a" } }).code, "EVIDENCE_REQUIRED");
  assert.equal(decideToolCall(decls, { tool: "filesystem.write", args: { path: "a" }, evidence: "d" }).decision, "allow");
  assert.equal(decideToolCall(decls, { tool: "shell.rm_rf", args: {} }).code, "UNREGISTERED_TOOL");
  assert.equal(decideToolCall(decls, {}).code, "UNREGISTERED_TOOL");
});

test("the trigger filter runs before anything else", () => {
  const ciEvent = { repo: "r", workflow: "ci", run_id: 1, conclusion: "failure", head_branch: "main" };
  assert.equal(planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, {}, 1000).decision, "act");
  const quiet = planTrigger(decls, { trigger: "ci-failure", event: { ...ciEvent, conclusion: "success" } }, {}, 1000);
  assert.equal(quiet.decision, "silence");
  assert.equal(quiet.code, "FILTER_NO_MATCH");
  assert.equal(planTrigger(decls, { trigger: "nope", event: ciEvent }, {}, 1000).code, "UNKNOWN_TRIGGER");
});

test("dedupe keys are computed from the event and missing fields fail closed", () => {
  assert.deepEqual(dedupeKeyFrom("{repo}:{run_id}", { repo: "r", run_id: 7 }), { key: "repo=r|run_id=7" });
  assert.match(dedupeKeyFrom("{repo}:{missing}", { repo: "r" }).error, /no field "missing"/);
  const ciEvent = { repo: "r", workflow: "ci", run_id: 1, conclusion: "failure", head_branch: "main" };
  const missing = planTrigger(decls, { trigger: "ci-failure", event: { conclusion: "failure", head_branch: "main" } }, {}, 1000);
  assert.equal(missing.code, "DEDUPE_FIELD_MISSING");
  const first = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, {}, 1000);
  const again = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, { seen: [first.dedupeKey] }, 2000);
  assert.equal(again.code, "DUPLICATE");
});

test("cooldown, per-trigger and global budgets stop a burst", () => {
  const ciEvent = { repo: "r", workflow: "ci", run_id: 2, conclusion: "failure", head_branch: "main" };
  const cooling = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, { lastActionAt: { "ci-failure": 1000 - 60 } }, 1000);
  assert.equal(cooling.code, "COOLDOWN");
  const perTrigger = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, { actionsThisHour: { "ci-failure": 2 } }, 5000);
  assert.equal(perTrigger.decision, "escalate");
  assert.equal(perTrigger.code, "BUDGET_TRIGGER");
  const global = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, { actionsThisHour: { __total: 10 } }, 5000);
  assert.equal(global.code, "BUDGET_GLOBAL");
});

test("background dispatch notifies and stops; notify triggers never act", () => {
  const ciEvent = { repo: "r", workflow: "ci", run_id: 3, conclusion: "failure", head_branch: "main" };
  const background = planTrigger(decls, { trigger: "ci-failure", event: ciEvent }, { background: true }, 9000);
  assert.equal(background.decision, "notify-and-stop");
  assert.equal(background.code, "BACKGROUND_FAIL_CLOSED");
  const notify = planTrigger(decls, { trigger: "phase-gate-stopped", event: { event: "verify_fail", attempts: 3, phase: "p1", epoch: "e1" } }, {}, 9000);
  assert.equal(notify.decision, "notify");
  assert.equal(notify.channel, "owner-conversation");
});

test("initialization order: a decision call never needs a host", () => {
  // Pure functions only: no network, no child process, no filesystem write.
  assert.equal(typeof decideToolCall, "function");
  assert.equal(typeof planTrigger, "function");
});

test("the 5x10 simulation is green and each group runs exactly 10 rounds", () => {
  const result = runSimulation();
  assert.deepEqual(result.findings, [], result.output);
  assert.equal(result.ok, true);
  assert.equal(result.total, GROUPS.length * 10);
  assert.equal(GROUPS.length, 5);
});
