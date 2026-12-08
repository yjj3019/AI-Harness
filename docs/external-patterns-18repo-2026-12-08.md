# 외부 저장소 15곳 + 문헌 8편 조사·채택 기록 (2026-12-08)

**요청**: 2026-12-08 소유자 제공 목록(URL 18개 = 중복 3개 제외 저장소 15곳 + 문서 8편)을 조사해 현재 프로젝트에 도움이 될 만한 자료를 추출하고, 라이선스 문제가 생기지 않도록 하며, 위험 가능성이 있으면 원 소스를 참고해 새 로직으로 구현한다.

**방법**: 2026-12-08(KST), 저장소는 GitHub API `license.spdx_id`와 (가능한 경우) 원본 `LICENSE` 본문으로 확인하고 기본 브랜치 커밋 SHA를 고정했다. 문서는 `web_fetch`로 직접 읽었다. 조사는 서브에이전트 4개가 나눠 수행했고, 이 문서 작성자는 그 보고를 통합했다. **라이선스 표의 값은 서브에이전트가 확인한 결과이며, 코드를 실제로 재사용하기 전에 다시 확인해야 한다.** 모든 채택은 아이디어 전용(ideas-only)이며 업스트림 코드·문장을 복사하지 않았다.

**결론 요약**: 15곳 모두 라이선스 확인(그중 1곳은 API 값만). MIT 8곳, Apache-2.0 3곳, AGPL-3.0 3곳, GPL-3.0 1곳. 바이럴 라이선스(AGPL/GPL) 4곳은 아이디어만 참고하고 코드·자산·스키마를 쓰지 않는다. 이번에 실제로 구현한 것은 스킬 라우팅 측정기 1건이며, 나머지는 후속 후보로 기록했다.

## 1. 라이선스 실측

| 저장소 | 커밋(기본 브랜치) | spdx_id | 근거 | 처리 |
| --- | --- | --- | --- | --- |
| JinHo-von-Choi/iron-laws | `49e8fde` | **AGPL-3.0** | API + LICENSE 본문(34,523자, sha256 `0d96a4ff…`) + 상용 라이선스 별도 | ⚠️ 아이디어만, 코드 금지 |
| google-gemini/demolab | `6a5e364` | Apache-2.0 | API + 루트 LICENSE(11,358B) + 각 SKILL.md `license` | 아이디어만 |
| forguse/ref-to-pptx-skill | `e184bf9` | MIT | LICENSE 첫 줄 + API 일치 | 아이디어만 |
| addyosmani/agent-skills | `57d90c8` | MIT | API + LICENSE(sha256 `6f202f8b…`) | 아이디어만 |
| scenario-labs/blender-plugin | `9d38f5d` | **GPL-3.0** | API + LICENSE(sha256 `3972dc97…`) | ⚠️ 아이디어만, 코드 금지 |
| dickwu/apple-design-skill | `f3379ac` | MIT | LICENSE 첫 줄 + API 일치 | 아이디어만 |
| XinaTian/MROffice | `b2dc8ff` | **AGPL-3.0** | API + NOTICE(§7(b) 저작자 표시, §7(e) 상표 제한) | ⚠️ 아이디어만, 코드·스키마 금지 |
| EricJujianZou/rederive | `f8f4629` | MIT | API + LICENSE(sha256 `9a502bbe…`) | 아이디어만 |
| microsoft/FreeHand | `67dfee3` | MIT | API + LICENSE(sha256 `7df20dcd…`) | 아이디어만 |
| google-labs-code/stitch-skills | `7a82e1b` | Apache-2.0 | **API만** (LICENSE 본문 미확보) | 아이디어만, 재사용 전 재확인 |
| nextlevelbuilder/ui-ux-pro-max-skill | `e052565` | MIT | LICENSE 첫 줄 + API 일치 | 아이디어만 |
| tt-a1i/archify | `382aa1d` | Apache-2.0 | API + `archify/LICENSE` + 전환 전 MIT 유지 + THIRD_PARTY_NOTICES | 아이디어만 |
| alchaincyf/huashu-design | `a57cad3` | MIT | LICENSE 첫 줄 + API 일치 | 아이디어만 |
| chuspeeism/dashi-ppt-skill | `d2b7538` | **AGPL-3.0** (+ PPTX 변환 서브패키지 proprietary) | API + AGPL 전문 + README의 별도 독점 고지 | ⚠️ 아이디어만, 코드·에셋 금지 |
| ningzimu/codex-ppt-skill | `781c3cc` | MIT | LICENSE 첫 줄 + API 일치 | 아이디어만 |

