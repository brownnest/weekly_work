# weekly_work — 경영관리본부 주간업무·일정관리 앱

기준 문서는 `PRD_stages.md`(기능·권한·단계·인수 기준)다. 진행 현황: **1~7단계 인수 완료(docs/qa/stage1~7_report.md, 3.5단계 stage3b_report.md) → 8단계 회사 서버 이전은 외부 조건 대기**(`docs/migration_readiness.md` (f): 사용자 업무 규칙 결정·첫 커밋·로고, IT 운영 인증·서버 구성·운영 설정값). 7단계 실행표·미결 취합은 `docs/stage7_spec.md`.

## 커밋 (사용자가 요청할 때만)

- 원격 `origin` = https://github.com/brownnest/weekly_work (비공개, main). 2026-11-26 첫 구축 커밋 `069b8e8` 푸시. 사용자가 말하기 전에는 커밋·푸시하지 않는다.
- 커밋 시 루트 원본 `banner.png`를 반드시 포함한다(사용자 지시). `PRD.md` 삭제는 `PRD_stages.md`로 대체된 것이다.
- 커밋 전에 `node qa/stage1_git_leak_check.mjs`로 실명·회사 이메일 유입이 0건인지 확인한다. 루트 `조직도.png`는 커밋하지 않는다(사용자 지시, `.gitignore`).

## 기술 구성

- Node.js 24 + Express 5(유일한 의존성) + Node 내장 `node:sqlite` (`data/app.db`, schema_version 8)
- 화면: `public/` 정적 HTML·CSS·바닐라 JS, 해시 라우팅, 빌드 없음, 외부 CDN 금지(사내망 이전 대비)
- 배너: 원본 `banner.png`(사용자 제공, 수정 금지) → 화면은 가로형 `public/img/banner-wide(@2x).jpg` + 인물 장면 `banner-scene(@2x).jpg`. 핵심가치 문구·alt는 `public/js/core-values.js` 한 곳에서 관리
- 테스트: Node 내장 `node:test` (`test/`), 임시 DB·PORT=0으로 실제 서버를 띄워 검사
- 단계별 API 계약: `docs/api_contract_stage1.md`, `docs/api_contract_stage2.md`, `stage3.md`, `stage3b.md`, `stage4.md`, `stage5.md`, `stage6.md` (뒤 문서가 앞 문서를 갱신)

## 실행·검증 명령 (PowerShell, 실제 확인함)

```powershell
npm install
npm start          # http://127.0.0.1:3000 — 빈 DB면 data\virtual_employees.md 가상 계정 11명 자동 시드(dev 전용)
npm test           # 254개 통과 (2026-11-26)
npm run db:migrate # dev DB를 데이터 보존하며 최신 스키마로(v5 이상, 서버 기동 시에도 자동)
npm run db:reset   # dev DB 삭제 후 재생성·재시드 (서버 종료 후, 스키마 버전 오류 시)
npm run seed       # 가상 계정 재반영(email 기준, user_id 유지, 명단에 없는 계정 자동 중지)
npm run import:check -- employee_list.md   # 명단 검증만, DB 쓰기 없음, 건수·user_id만 출력
$env:FAKE_NOW='2026-11-28T10:00:00+09:00'; npm start   # dev 전용 현재 시각 고정(주말·연말 확인)
node qa/stage1_api.mjs; node qa/stage1_roster.mjs; node qa/stage1_ui.mjs   # 1단계 QA 회귀
node qa/stage2_api.mjs; node qa/stage2_ui.mjs                              # 2단계 QA (화면은 Chrome 필요)
node qa/stage3_api.mjs; node qa/stage3_ui.mjs                              # 3단계 QA
node qa/stage3b_api.mjs; node qa/stage3b_ui.mjs                            # 3.5단계 QA(필터·확정), 추가: node qa/stage3b_addchg_ui.mjs
node qa/stage4_api.mjs; node qa/stage4_ui.mjs                              # 4단계 QA(실적 생성·이월·Drop)
node qa/stage5_api.mjs; node qa/stage5_ui.mjs                              # 5단계 QA(코멘트)
node qa/stage6_api.mjs; node qa/stage6_ui.mjs                              # 6단계 QA(일정·반복·CFO 권한)
node qa/stage7_api.mjs; node qa/stage7_flow_ui.mjs; node qa/stage7_routes_ui.mjs; node qa/stage7_ops.mjs   # 7단계 통합(흐름·전 경로·운영)
```

