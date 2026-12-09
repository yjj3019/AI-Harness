#!/usr/bin/env node
"use strict";
// capability-simulate.js — 미실행·미검증 항목을 항목별 10회 시뮬레이션으로 점검한다.
//
//   node scripts/capability-simulate.js [--verbose] [--quiet] [--group NAME]
//
// 두 종류의 라운드가 있다. 섞지 않고 그룹 이름으로 구분한다.
//   · 결정 라운드(connector-decisions, trigger-decisions): 순수 함수 판정을 실제 선언으로 실행한다.
//   · 정적 라운드(suite-wiring, inventory-fixture, hook-suite-static): 파일·구조 일관성만 본다.
//     실제 스위트 실행·훅 938케이스 실행·MCP 연결이 아니다. 그렇게 적지 않는다.
// 근거: docs/unverified-analysis-2026-12-09.md
const fs = require("node:fs");
const path = require("node:path");
const { loadAll } = require("./agent-capability-check.js");
const { decideToolCall, planTrigger, compileFilter } = require("./agent-capability-decide.js");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function declared() {
  const state = loadAll(ROOT);
  return { connectors: state.connectors, tools: state.tools, triggers: state.triggers };
}

const ACTOR_BG = { background: true };
const HOUR = 3600;

function expectDecision(actual, want, code) {
  if (actual.decision !== want) return { ok: false, detail: `want ${want}, got ${actual.decision} (${actual.code}: ${actual.reason})` };
  if (code && actual.code !== code) return { ok: false, detail: `want code ${code}, got ${actual.code} (${actual.reason})` };
  return { ok: true, detail: `${actual.decision}/${actual.code}` };
}

// ── 결정 라운드: 커넥터·도구 ────────────────────────────────────────────────
function connectorRounds() {
  const run = (fn) => () => fn(declared());
  return [
    ["허용된 커넥터 도구는 승인 없이 통과", run((d) => expectDecision(decideToolCall(d, { tool: "mcp__playwright__browser_snapshot", args: { target: "page" }, evidence: "snapshot.json" }), "allow", "ALLOWED"))],
    ["허용목록에 없는 MCP 도구는 등록부에도 없어 거부", run((d) => expectDecision(decideToolCall(d, { tool: "mcp__playwright__browser_run_code_unsafe" }), "deny", "UNREGISTERED_TOOL"))],
    ["exec 도구는 승인 요청으로 멈춤", run((d) => expectDecision(decideToolCall(d, { tool: "shell.exec", args: { cmd: "ls" }, evidence: "log.txt" }), "needs-approval", "APPROVAL_REQUIRED"))],
    ["같은 호출의 승인 지문은 실행을 허용", run((d) => {
      const first = decideToolCall(d, { tool: "shell.exec", args: { cmd: "ls" }, evidence: "log.txt" });
      return expectDecision(decideToolCall(d, { tool: "shell.exec", args: { cmd: "ls" }, evidence: "log.txt", approval: { fingerprint: first.fingerprint } }), "allow", "ALLOWED_WITH_APPROVAL");
    })],
    ["인자가 바뀌면 기존 승인은 무효", run((d) => {
      const first = decideToolCall(d, { tool: "shell.exec", args: { cmd: "ls" }, evidence: "log.txt" });
      return expectDecision(decideToolCall(d, { tool: "shell.exec", args: { cmd: "rm -rf /" }, evidence: "log.txt", approval: { fingerprint: first.fingerprint } }), "deny", "APPROVAL_STALE");
    })],
    ["배경 실행은 스스로 승인할 수 없음", run((d) => expectDecision(decideToolCall(d, { tool: "network.fetch", args: { url: "https://example.invalid" }, evidence: "f.txt" }, ACTOR_BG), "deny", "BACKGROUND_CANNOT_SELF_APPROVE"))],
    ["쓰기 도구는 증거 참조 없이는 거부", run((d) => expectDecision(decideToolCall(d, { tool: "filesystem.write", args: { path: "a.txt" } }), "deny", "EVIDENCE_REQUIRED"))],
    ["증거 참조가 있으면 쓰기 허용", run((d) => expectDecision(decideToolCall(d, { tool: "filesystem.write", args: { path: "a.txt" }, evidence: "diff.txt" }), "allow", "ALLOWED"))],
    ["자격증명 모양 인자는 승인 이전에 거부", run((d) => {
      const shape = "sk-" + "a1b2c3d4e5f6g7h8i9j0";
      return expectDecision(decideToolCall(d, { tool: "network.fetch", args: { url: "https://example.invalid", token: shape }, evidence: "f.txt" }), "deny", "ARGS_INVALID");
    })],
    ["과도한 중첩·비유한수 인자 거부", run((d) => {
      let deep = { leaf: true };
      for (let i = 0; i < 10; i++) deep = { inner: deep };
      const a = decideToolCall(d, { tool: "filesystem.read", args: deep });
      const b = decideToolCall(d, { tool: "filesystem.read", args: { limit: Number.POSITIVE_INFINITY } });
      if (a.decision !== "deny" || a.code !== "ARGS_INVALID") return { ok: false, detail: `depth: got ${a.decision}/${a.code}` };
      return expectDecision(b, "deny", "ARGS_INVALID");
    })],
  ].map(([title, fn], index) => ({ id: index + 1, title, run: fn }));
}

