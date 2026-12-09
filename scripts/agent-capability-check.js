#!/usr/bin/env node
"use strict";
// agent-capability-check.js — 능동형 에이전트 능력 계층(커넥터·도구·트리거) 선언 검사기.
//
//   node scripts/agent-capability-check.js [connectors|tools|triggers|report|all] [--strict] [--root DIR]
//
// 목적: "무엇을 할 수 있는가"를 코드가 아니라 선언으로 고정하고, 선언이 서로 어긋나면
// 실행 전에 멈춘다. 검사기는 정적 일관성만 확인한다. 실제 MCP 연결·권한·네트워크 격리·
// 승인 집행을 보증하지 않는다(그것은 호스트와 사람의 몫이다).
//
// 종료 코드: 0 통과, 1 위반(또는 --strict 에서 미매핑 gap), 2 입력 오류(누락·파손 JSON).
// 근거: docs/proactive-agent-2026-12-09.md
const fs = require("node:fs");
const path = require("node:path");
const { compileFilter } = require("./agent-capability-decide.js");

const KINDS = new Set(["mcp", "http", "cli"]);
const TRANSPORTS = new Set(["stdio", "sse", "http"]);
const TRUST = new Set(["reviewed", "sandboxed", "untrusted"]);
const APPROVAL = new Set(["owner", "none"]);
// 검증된 SPDX 식별자만 등록한다. 라이선스가 확인되지 않은 커넥터는 등록 자체를 거부한다
// (AGENTS.md 라이선스 사다리 ②: 확인 불가 → 복사 금지, 재구현 또는 제거).
const LICENSES = new Set(["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "MPL-2.0", "0BSD"]);
const CLASSES = new Set(["read", "write", "exec", "network", "delegate"]);
const RISKS = new Set(["low", "medium", "high"]);
const EVIDENCE = new Set(["required", "none"]);

const KEBAB = /^[a-z][a-z0-9-]{1,40}$/;
const TOOL_ID = /^[a-z0-9][a-z0-9.-]{1,60}$/;
// 이벤트 이름은 점으로 구분한다. 마지막 조각은 벤더 이벤트 이름이라 밑줄을 허용한다(workflow_run).
const SOURCE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]+)+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{2,63}$/;
const MCP_TOOL = /^mcp__([a-z0-9-]+)__([a-z0-9][a-z0-9_]*)$/;
const DISPATCH = /^dispatch:([a-z0-9][a-z0-9-]*)$/;
const NOTIFY = /^notify:([a-z0-9][a-z0-9._-]*)$/;
const ESCALATE = /^human-after:([1-9]|10)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// 비밀값은 커넥터 선언에 들어갈 수 없다. 이름(secret_env)만 허용하고 값은 호스트 환경에 둔다.
const SECRET_PATTERNS = [
  [/(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/, "openai-shaped key"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b/, "aws access key id"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "github token"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "slack token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key block"],
  [/\bBearer\s+[A-Za-z0-9._-]{20,}/, "bearer token"],
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(obj, required, optional, at, out) {
  for (const key of required) if (!(key in obj)) out.push(`${at}: missing key "${key}"`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) if (!allowed.has(key)) out.push(`${at}: unknown key "${key}"`);
}

function checkSecretLiterals(value, at, out) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const [re, why] of SECRET_PATTERNS) {
    if (re.test(text)) out.push(`${at}: inline credential literal (${why}) — use secret_env names only`);
  }
}

function checkPinnedArgs(server, at, out) {
  const args = server.args || [];
  const pkg = server.package;
  if (typeof server.pinned_version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(server.pinned_version)) {
    out.push(`${at}: pinned_version must be an exact semver (no latest/next/range)`);
  }
  const joined = args.join(" ");
  for (const bad of ["latest", " next", "@next", "*", "@beta", "@canary"]) {
    if (joined.includes(bad)) out.push(`${at}: unpinned package reference ("${bad.trim()}") — pin the version`);
  }
  if (typeof pkg === "string") {
    const exact = `${pkg}@${server.pinned_version}`;
    if (!args.some((a) => typeof a === "string" && (a === exact || a.startsWith(`${exact} `)))) {
      out.push(`${at}: args do not carry ${exact} — the declared pin and the command disagree`);
    }
  }
}

