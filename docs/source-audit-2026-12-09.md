# 소스 정밀 감사 10라운드 (2026-12-09)

전체 소스를 10라운드로 나눠 정적 판독 → 결함 도출 → 수정 → 검증을 반복한 기록. 이 문서는 결과와 증거만 담고,
판단이 갈리는 항목은 "미수정(보고만)" 절에 소유자 결정 대기로 남긴다.

## 1. 범위와 방법

- 대상: `.claude/hooks/`·`.codex/hooks/` 훅 4종, `.claude/workflows/phase-gate.js`·`test-summary.js`,
  `scripts/*.js`(게이트·생성기 12종), `tests/` 진입점과 훅 케이스, 문서 상호 참조.
- 방법: 전수 정적 판독 + 독립 서브에이전트 3개(훅 우회, scripts, 게이트) + 실제 훅 실행 프로브.
  프로브는 JSON만 표준입력으로 주입하며, 감사 대상 명령 자체는 절대 실행하지 않는다.
- 제약: 이 Windows 호스트에서 훅 1회 실행에 약 25초가 걸린다(프로세스 생성 비용). 938개 훅 케이스 전체를
  로컬에서 돌리면 6시간 이상이므로, 8병렬 프로브로 판정하고 전체 수트는 CI(Linux) 몫으로 남긴다.
  이 문서의 "통과"는 명시한 범위(프로브·특정 테스트 파일·정적 게이트)에서만 참이다.

## 2. 라운드 요약

| # | 영역 | 도출한 결함 | 조치 | 증거 |
|---|------|-------------|------|------|
| 1 | 명령어 가드 | `rm -rf $'/'`, `$'\x2f'`, `$'\057tmp\057..'`가 ANSI-C 인용을 해석하지 않아 통과. `rm -rf /tmp/..`는 내부 `..`을 해석하지 않아 통과 | 렉서에 ANSI-C 디코더(`ansi_append`) 추가, `resolve_dots`로 경로 세그먼트 정규화 | 프로브: ANSI 6/6, 경로 12/12 차단 |
| 2 | 명령어 가드 | `\| /bin/sh`, `\| sh.exe`, `\| /usr/bin/python3`가 경로 접두 때문에 다운로드-파이프 검사를 회피. `git push origin -- +main`, `git push --delete` 미차단 | 정규식에 선택적 경로 접두·`.exe` 허용, `--` 이후 refspec 검사, `--delete` 차단 | 프로브 62케이스에 포함, 전부 기대값 일치 |
| 3 | 명령어 가드 | `find . -exec sh -c 'rm -rf /' \;`가 스크립트 내부 삭제를 숨김 | `-exec` 인수를 별도 단순명령으로 재검사(깊이 4 제한) | 프로브 9/9, 허용 4/4 |
| 4 | 증거 가드 | `/bin/cp`, `/usr/bin/tee`, `/usr/bin/python3 -c`처럼 경로로 쓴 쓰기 동사가 신뢰집합 검사를 회피 | 쓰기·인라인 정규식에 경로 접두 허용 | 양 사본 프로브 일치 |
| 5 | 증거 가드 | `cd .claude && cp x hooks/evil.sh`(cwd 미추적), `.claude//hooks`, `.claude/./hooks` 우회 | cd/pushd+쓰기 조합 차단, 명령 텍스트의 `//`·`/./` 붕괴 | 양 사본 프로브 일치 |
| 6 | 증거 가드 | `settings.json::$DATA`(NTFS 스트림), MCP가 신뢰집합 무보호, `.phase\u002devidence` 이스케이프 | 스트림 접미 제거, MCP 신뢰집합 검사 + jq 언이스케이프 후 재검사 | 양 사본 프로브 일치 |
| 7 | 테스트 수 게이트 | `test-summary-gate`가 스킵 포함 `total`로 최소치를 판정해 "1 pass + 457 skip"이 통과. `todo` 카운트 무제한 | 최소치는 `passed` 기준, 건너뜀 예산은 `skipped + todo` | 단언 9/9, node 테스트 44 pass |
| 8 | scripts fail-open | 미지 evidence 채널 통과, scorecard 라벨 검사가 죽은 코드(`typeof label === "?"`), 잘못된 JSON이 exit 1, `skill-audit`가 0개 스킬에 "clean" | 채널 화이트리스트(exit 2), 라벨 검사 복구, 파싱 오류 exit 2, 0개면 exit 2 | 해당 3파일 21 pass / 1 skip (신규 3케이스 포함) |
| 9 | scripts 규칙 | `evidence-redact`가 `TOKEN_PATTERNS`만 가져와 일반 자격증명 규칙 미적용, `skill-catalog`가 BOM 있는 SKILL.md를 빈 메타데이터로 기록 | 전체 `PATTERNS`+플래그 보존, BOM 제거, 생성기를 `require.main` 가드로 감싸 import에 부작용 없게 함 | 신규 테스트 `tests/evidence-redact.test.js`(7) + `tests/skill-catalog.test.js`(5) → 12 pass |
| 10 | 문서·교차참조 | 문서 경로 참조 11건 점검 — 9건은 외부 URL·픽스처·템플릿(결함 아님), 2건은 서술형 표현. 실제 코드·문서 불일치 0건 확인. 대신 9라운드에서 추가한 로컬 전용 필터가 CI에서 켜지면 훅 케이스가 조용히 건너뛰어지므로 그 자체를 회귀 대상으로 삼음 | 코드 수정 없음(오탐 분류 기록) + `tests/hooks-filter-guard.test.js`(4) 추가: CI·공용 진입점이 필터를 설정하지 않는지, 세 헬퍼가 모두 필터를 거치는지, 필터 함수의 실행 동작, 새 우회 케이스 존재를 검사 | 신규 테스트 4 pass |

