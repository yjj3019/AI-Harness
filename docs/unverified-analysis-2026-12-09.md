# 미실행·미검증 항목 정밀 분석과 10회 시뮬레이션 (2026-12-09)

**질문**: `docs/proactive-agent-2026-12-09.md`에서 "미실행/미검증"으로 남긴 항목들은 실제로 해결 가능한가, 그리고 그중 로컬에서 닫을 수 있는 것은 무엇인가.

**답**: 5개 항목 중 **2개는 완전히 닫혔고**(결정 로직 + 50라운드 시뮬레이션), **1개는 부분적으로 닫혔으며**(픽스처 배선), **2개는 이 호스트에서 원리적으로 닫을 수 없다**(실제 실행 증거: 전체 수트·훅 938케이스; 실제 호스트 연결: MCP·OAuth·네트워크 격리·승인 집행). 닫히지 않은 항목은 근거와 함께 NOT VERIFIED로 남긴다.

## 1. 판정표

| # | 항목 | 왜 미실행이었나 | 해결 가능성 | 이번 조치 | 남는 것 |
| --- | --- | --- | --- | --- | --- |
| 1 | 전체 수트 `tests/run-all.sh` | gate 11개가 각각 프로세스를 띄우고, 훅 gate는 케이스마다 bash를 띄운다. 이 호스트는 1회 기동이 수 초~수십 초(측정: node 스크립트 기동 6~60초) | **로컬 불가 / CI 가능** | gate 배선을 정적으로 10라운드 검증(스크립트 실재, 라벨 일치, 인벤토리 수, 요약 게이트, CI 호출, LF 고정, 필수 도구 가드, `--fast` 라벨, 픽스처 완비, 능력 gate 편입) | 실제 실행 로그 |
| 2 | `tests/test-inventory.test.js` | 테스트 내부에서 `run-all.sh`를 3회 실행하고 그 안에서 훅 스위트까지 돌린다 | **부분 가능** | `HARNESS_HOOKS_FILTER`로 훅 케이스를 좁혀 완료 분기를 실제로 실행(§2.2): 정적 게이트 12/12 통과, 이 과정에서 결함 3건(§3-7·8·9)과 `references` 누락을 수정 | 훅 게이트를 포함한 완료 분기 전체(60분+ 소요)와 훅 전체 케이스 |
| 3 | 훅 938케이스 | 위와 같은 이유 + 케이스 수 × 프로세스 기동 | **로컬 불가 / CI 가능** | 정적 10라운드(스위트 분량·`set -u` 안전성, 필터 도우미, 빈 필터 가드, 카운터, 호출 지점, LF, 6개 훅 실재, 두 사본 표면 일치, shebang). 이 과정에서 **실제 결함 1건 발견**(§3-8) | 케이스별 동작 증거 |
| 4 | MCP 연결·OAuth·세션·네트워크 격리·승인 집행 | 호스트 MCP API 미확인, 자격증명 없음, 외부 송신은 승인 사안이라 실행 금지 | **로컬 불가 / 로직은 가능** | 선언 검증에 더해 **판정 엔진**을 결정적 순수 함수로 구현하고 10라운드 시뮬레이션(도구 10 + 트리거 10) | 실제 연결·인증·격리·승인 강제 |
| 5 | 능력 계층의 호스트 동작 | 4와 같은 이유 + 실제 이벤트 소스 없음 | **부분 가능** | 트리거 판정을 이벤트 데이터로 실행(10라운드), `run-all` gate에 시뮬레이터 편입 | 호스트 통합(이벤트 전달, 승인 표면) |

> 판정 원칙: *정적 라운드는 실행 증거가 아니다.* 표의 "해결 가능성"은 실행 증거를 만들 수 있는지를 뜻하고, 정적 라운드는 배선 오류만 잡는다.

## 2. 10회 시뮬레이션 (5그룹 × 10라운드 = 50)

`node scripts/capability-simulate.js` — 그룹별 10라운드, 전부 결정적(고정 시각·고정 상태).

| 그룹 | 종류 | 라운드 | 결과 |
| --- | --- | --- | --- |
| `suite-wiring` | 정적 | run-all/CI 배선 10 | 10/10 |
| `inventory-fixture` | 정적 | 픽스처 필수 파일 10 | 10/10 |
| `hook-suite-static` | 정적 | 훅 스위트 구조 10 | 10/10 |
| `connector-decisions` | 결정 | 도구 호출 판정 10 | 10/10 |
| `trigger-decisions` | 결정 | 이벤트 판정 10 | 10/10 |

### 2.1 도구 호출 판정 라운드 (실제 선언 사용)