// ── 결정 라운드: 능동형 트리거 ─────────────────────────────────────────────
function triggerRounds() {
  const ciEvent = { repo: "yjj3019/AI-Harness", workflow: "ci", run_id: 41, conclusion: "failure", head_branch: "main" };
  const plan = (d, request, state, now) => planTrigger(d, request, state || {}, now === undefined ? 100000 : now);
  return [
    ["조건을 만족하는 CI 실패는 조사 1건을 dispatch", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: ciEvent }), "act", "DISPATCH")],
    ["조건을 만족하지 않는 이벤트는 침묵", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: { ...ciEvent, conclusion: "success" } }), "silence", "FILTER_NO_MATCH")],
    ["같은 run은 두 번 행동하지 않음", (d) => {
      const first = plan(d, { trigger: "ci-failure", event: ciEvent });
      const second = plan(d, { trigger: "ci-failure", event: ciEvent }, { seen: [first.dedupeKey] });
      return expectDecision(second, "silence", "DUPLICATE");
    }],
    ["cooldown 안의 재발은 침묵", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: ciEvent }, { lastActionAt: { "ci-failure": 100000 - 100 } }, 100000), "silence", "COOLDOWN")],
    ["트리거별 시간당 상한 도달 시 사람에게 escalate", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: ciEvent }, { actionsThisHour: { "ci-failure": 2 } }), "escalate", "BUDGET_TRIGGER")],
    ["전역 예산 소진 시 사람에게 escalate", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: ciEvent }, { actionsThisHour: { __total: 10 } }), "escalate", "BUDGET_GLOBAL")],
    ["배경 실행의 dispatch는 알리고 멈춤", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: ciEvent }, { background: true }), "notify-and-stop", "BACKGROUND_FAIL_CLOSED")],
    ["보안 경보는 escalate, 게이트 정지는 알림 채널로 전달", (d) => {
      const alert = plan(d, { trigger: "security-alert", event: { alert_number: 7, state: "open", severity: "critical" } });
      if (alert.decision !== "escalate" || alert.code !== "ESCALATE_NOW") return { ok: false, detail: `alert: ${alert.decision}/${alert.code}` };
      const notice = plan(d, { trigger: "phase-gate-stopped", event: { event: "verify_fail", attempts: 3, phase: "p1", epoch: "e1" } });
      if (notice.decision !== "notify" || notice.channel !== "owner-conversation") return { ok: false, detail: `notify: ${notice.decision}/${notice.code}` };
      return { ok: true, detail: "escalate + notify" };
    }],
    ["차단 리뷰만 dispatch, 일반 리뷰는 침묵", (d) => {
      const blocking = plan(d, { trigger: "review-blocking-comment", event: { pr_number: 12, comment_id: 900, action: "created", body: "[BLOCKING] fix the guard" } });
      const nit = plan(d, { trigger: "review-blocking-comment", event: { pr_number: 12, comment_id: 901, action: "created", body: "nit: rename" } });
      if (blocking.decision !== "act") return { ok: false, detail: `blocking: ${blocking.decision}/${blocking.code}` };
      return expectDecision(nit, "silence", "FILTER_NO_MATCH");
    }],
    ["dedupe 필드가 없는 이벤트는 거부(조용히 통과 금지)", (d) => expectDecision(plan(d, { trigger: "ci-failure", event: { repo: "r", workflow: "ci", conclusion: "failure", head_branch: "main" } }), "deny", "DEDUPE_FIELD_MISSING")],
  ].map(([title, fn], index) => ({ id: index + 1, title, run: () => fn(declared()) }));
}

