"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { evaluate, rank, buildIndex, loadSkills, tokenize, parseFrontmatter } = require("../scripts/skill-router-check.js");

const SCRIPT = path.resolve(__dirname, "..", "scripts", "skill-router-check.js");

function fixture(t, skills, cases) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-router-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, description] of Object.entries(skills)) {
    const dir = path.join(root, "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n# ${name}\n`, "utf8");
  }
  const casesFile = path.join(root, "cases.json");
  if (cases !== undefined) fs.writeFileSync(casesFile, JSON.stringify(cases, null, 2), "utf8");
  return { root, casesFile };
}

const SKILLS = {
  alpha: "Deploy container images to Kubernetes clusters and roll them back safely",
  beta: "Write editorial long-form articles and fact-check every claim before publishing",
  gamma: "Design conference posters with typography and a numeric visual scorecard",
};

test("tokenize drops stopwords and folds trailing plurals", () => {
  const tokens = tokenize("The clusters are deploying containers");
  assert.ok(tokens.includes("cluster"));
  assert.ok(tokens.includes("deploying"));
  assert.ok(!tokens.includes("the"));
  assert.ok(!tokens.includes("are"));
});

test("frontmatter parser reads quoted values and rejects missing frontmatter", () => {
  assert.deepEqual(parseFrontmatter('---\nname: "alpha"\ndescription: \'Deploy images\'\n---\n'), { name: "alpha", description: "Deploy images" });
  assert.equal(parseFrontmatter("# no frontmatter\n"), null);
});

test("loadSkills rejects duplicate names, missing descriptions and empty catalogues", (t) => {
  const duplicate = fixture(t, { alpha: "first", "alpha-copy": "second" });
  const copyFile = path.join(duplicate.root, "skills", "alpha-copy", "SKILL.md");
  fs.writeFileSync(copyFile, "---\nname: alpha\ndescription: duplicate name\n---\n", "utf8");
  assert.match(loadSkills(duplicate.root).error, /duplicate skill name/);

  const missing = fixture(t, {});
  fs.mkdirSync(path.join(missing.root, "skills", "empty"), { recursive: true });
  fs.writeFileSync(path.join(missing.root, "skills", "empty", "SKILL.md"), "---\nname: empty\n---\n", "utf8");
  assert.match(loadSkills(missing.root).error, /no description/);

  const none = fixture(t, {});
  fs.mkdirSync(path.join(none.root, "skills"), { recursive: true });
  assert.match(loadSkills(none.root).error, /no skill directories/);
});

test("rank puts the matching skill first and breaks ties by name", (t) => {
  const f = fixture(t, SKILLS, []);
  const index = buildIndex(loadSkills(f.root).skills);
  assert.equal(rank(index, "deploy a container image to a kubernetes cluster")[0].name, "alpha");
  assert.equal(rank(index, "fact check a long article before publishing")[0].name, "beta");
  assert.equal(rank(index, "poster typography for a conference")[0].name, "gamma");

  const tie = fixture(t, { delta: "identical text about widgets", echo: "identical text about widgets" }, []);
  const tieIndex = buildIndex(loadSkills(tie.root).skills);
  assert.equal(rank(tieIndex, "widgets")[0].name, "delta");
});

test("evaluate passes every case and reports the rank-1 rate", (t) => {
  const cases = [
    { prompt: "deploy the container image to kubernetes", expect: "alpha" },
    { prompt: "write and fact-check a long editorial article", expect: ["beta"] },
    { prompt: "design a conference poster", expect: "gamma" },
  ];
  const f = fixture(t, SKILLS, cases);
  const outcome = evaluate({ root: f.root, casesFile: f.casesFile });
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.total, 3);
  assert.equal(outcome.passed, 3);
  assert.equal(outcome.rank1Rate, 1);
});

test("evaluate fails a mismatch with exit 1 and invalid input with exit 2", (t) => {
  const mismatch = fixture(t, SKILLS, [{ prompt: "design a conference poster", expect: "alpha" }]);
  assert.equal(evaluate({ root: mismatch.root, casesFile: mismatch.casesFile }).exitCode, 1);

  const badJson = fixture(t, SKILLS);
  fs.writeFileSync(badJson.casesFile, "{not json", "utf8");
  assert.equal(evaluate({ root: badJson.root, casesFile: badJson.casesFile }).exitCode, 2);

  const empty = fixture(t, SKILLS, []);
  assert.equal(evaluate({ root: empty.root, casesFile: empty.casesFile }).exitCode, 2);

  const noCaseBody = fixture(t, SKILLS, [{ prompt: "" , expect: "alpha" }]);
  assert.equal(evaluate({ root: noCaseBody.root, casesFile: noCaseBody.casesFile }).exitCode, 2);
});

test("evaluate reports a prompt with no lexical signal instead of guessing", (t) => {
  const f = fixture(t, SKILLS, [{ prompt: "which skill should I use for a task", expect: "alpha" }]);
  const outcome = evaluate({ root: f.root, casesFile: f.casesFile });
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.results[0].noSignal, true);
  assert.equal(outcome.results[0].rank1, null);
});

test("CLI prints JSON, honours --min-rank1 and uses exit code 2 for bad arguments", (t) => {
  const cases = [{ prompt: "deploy the container image to kubernetes", expect: "alpha" }];
  const f = fixture(t, SKILLS, cases);
  const ok = spawnSync(process.execPath, [SCRIPT, "--root", f.root, "--cases", f.casesFile, "--json"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const parsed = JSON.parse(ok.stdout);
  assert.equal(parsed.rank1Rate, 1);
  assert.equal(parsed.results[0].rank1, "alpha");

  const floor = spawnSync(process.execPath, [SCRIPT, "--root", f.root, "--cases", f.casesFile, "--min-rank1", "1.1"], { encoding: "utf8" });
  assert.equal(floor.status, 2);
  assert.match(floor.stderr, /min-rank1/);

  const unknown = spawnSync(process.execPath, [SCRIPT, "--nope"], { encoding: "utf8" });
  assert.equal(unknown.status, 2);
});