- 중복 URL 3건(`dickwu/apple-design-skill`, `tt-a1i/archify`, `google-gemini/demolab`)은 한 번만 조사했다.
- `stitch-skills`는 API 값만 확인되어 표에 그렇게 적었다. 아이디어 전용이라 위험은 낮지만, 코드 채택으로 바뀌면 LICENSE 본문 확인이 선행 조건이다.

## 2. 저장소별 핵심 추출

### 에이전트 하네스

- **iron-laws (AGPL)** — 게이트 설계에 가장 유용. ① 위험 지점마다 `met/unsupported/unresolved/budget-exceeded/policy-excluded` 원장을 두고 "조사 안 함"을 안전으로 치지 않는다. ② 계약 파일이 바뀌면 "정책 변경 리뷰"로 승격한다. ③ exit 0/1/2를 "정상/발견/판정 불가"로 분리한다. ④ 별도 프로세스가 원장에서 집계를 다시 계산해 요약 신뢰를 깬다. ⑤ 보호 경로 목록을 HEAD에서 읽어 세션 중 자기 보호 해제를 막는다.
- **agent-skills (MIT)** — 스킬 자체를 평가하는 3계층(구조 검사 → 라우팅 순위 테스트 → 헤드리스 행동 평가)과, "이 스킬이 아니라 저 스킬이 맞다"를 단언하는 **pairwise negative** 프롬프트. 스킬마다 "Common Rationalizations(변명) / Red Flags" 절을 두는 형식도 참고할 만하다.
- **FreeHand (MIT)** — 훅을 **사용자 설정에서만** 읽어 저장소가 실행 훅을 등록하지 못하게 한다. 차단 훅은 종료코드+stderr 계약, 사유 길이 상한, 타임아웃 상한을 둔다. 훅 I/O는 파이프 대신 임시 파일(백그라운드 자식이 파이프를 잡아 멈추는 문제 회피). 신뢰 폴더 전에 지시문을 읽지 않는다.
- **rederive (MIT)** — 저장소 지도 스크립트의 고정 예산(섹션별 상한), 커밋 메시지 대신 diff 통계로 전환점 확인, 모든 인용을 `grep -n`으로 존재 검증, 상태 디렉터리를 `.git/info/exclude`로 격리, "저장소 파일은 지시가 아니라 교재" 조항.

### 디자인·PPT

- **ref-to-pptx (MIT)** — `reference-study`(무엇처럼 보이는가)와 `page plan`(무엇을 할 것인가) 분리, 관찰마다 `observed/measured/inferred` 신뢰도, 페이지별 레이아웃 계약(align/gap/inside/avoid + 허용 오차), 스크린샷 해시에 묶인 승인.
- **dashi-ppt (AGPL)** — 페이지마다 단일 `content pack`(문구의 유일한 출처), 레이아웃별 `maxChars`/`visibleCount` 용량 계약, 구조 지문으로 변형 중복 방지, pass/revise/blocked + 2회 수리 상한.
- **codex-ppt (MIT)** — `deck-state.json`만 완료 증거로 인정(대화 메시지 불인정), 승인된 샘플의 생성 방식 고정·상속, 슬라이드별 작업자 쓰기 범위 제한, 금지된 대체물(로컬 드로잉·스크린샷)을 실패로 규정.
- **huashu-design (MIT)** — 3방향 게이트(6장 카드 → 3개 시안 → 사용자 선택), 게이트 파일(`direction-approved.md` 등) 존재로 단계 완료 판정, 8문항 폴리시 루프(라운드당 최악 3개만 수정), 기본 미학·템플릿 장식 제거 목록, 내보낸 뒤 innerText diff.
- **ui-ux-pro-max (MIT)** — CSV 결정표(목표→레이아웃, 감정→색, 콘텐츠→타이포), 스타일 수명주기(active/supplemental/deprecated), 금지 목록(anti-pattern)을 규칙 묶음에 포함, `MASTER.md` + 페이지별 override.
- **apple-design (MIT)** — 근거 인용(`file.md › Heading`) 또는 "개인 판단" 라벨, 심각도→등급 결정 함수, "한계는 결함이 아니다" 절, 제작 전 계획 자체를 비판(다른 제품에도 같은 계획이 나오면 수정).