- `AUTH_MODE=dev`(기본)는 루프백 HOST에서만 기동되고, `/api/dev/*`(가상 계정 전환 로그인)와 빈 DB 자동 시드·FAKE_NOW도 dev에서만 동작한다. 운영 로그인은 8단계에서 결정.
- 환경 변수: `PORT`(3000) `HOST`(127.0.0.1) `DB_PATH` `AUTH_MODE`(dev) `SEED_FILE` `SESSION_TTL_HOURS` `COOKIE_SECURE` `FAKE_NOW`
- 주차는 서버(`server/weeks.js`)가 KST(UTC+9 고정)로 계산한다. 화면은 브라우저 시계 대신 서버의 `today_kst`·`week`를 쓴다.
- 스키마 변경은 v5부터 **데이터 보존 마이그레이션**(`server/db.js` `migrateSchema`, 트랜잭션, 테스트 `test/migration.test.js` + `test/fixtures/schema_vN.js`)으로 한다. 사용자 dev 데이터를 지우는 `db:reset`을 마음대로 쓰지 않는다.
- 서버 재시작·`db:reset` 전 주의: 백그라운드 `npm start`를 멈춰도 자식 `node server/index.js`가 남아 3000 포트와 DB를 잡고 있을 수 있다(EPERM). `Get-NetTCPConnection -LocalPort 3000`으로 PID를 찾아 CommandLine이 `server/index.js`인지 확인한 뒤 `Stop-Process`.
- QA 화면 스크립트는 Chrome과 3000 포트 서버가 필요하다. 결과물(`qa/out/`)은 Git 제외.

## 단계별 작업 방식

1. 메인 세션이 PRD의 해당 단계를 읽고 작업을 배분한다 (`.claude/agents/`).
2. `product-planner`: PRD 갱신과 `docs/stageN_spec.md`(규칙·쟁점·인수 시나리오). 사용자 결정이 필요한 쟁점은 임의로 확정하지 않는다.
3. 메인 세션이 API 계약(`docs/api_contract_stageN.md`)을 먼저 정하고, `backend-developer`(`server/ scripts/ test/ data/ package.json README.md`)와 `frontend-developer`(`public/`)가 파일 소유를 나눠 병행 구현한다.
4. `qa-reviewer`가 제품 코드를 고치지 않고 독립 검증 → `docs/qa/stageN_report.md`, 스크립트 `qa/`. 결함은 담당 개발자가 고치고 같은 조건으로 재검증한다.
5. 1~7단계는 로컬·가상 계정으로만 진행한다. 8단계(회사 서버 이전)는 7단계 인수 기준을 모두 통과한 뒤에 한다.

## 반드시 지킬 규칙

- **실제 직원 명단(`employee_list.md`)의 이름·이메일을 소스·테스트·문서·로그·커밋에 넣지 않는다.** 이 파일은 `.gitignore`로 제외되어 있다. 로컬 개발·테스트는 `data/virtual_employees.md`(@example.com 가상 계정)만 쓰며, 실제 명단을 로컬 dev DB에 반영하지 않는다.
- 조직도 하단 숫자는 인원수일 뿐이다. 직원을 업무 그룹에 배정하거나 권한 근거로 쓰지 않는다. 업무 그룹(등록 시 선택값)과 직원 소속팀은 별개다.
- 신원은 서버 세션의 user_id로만 판별한다. 화면이 보낸 이름·이메일·역할은 신뢰하지 않는다. 권한은 `server/permissions.js` 한 곳에서 계산하고, 모든 변경 API는 서버에서 다시 검사한다.

## 사용자 결정 사항 (2026-11-24)

- 명단의 `경영기획팀`은 `기획팀`과 같은 조직 → 가져오기에서 기획팀으로 매핑, 화면·DB는 `기획팀`만 사용
- CFO는 소속 `CFO`, 역할 `CFO`로 각각 표시
- 타 부서 계정은 생성·관리하지 않음 (역할은 member/leader/cfo). 명단에 없는 계정은 자동 중지(삭제 안 함), 사용 여부 열이 없으면 명단에 있는 계정은 사용
- (2026-11-25 변경) 코멘트 조회는 역할·소속 무관: 업무를 열람할 수 있는 모든 로그인 임직원이 그 업무의 코멘트 전체를 본다(comment_view_scope 모두 `all`). 작성은 모두, 수정·삭제는 작성자 본인만
- 모든 웹페이지 상단에 사용자 제공 배너(자유 · 소통 · 행복) 표시