## 3. 수정 파일

- `.claude/hooks/block-destructive.sh`, `.codex/hooks/block-destructive.sh` — ANSI-C 인용, `..` 해석(드라이브
  접두 보존), 경로 접두 셸/인터프리터, `--` 이후 refspec, `--delete`, `find -exec` 재검사. 두 사본은 경로
  문자열만 다른 상태를 유지한다(테스트가 `cmp`로 강제).
- `.claude/hooks/evidence-guard.sh`, `.codex/hooks/evidence-guard.sh` — 쓰기/인라인 경로 접두, cd+쓰기,
  구분자 붕괴, NTFS 스트림, MCP 신뢰집합+언이스케이프.
- `tests/hooks.test.sh` — 위 결함의 회귀 케이스 추가, 로컬 전용 `HARNESS_HOOKS_FILTER`(`|` 구분, CI 미사용,
  스킵 수 요약 출력) 추가. `tests/run-all.sh`의 인벤토리 주석을 52개로 정정.
- `scripts/test-summary-gate.js`, `tests/test-inventory.test.js` — 실행 수 기준 최소치, todo 예산.
- `scripts/design-channel-check.js`, `scripts/eval-set-check.js`, `scripts/skill-audit.js`(+해당 테스트) —
  fail-open 3건과 exit-code 일관성.
- `scripts/evidence-redact.js`, `scripts/secret-scan.js`(PATTERNS export), `scripts/skill-catalog/generate.js`
  (`require.main` 가드 + `extractFrontmatter` export).
- 신규 테스트 3파일: `tests/evidence-redact.test.js`(7), `tests/skill-catalog.test.js`(5),
  `tests/hooks-filter-guard.test.js`(4). 자격증명 모양은 문자열 연결로 만들어 저장소 자체 스캔에 걸리지 않게 했고,
  생성기 테스트는 import만 하므로 `docs/skill-catalog.md`를 쓰지 않는다.

## 4. 미수정(보고만) — 소유자 결정 필요

정적 감사에서 확인했으나, 게이트 의미론을 바꾸는 변경이라 이번 라운드에서 손대지 않았다. 모두 "통과가
근거보다 넓다"는 같은 계열이다.

1. `phase-gate.js:1229-1243` — CI(strict replay)에서 `require_test_summary`·`require_read_proof`를 자기신고
   필드로만 확인하고, `evidence_chain_sha256`도 형식만 본다. 5단계 증거 없이 손으로 만든 attestation이 통과할
   수 있다. 제안: 체인 다이제스트를 커밋/서명 산출물로 요구.
2. `phase-gate.js:1218-1222` — `--require-signature` 없이 signature가 있으면 작업 트리의 공개키로 검증해
   base 커밋의 키 고정(`ATTEST_KEY_BASE_SHA`)을 우회한다. 제안: 이 분기에서도 `loadTrustedPublicKey`.