function validateConnectors(manifest) {
  const out = [];
  if (!isPlainObject(manifest)) return ["connectors: manifest is not an object"];
  exactKeys(manifest, ["schema", "reviewed_at", "servers"], [], "connectors", out);
  if (manifest.schema !== 1) out.push("connectors: schema must be 1");
  if (typeof manifest.reviewed_at !== "string" || !DATE.test(manifest.reviewed_at)) {
    out.push("connectors: reviewed_at must be YYYY-MM-DD");
  }
  if (!Array.isArray(manifest.servers) || manifest.servers.length === 0 || manifest.servers.length > 50) {
    out.push("connectors: servers must be a non-empty array (max 50)");
    return out;
  }
  const ids = new Set();
  const toolOwners = new Map();
  manifest.servers.forEach((server, index) => {
    const at = `connectors.servers[${index}]`;
    if (!isPlainObject(server)) { out.push(`${at}: not an object`); return; }
    const name = typeof server.id === "string" ? server.id : `#${index}`;
    const where = `${at} (${name})`;
    exactKeys(server, ["id", "kind", "transport", "trust", "approval", "license", "source_url", "allowed_tools", "secret_env", "timeout_ms"],
      ["command", "args", "package", "pinned_version", "notes"], where, out);
    if (typeof server.id !== "string" || !KEBAB.test(server.id)) out.push(`${where}: id must be kebab-case`);
    else if (ids.has(server.id)) out.push(`${where}: duplicate id`);
    else ids.add(server.id);
    if (!KINDS.has(server.kind)) out.push(`${where}: kind must be one of ${[...KINDS].join("|")}`);
    if (!TRANSPORTS.has(server.transport)) out.push(`${where}: transport must be one of ${[...TRANSPORTS].join("|")}`);
    if (!TRUST.has(server.trust)) out.push(`${where}: trust must be one of ${[...TRUST].join("|")}`);
    if (!APPROVAL.has(server.approval)) out.push(`${where}: approval must be owner|none`);
    if (!LICENSES.has(server.license)) out.push(`${where}: license "${server.license}" is not a verified SPDX id — verify before registering`);
    if (typeof server.source_url !== "string" || !/^https:\/\/[^\s]+$/.test(server.source_url)) {
      out.push(`${where}: source_url must be an https URL`);
    }
    if (!Number.isInteger(server.timeout_ms) || server.timeout_ms < 1000 || server.timeout_ms > 600000) {
      out.push(`${where}: timeout_ms must be an integer 1000..600000`);
    }
    // 등록 검토(reviewed)된 서버의 활성화는 사람이 승인해야 한다. 검사기가 승인을 대신하지 않는다.
    if (server.trust === "reviewed" && server.approval !== "owner") {
      out.push(`${where}: a reviewed server must keep approval "owner" (activation is an owner decision)`);
    }
    if (server.kind === "mcp") {
      if (typeof server.command !== "string" || server.command.length === 0) out.push(`${where}: kind mcp needs command`);
      if (!Array.isArray(server.args) || server.args.length === 0) out.push(`${where}: kind mcp needs args`);
      else if (server.args.some((a) => typeof a !== "string")) out.push(`${where}: args must be strings`);
      checkPinnedArgs(server, where, out);
    }
    const secretEnv = server.secret_env;
    if (!Array.isArray(secretEnv)) out.push(`${where}: secret_env must be an array of environment variable names`);
    else {
      const seen = new Set();
      for (const name2 of secretEnv) {
        if (typeof name2 !== "string" || !ENV_NAME.test(name2)) out.push(`${where}: secret_env entry "${name2}" is not an UPPER_SNAKE env name`);
        else if (seen.has(name2)) out.push(`${where}: duplicate secret_env "${name2}"`);
        else seen.add(name2);
      }
    }
    const tools = server.allowed_tools;
    if (!Array.isArray(tools) || tools.length > 40) out.push(`${where}: allowed_tools must be an array (max 40)`);
    else {
      if (server.kind !== "mcp" && tools.length > 0) out.push(`${where}: only mcp servers may declare allowed_tools`);
      if (server.trust === "untrusted" && tools.length > 0) out.push(`${where}: an untrusted server must declare no allowed_tools`);
      const local = new Set();
      for (const tool of tools) {
        if (typeof tool !== "string") { out.push(`${where}: allowed_tools entries must be strings`); continue; }
        const m = MCP_TOOL.exec(tool);
        if (!m) { out.push(`${where}: "${tool}" is not mcp__<server>__<tool>`); continue; }
        if (m[1] !== server.id) out.push(`${where}: "${tool}" names server "${m[1]}", not "${server.id}"`);
        if (local.has(tool)) out.push(`${where}: duplicate allowed tool "${tool}"`);
        local.add(tool);
        const owner = toolOwners.get(tool);
        if (owner) out.push(`${where}: "${tool}" is already declared by connector "${owner}"`);
        else toolOwners.set(tool, server.id);
      }
    }
    checkSecretLiterals(server, where, out);
  });
  return out;
}