- (3차) 회사명 원익피앤이, `자유 · 소통 · 행복`은 공식 핵심가치. 배너는 잘라내지 않고 전체 축소 표시, 배너 속 기둥 회사 사인은 (2026-11-26 사용자 지시로) 원익 로고까지 지우고 나무 벽으로 메움(`public/img/banner*.jpg`, 로고 없음). 로고는 원익그룹 공식 CI(`public/img/wonik-logo.svg`, 경로는 `public/js/core-values.js`의 `BRAND` 한 곳) + '원익피앤이' 텍스트
- (4차, 화면 배치) 배너는 데스크톱 약 160px 가로형·콘텐츠 폭 전체, 모바일은 폭 비례 높이. 핵심가치 띠와 앱 바(로고·제목) 삭제, 사용자 칩은 (4단계 G6에서) 제거됨 — 계정 전환은 #/login. 본문 좌우 여백 각 4%, 실적·계획 카드 1:1. 검증: `docs/qa/layout_report.md`, `node qa/layout_after_check.mjs`
- (3.5단계, 2026-11-25) 저장=확정(녹색, 원등록자만, 서버 403 `CONFIRM_FORBIDDEN`), 임시저장=작성중(회색). 동료가 확정 업무 내용을 바꿔 임시저장하면 작성중. 팀 현황 그룹 필터(URL `group`, 주차 변경 시 유지), 저장 후 해당 팀·주차·그룹으로 복귀. 사이드바는 세 팀 링크만(홈은 배너 클릭). 상단 박스 순서: 팀 제목→그룹 필터→보고일→이번 주 배지, 오른쪽에 주차 버튼·날짜. 현황 목록과 작성·수정 화면의 등록자 칸은 이름만(상세는 이름 · 소속)
- (4단계, 2026-11-25, `api_contract_stage4.md` G절) 실적 생성은 상세의 `실적 생성` 버튼(plan R → actual R+7, 작성중). 이월은 상세 버튼이 아니라 **차주 계획 작성 화면의 `이월할 전주 업무` 드롭다운**(`직접 입력` 기본)에서만: 후보는 같은 팀·본인 최초 등록·바로 앞 주 대상(actual R, plan R-7)·삭제/Drop 제외. 선택 시 업무명·주요 내용만 채움(그룹 미복사, 예정일은 폼 값), 임시저장/저장 때만 생성(`POST /api/tasks` + `carry_from_task_id`, 옛 `/carry` 엔드포인트 없음). 계획과 그 계획에서 만든 실적은 같은 계보(`carry_key`) → 같은 주차 이월 계획 1건(409 `DUPLICATE_DERIVED`). Drop은 이월 항목에만, 항목 단위. 계보 키는 사람 무관(O4-1 현행 유지)
- (5단계) 코멘트: 본문 1~1000자, 소프트 삭제, 업무 상태·version에 영향 없음, 남의 코멘트 수정·삭제는 팀장·CFO도 403 `COMMENT_FORBIDDEN`. 409 충돌 시 화면은 `최신 불러오기`를 눌렀을 때만 version 갱신(입력 보존). 작성 시각은 앱 시계(FAKE_NOW 반영)
- (6단계, 2026-11-26, `api_contract_stage6.md`, F절 우선) 일정: 조회는 모두, 팀 캘린더 변경은 팀원·팀장(전 팀), CFO 캘린더 변경은 CFO만(`canEditCalendar`). calendar_id 등록 후 변경 불가. 반복 = 없음·매일·매주(시작 요일)·매월(시작 일, 없는 달 건너뜀) × 종료 없음·종료일(5년 이내)·횟수(1~500). 회차 식별 = event_id + 원래 시작일. '이 일정만' 수정·삭제는 회차 예외(시리즈와 다른 필드만 저장), '반복 일정 전체' 수정은 예외 보존 — 규칙 변경으로 사라지는 예외가 있으면 409 `EXCEPTIONS_WILL_BE_REMOVED` 경고 후 확인 시 소프트 삭제(되돌려도 미부활). 시리즈 version 하나로 잠금. 시간 일정 종료는 배타, 날짜 계산은 정수 일수(`server/recurrence.js`), 화면도 `new Date()` 시간대 변환 금지
- (7단계, 2026-11-26) dev에서는 seed·db:reset·자동 시드가 `@example.com`이 아닌 명단을 거부(`server/roster.js` `nonVirtualRowCount`). 명단 반영으로 중지돼도 세션은 미들웨어가 정리 → 첫 요청 403 `ACCOUNT_INACTIVE`, 이후 401(R-06). 화면 DOM 자식 추가는 null을 거르는 `put()`/`add()`만 사용(직접 `replaceChildren`/`append` 금지). 실제 명단 확인은 `DB_PATH`를 없는 경로로 두고 `import:check` 건수 출력만(19건·오류 0·동명이인 0)
- 테스트의 자식 프로세스 환경은 `test/helpers.js`의 `childEnv()`로만 만든다(셸 환경 변수 유입 금지)

## 미결 사항

- 원익피앤이 전용 로고 파일 입수 시 `public/img/wonik-logo.svg` 교체(배너에는 로고 없음) (wonikpne.com은 작업 환경에서 접속 차단)
- I-07 이메일 변경 시 동일 계정 유지 절차 (8단계)
- 사용자 결정 대기(결정 전까지 현행 유지, 임의 확정 금지):
  - Q5-01 동명이인 표시 — 현재 이름만. 권고: 같은 이름이 있을 때만 이름 뒤 소속 병기
  - 수정 화면 메타 줄 `원등록자 김재무 · 재무팀`도 이름만으로 바꿀지
  - 상세 화면 직접 확정 버튼 추가 여부, 원등록자 중지 시 대리 확정 여부
  - 6단계 Q6-01~04·07 (반복 횟수 500·종료일 5년·회차 길이 상한, 등록 후 캘린더 변경 불가, 시리즈 단일 version 잠금, 입력 한도 제목·장소 100자·설명 1000자·참석자 30명) — 계약 값으로 구현됨, 확인 대기. Q6-11 일정 동명이인은 Q5-01을 따름
- 미검증으로 남은 것: 타 부서 임직원의 코멘트 조회(계정 없음, 결정 I-03), 다른 CFO 계정의 CFO 일정 수정(CFO 계정 1개). comment_id 간격 등 7단계 취합 항목은 각 `docs/qa/stageN_report.md` 참조
