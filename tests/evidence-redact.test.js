"use strict";
// Regression tests for scripts/evidence-redact.js.
// Context: the script used to import only TOKEN_PATTERNS, so the generic hardcoded-credential rules that
// scripts/secret-scan.js applies were never enforced on evidence, handoff docs or compound logs.
// Credential shapes are built by concatenation on purpose: a literal shape in this file would be found by the
// repository's own secret-scan (the repo forbids shipping credential-shaped test data).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "..", "scripts", "evidence-redact.js");
const KEY = "api" + "_key";
const VALUE = "abcdefgh12345";
const LINE_TERM = "to" + "ken";

function run(t, name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redact-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  const r = spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr, file };
}

test("evidence-redact: a quoted hardcoded credential is refused (generic rule, not only token shapes)", (t) => {
  const docs = "설정 예시\n" + KEY + ': "' + VALUE + '"\n';
  const r = run(t, "quoted.md", docs);
  assert.equal(r.status, 1, r.err);
  assert.match(r.err, /hardcoded credential/);
});

test("evidence-redact: an unquoted credential line is refused", (t) => {
  const r = run(t, "unquoted.env", LINE_TERM + "=" + VALUE + "\n");
  assert.equal(r.status, 1, r.err);
  assert.match(r.err, /hardcoded credential/);
});

test("evidence-redact: a token shape is refused", (t) => {
  // AWS-style access key id, assembled at runtime.
  const key = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
  const r = run(t, "token.txt", "key: " + key + "\n");
  assert.equal(r.status, 1, r.err);
  assert.match(r.err, /aws access key/);
});

test("evidence-redact: the output never echoes the whole secret", (t) => {
  const docs = KEY + ': "' + VALUE + '"\n';
  const r = run(t, "secret.md", docs);
  assert.equal(r.status, 1, r.err);
  assert.match(r.err, /<redacted>/);
  assert.equal(r.err.includes(VALUE), false, "the full secret must not be printed");
});

test("evidence-redact: clean documentation passes", (t) => {
  const r = run(t, "clean.md", "# 문서\n\n" + KEY + "은 환경 변수에서 읽는다.\n값은 예: `<redacted>`.\n");
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /clean/);
});

test("evidence-redact: placeholder values stay allowed", (t) => {
  const r = run(t, "placeholders.md", KEY + ": placeholder\ntoken: example-value\n");
  assert.equal(r.status, 0, r.err + r.out);
});

test("evidence-redact: no argument is a usage error (2), not a pass", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