function globToRegExp(glob) {
  // 정확히 하나의 '*'만 허용한다(접미 와일드카드). 그 외 정규식 문자는 이스케이프한다.
  const [head] = glob.split("*");
  return new RegExp(`^${head.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[A-Za-z0-9_]*$`);
}

function validateTools(manifest, connectors) {
  const out = [];
  if (!isPlainObject(manifest)) return ["tools: manifest is not an object"];
  exactKeys(manifest, ["schema", "reviewed_at", "tools"], [], "tools", out);
  if (manifest.schema !== 1) out.push("tools: schema must be 1");
  if (typeof manifest.reviewed_at !== "string" || !DATE.test(manifest.reviewed_at)) out.push("tools: reviewed_at must be YYYY-MM-DD");
  if (!Array.isArray(manifest.tools) || manifest.tools.length === 0 || manifest.tools.length > 100) {
    out.push("tools: tools must be a non-empty array (max 100)");
    return out;
  }
  const connectorTools = new Map();
  for (const server of (connectors && connectors.servers) || []) {
    for (const tool of server.allowed_tools || []) connectorTools.set(tool, server.id);
  }
  const connectorIds = new Set([...connectorTools.values()]);
  const ids = new Set();
  const claimed = new Set();
  manifest.tools.forEach((tool, index) => {
    const at = `tools.tools[${index}]`;
    if (!isPlainObject(tool)) { out.push(`${at}: not an object`); return; }
    const name = typeof tool.id === "string" ? tool.id : `#${index}`;
    const where = `${at} (${name})`;
    exactKeys(tool, ["id", "class", "risk", "requires_approval", "evidence"], ["connector", "tool_name", "tool_name_glob", "notes"], where, out);
    if (typeof tool.id !== "string" || !TOOL_ID.test(tool.id)) out.push(`${where}: id must be dotted lower-case (a.b-c)`);
    else if (ids.has(tool.id)) out.push(`${where}: duplicate id`);
    else ids.add(tool.id);
    if (!CLASSES.has(tool.class)) out.push(`${where}: class must be one of ${[...CLASSES].join("|")}`);
    if (!RISKS.has(tool.risk)) out.push(`${where}: risk must be one of ${[...RISKS].join("|")}`);
    if (!EVIDENCE.has(tool.evidence)) out.push(`${where}: evidence must be required|none`);
    if (typeof tool.requires_approval !== "boolean") out.push(`${where}: requires_approval must be boolean`);
    // fail-closed: 부작용·외부 영향 도구는 승인 없이 실행될 수 없다.
    if (tool.requires_approval === false) {
      if (tool.class === "exec" || tool.class === "network") out.push(`${where}: ${tool.class} tools always require approval`);
      if (tool.risk === "high") out.push(`${where}: high-risk tools always require approval`);
    }
    if (tool.class !== "read" && tool.class !== "delegate" && tool.evidence !== "required") {
      out.push(`${where}: ${tool.class} tools must require evidence`);
    }
    const hasName = typeof tool.tool_name === "string";
    const hasGlob = typeof tool.tool_name_glob === "string";
    if (hasName && hasGlob) out.push(`${where}: use either tool_name or tool_name_glob, not both`);
    if (hasName || hasGlob) {
      if (typeof tool.connector !== "string") { out.push(`${where}: a connector-bound tool needs connector`); return; }
      if (!connectorIds.has(tool.connector)) { out.push(`${where}: connector "${tool.connector}" is not registered`); return; }
      if (hasName) {
        if (!connectorTools.has(tool.tool_name)) out.push(`${where}: "${tool.tool_name}" is not allowed by any connector`);
        else if (connectorTools.get(tool.tool_name) !== tool.connector) {
          out.push(`${where}: "${tool.tool_name}" belongs to connector "${connectorTools.get(tool.tool_name)}"`);
        }
        if (claimed.has(tool.tool_name)) out.push(`${where}: "${tool.tool_name}" is mapped twice`);
        claimed.add(tool.tool_name);
      } else {
        if ((tool.tool_name_glob.match(/\*/g) || []).length !== 1 || !tool.tool_name_glob.endsWith("*")) {
          out.push(`${where}: tool_name_glob needs exactly one trailing "*"`);
        } else {
          const re = globToRegExp(tool.tool_name_glob);
          const matched = [...connectorTools.keys()].filter((t) => connectorTools.get(t) === tool.connector && re.test(t));
          if (matched.length === 0) out.push(`${where}: tool_name_glob "${tool.tool_name_glob}" matches no allowed tool of "${tool.connector}" (stale)`);
          for (const t of matched) {
            if (claimed.has(t)) out.push(`${where}: "${t}" is mapped twice`);
            claimed.add(t);
          }
        }
      }
    } else if (typeof tool.connector === "string") {
      out.push(`${where}: connector-bound tools need tool_name or tool_name_glob`);
    }
    checkSecretLiterals(tool, where, out);
  });
  for (const tool of connectorTools.keys()) {
    if (!claimed.has(tool)) out.push(`tools: connector tool "${tool}" has no tool registry entry (gap)`);
  }
  return out;
}