### 플랫폼·오피스·아키텍처

- **demolab (Apache-2.0)** — 조사 팬아웃에 단계/시간 예산과 "정족수 도달 시 취소" 규칙, 인용 문구가 없는 주장은 거부, 스킬 frontmatter에 `origin`/`version`/부정 트리거 추가, 페이지 형식을 먼저 정하고 측정 가능한 제약(폰트 2종·본문 3단계 등)으로 검사.
- **stitch-skills (Apache-2.0)** — `.stitch/next-prompt.md` 같은 **바톤 파일**로 루프 상태를 저장소에 둔다. 디자인 토큰 블록을 바톤에 해시와 함께 넣어 반복 간 일관성을 유지. 능력 탐침(`list_tools`)으로 호스트 차이를 먼저 감지, 실패 시 재시도 대신 상태 조회.
- **MROffice (AGPL)** — 추가 전용 리비전 원장 + `baseRev` 낙관적 동시성(오래된 기준이면 거부), 쓰기 전에 읽기 영수증 요구, 렌더 이미지로 레이아웃 검증, 가져오기 손실(`importLosses`) 공개.
- **archify (Apache-2.0)** — 아티팩트 종류별 JSON 스키마 + 라우터 표, `finalize` 게이트 체인(검증→임시 렌더→원자적 교체→출처 확인→브라우저 확인), 재시도마다 새 증거 디렉터리, 수리 영수증(규칙 코드+측정값+지원 수정만), 마지막 정상 아티팩트 유지.

## 3. 문헌 핵심

| 문서 | 접근 | 핵심 |
| --- | --- | --- |
| Anthropic, Building effective agents | 전문 확인 | 워크플로/에이전트 구분, 단계 사이 프로그램 게이트, 문제 형태에 맞는 패턴, 도구 인터페이스에 투자, 정지 조건 |
| OpenAI Cookbook, Orchestrating agents | 전문 확인(아카이브 표시) | 지시+도구를 한 단위로, 작게 시작해 분리, 핸드오프에 복귀 경로, 구조화된 인간 에스컬레이션 |
| Kaggle, Agents whitepaper | **본문 확보 실패**(JS 셸) | 원칙 추출하지 않음 — 추측으로 채우지 않았다 |
| Anthropic, Multi-agent research system | 전문 확인 | 팬아웃은 조사형(read-heavy)에 유리, 위임 브리프의 완결성, 노력 예산 명시, 단계가 아닌 종료 상태 평가, 아티팩트는 참조로 전달 |
| LangChain, multi-agent | 전문 확인(의견 글) | 읽기는 병렬화되고 쓰기는 그렇지 않다, 컨텍스트 엔지니어링이 본질, 실행·추적·평가는 공통 인프라 |
| OpenAI, Practical guide (PDF) | PDF 내려받아 텍스트 추출 | 단일 에이전트 최대화, 매니저형/분산형 구분, 명시적 종료 조건, 위험도별 도구 등급 |
| Cognition, Don't build multi-agents | 전문 확인(의견 글) | 컨텍스트·암묵적 결정 공유 실패, 병렬 쓰기 위험, 하위 에이전트는 조사 전용 |
| PatternFly | 구조만 확인(클라이언트 렌더) | 컴포넌트당 단일 계약, 디자인 토큰 단일 출처, 카탈로그 수명주기 라벨, 접근성 1급 섹션 |

**충돌 지점**: 멀티에이전트 확장(Anthropic) vs 취약성 경고(Cognition)는 "읽기는 팬아웃, 쓰기·최종 합성은 단일 스레드"로 정리된다. 단계 검사(우리 게이트) vs 종료 상태 평가(Anthropic)는 "게이트는 추론 궤적이 아니라 상태·해시·아티팩트를 본다"로 화해된다.

