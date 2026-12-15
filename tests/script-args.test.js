"use strict";
// Argument handling of the optional measurement scripts. Neither script is a gate; these tests only fix
// that a missing option value is reported as a usage error instead of being read from a neighbouring argument.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const run = (script, args, cwd) => spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], { cwd, encoding: "utf8", timeout: 30000 });

test("render-video: an option without a value is a JSON usage error, not a TypeError", () => {
  for (const args of [["--page"], ["--page", "x.html", "--out"], ["--page", "x.html", "--out", "o.webm", "--viewport"]]) {
    const r = run("render-video.js", args, ROOT);
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stderr, "", "no uncaught exception text");
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, "error");
    assert.match(out.error, /needs a value|must be WxH/);
  }
});

test("render-video: --frame-time must be a non-negative number", () => {
  for (const value of ["-1", "abc", "NaN"]) {
    const r = run("render-video.js", ["--page", "x.html", "--out", "o.webm", "--frame-time", value], ROOT);
    assert.equal(r.status, 1, value);
    assert.match(JSON.parse(r.stdout).error, /--frame-time/);
  }
});

test("perf-bench: a missing --out does not take the first argument as the output path", () => {
  const source = fs.readFileSync(path.join(ROOT, "scripts", "perf-bench.js"), "utf8");
  // Evaluate only the option parsing: run the script's own prologue with the flags that precede no --out.
  const prologue = source.slice(source.indexOf("const argv"), source.indexOf("const NO_PARALLEL"));
  const probe = new Function("path", "ROOT", "process", `${prologue}\nreturn { outPath, SAMPLES, PHASE_SAMPLES };`);
  const r = probe(path, ROOT, { argv: ["node", "perf-bench.js", "--no-parallel"] });
  assert.equal(path.basename(r.outPath), "perf-bench-raw.json");
  assert.equal(r.SAMPLES, 7);
  const set = probe(path, ROOT, { argv: ["node", "perf-bench.js", "--out", "custom.json", "--samples", "2"] });
  assert.equal(set.outPath, "custom.json");
  assert.equal(set.SAMPLES, 2);
});

test("render-video: PSNR uses the mean squared error, so an identical channel is not counted as 0 dB", () => {
  const { psnrRgb } = require("../scripts/render-video.js");
  const n = 100;
  const a = Buffer.alloc(n * 3, 100);
  const b = Buffer.from(a);
  for (let i = 0; i < n; i++) b[i * 3 + 2] = 102; // only blue differs: squared error 4 on one channel of three
  const expected = Math.round(10 * Math.log10(65025 / (4 / 3)) * 100) / 100;
  assert.equal(psnrRgb(a, b).value, expected);
  assert.ok(expected > 40, "a 2-level blue shift is a very small error");
  assert.equal(psnrRgb(a, Buffer.from(a)).value, "inf");
  assert.equal(psnrRgb(a, Buffer.alloc(3)).value, null);
});

test("perf-bench: every parallel-gate key names a gate measured in the sequential phases", () => {
  const source = fs.readFileSync(path.join(ROOT, "scripts", "perf-bench.js"), "utf8");
  const names = new Set([...source.matchAll(/name: "(gate:[^"]+)"/g)].map((m) => m[1]));
  const keys = [...source.matchAll(/key: "(gate:[^"]+)"/g)].map((m) => m[1]);
  assert.equal(keys.length, 6);
  for (const key of keys) assert.ok(names.has(key), `${key} has no measured phase of that name`);
});