function validateTriggers(manifest, root) {
  const out = [];
  if (!isPlainObject(manifest)) return ["triggers: manifest is not an object"];
  exactKeys(manifest, ["schema", "reviewed_at", "budget", "channels", "triggers"], [], "triggers", out);
  if (manifest.schema !== 1) out.push("triggers: schema must be 1");
  if (typeof manifest.reviewed_at !== "string" || !DATE.test(manifest.reviewed_at)) out.push("triggers: reviewed_at must be YYYY-MM-DD");
  let cap = 0;
  if (!isPlainObject(manifest.budget)) out.push("triggers: budget must be an object");
  else {
    exactKeys(manifest.budget, ["max_actions_per_hour", "on_approval_required"], [], "triggers.budget", out);
    cap = manifest.budget.max_actions_per_hour;
    if (!Number.isInteger(cap) || cap < 1 || cap > 60) out.push("triggers.budget.max_actions_per_hour must be an integer 1..60");
    // 배경 실행은 스스로를 승인할 수 없다. 승인이 없으면 실패로 닫고 사람에게 알린다.
    if (manifest.budget.on_approval_required !== "fail-closed-and-notify") {
      out.push('triggers.budget.on_approval_required must be "fail-closed-and-notify" (a background run cannot approve itself)');
    }
  }
  const channels = new Set();
  if (!Array.isArray(manifest.channels) || manifest.channels.length > 20) out.push("triggers: channels must be an array (max 20)");
  else {
    for (const ch of manifest.channels) {
      if (typeof ch !== "string" || !/^[a-z][a-z0-9._-]{1,40}$/.test(ch)) out.push(`triggers: channel "${ch}" is not lower-case`);
      else if (channels.has(ch)) out.push(`triggers: duplicate channel "${ch}"`);
      else channels.add(ch);
    }
  }
  if (!Array.isArray(manifest.triggers) || manifest.triggers.length === 0 || manifest.triggers.length > 50) {
    out.push("triggers: triggers must be a non-empty array (max 50)");
    return out;
  }
  const ids = new Set();
  const pairs = new Set();
  manifest.triggers.forEach((trigger, index) => {
    const at = `triggers.triggers[${index}]`;
    if (!isPlainObject(trigger)) { out.push(`${at}: not an object`); return; }
    const name = typeof trigger.id === "string" ? trigger.id : `#${index}`;
    const where = `${at} (${name})`;
    exactKeys(trigger, ["id", "source", "filter", "dedupe_key", "cooldown_s", "max_actions_per_hour", "action", "escalate", "requires_evidence"], ["notes"], where, out);
    if (typeof trigger.id !== "string" || !KEBAB.test(trigger.id)) out.push(`${where}: id must be kebab-case`);
    else if (ids.has(trigger.id)) out.push(`${where}: duplicate id`);
    else ids.add(trigger.id);
    if (typeof trigger.source !== "string" || !SOURCE.test(trigger.source)) out.push(`${where}: source must be a dotted event name (github.workflow_run)`);
    // 이벤트 필터가 모델 판단보다 먼저다: 필터가 없으면 모든 이벤트가 모델을 깨운다(능동형의 실패 모드).
    if (typeof trigger.filter !== "string" || trigger.filter.trim().length < 3 ||
        ["*", "true", "all", "-"].includes(trigger.filter.trim().toLowerCase())) {
      out.push(`${where}: filter must select events before model judgment (no "*" pass-through)`);
    } else {
      // 통과형 문자열을 막는 것만으로는 부족하다. 필터가 실제로 해석되는지(제한 문법) 확인한다.
      const compiled = compileFilter(trigger.filter);
      if (!compiled.ok) out.push(`${where}: filter does not compile (${compiled.error})`);
    }
    // dedupe_key는 템플릿이어야 한다. "repo + run_id" 같은 산문은 실행할 수 없어 중복을 못 막는다.
    if (typeof trigger.dedupe_key !== "string" || trigger.dedupe_key.trim().length === 0 || trigger.dedupe_key.length > 120) {
      out.push(`${where}: dedupe_key is required (one event must not act twice)`);
    } else if (!/^(?:[^{}]*\{[a-z][a-z0-9_.]*\})+[^{}]*$/.test(trigger.dedupe_key)) {
      out.push(`${where}: dedupe_key must be a template naming event fields, e.g. "{run_id}"`);
    } else if (typeof trigger.source === "string") {
      const pair = `${trigger.source}|${trigger.dedupe_key}`;
      if (pairs.has(pair)) out.push(`${where}: duplicate (source, dedupe_key)`);
      pairs.add(pair);
    }
    if (!Number.isInteger(trigger.cooldown_s) || trigger.cooldown_s < 0 || trigger.cooldown_s > 86400) {
      out.push(`${where}: cooldown_s must be an integer 0..86400`);
    }
    if (!Number.isInteger(trigger.max_actions_per_hour) || trigger.max_actions_per_hour < 1 || trigger.max_actions_per_hour > 60) {
      out.push(`${where}: max_actions_per_hour must be an integer 1..60`);
    } else if (Number.isInteger(cap) && trigger.max_actions_per_hour > cap) {
      out.push(`${where}: max_actions_per_hour ${trigger.max_actions_per_hour} exceeds the global budget ${cap}`);
    }
    const dispatch = typeof trigger.action === "string" ? DISPATCH.exec(trigger.action) : null;
    const notify = typeof trigger.action === "string" ? NOTIFY.exec(trigger.action) : null;
    if (!dispatch && !notify) out.push(`${where}: action must be dispatch:<skill> or notify:<channel>`);
    if (typeof trigger.requires_evidence !== "boolean") out.push(`${where}: requires_evidence must be boolean`);
    if (dispatch) {
      if (trigger.requires_evidence !== true) out.push(`${where}: a dispatch trigger must require evidence`);
      const skill = dispatch[1];
      if (root && !fs.existsSync(path.join(root, "skills", skill, "SKILL.md"))) {
        out.push(`${where}: dispatch target skill "${skill}" does not exist (skills/${skill}/SKILL.md)`);
      }
    }
    if (notify) {
      if (!channels.has(notify[1])) out.push(`${where}: notify channel "${notify[1]}" is not in channels`);
      if (trigger.requires_evidence !== false) out.push(`${where}: a notify trigger records no evidence, so requires_evidence must be false`);
    }
    if (trigger.escalate !== "none" && trigger.escalate !== "human-immediately" && !ESCALATE.test(String(trigger.escalate))) {
      out.push(`${where}: escalate must be none|human-immediately|human-after:<1..10>`);
    }
  });
  return out;
}

