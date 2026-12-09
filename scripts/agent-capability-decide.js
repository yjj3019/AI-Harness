#!/usr/bin/env node
"use strict";
// agent-capability-decide.js — 능력 계층의 결정 규칙(순수 함수). 선언(agent/*.json)을
// 실행 가능한 판정으로 바꾼다: 도구 호출 1건, 이벤트 1건 → allow / needs-approval / deny / silence.
//
// 이 모듈은 호스트를 부르지 않는다. 네트워크·MCP·승인 표면을 다루지 않으므로 "실제로 실행된다"의
// 증거가 아니다. 판정 로직 자체를 결정적으로 만들어 시뮬레이션과 회귀 테스트로 고정하는 것이 목적이다.
//
// 근거: docs/unverified-analysis-2026-12-09.md
const crypto = require("node:crypto");

const MAX_DEPTH = 8;
const MAX_KEYS = 200;
const MAX_STRING = 8192;
const SECRET_RE = [
  /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,
];

// ── 제한 문법 필터 ────────────────────────────────────────────────────────────
// 트리거 filter는 eval도 new Function도 쓰지 않는다. 지원 문법만 토큰화하고, 그 밖의 문자는
// 컴파일 오류로 처리한다. 이렇게 해야 "필터가 있다"가 "필터가 실제로 무언가를 걸러낸다"가 된다.
const TOKEN = /\s*(?:(?<str>'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(?<num>\d+(?:\.\d+)?)|(?<op>==|!=|<=|>=|<|>|\(|\)|,)|(?<id>[A-Za-z_][A-Za-z0-9_.]*))/y;

function tokenize(expr) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  let index = 0;
  while (index < expr.length) {
    if (/^\s*$/.test(expr.slice(index))) break;
    TOKEN.lastIndex = index;
    const m = TOKEN.exec(expr);
    if (!m || m.index !== index) throw new Error(`unsupported syntax at ${index}: ${JSON.stringify(expr.slice(index, index + 12))}`);
    const g = m.groups || {};
    if (g.str !== undefined) {
      // 홑따옴표 문자열은 JSON 이스케이프 규칙을 쓰지 않는다. 내부 `\'`만 되돌린다.
      const quote = g.str[0];
      const inner = g.str.slice(1, -1);
      tokens.push({ kind: "str", value: quote === "'" ? inner.replace(/\\'/g, "'") : JSON.parse(`"${inner}"`) });
    }
    else if (g.num !== undefined) tokens.push({ kind: "num", value: Number(g.num) });
    else if (g.op !== undefined) tokens.push({ kind: "op", value: g.op });
    else tokens.push({ kind: "id", value: g.id });
    index = TOKEN.lastIndex;
  }
  return tokens;
}

const KEYWORDS = new Set(["and", "or", "not", "in", "starts", "ends", "contains", "with", "true", "false", "null"]);

function parseFilter(expr) {
  if (typeof expr !== "string" || expr.trim() === "") throw new Error("empty filter");
  // 통과형 필터는 모델을 항상 깨운다. 문법 단계에서 거부한다.
  const lowered = expr.trim().toLowerCase();
  if (["*", "all", "true", "1"].includes(lowered)) throw new Error("pass-through filter is not allowed");
  const tokens = tokenize(expr);
  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];
  const isId = (word) => peek() && peek().kind === "id" && peek().value.toLowerCase() === word;

  function literal() {
    const t = take();
    if (!t) throw new Error("unexpected end");
    if (t.kind === "str") return { lit: t.value };
    if (t.kind === "num") return { lit: t.value };
    if (t.kind === "id") {
      const w = t.value.toLowerCase();
      if (w === "true") return { lit: true };
      if (w === "false") return { lit: false };
      if (w === "null") return { lit: null };
    }
    throw new Error(`expected a literal, got ${t.value}`);
  }

  function primary() {
    if (isId("not")) { take(); const node = primary(); return { not: node }; }
    if (peek() && peek().kind === "op" && peek().value === "(") {
      take();
      const node = orExpr();
      if (!peek() || peek().value !== ")") throw new Error("missing )");
      take();
      return node;
    }
    return predicate();
  }

  function predicate() {
    const t = take();
    if (!t || t.kind !== "id" || KEYWORDS.has(t.value.toLowerCase()) && t.value.toLowerCase() !== "true") throw new Error(`expected a field, got ${t ? t.value : "end"}`);
    const field = t.value;
    // in / not in / starts with / ends with / contains
    if (isId("in")) {
      take();
      return { cmp: readList(field, "in") };
    }
    if (isId("not") && tokens[i + 1] && tokens[i + 1].kind === "id" && tokens[i + 1].value.toLowerCase() === "in") {
      take(); take();
      return { not: { cmp: readList(field, "in") } };
    }
    if (isId("starts") || isId("ends")) {
      const word = take().value.toLowerCase();
      if (!isId("with")) throw new Error(`expected "with" after ${word}`);
      take();
      return { cmp: { field, op: word === "starts" ? "starts" : "ends", value: literal().lit } };
    }
    if (isId("contains")) {
      take();
      return { cmp: { field, op: "contains", value: literal().lit } };
    }
    const op = take();
    if (!op || op.kind !== "op" || !["==", "!=", "<", ">", "<=", ">="].includes(op.value)) {
      throw new Error(`expected a comparison after "${field}"`);
    }
    return { cmp: { field, op: op.value, value: literal().lit } };
  }

  function readList(field, op) {
    if (!peek() || peek().value !== "(") throw new Error("expected ( after in");
    take();
    const values = [];
    for (;;) {
      values.push(literal().lit);
      if (peek() && peek().value === ",") { take(); continue; }
      break;
    }
    if (!peek() || peek().value !== ")") throw new Error("expected ) to close in");
    take();
    return { field, op, values };
  }

  function andExpr() {
    let node = primary();
    while (isId("and")) { take(); node = { and: [node, primary()] }; }
    return node;
  }
  function orExpr() {
    let node = andExpr();
    while (isId("or")) { take(); node = { or: [node, andExpr()] }; }
    return node;
  }

  const ast = orExpr();
  if (i !== tokens.length) throw new Error(`trailing input at token ${i}`);
  return ast;
}

function resolveField(event, dotted) {
  let value = event;
  for (const part of dotted.split(".")) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return { found: false };
    value = value[part];
  }
  return { found: true, value };
}

function evaluate(ast, event) {
  if (ast.not) return !evaluate(ast.not, event);
  if (ast.and) return ast.and.every((n) => evaluate(n, event));
  if (ast.or) return ast.or.some((n) => evaluate(n, event));
  const { field, op, value, values } = ast.cmp;
  const hit = resolveField(event, field);
  // 없는 필드는 어떤 비교도 만족하지 않는다(오타가 조용히 매칭되지 않도록).
  if (!hit.found) return false;
  const lhs = hit.value;
  if (op === "in") return values.some((v) => v === lhs);
  if (op === "==") return lhs === value;
  if (op === "!=") return lhs !== value;
  if (op === "starts") return typeof lhs === "string" && typeof value === "string" && lhs.startsWith(value);
  if (op === "ends") return typeof lhs === "string" && typeof value === "string" && lhs.endsWith(value);
  if (op === "contains") return typeof lhs === "string" && typeof value === "string" && lhs.includes(value);
  if (typeof lhs !== "number" || typeof value !== "number") return false;
  if (op === "<") return lhs < value;
  if (op === ">") return lhs > value;
  if (op === "<=") return lhs <= value;
  return lhs >= value;
}

function compileFilter(expr) {
  try {
    const ast = parseFilter(expr);
    return { ok: true, test: (event) => evaluate(ast, event) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// ── 인자 정규화와 승인 지문 ───────────────────────────────────────────────────
function normalizeArgs(args) {
  if (args === undefined) args = {};
  if (args === null || typeof args !== "object" || Array.isArray(args)) return { ok: false, error: "arguments must be a JSON object" };
  const seen = new Set();
  const walk = (value, depth) => {
    if (depth > MAX_DEPTH) throw new Error(`arguments nested deeper than ${MAX_DEPTH}`);
    if (value === null) return null;
    const type = typeof value;
    if (type === "number") {
      if (!Number.isFinite(value)) throw new Error("arguments contain a non-finite number");
      return value;
    }
    if (type === "string") {
      if (value.length > MAX_STRING) throw new Error(`string argument longer than ${MAX_STRING}`);
      if (SECRET_RE.some((re) => re.test(value))) throw new Error("argument-shaped credential literal");
      return value;
    }
    if (type === "boolean") return value;
    if (type !== "object") throw new Error(`unsupported argument type ${type}`);
    if (seen.has(value)) throw new Error("arguments contain a reference cycle");
    seen.add(value);
    if (Array.isArray(value)) {
      const out = value.map((item) => walk(item, depth + 1));
      seen.delete(value);
      return out;
    }
    const keys = Object.keys(value);
    if (keys.length > MAX_KEYS) throw new Error(`more than ${MAX_KEYS} keys`);
    const out = {};
    for (const key of keys.sort()) {
      if (SECRET_RE.some((re) => re.test(key))) throw new Error("argument key looks like a credential");
      out[key] = walk(value[key], depth + 1);
    }
    seen.delete(value);
    return out;
  };
  try {
    return { ok: true, canonical: JSON.stringify(walk(args, 0)) };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function approvalFingerprint(server, tool, canonicalArgs) {
  return "sha256:" + crypto.createHash("sha256").update(`${server}\u0000${tool}\u0000${canonicalArgs}`).digest("hex");
}

// ── 도구 호출 판정 ────────────────────────────────────────────────────────────
function resolveTool(decls, toolName) {
  if (typeof toolName !== "string" || toolName === "") return { error: "a tool name is required" };
  const tools = (decls.tools && decls.tools.tools) || [];
  const servers = (decls.connectors && decls.connectors.servers) || [];
  // A glob is a claim about the reviewed allowlist, not a wildcard over the connector. Resolving it
  // against the connector's allowed_tools keeps "registered" and "permitted" the same set.
  const allowedBy = (id) => new Set((servers.find((s) => s.id === id) || {}).allowed_tools || []);
  for (const entry of tools) {
    if (entry.tool_name === toolName) return { entry };
    if (typeof entry.tool_name_glob === "string" && entry.tool_name_glob.endsWith("*")) {
      const prefix = entry.tool_name_glob.slice(0, -1);
      if (!toolName.startsWith(prefix)) continue;
      if (!/^[A-Za-z0-9_]+$/.test(toolName.slice(prefix.length))) continue;
      if (entry.connector && !allowedBy(entry.connector).has(toolName)) continue;
      return { entry };
    }
  }
  // 커넥터 도구가 아닌 호스트 도구는 id로 매칭한다(예: filesystem.write).
  const byId = tools.find((entry) => entry.id === toolName);
  return byId ? { entry: byId } : { error: `tool "${toolName}" is not in the registry` };
}

function decideToolCall(decls, request, state = {}) {
  const deny = (reason, code) => ({ decision: "deny", code, reason });
  const toolName = request && request.tool;
  const resolved = resolveTool(decls, toolName);
  if (resolved.error) return deny(resolved.error, "UNREGISTERED_TOOL");
  const entry = resolved.entry;

  const normalized = normalizeArgs(request.args);
  if (!normalized.ok) return deny(normalized.error, "ARGS_INVALID");

  let server = "host";
  if (entry.connector) {
    const connector = ((decls.connectors && decls.connectors.servers) || []).find((s) => s.id === entry.connector);
    if (!connector) return deny(`connector "${entry.connector}" is not registered`, "CONNECTOR_MISSING");
    if (connector.trust === "untrusted") return deny(`connector "${connector.id}" is untrusted`, "CONNECTOR_UNTRUSTED");
    if (!(connector.allowed_tools || []).includes(toolName)) {
      return deny(`"${toolName}" is not allowed by connector "${connector.id}"`, "CONNECTOR_NOT_ALLOWED");
    }
    server = connector.id;
  }

  if (entry.evidence === "required" && !request.evidence) {
    return deny(`tool "${entry.id}" requires an evidence artifact reference`, "EVIDENCE_REQUIRED");
  }

  const fingerprint = approvalFingerprint(server, toolName, normalized.canonical);
  if (!entry.requires_approval) {
    return { decision: "allow", code: "ALLOWED", reason: `"${entry.id}" is a ${entry.class} tool that needs no approval`, fingerprint };
  }
  if (state.background && !state.preAuthorized) {
    return deny("a background run cannot approve itself; it must notify a human and stop", "BACKGROUND_CANNOT_SELF_APPROVE");
  }
  const grant = request.approval;
  if (!grant || typeof grant.fingerprint !== "string") {
    return { decision: "needs-approval", code: "APPROVAL_REQUIRED", reason: `"${entry.id}" needs approval for this exact call`, fingerprint };
  }
  if (grant.fingerprint !== fingerprint) {
    return deny("the approval does not cover this call (arguments or target changed)", "APPROVAL_STALE");
  }
  if (grant.expires_at !== undefined && Number(grant.expires_at) <= Number(state.now || 0)) {
    return deny("the approval has expired", "APPROVAL_EXPIRED");
  }
  return { decision: "allow", code: "ALLOWED_WITH_APPROVAL", reason: `"${entry.id}" matches an approval for these arguments`, fingerprint };
}

// ── 트리거 판정 ──────────────────────────────────────────────────────────────
function dedupeKeyFrom(template, event) {
  const parts = [];
  const re = /\{([a-z][a-z0-9_.]*)\}/g;
  let m;
  while ((m = re.exec(template))) {
    const hit = resolveField(event, m[1]);
    if (!hit.found) return { error: `event has no field "${m[1]}" for dedupe_key` };
    const text = hit.value === null || typeof hit.value !== "object" ? String(hit.value) : JSON.stringify(hit.value);
    parts.push(`${m[1]}=${text}`);
  }
  return { key: parts.join("|") };
}

function planTrigger(decls, request, state = {}, now = 0) {
  const silence = (reason, code) => ({ decision: "silence", code, reason });
  const triggers = (decls.triggers && decls.triggers.triggers) || [];
  const trigger = triggers.find((t) => t.id === (request && request.trigger));
  if (!trigger) return { decision: "deny", code: "UNKNOWN_TRIGGER", reason: `trigger "${request && request.trigger}" is not declared` };
  const event = (request && request.event) || {};
  const filter = compileFilter(trigger.filter);
  if (!filter.ok) return { decision: "deny", code: "FILTER_INVALID", reason: filter.error };
  // 필터가 먼저다: 걸러진 이벤트는 모델을 깨우지 않는다.
  if (!filter.test(event)) return silence("event does not match the filter", "FILTER_NO_MATCH");

  const dedupe = dedupeKeyFrom(trigger.dedupe_key, event);
  if (dedupe.error) return { decision: "deny", code: "DEDUPE_FIELD_MISSING", reason: dedupe.error };
  const seen = new Set(state.seen || []);
  if (seen.has(dedupe.key)) return silence("this event already acted once", "DUPLICATE");

  const last = Number((state.lastActionAt || {})[trigger.id] || -Infinity);
  if (Number.isFinite(last) && now - last < trigger.cooldown_s) {
    return silence(`cooldown: ${trigger.cooldown_s - (now - last)}s remaining`, "COOLDOWN");
  }

  const budget = (decls.triggers && decls.triggers.budget) || {};
  const perTrigger = Number((state.actionsThisHour || {})[trigger.id] || 0);
  const totalActions = Number((state.actionsThisHour || {}).__total || 0);
  if (Number.isInteger(budget.max_actions_per_hour) && perTrigger >= trigger.max_actions_per_hour) {
    return { decision: "escalate", code: "BUDGET_TRIGGER", reason: `"${trigger.id}" reached ${trigger.max_actions_per_hour} actions/hour` };
  }
  if (Number.isInteger(budget.max_actions_per_hour) && totalActions >= budget.max_actions_per_hour) {
    return { decision: "escalate", code: "BUDGET_GLOBAL", reason: `the hourly budget ${budget.max_actions_per_hour} is exhausted` };
  }

  const attempts = Number((state.attempts || {})[trigger.id] || 0);
  const escalate = String(trigger.escalate || "none");
  const isDispatch = String(trigger.action).startsWith("dispatch:");
  // 알림(notify)은 그 자체가 사람에게 닿는 행동이다. 여기서 escalate로 바꾸면 채널이 사라지므로
  // escalate 규칙은 dispatch에만 적용한다.
  if (isDispatch) {
    if (escalate === "human-immediately") {
      return { decision: "escalate", code: "ESCALATE_NOW", reason: `"${trigger.id}" escalates to a human immediately`, dedupeKey: dedupe.key };
    }
    const after = /^human-after:(\d+)$/.exec(escalate);
    if (after && attempts >= Number(after[1])) {
      return { decision: "escalate", code: "ESCALATE_AFTER", reason: `"${trigger.id}" failed ${attempts} times (limit ${after[1]})`, dedupeKey: dedupe.key };
    }
  }

  if (isDispatch) {
    // 배경 실행은 승인을 스스로 만들 수 없다. 승인 정책이 폐쇄면 알리고 멈춘다.
    if (state.background && !state.preAuthorized) {
      return { decision: "notify-and-stop", code: "BACKGROUND_FAIL_CLOSED", reason: (budget.on_approval_required === "fail-closed-and-notify") ? "background action would need approval; notifying and stopping" : "background approval policy is not fail-closed", dedupeKey: dedupe.key, notify: trigger.escalate === "none" ? "owner" : trigger.escalate };
    }
    return { decision: "act", code: "DISPATCH", reason: `dispatch ${trigger.action.slice(9)} for ${dedupe.key}`, dedupeKey: dedupe.key, skill: trigger.action.slice(9) };
  }
  return { decision: "notify", code: "NOTIFY", reason: `notify ${trigger.action.slice(7)} for ${dedupe.key}`, dedupeKey: dedupe.key, channel: trigger.action.slice(7) };
}

module.exports = {
  compileFilter, normalizeArgs, approvalFingerprint, decideToolCall, planTrigger, dedupeKeyFrom, resolveTool,
  parseFilter, evaluate, SECRET_RE,
};

if (require.main === module) {
  const expr = process.argv.slice(2).join(" ");
  const compiled = compileFilter(expr);
  if (!compiled.ok) { process.stderr.write(`filter: ${compiled.error}\n`); process.exit(2); }
  process.stdout.write("filter: compiles\n");
}