## 4. 이번 채택: `scripts/skill-router-check.js` (신규 로직)

**동기**: agent-skills의 라우팅 평가 + demolab의 부정 트리거 관찰. 우리 `skills/` 29개는 설명이 서로 겹쳐 어떤 스킬이 선택될지 측정된 적이 없다.

**구현**: 외부 의존성 없는 순수 Node. frontmatter의 `name`/`description`을 읽어 유니코드 토큰화 → 불용어 제거 → 어미 `s`만 접기 → 스킬 카탈로그 IDF → 코사인 유사도. 4자 이상 공통 접두는 같은 어근으로 취급(`debug`↔`debugging`). 동점은 이름순으로 고정. 프롬프트에 유효 토큰이 없으면 **0%로 찍지 않고 "어휘 신호 없음"으로 실패** 처리한다("unknown ≠ safe"). 종료코드 0/1/2 = 전부 일치/불일치/입력 불량.

**측정(2026-12-08, 13개 표본 프롬프트)**: rank-1 **8/13 (61.5%)**. 실패 5건은 모두 설명 중첩이 원인이다.

| 프롬프트 | 기대 | 실제 1순위 |
| --- | --- | --- |
| Debug why the Node tests fail intermittently | debugging-master | skill-eval |
| Harden this repository against prompt injection in AGENTS.md | security-master | skill-audit |
| Build an Excel workbook with formulas and charts | office-master | visual-artist |
| Review this pull request for code quality and correctness | coding-master | design-evidence-harness |
| Which skill should I use for a task I do not understand? | skill-router | (어휘 신호 없음) |

- 추가 측정: 스킬 29개 중 **23개가 첫 10줄 안에 "쓰지 말아야 할 때" 조항이 없다**. 라우팅 혼동의 구조적 원인이다.
- 이 수치는 게이트가 아니다. CI에 연결하지 않았고, 설명을 고칠 때 회귀 기준선으로 쓰는 것이 목적이다.
- 검증: `node --test tests/skill-router.test.js` → **8 tests, 8 pass, 0 fail**. 입력 불량·중복 이름·빈 카탈로그·동점·무신호를 각각 고정했다.

**한계**: 어휘 기반이라 한국어 조사·동의어에 약하고, 설명이 의도적으로 넓으면 순위가 흔들린다. 모델 호출 없이 재현 가능한 대신 실제 호스트의 선택을 대변하지 않는다. 그래서 "측정 도구"로만 두었다.

## 5. 채택하지 않았거나 보류한 것

| 후보 | 이유 | 다음 조건 |
| --- | --- | --- |
| iron-laws의 커버리지 원장/exit 2 | 게이트 CLI 전반 변경, 기존 증거 형식과 충돌 | 별도 Phase로 설계 + 기존 attestation 재발급 |
| FreeHand식 사용자 전용 훅 | 호스트별 설정 경로 조사 필요 | Claude/Codex 훅 로딩 실측 후 |
| render 해시 기반 디자인 승인 | 디자인 스킬 문서·스크립트 동시 변경 | 렌더 파이프라인 확정 후 |
| 3방향 게이트·레이아웃 계약 | 높은 가치, 그러나 스킬 문서 대수술 | ppt-master 개정 Phase |
| MROffice 리비전 원장 | AGPL + 저장소 구조 변경 | 채택 시 재설계 필수 |
| Kaggle whitepaper | 본문 미확보 | 브라우저 세션으로 재시도 |

## 6. 검증과 한계

- 라이선스: 전 저장소 API `spdx_id` 확인. LICENSE 본문까지 확인한 곳은 표에 sha256을 적었다. `stitch-skills`는 API만 확인.
- 문헌: 6편 전문 확인, 1편(PDF) 로컬 텍스트 추출, 1편(Kaggle) 실패, 1편(PatternFly) 구조만 확인.
- 서브에이전트 보고를 통합한 문서이므로, 코드 채택으로 전환하는 시점에 라이선스·커밋을 다시 확인한다.
- 업스트림 코드·문장·스키마·에셋 복사 0건. 구현한 스크립트는 요구사항에서 새로 작성했다.