function readJson(file, label, out) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) {
    out.push(`${label}: cannot read ${path.basename(file)} (${error.code || error.message})`);
    return null;
  }
  try { return JSON.parse(text); }
  catch (error) {
    out.push(`${label}: invalid JSON in ${path.basename(file)} (${error.message})`);
    return null;
  }
}

function loadAll(root) {
  const errors = [];
  const connectors = readJson(path.join(root, "agent", "connectors.json"), "connectors", errors);
  const tools = readJson(path.join(root, "agent", "tools.json"), "tools", errors);
  const triggers = readJson(path.join(root, "agent", "triggers.json"), "triggers", errors);
  return { connectors, tools, triggers, errors, root };
}

function checkAll(state) {
  const errors = [...state.errors];
  const connectors = state.connectors ? validateConnectors(state.connectors) : [];
  const tools = state.tools ? validateTools(state.tools, state.connectors) : [];
  const triggers = state.triggers ? validateTriggers(state.triggers, state.root) : [];
  const violations = [...errors, ...connectors, ...tools, ...triggers];
  // 입력을 읽지 못한 경우(2)와 선언 위반(1)을 구분한다. 파손된 파일을 "선언이 바뀌었다"로 읽지 않는다.
  const invalid = errors.length > 0;
  return { violations, invalid, counts: counts(state) };
}

