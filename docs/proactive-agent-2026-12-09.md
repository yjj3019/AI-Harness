# 능동형 에이전트 능력 계층 (2026-12-09)

**상태**: 구현 완료·검사기 통과. 선언 + 정적 검사 + 스킬 2종 + 회귀 테스트. 런타임·데몬·자동 실행은 포함하지 않는다.

**요청**: 4개 저장소를 소스 수준까지 재분석해 가치를 평가하고, 꼭 필요한 항목을 구현한다. 최종 목표는 MCP·커넥터·스킬·툴을 갖춘 **능동형(proactive) AI Agent**.

## 1. 결론

이 저장소는 이미 "실행·검증·증거" 계층(`.claude/workflows/phase-gate.js`, 훅, `scripts/*` 게이트, `toolbroker/`)이 두껍다. 4개 저장소를 다시 읽고 확인한 **실제 공백은 하나**였다: *능력 자체*를 선언하고 검사하는 계층이 없었다. MCP 서버는 `.mcp.json.example`에 한 줄 예시로만 있고, 어떤 도구를 승인 없이 호출할 수 있는지, 어떤 이벤트가 모델을 깨우는지, 배경 실행이 스스로를 승인하지 않는지를 코드가 검사하지 않았다.

그래서 도구·커넥터·트리거를 **선언(JSON)** 으로 고정하고, 선언이 서로 어긋나거나 위험한 기본값을 가지면 실행 전에 멈추는 검사기를 추가했다. 4개 저장소에서는 **개념만** 가져왔고 복사한 파일은 0개다(§5).

## 2. 저장소별 평가

| 저장소 | 라이선스 판정 | 가장 값진 메커니즘 | 판정 |
| --- | --- | --- | --- |
| `yjj3019/skill-myway` (v1.26.0) | Apache-2.0 — 확인 | 케이스가 "아무 일도 안 한 답"으로 통과하지 못하게 하는 **probe ratchet**(`tests/probe_baseline.json` = 양방향 고정), 시드 기반 **블라인드 A/B**(`blind_review.py`, 패킷/키 분리), 실행 불가 항목을 PASS로 접지 않는 **3상 판정**, `대체 처리`·`재검토 조건`을 갖춘 **기각 원장** | 개념 채택, 복사 0 |
| `yjj3019/AI-Harness` | 자체 저장소(MIT) | 기존 증거·훅·게이트가 이번 계층의 토대. 재사용: 훅 신뢰집합, `phase-gate.js`, `skill-router` | 해당 없음(기반) |
| `open-webui/open-webui` (v0.14.0) | **Open WebUI License** — BSD-3 + 브랜딩 조항(50명/30일·서면 허가·엔터프라이즈), OSI 아님. 일부 커밋은 MIT/BSD-3(`LICENSE_NOTICE`) | 승인 대상을 **호출 지문**(도구+정규화 인자+서버)에 묶기, `call_id/status/label` **영속 원장**으로 일시정지·재개·취소 복구, 실패 시 추측하지 않는 **인자 파싱**, 커넥터별 **다층 스코프**(활성→권한→이름 허용목록→가시성) | **아이디어만** 채택, 복사 0 |
| `tomowang/dsh-tui` (v0.10.4) | MIT — 확인. 단 `presets/*.patch.yml`은 상위 번들에서 그대로 가져온 파일이고 출처 라이선스 표기가 없다 | 승인 요청을 **중단 가능한 큐**로 처리하고 취소 시 `cancelled`로 **실패 폐쇄**, `seq` 중복 제거 단일 저장소, **조합 테스트**(상위 베이스에 patch를 적용해 모든 행이 resolve되는지) | 개념 채택, 복사 0 |

### 채택하지 않은 것 (이유)

- open-webui `utils/middleware.py`(약 7,000줄): 필터·RAG·도구 루프·스트리밍·취소가 한 함수에 융합되어 단위 테스트가 불가능하다. 우리 구조(러너/게이트 분리)에 반대 방향이다.
- open-webui 이중 도구 프로토콜(네이티브 + `<tool_call>` XML + 파이썬 리터럴): 파싱 표면을 넓히는 레거시 관용.
- dsh-tui 수제 마크다운 렌더러·중복 커맨드 문법: 유지비만 남는다.
- dsh-tui 기본 켜짐 네트워크 부작용(시작 시 업데이트 확인, OSC 9 알림): 감사 가능한 하네스에 맞지 않는다 → 트리거 규칙에서 **네트워크 기본 실행 금지**로 반영.
- skill-myway `run_eval.py`(약 1,200줄 모델 CLI 러너)·디자인 증거 매니페스트: 호스트 의존적이거나 이 저장소 규모에 비해 과하다.

