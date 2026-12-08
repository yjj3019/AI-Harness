#!/usr/bin/env node
"use strict";

// Deterministic skill-description router check.
//
// Why: a skill only helps if its description makes an agent pick it. This tool
// scores every `skills/<name>/SKILL.md` description against a small set of
// realistic prompts and reports rank-1 accuracy, so description edits can be
// judged before shipping instead of after a silent mis-route.
//
// Method (fresh implementation, no third-party code): tokenise the prompt and
// each skill's name + description, weight terms by inverse document frequency
// over the skill catalogue, and score with cosine similarity. Ties break on
// name so the output is reproducible.
//
// Exit codes: 0 = all cases matched (and the optional floor is met),
// 1 = at least one mismatch or the floor is missed, 2 = invalid input
// (missing directory, unparsable cases, duplicate skill names, empty cases).
// A skipped or unreadable input is never reported as success.

const fs = require("node:fs");
const path = require("node:path");

const STOPWORDS = new Set(
  ("a an and are as at be been but by can could do does for from had has have he her him his how " +
    "i if in into is it its may me might more most must my no not of on one only or our out over " +
    "should so some such than that the their them then there these they this those to too use used " +
    "using was we were what when where which while who why will with would you your yours " +
    "skill skills agent agents task tasks workflow quality highest best good great general various " +
    "including include includes across any every all new").split(" ")
);

// Unicode-aware so Korean and other non-Latin prompts tokenise instead of
// collapsing into one opaque string.
function tokenize(text) {
  if (typeof text !== "string") return [];
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!raw) return [];
  return raw.filter((t) => t.length > 1 && !STOPWORDS.has(t)).map(stem);
}

// Deliberately tiny: only a trailing plural "s" is removed, and never from
// words ending in "ss". Anything cleverer starts inventing terms the skill
// descriptions do not contain.
function stem(token) {
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

function parseFrontmatter(text) {
  const body = text.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
  if (!match) return null;
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) value = value.slice(1, -1);
    }
    fields[kv[1]] = value;
  }
  return fields;
}

function loadSkills(root) {
  const skillsDir = path.join(root, "skills");
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch (error) {
    return { error: `cannot read ${skillsDir}: ${error.code || error.message}` };
  }
  const skills = [];
  const seen = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(skillsDir, entry.name, "SKILL.md");
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      return { error: `cannot read ${file}: ${error.code || error.message}` };
    }
    const fields = parseFrontmatter(text);
    if (!fields) return { error: `${file} has no frontmatter` };
    const name = (fields.name || "").trim() || entry.name;
    const description = (fields.description || "").trim();
    if (!description) return { error: `${file} has no description in frontmatter` };
    if (seen.has(name)) return { error: `duplicate skill name "${name}" (${seen.get(name)} and ${file})` };
    seen.set(name, file);
    skills.push({ name, description, file });
  }
  if (skills.length === 0) return { error: `no skill directories under ${skillsDir}` };
  skills.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { skills };
}

function loadCases(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { error: `cannot read cases file ${file}: ${error.code || error.message}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { error: `cases file ${file} is not valid JSON: ${error.message}` };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return { error: `cases file ${file} must be a non-empty array` };
  const cases = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== "object") return { error: `case #${i + 1} is not an object` };
    if (typeof item.prompt !== "string" || item.prompt.trim() === "") return { error: `case #${i + 1} has no prompt` };
    const expect = Array.isArray(item.expect) ? item.expect : [item.expect];
    if (expect.length === 0 || expect.some((e) => typeof e !== "string" || e.trim() === "")) {
      return { error: `case #${i + 1} has no expect (skill name or array of names)` };
    }
    cases.push({ prompt: item.prompt, expect: expect.map((e) => e.trim()) });
  }
  return { cases };
}

function buildIndex(skills) {
  const documents = skills.map((skill) => {
    // Repeating the name gives it double weight without a separate parameter.
    const tokens = [...tokenize(skill.name), ...tokenize(skill.name), ...tokenize(skill.description)];
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
    return { skill, counts };
  });
  const documentFrequency = new Map();
  for (const document of documents) {
    for (const token of document.counts.keys()) documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1);
  }
  const total = documents.length;
  const idf = new Map();
  for (const [token, df] of documentFrequency) idf.set(token, Math.log((total + 1) / (df + 1)) + 1);
  const vectors = documents.map((document) => {
    const vector = new Map();
    let norm = 0;
    for (const [token, count] of document.counts) {
      const weight = (1 + Math.log(count)) * (idf.get(token) || 0);
      vector.set(token, weight);
      norm += weight * weight;
    }
    return { skill: document.skill, vector, norm: Math.sqrt(norm) };
  });
  return { skills, vectors, idf };
}

function promptVector(prompt, idf) {
  const counts = new Map();
  for (const token of tokenize(prompt)) counts.set(token, (counts.get(token) || 0) + 1);
  const vector = new Map();
  let norm = 0;
  for (const [token, count] of counts) {
    const weight = (1 + Math.log(count)) * (idf.get(token) || 0);
    vector.set(token, weight);
    norm += weight * weight;
  }
  return { vector, norm: Math.sqrt(norm) };
}