function counts(state) {
  const servers = (state.connectors && state.connectors.servers) || [];
  const tools = (state.tools && state.tools.tools) || [];
  const triggers = (state.triggers && state.triggers.triggers) || [];
  return {
    connectors: servers.length,
    connector_tools: servers.reduce((n, s) => n + ((s.allowed_tools || []).length), 0),
    trust_reviewed: servers.filter((s) => s.trust === "reviewed").length,
    tools: tools.length,
    high_risk: tools.filter((t) => t.risk === "high").length,
    triggers: triggers.length,
    dispatch: triggers.filter((t) => typeof t.action === "string" && t.action.startsWith("dispatch:")).length,
    notify: triggers.filter((t) => typeof t.action === "string" && t.action.startsWith("notify:")).length,
    sources: new Set(triggers.map((t) => t.source)).size,
  };
}

// 능동형 에이전트 최소 조건. 하나라도 GAP이면 "능동형"을 주장할 수 없다.
function readiness(state) {
  const servers = (state.connectors && state.connectors.servers) || [];
  const tools = (state.tools && state.tools.tools) || [];
  const triggers = (state.triggers && state.triggers.triggers) || [];
  const allTools = servers.flatMap((s) => s.allowed_tools || []);
  const claimed = new Set();
  for (const tool of tools) {
    if (tool.tool_name) claimed.add(tool.tool_name);
    if (tool.tool_name_glob) {
      const re = globToRegExp(tool.tool_name_glob);
      for (const t of allTools) if (re.test(t)) claimed.add(t);
    }
  }
  const unmapped = allTools.filter((t) => !claimed.has(t));
  const dispatchTargets = triggers.filter((t) => typeof t.action === "string" && t.action.startsWith("dispatch:"));
  return [
    { item: "event filters precede model judgment", ok: triggers.length > 0 && triggers.every((t) => compileFilter(String(t.filter)).ok) },
    { item: "background runs cannot self-approve", ok: state.triggers?.budget?.on_approval_required === "fail-closed-and-notify" },
    { item: "at least one reviewed connector with owner approval", ok: servers.some((s) => s.trust === "reviewed" && s.approval === "owner") },
    { item: "every connector tool has a registry entry", ok: allTools.length > 0 && unmapped.length === 0, detail: unmapped.length ? `${unmapped.length} unmapped` : "" },
    { item: "high-risk tools require approval", ok: tools.filter((t) => t.risk === "high").every((t) => t.requires_approval === true) },
    { item: "side effects require evidence", ok: tools.filter((t) => ["write", "exec", "network"].includes(t.class)).every((t) => t.evidence === "required") },
    { item: "dispatch targets resolve to a skill", ok: dispatchTargets.length > 0 && dispatchTargets.every((t) => typeof t.action === "string" && fs.existsSync(path.join(state.root, "skills", t.action.split(":")[1], "SKILL.md"))) },
    { item: "each trigger is deduped and cooled down", ok: triggers.every((t) => typeof t.dedupe_key === "string" && t.dedupe_key.length > 0 && Number.isInteger(t.cooldown_s)) },
    { item: "global action budget caps every trigger", ok: triggers.every((t) => Number.isInteger(t.max_actions_per_hour) && Number.isInteger(state.triggers?.budget?.max_actions_per_hour) && t.max_actions_per_hour <= state.triggers.budget.max_actions_per_hour) },
  ];
}