### 복사하면 안 되는 위험 요소

- 커넥터 키를 설정 JSON에 평문 저장하고 관리자에게 재노출하는 방식(`tool_server.connections`).
- 모델 자기보고(`__approval__`)나 점수 임계값으로 부작용을 승인하는 경로.
- MCP `isError` 텍스트를 정화 없이 프롬프트에 삽입하는 경로, URL 모드 elicitation.
- dsh-tui 셸 모드(`!`): 샌드박스·승인 큐·세션 로그를 모두 우회하는 채널.

## 3. 능동형 최소 조건 (검사기가 판정)

`node scripts/agent-capability-check.js report`가 매번 아래 9개를 PASS/GAP으로 출력한다.

| # | 조건 | 왜 |
| --- | --- | --- |
| 1 | 이벤트 필터가 모델 판단보다 먼저 | 필터 없는 트리거는 항상 켜진 에이전트다 |
| 2 | 검토된 커넥터 ≥1 + `approval: owner` | 파일이 스스로를 승인할 수 없다 |
| 3 | 커넥터가 허용한 모든 도구에 레지스트리 항목 | "허용했지만 정의 없음"은 그림자 권한 |
| 4 | 고위험 도구는 승인 필수 | 되돌릴 수 없는 동작 |
| 5 | 쓰기·실행·네트워크 도구는 증거 필수 | 부작용은 주장이 아니라 산출물로 남는다 |
| 6 | `dispatch:` 대상 스킬이 실재 | 존재하지 않는 스킬로 라우팅하면 침묵 실패 |
| 7 | 모든 트리거에 dedupe 키 + cooldown | 같은 이벤트가 두 번 행동하지 않는다 |
| 8 | 전역 예산이 트리거별 상한을 덮음 | 폭주가 시간당 상한을 넘지 않는다 |
| 9 | 배경 실행은 스스로 승인 불가 (`fail-closed-and-notify`) | 3시에 승인이 필요한 동작은 아무것도 하지 않고 알린다 |

## 4. 구현물

| 파일 | 역할 |
| --- | --- |
| `agent/connectors.json` | MCP/커넥터 등록부: 정확한 버전 핀, 검증된 SPDX, `trust`/`approval`, 허용 도구 21개, `secret_env` 이름만, 타임아웃 |
| `agent/tools.json` | 도구 레지스트리: `class`(read/write/exec/network/delegate) × `risk`, 승인 필요 여부, 증거 요구, 커넥터 결속(`tool_name` 또는 `tool_name_glob`) |
| `agent/triggers.json` | 능동형 트리거 4종(CI 실패·차단 리뷰·보안 경보·게이트 정지), 전역 예산, 채널, 승인 실패 정책 |
| `scripts/agent-capability-check.js` | 세 선언을 교차 검사하고 준비도 보고서를 출력. 위반 1, 입력 오류 2, `--strict`에서 GAP도 1 |
| `tests/agent-capability.test.js` | 회귀 테스트: 핀 드리프트, 신뢰/도구 접두, 자격증명 리터럴, 승인·증거 면제 시도, 양방향 매핑, 필터 통과, 예산 초과, 입력 오류와 위반의 구분, CLI 종료 코드 |
| `skills/proactive-loop/` | 트리거 설계·검토 절차와 워크시트(중복 원인, 예산 산수, 실패 모드 표) |
| `skills/mcp-connectors/` | 커넥터 등록·검토 절차와 체크리스트(핀, 자격증명 참조, 출력은 데이터, 승인은 호출에 결속, 실패 격리) |

설계 원칙: **선언은 권한이 아니다.** 검사기는 정적 일관성만 본다. 실제 연결·인증·샌드박스·승인 집행은 호스트와 사람이 한다.

## 5. 채택 기록 (source / license / method)

| source | license (확인 방법) | method | copied_files |
| --- | --- | --- | --- |
| https://github.com/yjj3019/skill-myway | Apache-2.0 (`LICENSE` 직접 확인, v1.26.0) | ideas-only | 0 |
| https://github.com/open-webui/open-webui | Open WebUI License — BSD-3 파생 + 브랜딩 제한(`LICENSE`, `LICENSE_NOTICE`, `LICENSE_HISTORY`) | ideas-only | 0 |
| https://github.com/tomowang/dsh-tui | MIT (`LICENSE`, `package.json`) | ideas-only | 0 |
| https://github.com/microsoft/playwright-mcp | Apache-2.0 — 고정 커밋 `f183dad4`의 `LICENSE` 직접 해시(sha256 `9a7110fc…879cbda`). 등록부: `docs/source-adoption-2026-11-14.json` | reference-only (핀 `0.0.83`·도구 이름만 인용) | 0 |