// "debug" should meet "debugging" without a full stemmer; a shared 4+ character
// prefix is enough for this vocabulary and cannot silently merge short words.
function related(a, b) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function rank(index, prompt) {
  const query = promptVector(prompt, index.idf);
  const scored = index.vectors.map((candidate) => {
    let dot = 0;
    if (query.norm > 0 && candidate.norm > 0) {
      for (const [token, weight] of query.vector) {
        let best = 0;
        for (const [documentToken, documentWeight] of candidate.vector) {
          if (documentWeight > best && related(token, documentToken)) best = documentWeight;
        }
        dot += weight * best;
      }
    }
    return { name: candidate.skill.name, score: dot / (query.norm * candidate.norm || 1) };
  });
  scored.sort((a, b) => (b.score - a.score) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return scored;
}

function evaluate({ root, casesFile }) {
  const loadedSkills = loadSkills(root);
  if (loadedSkills.error) return { exitCode: 2, error: loadedSkills.error };
  const loadedCases = loadCases(casesFile);
  if (loadedCases.error) return { exitCode: 2, error: loadedCases.error };
  const index = buildIndex(loadedSkills.skills);
  const results = loadedCases.cases.map((item) => {
    const noSignal = promptVector(item.prompt, index.idf).norm === 0;
    const ranked = rank(index, item.prompt);
    const rank1 = noSignal ? null : ranked[0].name;
    return {
      prompt: item.prompt,
      expect: item.expect,
      rank1,
      noSignal,
      pass: !noSignal && item.expect.includes(rank1),
      top: ranked.slice(0, 3).map((entry) => ({ name: entry.name, score: Number(entry.score.toFixed(4)) })),
    };
  });
  const passed = results.filter((r) => r.pass).length;
  return {
    exitCode: passed === results.length ? 0 : 1,
    skills: loadedSkills.skills.length,
    total: results.length,
    passed,
    rank1Rate: results.length === 0 ? 0 : passed / results.length,
    results,
  };
}

function parseArgs(argv) {
  const options = {
    root: path.resolve(__dirname, ".."),
    cases: path.resolve(__dirname, "..", "tests", "skill-router-cases.json"),
    json: false,
    explain: false,
    minRank1: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--explain") options.explain = true;
    else if (arg === "--root") options.root = path.resolve(argv[++i] || "");
    else if (arg === "--cases") options.cases = path.resolve(argv[++i] || "");
    else if (arg === "--min-rank1") {
      const raw = argv[++i];
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || value > 1) return { error: `--min-rank1 needs a number in [0,1], got "${raw}"` };
      options.minRank1 = value;
    } else return { error: `unknown argument "${arg}"` };
  }
  if (!fs.existsSync(options.root)) return { error: `--root does not exist: ${options.root}` };
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.error) {
    console.error(`ERROR: ${options.error}`);
    return 2;
  }
  const outcome = evaluate({ root: options.root, casesFile: options.cases });
  if (outcome.error) {
    console.error(`ERROR: ${outcome.error}`);
    return 2;
  }
  const floorMissed = options.minRank1 !== null && outcome.rank1Rate < options.minRank1;
  const exitCode = outcome.exitCode === 0 && !floorMissed ? 0 : 1;
  if (options.json) {
    console.log(JSON.stringify({
      exitCode,
      skills: outcome.skills,
      total: outcome.total,
      passed: outcome.passed,
      rank1Rate: Number(outcome.rank1Rate.toFixed(4)),
      minRank1: options.minRank1,
      results: outcome.results,
    }, null, 2));
    return exitCode;
  }
  console.log(`skills: ${outcome.skills}, cases: ${outcome.total}, rank-1: ${outcome.passed}/${outcome.total} (${(outcome.rank1Rate * 100).toFixed(1)}%)`);
  for (const result of outcome.results) {
    if (result.pass) continue;
    console.log(`FAIL  ${JSON.stringify(result.prompt)}`);
    console.log(`      expected: ${result.expect.join(" | ")}`);
    if (result.noSignal) {
      console.log("      got:      no lexical signal (every prompt token is a stopword)");
      continue;
    }
    console.log(`      got:      ${result.rank1} (${(result.top[0].score * 100).toFixed(1)}%)`);
    if (options.explain) {
      for (const entry of result.top.slice(1)) console.log(`      next:     ${entry.name} (${(entry.score * 100).toFixed(1)}%)`);
    }
  }
  if (floorMissed) console.log(`FLOOR ${outcome.rank1Rate.toFixed(4)} < ${options.minRank1}`);
  console.log(exitCode === 0 ? "PASS: every case routes to an expected skill" : "FAIL: routing mismatches above");
  return exitCode;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { tokenize, parseFrontmatter, loadSkills, loadCases, buildIndex, rank, evaluate, main };