function formatReport(state) {
  const c = counts(state);
  const lines = [];
  lines.push("agent capability report");
  lines.push(`  channels        : ${((state.triggers && state.triggers.channels) || []).join(", ") || "-"}`);
  lines.push(`  connectors      : ${c.connectors} (${c.trust_reviewed} reviewed, ${c.connector_tools} allowed tools)`);
  lines.push(`  tools           : ${c.tools} (${c.high_risk} high risk)`);
  lines.push(`  triggers        : ${c.triggers} (${c.dispatch} dispatch, ${c.notify} notify, ${c.sources} sources)`);
  lines.push("  readiness");
  for (const r of readiness(state)) lines.push(`    [${r.ok ? "PASS" : "GAP "}] ${r.item}${r.detail ? " — " + r.detail : ""}`);
  return lines.join("\n");
}

function main(argv) {
  const args = argv.slice(2);
  const strict = args.includes("--strict");
  const rootIndex = args.indexOf("--root");
  const root = path.resolve(rootIndex >= 0 ? args[rootIndex + 1] : path.join(__dirname, ".."));
  const mode = args.find((a) => !a.startsWith("--") && a !== (rootIndex >= 0 ? args[rootIndex + 1] : null)) || "all";
  if (!["connectors", "tools", "triggers", "report", "all"].includes(mode)) {
    process.stderr.write(`agent-capability-check: unknown mode "${mode}"\n`);
    return 2;
  }
  const state = loadAll(root);
  const result = checkAll(state);
  if (result.invalid) {
    for (const v of result.violations) process.stderr.write(`agent-capability-check: ${v}\n`);
    return 2;
  }
  if (mode === "report") {
    process.stdout.write(formatReport(state) + "\n");
    return 0;
  }
  if (result.violations.length) {
    for (const v of result.violations) process.stderr.write(`agent-capability-check: ${v}\n`);
    process.stderr.write(`agent-capability-check: ${result.violations.length} violation(s)\n`);
    return 1;
  }
  process.stdout.write(`agent-capability-check: ${result.counts.connectors} connectors, ${result.counts.tools} tools, ${result.counts.triggers} triggers consistent\n`);
  if (mode === "all") process.stdout.write(formatReport(state) + "\n");
  const gaps = readiness(state).filter((r) => !r.ok);
  if (gaps.length) {
    process.stderr.write(`agent-capability-check: ${gaps.length} readiness gap(s) — see the report above\n`);
    return strict ? 1 : 0;
  }
  return 0;
}

module.exports = { validateConnectors, validateTools, validateTriggers, checkAll, loadAll, readiness, formatReport, main };

if (require.main === module) process.exitCode = main(process.argv);