1. 허용된 커넥터 도구 + 증거 참조 → `allow`
2. 허용목록에 없는 MCP 도구 → `deny/UNREGISTERED_TOOL`
3. exec 도구 → `needs-approval` (+ 지문)
4. 같은 호출의 승인 → `allow/ALLOWED_WITH_APPROVAL`
5. 인자 변경 + 이전 승인 → `deny/APPROVAL_STALE`
6. 배경 실행 → `deny/BACKGROUND_CANNOT_SELF_APPROVE`
7. 쓰기 도구, 증거 없음 → `deny/EVIDENCE_REQUIRED`
8. 쓰기 도구, 증거 있음 → `allow`
9. 자격증명 모양 인자 → `deny/ARGS_INVALID`
10. 10단 중첩·비유한수 인자 → `deny/ARGS_INVALID`

### 2.2 픽스처 완료 분기 실행 (항목 #2)

`HARNESS_HOOKS_FILTER`로 훅 케이스를 좁혀 `tests/test-inventory.test.js`의 완료 분기를 실제로 돌렸다. 이 실행이 §3의 결함 7·8·9와 아래 두 건을 드러냈다.

| 관찰 | 결과 |
| --- | --- |
| 픽스처의 정적 게이트 12종 | **12/12 exit 0** (`skill-audit`, `secret-scan`, `tree-exclude`, `handoff-lint`, `agents-lint`, `package-lint`, `design-channel`, `eval-set`, `evidence-redact`, `agent-capability`, `capability-simulate`, `hooks` 이외) |
| 훅 게이트 (필터 실행) | 1차 시도 `153/153 passed` (857 skipped), 2차 시도는 필터를 2케이스로 좁혔는데도 60분 내 완료되지 않음 |
| `package-lint` (픽스처) | 처음엔 실패 → `skills/*-master/references/*.md` 미복사가 원인. 참조 4개를 `PRODUCTION_FILES`에 추가한 뒤 **exit 0** |
| 완료 분기 전체 | **미완** — 훅 게이트의 프로세스 기동 비용(케이스당 5~20초)이 남은 병목 |
| 가드 분기(파일 0/14개) | 통과 (exit 2와 메시지 확인) — 이 부분은 이전과 동일 |

픽스처 완료 분기가 CI(Linux, 기동 수십 ms)에서 도는 것은 설계상 동일하지만, **이 호스트에서 완료까지 돌렸다는 증거는 없다.** 그래서 항목 #2는 "부분 폐쇄"로 남긴다. 대신 그 실행에서 나온 실제 결함(7·8·9 및 `references` 누락)은 모두 수정했고, 그 수정은 CI가 처음 실행할 때 바로 드러났을 것들이다.

### 2.3 이벤트 판정 라운드 (실제 선언 사용)

1. 조건 일치 CI 실패 → `act/DISPATCH`
2. 조건 불일치 → `silence/FILTER_NO_MATCH`
3. 같은 `run_id` 재전달 → `silence/DUPLICATE`
4. cooldown 내 재발 → `silence/COOLDOWN`
5. 트리거별 상한 → `escalate/BUDGET_TRIGGER`
6. 전역 예산 소진 → `escalate/BUDGET_GLOBAL`
7. 배경 dispatch → `notify-and-stop/BACKGROUND_FAIL_CLOSED`
8. 보안 경보 → `escalate/ESCALATE_NOW`, 게이트 정지 → `notify`(채널 보존)
9. `[BLOCKING]` 리뷰만 dispatch, 일반 리뷰 침묵
10. dedupe 필드 누락 이벤트 → `deny/DEDUPE_FIELD_MISSING` (조용히 통과 금지)

## 3. 시뮬레이션이 도출한 결함과 수정 (6건)

| # | 라운드 | 결함 | 수정 |
| --- | --- | --- | --- |
| 1 | suite-wiring 1 | 시뮬레이터가 비전역 정규식으로 `matchAll` 호출 → TypeError로 전체 중단 | `/g` 플래그, 인벤토리 하한 파싱 단순화 |
| 2 | hook 1 | 스위트 분량 임계값을 100KB로 추정(실제 57KB) → 거짓 실패 | 실제 값 기준 40KB로 정정 |
| 3 | hook 5 | 케이스 수를 `^t ` 호출 지점으로 세어 105건(실제 938건은 루프 확장) → 거짓 실패 | "호출 지점 100건 이상"으로 의미 정정, 938은 루프 확장임을 명시 |
| 4 | hook 9 | evidence-guard 두 사본을 바이트 비교 → 실제로 호스트별 구조가 다름(Codex 전용 `apply_patch`, 별도 jq 프로그램) | 공유 판정 표면 12개 토큰 비교로 교체. `block-destructive`는 여전히 바이트 동일 |
| 5 | connector 2 | `tool_name_glob`이 커넥터 허용목록보다 넓게 "등록됨"을 주장(허용되지 않은 도구도 glob에 걸림) | `resolveTool`이 커넥터 `allowed_tools`와 교집합일 때만 매칭 → 등록=허용 |
| 6 | trigger 8 / decide 테스트 | `notify` 트리거가 `escalate: human-immediately` 때문에 `escalate`로 단락되어 알림 채널이 사라짐 | escalate 규칙을 `dispatch`에만 적용, notify는 채널로 전달 |
| 7 | 픽스처 실행 1 | `test-inventory` 픽스처에는 저장소 소스(`.gitattributes`, `tests/test-inventory.test.js`)가 없다 → 정적 그룹이 ENOENT로 실패 | 픽스처 트리에서는 정적 그룹을 **SKIPPED**로 표시(통과로 세지 않음). 실저장소에서는 그대로 실행·실패 |
| 8 | 픽스처 실행 2 | `tests/hooks.test.sh:907`의 `".claude/settings.json::$DATA"`가 `set -u`에서 **unbound variable**로 전체 스위트를 중단. run 25에서 추가된 NTFS 스트림 케이스가 원인이며, **전체 수트에서도 동일하게 실패**했을 결함(필터와 무관) | 단일 인용부호로 리터럴 `$DATA` 전달 + 회귀 방지 정적 라운드(이중 인용부호 안의 정의되지 않은 `$UPPER` 탐지) |
| 9 | check 재실행 | dedupe 템플릿 정규식이 필드 **1개만** 허용해 실제 선언 `{repo}:{workflow}:{run_id}`를 위반으로 잡음 | 하나 이상의 `{field}`를 허용하고 고아 중괄호는 계속 거부 |