// ── 정적 라운드: 전체 수트 배선 ────────────────────────────────────────────
function suiteRounds() {
  const runAll = read("tests/run-all.sh");
  const phases = [...runAll.matchAll(/^phase\s+(\S+)\s+(.+)$/gm)].map((m) => ({ label: m[1], cmd: m[2] }));
  const labels = [...runAll.matchAll(/^for l in ([^;]+); do$/gm)].flatMap((m) => m[1].trim().split(/\s+/));
  const ci = read(".github/workflows/ci.yml");
  return [
    ["run-all의 모든 gate가 실재 스크립트를 호출", () => {
      const missing = phases.filter((p) => {
        const target = p.cmd.split(/\s+/).find((a) => a.includes("/"));
        return target && !exists(target);
      });
      return missing.length ? { ok: false, detail: `missing: ${missing.map((p) => p.label).join(", ")}` } : { ok: true, detail: `${phases.length} phases` };
    }],
    ["gate 라벨과 출력 루프가 일치(고아 라벨 없음)", () => {
      const set = new Set(phases.map((p) => p.label));
      const orphan = labels.filter((l) => !set.has(l));
      const unreported = [...set].filter((l) => !labels.includes(l));
      return orphan.length || unreported.length ? { ok: false, detail: `orphan=${orphan} unreported=${unreported}` } : { ok: true, detail: `${labels.length} labels` };
    }],
    ["테스트 인벤토리 수가 실제 파일 수와 같고 하한 이상", () => {
      const files = fs.readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.js"));
      const floor = Number((/HARNESS_MIN_TEST_FILES:-(\d+)/.exec(runAll) || [])[1] || 0);
      if (files.length < floor) return { ok: false, detail: `${files.length} < floor ${floor}` };
      return { ok: true, detail: `${files.length} files, floor ${floor}` };
    }],
    ["run-all이 요약 게이트를 최소 통과 수와 함께 호출", () => /test-summary-gate\.js "\$node_log" "\$\{HARNESS_MIN_TESTS:-400\}"/.test(runAll) ? { ok: true, detail: "gate wired" } : { ok: false, detail: "summary gate call changed" }],
    ["CI가 run-all을 실행", () => /run-all\.sh/.test(ci) ? { ok: true, detail: "ci invokes run-all" } : { ok: false, detail: "ci does not invoke run-all" }],
    [".gitattributes가 .sh와 .js를 LF로 고정", () => {
      const attrs = read(".gitattributes");
      const ok = /\.sh[^\n]*eol=lf/.test(attrs) && /\.js[^\n]*eol=lf/.test(attrs);
      return ok ? { ok: true, detail: "lf pinned" } : { ok: false, detail: ".gitattributes changed" };
    }],
    ["필수 도구가 없으면 run-all이 2로 실패", () => /missing required tool/.test(runAll) ? { ok: true, detail: "prerequisite guard" } : { ok: false, detail: "guard removed" }],
    ["--fast 모드는 전체 통과를 주장하지 않음", () => /ALL CHECKS PASSED \(fast\)/.test(runAll) ? { ok: true, detail: "fast mode labelled" } : { ok: false, detail: "fast mode unlabelled" }],
    ["테스트 인벤토리 픽스처가 gate 스크립트를 모두 복사", () => {
      const text = read("tests/test-inventory.test.js");
      const missing = phases.map((p) => p.cmd.split(/\s+/).find((a) => a.includes("/"))).filter((t) => t && !text.includes(`"${t}"`));
      return missing.length ? { ok: false, detail: `not copied: ${missing.join(", ")}` } : { ok: true, detail: "fixture complete" };
    }],
    ["능력 검사기가 run-all gate에 포함", () => {
      const listed = phases.some((p) => p.cmd.includes("agent-capability-check.js"));
      const reported = labels.includes("agent-capability");
      return listed && reported ? { ok: true, detail: "capability gate wired" } : { ok: false, detail: `listed=${listed} reported=${reported}` };
    }],
  ].map(([title, fn], index) => ({ id: index + 1, title, run: fn }));
}