세 저장소의 원문 문장·코드·예제·설정 파일은 복사하지 않았다. 트리거 필터·도구 분류·검사 규칙은 이 저장소의 요구에 맞게 새로 작성했다.

`agent/connectors.json`이 상류 URL을 인용하므로 코드 디렉터리 참조 규칙(`scripts/source-adoption-check.js`)의 `CODE_DIRS`에 `agent`를 포함했다. 그 참조는 고정 커밋과 라이선스 해시를 갖춘 장부 항목으로 등록되어 있어야 검사가 통과한다.

## 6. 검증 기록

후속 분석: `docs/unverified-analysis-2026-12-09.md` — 미실행 항목의 해결 가능성 판정, 5그룹 × 10라운드 시뮬레이션(`scripts/capability-simulate.js`), 판정 엔진(`scripts/agent-capability-decide.js`). 이 계층의 필터는 제한 문법으로 **컴파일**되며(검사기가 컴파일 실패를 위반으로 처리), `dedupe_key`는 `{field}` 템플릿이다.

### 실행한 검사 (2026-12-09, 이 호스트 Windows / Node 26.13.0)

| 명령 | 결과 |
| --- | --- |
| `node scripts/agent-capability-check.js all --strict` | exit 0 — 1 connector / 6 tools / 4 triggers consistent, 준비도 9/9 PASS |
| `node --test tests/agent-capability.test.js` | 10 통과 / 0 실패 |
| `node scripts/skill-audit.js` | 31 skills clean |
| `node scripts/secret-scan.js` | clean |
| `node scripts/tree-exclude-check.js` | 5/5 (exact reviewed set) |
| `node scripts/source-adoption-check.js docs/source-adoption-2026-11-14.json` | 26 declarations consistent, unregistered code references 0 |
| `node scripts/evidence-redact.js docs/HANDOFF.md docs/HANDOFF-history-2026-11-20.md docs/compound-log.md docs/compound-log.archive.md docs/compound-log-active.md` | clean (5 files) |
| `node scripts/handoff-lint.js` | ok — `macos-latest`, `ubuntu-latest`, `windows-latest` |
| `node --test tests/instruction-skill-drift.test.js` | 5 통과 (CLAUDE.md가 새 스킬 2종을 나열) |
| `node --test tests/source-adoption-check.test.js` | 16 통과 (`CODE_DIRS`에 `agent` 추가 후 회귀 없음) |

### 실행하지 않은 검사

- 전체 수트(`bash tests/run-all.sh`)와 938개 훅 케이스: 이 호스트에서 프로세스 1회 기동이 수십 초라 로컬 예산을 초과한다. CI가 판정한다.
- `tests/test-inventory.test.js`: 내부에서 `run-all.sh`를 3회 실행하고 그 안에서 훅 수트까지 돌기 때문에 같은 이유로 로컬 실행 불가. 픽스처에 필요한 생산 파일(`scripts/agent-capability-check.js`, `agent/*.json`, dispatch 대상 스킬 3종)은 `PRODUCTION_FILES`에 추가했다.

**따라서 "능력 계층이 실제 호스트에서 동작한다"는 주장은 하지 않는다.** 위 표는 선언 일관성과 정적 게이트의 결과다.

## 7. 남은 후보 (기각 아님, 보류)

| 후보 | 채택 조건 |
| --- | --- |
| 승인 지문(도구+정규화 인자 해시) 실제 계산 | 승인 표면을 다루는 호스트 API가 확인될 때. 현재는 선언 규칙으로만 존재 |
| 영속 호출 원장(`call_id`/`status`) | 배경 실행이 실제로 도입될 때. 지금은 트리거 선언만 있다 |
| deferred tool discovery(대형 스키마를 프롬프트 밖으로) | 커넥터 도구가 40개를 넘을 때 |
| probe ratchet 이식 | 평가 케이스 코퍼스가 생길 때 (`docs/eval-set/`) |
| 커넥터 2종 이상 등록 | 각 후보의 라이선스·핀·도구 목록을 사람이 검토한 뒤 |

## 8. 경계

- 이 계층은 데몬·스케줄러·웹훅 수신기를 실행하지 않는다. 트리거는 선언이며, 실제 이벤트 전달은 호스트 통합의 몫이다.
- 검사 통과는 "능력을 실제로 쓸 수 있음"의 증거가 아니다. MCP 연결·OAuth·네트워크 격리·승인 집행은 **미검증**이다.
- `agent/*.json`을 신뢰의 근거로 쓰지 않는다. 신뢰는 호스트 권한과 사람 승인에서만 나온다.