7번과 8번은 "실행해 보지 않으면 알 수 없는" 결함이었다. 특히 8번은 로컬 미실행 항목(#1·#3)이 실제로 결함을 숨기고 있었다는 증거다 — 그 항목들을 CI에 맡긴 판단 자체는 유지되지만, **다음 푸시에서 CI가 즉시 실패했을** 것이다.

5번과 6번은 시뮬레이션이 없었으면 "선언은 맞는데 판정이 틀린" 상태로 남았을 결함이다. 특히 5번은 검사기(선언 검증)로는 잡을 수 없었다 — 선언은 일관되지만 해석이 넓었다.

## 4. 이번에 실행 가능해진 것

- **필터 제한 문법**: `==`, `!=`, `<`, `>`, `<=`, `>=`, `in (...)`, `starts with`, `ends with`, `contains`, `and`, `or`, `not`, 괄호, 점 표기 필드. `eval`/`new Function` 없음. 검사기가 **컴파일 실패를 위반으로** 처리하므로 "필터가 있다"가 아니라 "해석된다"를 검사한다.
- **dedupe_key 템플릿**: `{repo}:{workflow}:{run_id}`처럼 이벤트 필드를 지목한다. 산문(`repo + run_id`)은 위반이다. 필드가 없으면 `DEDUPE_FIELD_MISSING`으로 거부한다(빈 키로 중복을 통과시키지 않는다).
- **승인 지문**: `sha256(서버 \0 도구 \0 정규화 인자)`. 인자가 바뀌면 `APPROVAL_STALE`, 만료된 승인은 `APPROVAL_EXPIRED`, 배경 실행은 승인을 만들 수 없다.
- **인자 방어**: 깊이 8·키 200·문자열 8192 상한, 비유한수·순환참조·자격증명 모양 거부.
- **회귀 방지**: `capability-simulate`를 `tests/run-all.sh` gate에 편입(50라운드). `tests/capability-decide.test.js` 13건.

## 5. 여전히 NOT VERIFIED

| 주장 | 왜 검증 불가 |
| --- | --- |
| MCP 서버가 실제로 뜨고 도구 스키마를 준다 | 호스트 MCP 런타임 API 미확인, `npx @playwright/mcp` 실행은 외부 코드 실행이라 승인 사안 |
| OAuth 토큰 발급·갱신·401 재시도 | 자격증명 없음, 외부 인증 서버 접촉 금지 |
| 네트워크 격리/egress 차단 | 이 저장소 범위 밖(호스트·OS 정책), 실행 승인 없음 |
| 호스트가 우리 판정을 강제한다 | 승인 표면 훅/도구 권한은 호스트 소유. 판정 엔진은 "무엇이 옳은가"만 말한다 |
| 훅 938케이스 동작 | 프로세스 기동 비용(§1) |
| 전체 수트 통과 | 같음 |

**따라서 "능동형 에이전트가 실제로 동작한다"고 주장하지 않는다.** 이번 작업의 주장은 좁다: *선언이 일관되고, 그 선언을 해석하는 판정이 결정적이며, 판정 규칙이 50라운드에서 실패하지 않는다.*

## 6. 재현

```sh
node scripts/agent-capability-check.js all --strict   # 선언 검사 + 준비도 9항목
node scripts/capability-simulate.js --verbose         # 5그룹 × 10라운드
node scripts/capability-simulate.js --group trigger-decisions
node scripts/agent-capability-decide.js "conclusion == 'failure' and head_branch == 'main'"   # 필터 컴파일만 확인
node --test tests/capability-decide.test.js tests/agent-capability.test.js
```
