"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const source = path.resolve(__dirname, "..");
const { jqReason } = require("./helpers/bash-probe");
// doctor requires jq for its hook-wiring probe; without it the gate deliberately reports a
// problem, so the "accepts exact wiring" assertion can only pass on jq-provisioned machines.
const JQ_SKIP = jqReason();

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doctor config "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".claude/hooks"), { recursive: true });
  const settings = JSON.parse(fs.readFileSync(path.join(source, ".claude/settings.json"), "utf8"));
  for (const name of ["evidence-guard.sh", "block-destructive.sh", "read-tracker.sh"])
    fs.writeFileSync(path.join(root, ".claude/hooks", name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const run = (value = settings) => {
    fs.writeFileSync(path.join(root, ".claude/settings.json"), JSON.stringify(value));
    return spawnSync(process.execPath, [path.join(source, ".claude/workflows/phase-gate.js"), "doctor"], {
      env: { ...process.env, PHASE_GATE_ROOT: root }, encoding: "utf8",
    });
  };
  return { root, settings, run };
}

test("doctor accepts exact wiring in a project path with spaces", { skip: JQ_SKIP }, t => {
  const { run } = fixture(t);
  const result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test("Codex doctor checks the project hook and starts the reader from a subdirectory", t => {
  const { root } = fixture(t);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  for (const file of [".codex/config.toml", ".codex/hooks.json", ".codex/hooks/phase-read.js", "scripts/phase-definition.js"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(root, file));
  }
  const run = () => spawnSync(process.execPath, [path.join(source, ".claude/workflows/phase-gate.js"), "doctor", "--host", "codex"],
    { env: { ...process.env, PHASE_GATE_ROOT: root }, encoding: "utf8" });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MCP reader starts from a repository subdirectory/);
  assert.match(result.stdout, /hook trust and live verify-role events were not checked/);
  assert.doesNotMatch(result.stdout, /Guards can run here/);
  const config = path.join(root, ".codex/config.toml");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace('enabled_tools = ["read_phase_log"]', "enabled_tools = []"));
  assert.match(run().stderr, /MCP reader configuration does not match/);
  fs.unlinkSync(path.join(root, ".codex/hooks.json"));
  const invalid = run();
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /reader hook is missing/);
});

for (const value of [null, false, 0, "", [], "settings"]) {
  test("doctor rejects settings root " + JSON.stringify(value), t => {
    const { run } = fixture(t);
    const result = run(value);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /not a valid JSON object/);
  });
}

for (const [label, mutate] of [
  ["lookalike script name", s => { s.hooks.PreToolUse[0].hooks[0].command = '"${CLAUDE_PROJECT_DIR}/.claude/hooks/not-evidence-guard.sh" auto'; }],
  ["extra shell command", s => { s.hooks.PreToolUse[0].hooks[0].command += " || true"; }],
  ["missing auto argument", s => { s.hooks.PreToolUse[0].hooks[0].command = '"${CLAUDE_PROJECT_DIR}/.claude/hooks/evidence-guard.sh"'; }],
  ["wrong event", s => { s.hooks.PostToolUse.push(s.hooks.PreToolUse.shift()); }],
  ["wrong matcher", s => { s.hooks.PreToolUse[0].matcher = "Read"; }],
  ["wrong hook type", s => { s.hooks.PreToolUse[0].hooks[0].type = "prompt"; }],
  ["malformed event", s => { s.hooks.PreToolUse = {}; }],
  ["malformed group", s => { s.hooks.PreToolUse = [null]; }],
]) {
  test("doctor rejects " + label, t => {
    const { settings, run } = fixture(t);
    mutate(settings);
    const result = run();
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /expected PreToolUse matcher/);
    assert.doesNotMatch(result.stdout, /Guards can run here/);
  });
}

test("doctor rejects a hook directory even if it is executable", t => {
  const { root, run } = fixture(t);
  const file = path.join(root, ".claude/hooks/evidence-guard.sh");
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not a repository file/);
});

test("doctor rejects hook files reached through an external directory symlink", t => {
  const { root, run } = fixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const hooks = path.join(root, ".claude/hooks");
  for (const name of fs.readdirSync(hooks)) fs.copyFileSync(path.join(hooks, name), path.join(outside, name));
  fs.rmSync(hooks, { recursive: true });
  fs.symlinkSync(outside, hooks, process.platform === "win32" ? "junction" : "dir");
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not a repository file/);
});

for (const [label, mutate] of [
  ["a PreToolUse guard without onFailure block", s => { delete s.hooks.PreToolUse[0].hooks[0].onFailure; }],
  ["a PreToolUse guard with onFailure continue", s => { s.hooks.PreToolUse[1].hooks[0].onFailure = "continue"; }],
]) {
  test("doctor rejects " + label + " (a timeout or crash would let the call through)", { skip: JQ_SKIP }, t => {
    const { settings, run } = fixture(t);
    mutate(settings);
    const result = run();
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /needs "onFailure": "block"/);
  });
}

test("the committed settings carry onFailure block on both PreToolUse guards", () => {
  const s = JSON.parse(fs.readFileSync(path.join(source, ".claude/settings.json"), "utf8"));
  for (const g of s.hooks.PreToolUse) for (const h of g.hooks) assert.equal(h.onFailure, "block", h.command);
});

test("the committed Codex PreToolUse hooks have the same 30 s room as the Claude ones", () => {
  const h = JSON.parse(fs.readFileSync(path.join(source, ".codex/hooks.json"), "utf8"));
  const pre = h.hooks.PreToolUse;
  assert.ok(pre.length >= 2);
  for (const g of pre) for (const x of g.hooks) assert.equal(x.timeout, 30, x.command);
});

test("the committed settings ask for confirmation before the gate's trust set is edited", () => {
  const s = JSON.parse(fs.readFileSync(path.join(source, ".claude/settings.json"), "utf8"));
  const ask = s.permissions && s.permissions.ask;
  assert.ok(Array.isArray(ask), "permissions.ask is missing");
  for (const rule of [
    "Edit(/.claude/workflows/**)", "Edit(/.claude/hooks/**)", "Edit(/.claude/settings.json)",
    "Edit(/.claude/required-test-command.json)", "Edit(/.codex/hooks/**)", "Edit(/.codex/hooks.json)",
    "Edit(/.codex/config.toml)", "Edit(/.github/**)", "Edit(/tests/run-all.sh)",
  ]) assert.ok(ask.includes(rule), rule);
  // the deny rules for secrets stay in place
  assert.ok(s.permissions.deny.includes("Read(./.env)"));
});