// ── 정적 라운드: 인벤토리 픽스처 ──────────────────────────────────────────
function fixtureRounds() {
  const text = read("tests/test-inventory.test.js");
  const paths = [...text.matchAll(/^ {2}"([^"]+)",$/gm)].map((m) => m[1]);
  return [
    ["복사 목록의 모든 파일이 실재", () => {
      const missing = paths.filter((p) => !exists(p));
      return missing.length ? { ok: false, detail: `missing: ${missing.join(", ")}` } : { ok: true, detail: `${paths.length} paths` };
    }],
    ["픽스처가 run-all.sh를 복사", () => paths.includes("tests/run-all.sh") ? { ok: true, detail: "run-all copied" } : { ok: false, detail: "run-all not copied" }],
    ["픽스처가 훅 스위트를 복사", () => paths.includes("tests/hooks.test.sh") ? { ok: true, detail: "hooks copied" } : { ok: false, detail: "hooks not copied" }],
    ["픽스처가 설정·훅 등록 파일을 포함", () => {
      const need = [".claude/settings.json", ".codex/hooks.json"];
      const missing = need.filter((p) => !paths.includes(p));
      return missing.length ? { ok: false, detail: `missing: ${missing.join(", ")}` } : { ok: true, detail: "settings present" };
    }],
    ["픽스처가 eval-set 고정 입력을 포함", () => paths.some((p) => p.startsWith("docs/eval-set/")) ? { ok: true, detail: "eval-set present" } : { ok: false, detail: "eval-set missing" }],
    ["픽스처에 스킬 1종 이상이 있어 skill-audit이 0건 통과로 새지 않음", () => paths.some((p) => p.endsWith("skills/skill-audit/SKILL.md")) ? { ok: true, detail: "audit skill present" } : { ok: false, detail: "no SKILL.md in fixture" }],
    ["픽스처가 능력 계층 선언을 포함", () => {
      const need = ["agent/connectors.json", "agent/tools.json", "agent/triggers.json"];
      const missing = need.filter((p) => !paths.includes(p));
      return missing.length ? { ok: false, detail: `missing: ${missing.join(", ")}` } : { ok: true, detail: "agent manifests present" };
    }],
    ["픽스처가 dispatch 대상 스킬 3종을 포함", () => {
      const need = ["debugging-master", "coding-master", "security-master"];
      const missing = need.filter((s) => !paths.includes(`skills/${s}/SKILL.md`));
      return missing.length ? { ok: false, detail: `missing: ${missing.join(", ")}` } : { ok: true, detail: "dispatch skills present" };
    }],
    ["중첩 실행에서 NODE_TEST_CONTEXT를 제거", () => /delete env\.NODE_TEST_CONTEXT/.test(text) ? { ok: true, detail: "env cleaned" } : { ok: false, detail: "nested summary would vanish" }],
    ["완료 분기가 exit 0과 ALL CHECKS PASSED를 요구", () => /ALL CHECKS PASSED/.test(text) && /assert\.equal\(result\.status, 0/.test(text) ? { ok: true, detail: "completion asserted" } : { ok: false, detail: "completion not asserted" }],
  ].map(([title, fn], index) => ({ id: index + 1, title, run: fn }));
}

// ── 정적 라운드: 훅 스위트 (실행 아님) ────────────────────────────────────
function hookRounds() {
  const suite = read("tests/hooks.test.sh");
  const normalize = (text, from) => text.split(`.${from}/hooks`).join("./hooks");
  const pairs = ["block-destructive.sh", "evidence-guard.sh", "read-tracker.sh"];
  const caseCalls = (suite.match(/^t\s/gm) || []).length;
  return [
    // 실행 증거가 아니라 정적 점검: 이 호스트에서는 케이스마다 프로세스를 띄울 수 없다.
    ["스위트가 set -u에서 안전하고 분량이 충분", () => {
      if (suite.length <= 40000) return { ok: false, detail: `only ${suite.length} bytes` };
      const defined = new Set([...suite.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((m) => m[1]));
      const env = new Set(["HOME", "USERPROFILE", "PATH", "TEMP", "TMP", "CLAUDE_PROJECT_DIR", "HARNESS_BASH", "HARNESS_HOOKS_FILTER", "IFS"]);
      const offenders = [];
      for (const line of suite.split("\n")) {
        if (/^\s*#/.test(line)) continue;
        for (const quoted of line.matchAll(/"([^"]*)"/g)) {
          for (const ref of quoted[1].matchAll(/\$([A-Z][A-Z0-9_]{1,})/g)) {
            if (!defined.has(ref[1]) && !env.has(ref[1])) offenders.push(ref[1] + ` (${line.trim().slice(0, 60)})`);
          }
        }
      }
      return offenders.length ? { ok: false, detail: `unbound under set -u: ${offenders.slice(0, 3).join("; ")}` } : { ok: true, detail: `${suite.length} bytes, no unbound uppercase` };
    }],
    ["필터 도우미가 존재", () => /^hook_filter\(\) \{/m.test(suite) ? { ok: true, detail: "hook_filter present" } : { ok: false, detail: "no hook_filter" }],
    ["필터가 아무 케이스도 못 잡으면 실패", () => /the filter matched no case/.test(suite) ? { ok: true, detail: "empty-filter guard" } : { ok: false, detail: "guard missing" }],
    ["실행/스킵 카운터가 요약에 남음", () => /\bran=\$\(\(ran \+ 1\)\)/.test(suite) && /skipped=\$\(\(skipped \+ 1\)\)/.test(suite) ? { ok: true, detail: "counters kept" } : { ok: false, detail: "counters changed" }],
    ["케이스 호출 지점이 100건 이상(루프가 값을 확장해 938건이 됨)", () => caseCalls >= 100 ? { ok: true, detail: `${caseCalls} call sites` } : { ok: false, detail: `only ${caseCalls}` }],
    ["줄바꿈이 LF로 고정", () => !suite.includes("\r") ? { ok: true, detail: "LF" } : { ok: false, detail: "CRLF present" }],
    ["점검 대상 훅 3종이 양쪽 호스트에 존재", () => {
      const missing = pairs.flatMap((p) => [`.claude/hooks/${p}`, `.codex/hooks/${p}`]).filter((p) => !exists(p));
      return missing.length ? { ok: false, detail: `missing: ${missing.join(", ")}` } : { ok: true, detail: "6 hook files" };
    }],
    ["block-destructive 두 사본이 경로 표기 외 동일", () => {
      const a = normalize(read(".claude/hooks/block-destructive.sh"), "claude");
      const b = normalize(read(".codex/hooks/block-destructive.sh"), "codex");
      return a === b ? { ok: true, detail: `${a.length} bytes` } : { ok: false, detail: "copies diverged" };
    }],
    // evidence-guard 사본은 주석·구조가 호스트별로 다르다(Codex 쪽에 별도 jq 프로그램이 있고
    // Codex 전용 도구 apply_patch를 다룬다). 그래서 바이트 비교가 아니라 "공유 판정 표면"을 확인한다.
    ["evidence-guard 두 사본이 같은 공유 판정 표면을 다룸", () => {
      const normalizeHost = (text) => text.split(".codex").join(".claude").split("hooks.json").join("settings.json");
      const surfaces = ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "PowerShell", "mcp__", ".phase-evidence", "attestation", "settings.json", "phase-gate.js", "jq -r"];
      const claude = normalizeHost(read(".claude/hooks/evidence-guard.sh"));
      const codex = normalizeHost(read(".codex/hooks/evidence-guard.sh"));
      const missing = surfaces.filter((token) => !claude.includes(token) || !codex.includes(token));
      return missing.length ? { ok: false, detail: `surface missing: ${missing.join(", ")}` } : { ok: true, detail: `${surfaces.length} shared surfaces` };
    }],
    ["훅 스크립트가 bash로 시작", () => {
      const bad = pairs.flatMap((p) => [`.claude/hooks/${p}`, `.codex/hooks/${p}`]).filter((p) => !read(p).startsWith("#!/usr/bin/env bash"));
      return bad.length ? { ok: false, detail: `bad shebang: ${bad.join(", ")}` } : { ok: true, detail: "shebangs ok" };
    }],
  ].map(([title, fn], index) => ({ id: index + 1, title, run: fn }));
}

const GROUPS = [
  { name: "suite-wiring", kind: "static", note: "run-all/CI 배선 (실행 아님)", rounds: suiteRounds },
  { name: "inventory-fixture", kind: "static", note: "test-inventory 픽스처 (실행 아님)", rounds: fixtureRounds },
  { name: "hook-suite-static", kind: "static", note: "훅 스위트 정적 점검 (938케이스 실행 아님)", rounds: hookRounds },
  { name: "connector-decisions", kind: "decision", note: "도구 호출 판정 (실제 선언)", rounds: connectorRounds },
  { name: "trigger-decisions", kind: "decision", note: "이벤트 판정 (실제 선언)", rounds: triggerRounds },
];

function runSimulation(options = {}) {
  const verbose = Boolean(options.verbose);
  const quiet = Boolean(options.quiet);
  const only = options.group || null;
  const groups = GROUPS.filter((g) => !only || g.name === only);
  // 정적 그룹은 저장소 자신의 소스(테스트 파일·.gitattributes·CI)를 읽는다. test-inventory 픽스처처럼
  // 그 파일들이 없는 트리에서는 통과가 아니라 **건너뜀**으로 표시한다. 조용히 PASS로 세지 않는다.
  const fullTree = exists("tests/test-inventory.test.js") && exists(".gitattributes");
  const lines = [];
  const findings = [];
  const skippedGroups = [];
  let total = 0;
  for (const group of groups) {
    if (group.kind === "static" && !fullTree) {
      skippedGroups.push(group.name);
      lines.push(`[${group.name}] static — SKIPPED (fixture tree: repository sources absent; not a pass)`);
      continue;
    }
    lines.push(`[${group.name}] ${group.kind} — ${group.note}`);
    for (const round of group.rounds()) {
      total += 1;
      let result;
      try { result = round.run(); } catch (error) { result = { ok: false, detail: `threw: ${error.message}` }; }
      if (!result.ok) findings.push(`${group.name}#${round.id} ${round.title}: ${result.detail}`);
      if (!quiet) lines.push(`  round ${String(round.id).padStart(2)} ${result.ok ? "PASS" : "FAIL"}  ${round.title}${result.ok && !verbose ? "" : " — " + result.detail}`);
    }
  }
  lines.push(`summary: ${total - findings.length}/${total} rounds passed, ${findings.length} finding(s)${skippedGroups.length ? `, ${skippedGroups.length} static group(s) skipped` : ""}`);
  for (const finding of findings) lines.push(`FINDING ${finding}`);
  return { ok: findings.length === 0, total, findings, skippedGroups, output: lines.join("\n") };
}

function main(argv) {
  const args = argv.slice(2);
  const groupIndex = args.indexOf("--group");
  const group = groupIndex >= 0 ? args[groupIndex + 1] : null;
  if (group && !GROUPS.some((g) => g.name === group)) {
    process.stderr.write(`capability-simulate: unknown group "${group}" (one of ${GROUPS.map((g) => g.name).join(", ")})\n`);
    return 2;
  }
  const result = runSimulation({ verbose: args.includes("--verbose"), quiet: args.includes("--quiet"), group });
  const stream = result.ok ? process.stdout : process.stderr;
  stream.write(result.output + "\n");
  return result.ok ? 0 : 1;
}

module.exports = { GROUPS, runSimulation, main };

if (require.main === module) process.exitCode = main(process.argv);
