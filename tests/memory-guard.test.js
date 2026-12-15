"use strict";
// Deterministic guard for distilled memory stores: links resolve, secrets are absent, facts are dated.
// Covers the deterministic-verification gap of the "dreaming" memory workflow (LLM output has no
// lint pass of its own) plus the pre-dream redaction and TTL eligibility checks.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.resolve(__dirname, "../scripts/memory-guard.js");
function store() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memory-guard-"));
  const write = (rel, text) => {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  return { root, write };
}
const run = (root) => spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });

test("unreadable store path returns a concise IO error instead of a raw stack", () => {
  const missing = path.join(os.tmpdir(), `memory-guard-missing-${process.pid}-${Date.now()}`);
  const r = run(missing);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot access store/);
  assert.doesNotMatch(r.stderr, /Error: ENOENT/);
});

test("a clean dated store with resolved links passes", () => {
  const { root, write } = store();
  try {
    write("_index.md", "# Index\n- [[a]]\n");
    write("a.md", "date: 2026-11-05\nfact\n");
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /files ok/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("missing index, broken link and secret are errors", () => {
  const { root, write } = store();
  try {
    write("_index.md", "- [[missing]]\n");
    write("a.md", "date: 2026-11-05\ntoken ghp_" + "a".repeat(30) + "\n");
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /broken link -> missing/);
    assert.match(r.stderr, /secret-shaped pattern/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("undated facts warn and missing index is reported", () => {
  const { root, write } = store();
  try {
    write("note.md", "fact without a date\n");
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /_index.md is missing/);
    assert.match(r.stderr, /no ISO/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("CRLF frontmatter is stripped before body validation like LF frontmatter", () => {
  const { root, write } = store();
  try {
    write("_index.md", "# Index\r\n- [[a]]\r\n");
    write("a.md", "---\r\ntitle: [[missing]]\r\ndate: 2026-11-05\r\n---\r\nfact\r\n");
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /broken link/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("external URLs, scheme-relative links and anchors are not broken links", () => {
  const { root, write } = store();
  try {
    write("_index.md", "# Index\n- [[a]]\n");
    write("a.md",
      "date: 2026-11-05\n" +
      "see <https://example.com/page.md> and [ref](#section) and //cdn.example/x.md\n");
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a self-referencing directory symlink terminates and is not walked", { skip: process.platform === "win32" && "symlinks need elevation on Windows" }, () => {
  const { root, write } = store();
  try {
    write("_index.md", "- [[a]]\n");
    write("a.md", "date: 2026-11-05\ndated\n");
    fs.symlinkSync(".", path.join(root, "loop"), "dir"); // walking 'loop' would recurse into itself forever
    const r = run(root);
    assert.equal(r.status, 0, r.stderr); // terminates with a verdict instead of a stack overflow
    assert.match(r.stdout, /files ok/);
    assert.doesNotMatch(r.stderr, /Maximum call stack size exceeded/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an out-of-root symlink is skipped, never reaching files outside the store", { skip: process.platform === "win32" && "symlinks need elevation on Windows" }, () => {
  const { root, write } = store();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "memory-guard-outside-"));
  try {
    write("_index.md", "- [[a]]\n");
    write("a.md", "date: 2026-11-05\ndated\n");
    fs.writeFileSync(path.join(outside, "leak.md"), "token ghp_" + "a".repeat(30) + "\n"); // would error if walked
    fs.symlinkSync(outside, path.join(root, "linked"), "dir");
    const r = run(root);
    assert.equal(r.status, 0, r.stderr); // linked/leak.md must be skipped, so no secret finding
    assert.match(r.stdout, /2 files ok/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test("a link written from the store root resolves from a subdirectory on every platform", () => {
  const { root, write } = store();
  try {
    write("_index.md", "date: 2026-11-05\n- [[a/x]]\n- [note](./b/y.md)\n");
    write("a/x.md", "date: 2026-11-05\nsee [[b/y]] and [[x]]\n");
    write("b/y.md", "date: 2026-11-05\nfact\n");
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    // Negative control: the same shape with a target that does not exist is still a broken link.
    write("a/x.md", "date: 2026-11-05\nsee [[b/missing]]\n");
    const broken = run(root);
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /a\/x\.md: broken link -> b\/missing/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the guard refuses every token family the repository scan knows", () => {
  const { TOKEN_PATTERNS } = require("../scripts/secret-scan.js");
  // Built from parts so this file holds no literal credential shape.
  const samples = {
    "aws access key": "AS" + "IA" + "ABCDEFGHIJKLMNOP",
    "github token": "gh" + "o_" + "a".repeat(36),
    "provider api key": "sk-" + "ant-" + "a".repeat(30),
    "model hub token": "h" + "f_" + "a".repeat(34),
    "payment provider live key": "sk_" + "live_" + "a".repeat(20),
  };
  for (const [why, sample] of Object.entries(samples)) {
    assert.ok(TOKEN_PATTERNS.some(p => p.why === why && p.re.test(sample)), "the sample must match the shared list: " + why);
    const { root, write } = store();
    try {
      write("_index.md", "date: 2026-11-05\n- [[a]]\n");
      write("a.md", "date: 2026-11-05\nvalue " + sample + "\n");
      const r = run(root);
      assert.equal(r.status, 1, why + ": " + r.stdout + r.stderr);
      assert.ok(r.stderr.includes("a.md: secret-shaped pattern matched (" + why + ")"), r.stderr);
      assert.ok(!r.stderr.includes(sample), "the token itself must not be printed");
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test("a secret or date in the frontmatter is read like one in the body", () => {
  const { root, write } = store();
  try {
    write("_index.md", "- [[a]]\n");
    write("a.md", "---\ntoken: ghp_" + "a".repeat(36) + "\ndate: 2026-11-05\n---\nbody\n");
    const r = run(root);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /secret-shaped pattern/);
    assert.doesNotMatch(r.stderr, /no ISO date/, "a dated frontmatter must count as dated");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
