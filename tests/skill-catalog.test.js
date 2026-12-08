"use strict";
// Regression tests for scripts/skill-catalog/generate.js: a UTF-8 BOM used to hide the opening "---" from the
// frontmatter matcher, so a Windows-saved SKILL.md produced an entry with no name and no description.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SCRIPT = path.join(__dirname, "..", "scripts", "skill-catalog", "generate.js");
const { extractFrontmatter } = require(SCRIPT);

const body = "---\nname: demo-skill\ndescription: 한 줄 설명\nlicense: MIT\n---\n\n# 본문\n";

test("skill catalog: plain frontmatter is parsed", () => {
  const fm = extractFrontmatter(body);
  assert.equal(fm.name, "demo-skill");
  assert.equal(fm.description, "한 줄 설명");
  assert.equal(fm.license, "MIT");
});

test("skill catalog: a leading UTF-8 BOM does not erase the frontmatter", () => {
  assert.deepEqual(extractFrontmatter("\uFEFF" + body), extractFrontmatter(body));
  assert.equal(extractFrontmatter("\uFEFF" + body).name, "demo-skill");
});

test("skill catalog: CRLF frontmatter is parsed like LF", () => {
  const crlf = body.replace(/\n/g, "\r\n");
  assert.deepEqual(extractFrontmatter(crlf), extractFrontmatter(body));
});

test("skill catalog: a file without frontmatter yields an empty object, not a throw", () => {
  assert.deepEqual(extractFrontmatter("# just a title\n"), {});
  assert.deepEqual(extractFrontmatter(""), {});
});

test("skill catalog: importing the module does not write docs/skill-catalog.md", () => {
  // The generation block is behind `require.main === module`; importing it from this test must be read-only.
  const catalog = path.join(__dirname, "..", "docs", "skill-catalog.md");
  const before = fs.existsSync(catalog) ? fs.statSync(catalog).mtimeMs : null;
  delete require.cache[require.resolve(SCRIPT)];
  require(SCRIPT);
  const after = fs.existsSync(catalog) ? fs.statSync(catalog).mtimeMs : null;
  assert.equal(after, before);
});