3. `phase-gate.js:360,624-626,851` — `.github/required-phases.json`이 없으면 "필수 Phase 없음"으로 내려가
   요약·읽기 증거 요구가 사라진다. 제안: HEAD/base에서 유도하고, 필수 ID 소실은 실패.
4. `phase-gate.js:1238-1243` — 로컬 replay가 마지막 체인 해시만 비교해 중간 링크 손상을 못 본다.
5. `phase-gate.js:803-820` — `--require-bound-tree`는 호출자 인자이고 증거에 저장되지 않아, 인자 없이
   `check`하면 `tree: null` 증거가 통과한다. 문서화된 레거시 경로지만 마지막 무결속 수용 지점이다.
6. `scripts/secret-scan.js:143` — 자기 파일 전체를 건너뛰어 이 파일에 붙은 자격증명은 보이지 않는다.
7. `scripts/secret-scan.js:66` — `HARNESS_SENSITIVE_TERMS_FILE`을 명시했는데 읽을 수 없으면 조용히 빈 목록.
8. `scripts/source-adoption-check.js:33` — `readdirSync` 실패를 삼켜 "미등록 참조 0"으로 통과.
9. `scripts/phase-definition.js` 등 — 위 1~5와 같은 계열의 자기신고 필드 신뢰(추가 확인 필요).

## 5. 재현

```bash
# 훅 동작(8병렬, 명령 미실행). 판정만 비교한다.
node <probe.js>            # 62케이스, 기대 exit 2/0
# 로컬 훅 케이스 일부만(Windows에서 1케이스 ≈ 25초)
HARNESS_HOOKS_FILTER='/bin/|-- +main|$DATA|cd .' bash tests/hooks.test.sh
# 영향받은 node 테스트
node --test tests/design-channel-check.test.js tests/eval-set-check.test.js \
            tests/skill-audit.test.js tests/test-summary.test.js \
            tests/evidence-redact.test.js tests/skill-catalog.test.js tests/hooks-filter-guard.test.js
# 정적 게이트 9종
node scripts/skill-audit.js && node scripts/secret-scan.js && node scripts/tree-exclude-check.js \
  && node scripts/handoff-lint.js && bash tests/agents-lint.sh && node scripts/package-lint.js \
  && node scripts/design-channel-check.js code scripts && node scripts/eval-set-check.js \
  && node scripts/evidence-redact.js docs/HANDOFF.md docs/compound-log.md docs/compound-log-active.md
```

이번 라운드의 마지막 확인값: 병렬 프로브 62/62 기대 일치, 기존 node 테스트 44 pass/1 skip/0 fail,
이번에 추가한 회귀 테스트 19/19 pass(합계 63 pass/1 skip/0 fail), 정적 게이트 9/9 exit 0,
훅 사본 parity 및 공유 정규식 5종 일치. 전체 `tests/run-all.sh`(52개 파일)와 938개 훅 케이스는 이 호스트에서
실행하지 않았으므로 CI 결과로만 판정한다(미실행을 통과로 적지 않는다).

## 6. 남은 위험

- 정규식·어휘 기반 가드는 여전히 가드레일이지 격리가 아니다. 변수·별칭·xargs·인코딩된 스크립트로 우회 가능하다.
  실제 경계는 호스트 권한이다(각 훅 헤더에 명시).
- phase-gate 잔여 항목(4절 1~5)은 "증거 없이 통과" 경로이므로 다음 Phase에서 우선 처리해야 한다.
- Windows에서 훅 1회 25초는 개발 루프 비용이다. Linux CI와의 격차를 문서화했고, 로컬 필터로 완화했다.

## 부록 A. 문서 경로 참조 11건 분류

| 참조 | 판정 |
|------|------|
| `scripts/check-pstack-docs.mjs`, `scripts/generate-pstack-harness-trees.mjs`, `scripts/validate-plugins.mjs`, `skills/advisor/SKILL.md`, `skills/principle-prove-it-works/SKILL.md` | 외부 저장소(cursor/plugins) URL 안의 경로 — 오탐 |
| `skills/ponytail/SKILL.md` | 상류 저장소의 파일 배치를 설명한 표 — 로컬 스킬 주장은 아니지만 문구가 모호 |
| `skills/xxx/SKILL.md` | 문서 템플릿 자리표시자 — 오탐 |
| `scripts/paired-evaluation` | 확장자 없는 `require()` 예제 — 의도된 표기 |
| `scripts/tests`, `tests/.claude`, `tests/CI` | 산문 조각 — 오탐 |
