# 경영관리본부 주간업무·일정관리 (weekly_work)

원익피앤이 경영관리본부(기획팀·재무팀·준법팀·CFO)의 주간 실적·계획과 월간 일정을 관리하는 사내 웹앱이다.
현재 상태: **1~6단계 구현 완료, 7단계(로컬 통합 검증과 이전 준비) 진행 중.** 운영(회사 서버) 이전은 8단계에서 한다.
요구사항은 `PRD_stages.md`, 단계별 API 계약은 `docs/api_contract_stage1.md`~`stage3.md`, `stage3b.md`, `stage4.md`, `stage5.md`, `stage6.md`(뒤 문서가 앞 문서를 갱신), 단계 규칙은 `docs/stageN_spec.md`, QA 결과는 `docs/qa/`에 있다.

## 단계별 기능 요약

| 단계 | 기능 |
|---|---|
| 1 | 가상 계정 전환 로그인(dev), 세션 user_id로만 사용자 식별, 권한표(`server/permissions.js` 한 곳), 명단 검증·반영(중지 계정 처리) |
| 2 | 첫 화면(월간 캘린더, 기본 재무팀), KST 주차 계산(보고일 = 금요일), 팀별 실적·계획 화면과 주차 이동 |
| 3 | 실적·계획 등록·수정·삭제(본부 팀원·팀장 공동 편집, CFO 조회만), 원등록자 고정, 낙관적 잠금(version), 소프트 삭제 |
| 3.5 | 저장 = 확정(원등록자 본인만, 403 `CONFIRM_FORBIDDEN`), 임시저장 = 작성중, 동료 수정 시 작성중 복귀, 그룹 필터 |
| 4 | 계획 → 실적 생성, 차주 계획 작성 화면에서 이월(같은 주 1건, DB 유니크 + 트랜잭션), 이월 업무 Drop |
| 5 | 업무별 코멘트(열람 가능한 모든 임직원이 전체 조회, 수정·삭제는 작성자 본인만) |
| 6 | 월간 일정(팀 캘린더 3개 + CFO 캘린더), 매일·매주·매월 반복, 회차 단위 수정·삭제 예외, 시리즈 수정·삭제 |

## 기술 구성

- **Node.js 24 이상**(`node:sqlite` 내장 모듈 사용, `package.json` `engines.node >=24`) + Express 5 — 런타임 의존성은 express 하나
- DB: Node 내장 `node:sqlite`, 파일 `data/app.db`(Git 제외), 현재 `schema_version` **8**
- 화면: `public/` 정적 HTML·CSS·바닐라 JS(빌드 없음, 외부 CDN 없음 — 사내망에서도 그대로 동작)
- 주차 계산: `server/weeks.js`(시간대 라이브러리 없이 UTC+9 고정, 서버 OS 시간대 무관)
- 테스트: Node 내장 `node:test`(`test/`), 임시 DB·임의 포트로 실제 서버를 띄워 검사

## 새 환경에서 시작하기 (PowerShell, Windows 기준)

준비물: Node.js 24 이상(`node -v`로 확인, npm 포함), Git. 인터넷은 `npm ci`(express 내려받기) 때만 필요하다. 실제 직원 명단은 필요 없다.

```powershell
git clone <저장소 주소> weekly_work
cd weekly_work
npm ci              # package-lock.json 그대로 설치 (npm install도 가능)
npm test            # 전체 자동 테스트 (임시 DB 사용, data/app.db를 건드리지 않음)
npm start           # http://127.0.0.1:3000 — 빈 DB면 data/app.db를 만들고 가상 계정 11명을 자동 시드
```

브라우저에서 `http://127.0.0.1:3000`을 연다. 로그인하지 않았으면 계정 선택 화면(`#/login`)이 열린다. 서버 종료는 그 창에서 `Ctrl+C`.

- **계정 전환**: 로그인한 뒤에도 주소창에 `http://127.0.0.1:3000/#/login`을 입력하면 계정 선택 화면이 열리고, 다른 가상 계정을 고르면 세션이 그 계정으로 바뀐다(화면에 별도 로그인 링크는 없음). 현재 계정은 `#/me`에서 확인한다.
- 다른 포트: `$env:PORT='3300'; npm start` (같은 창에서 다시 3000으로 쓰려면 `Remove-Item Env:PORT`)
- 새 환경 재현 기록(2026-11-26, Windows 11, Node 24.15.0, npm 11.17.0): Git 대상 파일만 빈 폴더에 복사 → `npm ci` 약 2초(취약점 0) → `npm test` 약 11초(전체 통과) → `PORT=3300`으로 `npm start` 약 2초 내 기동, `/api/health` 200, 가상 계정 11명(활성 10·중지 1) 자동 시드, 팀원 전환 로그인·`/api/me` 성공, 중지 계정 로그인 403 `ACCOUNT_INACTIVE`. 문서 외 추가 단계 없음.

### 가상 계정 (data/virtual_employees.md, 모두 가상 `@example.com`)

| user_id | 이름 | 소속 | 역할 | 상태 | 확인 용도 |
|---|---|---|---|---|---|
| 1 | 김재무 | 재무팀 | 본부 팀원 | 사용 | 팀원 기본 |
| 2 | 이재무장 | 재무팀 | 본부 팀장 | 사용 | 팀장(남의 업무 확정 불가) |
| 3 | 박기획 | 기획팀 | 본부 팀원 | 사용 | 다른 팀 동료 수정 |
| 4 | 최기획장 | 기획팀 | 본부 팀장 | 사용 | |
| 5 | 정준법 | 준법팀 | 본부 팀원 | 사용 | |
| 6 | 한준법장 | 준법팀 | 본부 팀장 | 사용 | |
| 7 | 오재무 | 재무팀 | 본부 팀원 | 사용 | 같은 팀 동료 |
| 8 | 홍길동 | 재무팀 | 본부 팀원 | 사용 | 동명이인(user_id로 구분) |
| 9 | 홍길동 | 기획팀 | 본부 팀원 | 사용 | 동명이인 |
| 10 | 강씨에프오 | CFO | CFO | 사용 | 업무 조회만, CFO 일정만 변경 |
| 11 | 서중지 | 재무팀 | 본부 팀원 | **중지** | 로그인·모든 요청 거부(403 `ACCOUNT_INACTIVE`) |

user_id는 빈 DB에 처음 시드할 때 위 순서로 매겨진다. 역할은 member(팀원)/leader(팀장)/cfo 세 가지이며 타 부서 계정은 만들지 않는다.

## 명령 모음

```powershell
npm start                 # 서버 기동. 기존 DB가 v5~v7이면 데이터 보존 자동 마이그레이션
npm test                  # 자동 테스트 254개 (2026-11-26 기준 전부 통과)
npm run db:migrate        # DB를 현재 스키마(v8)로 올림(데이터 보존). 서버를 먼저 종료
npm run db:reset          # 개발 DB 삭제 후 재생성 + 가상 계정 재시드. 서버를 먼저 종료, AUTH_MODE=dev 전용
npm run seed              # data/virtual_employees.md를 DB에 다시 반영(email 기준 upsert, user_id 유지, 명단에 없는 계정 자동 중지)
npm run import:check -- employee_list.md   # 명단 파일 검증만(dry-run, DB 쓰기 없음). 건수·행 번호·오류 유형·user_id만 출력
```

### 환경 변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `3000` | 서버 포트(`0`이면 임의 포트) |
| `HOST` | `127.0.0.1` | 바인딩 주소. `AUTH_MODE=dev`이면 루프백(`127.0.0.1`·`::1`·`localhost`)만 허용 |
| `DB_PATH` | `data/app.db` | SQLite 파일 경로 |
| `AUTH_MODE` | `dev` | `dev` = 가상 계정 전환 로그인. 그 밖의 값은 아래 '운영 모드 현황' 참고 |
| `SEED_FILE` | `data/virtual_employees.md` | 빈 DB 자동 시드·`db:reset`에 쓸 명단(dev에서는 `@example.com` 명단만 허용) |
| `SESSION_TTL_HOURS` | `12` | 세션 유효 시간 |
| `COOKIE_SECURE` | `0` | `1`이면 세션 쿠키에 Secure 속성(HTTPS 운영 시) |
| `FAKE_NOW` | (없음) | dev 전용 현재 시각 고정(주차·월 경계 확인용) |

PowerShell에서 설정한 `$env:` 값은 그 창이 닫힐 때까지 남는다. 확인이 끝나면 `Remove-Item Env:FAKE_NOW` 등으로 지운다.

### 기동 규칙

- `AUTH_MODE=dev`(기본값)이면 `HOST`는 루프백만 허용한다. 그 밖의 주소는 한국어 오류와 종료코드 1로 기동을 거부한다(우회 옵션 없음).
- 빈 DB에 가상 계정을 자동으로 넣는 것은 `AUTH_MODE=dev`일 때만이며, `SEED_FILE`에 `@example.com`이 아닌 행이 있으면 시드하지 않고 경고(`NON_VIRTUAL_ROSTER`)만 남긴다.
- DB 스키마 버전(`schema_meta.schema_version`, 현재 `8`)이 `5`·`6`·`7`이면 기동 시 데이터를 보존한 채 자동으로 8로 올린다(5→6→7→8 전 단계를 한 트랜잭션으로, 실패 시 원상태, 과거 중복 이월은 경고만 남기고 삭제하지 않음. 6→7은 `task_comments` 추가만, 7→8은 `calendar_events`·`calendar_event_exceptions` 추가만). `5` 미만이거나 알 수 없는 버전이면 기동하지 않고 `npm run db:reset` 안내를 출력한다.
- 포트가 이미 사용 중이면 `[error] 서버를 시작할 수 없습니다: EADDRINUSE … 포트 N을(를) 다른 프로세스가 사용 중입니다` 안내 후 종료코드 1.

### 주차 테스트용 현재 시각 고정 (FAKE_NOW, dev 전용)

```powershell
$env:FAKE_NOW='2026-11-28T10:00:00+09:00'; npm start   # 토요일 → 기본 주차 2026-11-27 보고
Remove-Item Env:FAKE_NOW
```

- 형식: `YYYY-MM-DD` 또는 시간대가 있는 ISO 시각(`+09:00`, `Z`). 시간대 없는 시각·잘못된 값은 기동 거부(종료코드 1).
- `AUTH_MODE`가 dev가 아니면 경고 후 무시한다.
- 서버 OS 시간대와 무관하게 KST로 계산한다(테스트는 `TZ=America/Los_Angeles` 등으로 확인).

## 테스트와 QA 스크립트

- `npm test`: 단위·통합 테스트 전체. 자식 프로세스 환경은 `test/helpers.js`의 `childEnv()`로만 만들어 셸에 남은 환경 변수가 섞이지 않는다.
- QA 회귀 스크립트(`qa/`, qa-reviewer 소유, 결과는 `qa/out/`·`docs/qa/`): 단계별 `node qa/stageN_api.mjs`(N = 1, 2, 3, 3b, 4, 5, 6), 화면 `node qa/stageN_ui.mjs`(Chrome 필요), 1단계 명단 `node qa/stage1_roster.mjs`, 3.5단계 추가 `node qa/stage3b_addchg_ui.mjs`, 배치 `node qa/layout_after_check.mjs`.
  - 대부분 3200번대 포트에 별도 DB로 서버를 띄우고, 일부(예: `stage6_api.mjs`의 스모크)는 3000 dev 서버가 떠 있어야 한다. 각 스크립트 머리 주석을 확인한다.

## 문제 해결

| 증상 | 원인·조치 |
|---|---|
| `EADDRINUSE` / 브라우저가 예전 화면을 보여 줌 | 이전에 띄운 서버가 3000 포트에 남아 있음. `Get-NetTCPConnection -LocalPort 3000 -State Listen \| Select-Object OwningProcess`로 PID 확인 후 `Stop-Process -Id <PID>`, 또는 `$env:PORT='3100'`으로 다른 포트 사용 |
| `npm run db:reset`이 `EPERM`/`EBUSY`로 실패 | 서버(또는 DB를 연 다른 프로그램)가 `data/app.db`를 잡고 있음. 서버를 종료하고 다시 실행 |
| 테스트 중 임시 폴더 정리 경고(`EPERM`·`ENOTEMPTY`) | Windows 백신·파일 핸들 지연. 경고만 남기고 테스트 결과에는 영향 없음 |
| `DB 스키마 버전이 맞지 않습니다` | v5 미만이거나 더 새 코드가 만든 DB. 로컬 DB는 가상 데이터뿐이므로 서버 종료 후 `npm run db:reset` |
| `AUTH_MODE=dev 상태에서는 루프백 주소…` | dev 모드에서 `HOST`를 `0.0.0.0` 등으로 지정함. 로컬 확인은 `127.0.0.1`만 사용 |
| `FAKE_NOW 형식이 올바르지 않습니다` | 시간대 없는 시각. `+09:00`을 붙이거나 날짜만 지정 |
| 주차·날짜가 예상과 다름 | 같은 창에 `FAKE_NOW`가 남아 있음. `Remove-Item Env:FAKE_NOW` 후 재시작 |
| 로그인 화면에 계정이 없음 | `AUTH_MODE`가 dev가 아니거나 `SEED_FILE`이 가상 명단이 아님. `npm run seed`로 가상 계정 반영 |

## 운영 모드 현황과 이전 전 미결 사항 (8단계)

**운영 인증은 아직 구현되지 않았다.** `AUTH_MODE`가 `dev`가 아닌 값(예: `prod`)일 때 현재 동작은 다음과 같다(테스트 `test/auth.test.js`·`test/startup.test.js`로 고정).

- 서버는 **기동한다**(루프백 제한 없음, 예: `HOST=0.0.0.0`도 기동). 기동 로그에 `AUTH_MODE=<값>`과 현재 계정 수를 표시한다.
- `/api/dev/accounts`·`/api/dev/login`은 **등록되지 않아 404**다. 다른 로그인 경로가 없으므로 `/api/health`(200, `{ ok, auth_mode }`)와 정적 화면 파일을 제외한 **모든 보호 API는 401 `UNAUTHENTICATED`** — 아무도 로그인할 수 없는 잠긴 상태(fail-closed)다.
- 빈 DB 자동 시드, `FAKE_NOW`(경고 후 무시), `npm run db:reset`(거부)은 동작하지 않는다. `npm run seed -- <명단>`은 dev가 아닐 때만 `@example.com` 외 명단을 반영한다(8단계 운영 계정 반영 경로).
- `AUTH_MODE` 값은 검증하지 않는다(`dev`가 아니면 모두 같은 잠긴 동작). 대소문자를 바꿔 쓴 `Dev`도 dev가 아니다.

8단계 전에 정할 일:

- 사내 인증 방식(SSO·사내 계정 등)과 `AUTH_MODE` 운영 값, 세션 쿠키 `COOKIE_SECURE=1`·HTTPS 구성
- 운영 서버 OS·Node 24 설치 가능 여부, 프로세스 관리(서비스 등록), DB 파일 위치·백업
- 실제 명단 반영: 운영 DB에서만 `npm run import:check` → `npm run seed -- <명단>` (가상 계정·테스트 데이터는 이전하지 않음)
- 이메일 변경 시 같은 계정 유지 절차(I-07)
- 원익피앤이 전용 로고 파일 입수 시 `public/img/wonik-logo.svg` 교체(배너에는 로고 없음)

보안 점검(2026-11-26): `npm audit` 취약점 0건(express 5.3.0 외 런타임 의존성 없음). 세션 토큰은 DB에 SHA-256 해시로만 저장, 쿠키 HttpOnly·SameSite=Lax. 서버 로그는 건수·user_id·코드만 출력하고 이름·이메일·토큰을 남기지 않는다(예외: dev 전용 `/api/dev/accounts` 응답에 가상 계정 이메일 포함). 500 오류 응답은 `INTERNAL_ERROR` 코드만 돌려주고 상세는 서버 콘솔에만 남긴다.

## 주차 규칙 (KST, UTC+9 고정)

주는 월~일, 보고일은 그 주 금요일. 실적 = 그 주 월~금, 계획 = 다음 주 월~금. 오늘이 어느 요일이든 보고일 = 같은 주 월요일 + 4일(토·일은 직전 금요일, 월요일 00:00 KST에 새 주차).
범위 label은 시작·종료 연도가 다를 때만 양쪽에 연도 표기(`2026/12/28(월) ~ 2027/01/01(금)`).

## 업무 저장 규칙 (3단계, server/tasks.js)

- 테이블 `weekly_tasks`(현재 스키마 v8 기준. 3.5단계에 `confirmed_by`·`confirmed_at`, 4단계에 `source_task_id`·`source_action`·`is_dropped`, 4단계 G(v6)에 `carry_key` 추가). 시각은 UTC ISO로 저장하고 응답은 KST(`+09:00`).
- 등록·수정·삭제는 본부 팀원·팀장만(전 팀, 다른 등록자 항목 포함). CFO는 조회만(403 `FORBIDDEN`). 판정은 `server/permissions.js`의 `can(user, 'task_edit' | 'task_create' | 'task_delete')` 한 곳.
- 원등록자(`created_by`)는 세션 사용자로 기록하고 이후 바꿀 수 없다(DB 트리거로도 차단). 본문의 `created_by`·`updated_by`·`status`·`version`(POST)·이름·이메일 등은 무시한다.
- 검증: 업무명 NFC → trim 후 1~100자·한 줄, 그룹은 업무 팀의 그룹, 보고일은 금요일, 예정/완료일은 유효 날짜 또는 null, 주요 내용은 NFC + CRLF→LF 후 코드 포인트 300자 이하(앞뒤 공백 유지). 오류는 400 `VALIDATION_ERROR` + `error.fields`.
- PATCH 순서: 권한 403 → 존재 404 → version 누락·형식 400 → version 불일치 409(`error.current`에 최신 항목) → 입력 검증 400. 실제로 바뀐 값이 없으면 저장하지 않는다(version·updated_by·updated_at 그대로, 200). 바뀐 필드 판정은 `changedFields()`(4단계 작성중 복귀 규칙에 재사용).
- 동시 수정은 `UPDATE ... WHERE version = ?` 조건부 갱신으로 하나만 성공.
- 3.5단계 확정(`docs/api_contract_stage3b.md` C절): POST·PATCH 본문 `action` = `draft`(임시저장, 생략 시 기본) | `confirm`(저장 = 확정), 그 밖의 값은 400 `fields.action`.
  - 확정은 원등록자(`created_by` == 세션 user_id, 팀원·팀장)만. 판정은 `permissions.js`의 `canConfirmTask(user, task)`. 원등록자가 아닌 confirm은 403 `CONFIRM_FORBIDDEN`(아무것도 반영 안 함).
  - 원등록자 confirm: 필드 + `status=confirmed` + `confirmed_by/at`을 한 UPDATE로. 필드 변경이 없어도 확정. 이미 확정 + 변경 없음은 no-op.
  - 원등록자 draft: 필드 변경이 없어도 확정 → 작성중(`confirmed_by/at` NULL). 이미 작성중 + 변경 없음은 no-op.
  - 다른 사람 draft: 필드가 실제로 바뀔 때만 작성중으로(확정 해제), 아니면 no-op.
  - PATCH 순서: 403 `FORBIDDEN` → 404 → version 누락·형식/action 값 400 → 403 `CONFIRM_FORBIDDEN` → 409 → 입력 검증 400.
  - 응답 항목에 `confirmed_by`·`confirmed_at`·`can_confirm` 추가. DB CHECK로 `status='confirmed'` ⇔ 확정자 기록, 확정자 = 원등록자를 보장.
- DELETE는 `?version=` 필수, 소프트 삭제(`deleted_by`·`deleted_at` 기록). 삭제된 항목은 목록·단건 API 모두 404.

## 실적 생성·이월·Drop (4단계, docs/api_contract_stage4.md)

- `POST /api/tasks/:id/to-actual`(본문 무시): `plan`(보고일 R) → 같은 팀 `actual`(R+7). 복사 group_name·title·due_date·content. `actual` 원본은 400 `INVALID_SOURCE_KIND`.
  - 순서: 403 → 404(없음·삭제됨) → 400 `INVALID_SOURCE_KIND` → 409 `TASK_DROPPED`(`error.current`) → 409 `DUPLICATE_DERIVED`(`error.existing`). 유니크 인덱스 `ux_weekly_tasks_to_actual (source_task_id) WHERE deleted_at IS NULL AND source_action='to_actual'`.
- **이월(계약 G절)**: `POST /api/tasks/:id/carry`는 제거(404). 차주 계획 작성 화면에서 `POST /api/tasks` 본문에 `carry_from_task_id`(kind=plan만)를 넣어 만든다. 새 항목 필드는 요청 본문 값, `source_task_id`=원본, `source_action='carry'`, 상태는 `action`(임시저장/저장) 규칙 그대로.
  - 순서: 기존 POST 검증(403·400) → 400 `fields.carry_from_task_id`(형식·kind≠plan) → 404 `CARRY_SOURCE_NOT_FOUND`(없음·삭제) → 403 `CARRY_NOT_OWNER`(원본 created_by≠본인) → 400 `CARRY_TEAM_MISMATCH` → 400 `CARRY_WEEK_MISMATCH`(actual(R)·plan(R-7)만) → 409 `TASK_DROPPED` → 409 `DUPLICATE_DERIVED`(`error.existing`).
  - 후보 `GET /api/tasks/carry-candidates?team_id=T&report_date=R`: 본인이 최초 등록한 팀 T 항목 중 `actual`(R)·`plan`(R-7), 삭제·Drop 제외, plan 먼저·created_at 순, `existing_carry` 포함. 순서 403 → 400 team_id → 404 팀 → 400 report_date → 400 `INVALID_REPORT_DATE`.
  - 계보 키 `carry_key`: 원본이 plan이면 원본 id, 실적 생성으로 만든 actual이면 원 계획 id, 그 외 actual이면 원본 id (`carryKeyOf()`). 부분 유니크 인덱스 `ux_weekly_tasks_carry (carry_key, report_date) WHERE deleted_at IS NULL AND source_action='carry'` → 계획 P·실적 A 어느 경로로도 같은 주 이월 1건(동시 요청 포함, 위반은 409로 변환). 직접 입력은 제한 없음.
- 날짜는 `weeks.js` 일수 계산(연말·윤년 정확, 서버 TZ 무관). 원본은 바꾸지 않고 확정 이력·Drop은 복사하지 않는다.
- 권한: `can(user, task_to_actual | task_carry | task_drop)` = 업무 편집 권한(팀원·팀장). CFO·중지 403.
- 원본 삭제·Drop 재확인·중복 확인·삽입은 한 트랜잭션(BEGIN IMMEDIATE). 파생 항목을 삭제하면 다시 만들 수 있다.
- Drop: PATCH `is_dropped`(boolean). `true`는 `source_action=carry` 항목만(그 외 400 `fields.is_dropped`), 비이월 항목의 `false`는 변경 없음으로 무시. 값이 바뀌면 내용 변경으로 보고 3.5단계 상태 규칙 적용. DB CHECK로도 carry 외 Drop 차단.
- 응답 추가 필드: `is_dropped`, `source_action(_label)`, `source`(원본 삭제 시 `{ task_id, deleted: true }`), `derived`, `can_to_actual`, `can_drop` (`can_carry`는 G5로 제거).

## 명단 가져오기 규칙

- 표는 제목이 아니라 열 이름(`이름`, `회사 이메일(로그인 계정)`, `소속팀`, `앱 역할`, 선택 `사용 여부`)으로 찾는다.
- 팀원·팀장의 소속팀은 기획팀/재무팀/준법팀, CFO는 `CFO`. 팀명 별칭은 `server/roster.js`의 `TEAM_NAME_ALIASES` 한 곳에만 정의한다(현재 `경영기획팀` → `기획팀`). 그 밖의 팀명은 `UNKNOWN_TEAM` 오류.
- `앱 역할`이 `타 부서`이면 `UNSUPPORTED_ROLE` 오류(타 부서 계정은 만들지 않음).
- `사용 여부` 열은 선택이다. 없으면 명단에 있는 계정은 모두 `사용`.
- 오류가 하나라도 있으면 전체 미반영(종료코드 1).
- 반영 시 DB에 있으나 명단에 없는 계정은 `is_active=0`으로 자동 중지한다(계정·과거 기록은 삭제하지 않음). `사용 여부`를 `중지`로 바꾼 계정도 같다. 세션은 반영 시 지우지 않고, 인증 미들웨어가 매 요청 DB의 `is_active`를 확인해 로그인 중이던 사용자의 첫 요청에 403 `ACCOUNT_INACTIVE`(사용 중지 안내)를 돌려주며 세션을 삭제한다(이후 401). 중지 → 사용으로 복구할 때는 이전 세션을 삭제해 다시 로그인하게 한다. 출력은 건수와 user_id만: `명단에 없어 중지한 계정 N건: user_id …` (이미 중지 상태였던 계정은 별도 줄).
- `npm run import:check`는 DB에 쓰지 않고 `DB_PATH`(기본 `data/app.db`)를 읽기 전용으로 열어 `명단에 없어 중지 예정 N건: user_id …`로 보고한다. DB 파일이 없으면 비교 생략. 이어서 유효 행 기준 요약 건수를 출력한다: 팀별(기획팀·재무팀·준법팀·CFO), 별칭(`경영기획팀`→`기획팀`) 매핑 행 수, 같은 이름(NFC·앞뒤 공백 제거 후 동일)이 2행 이상인 이름의 개수와 그 행 수(이름 자체는 출력하지 않음).
- 이메일 비교는 대소문자·앞뒤 공백 무시. 실제 명단은 로컬 개발 DB에 반영하지 않는다.
- 안전장치(7단계): `AUTH_MODE=dev`(기본)에서는 `npm run seed`·`npm run db:reset`·빈 DB 자동 시드가 `@example.com`이 아닌 행이 하나라도 있는 명단을 거부한다(건수만 출력, DB 미변경). 실제 명단은 `import:check`로 검증만 한다.

## Git 제외

`employee_list.md`(실제 명단), `data/*.db`(·`-wal`·`-shm`), `.env*`, `node_modules/`, `qa/out/`, `.claude/settings.local.json` — `.gitignore` 참고. 원본 `banner.png`와 `data/virtual_employees.md`는 Git에 포함한다.

## 업무별 코멘트 (5단계, docs/api_contract_stage5.md, server/comments.js)

- 테이블 `task_comments`(v7에서 추가): comment_id, task_id, body(1~1000자 CHECK), version, created_by·created_at·task_id(불변 트리거 `trg_task_comments_creator_immutable`), updated_at, deleted_by/at(소프트 삭제). 인덱스 (task_id, created_at).
- `GET /api/tasks/:id/comments` → `{ task_id, comments, visible_count, scope }`(삭제되지 않은 코멘트 전체, created_at·comment_id 오름차순, scope는 모든 역할 `"all"`). `POST` 같은 경로 `{ body }` → 201. `PATCH /api/comments/:id` `{ body, version }`, `DELETE /api/comments/:id?version=N` → 204.
- 조회 정책(계약 F절, 사용자 결정 2026-11-25 — 이전 역할별 범위 C5-02·C5-09 대체): 업무를 열람할 수 있는 모든 로그인 임직원(팀원·팀장·CFO)이 그 업무의 삭제되지 않은 코멘트 전체를 본다. 원등록자 관계·작성자·등록 팀 페이지·소속은 조건이 아니다. 판정은 `server/permissions.js` 한 곳(`COMMENT_SCOPE_RULES` = none|all, `canViewComment()`·`commentVisibilitySql()` = 활성 로그인 사용자 여부), `capabilities.comment_view_scope`도 모든 역할 `"all"`. 스키마 변경·데이터 변경 없음.
- 순서: POST 404 `TASK_NOT_FOUND`(없음·삭제) → 400. PATCH·DELETE 404 `COMMENT_NOT_FOUND`(없음·삭제·형식 오류·업무 삭제) → 403 `COMMENT_FORBIDDEN`(작성자 아님 — 남의 코멘트는 팀장·CFO 포함 403) → 400 version → 409 `VERSION_CONFLICT`(`error.current`) → 400 `fields.body`. 중지 계정 403 `ACCOUNT_INACTIVE`, 미로그인 401.
- 본문: NFC → CRLF/CR→LF → trim 후 1~1000 코드 포인트, 줄바꿈·탭 외 제어 문자 400. 정규화 후 같은 값 PATCH는 no-op(version·updated_at 유지).
- 시각은 앱 시계(dev FAKE_NOW 반영)로 기록, 응답 `created_at`(KST ISO)·`created_date`(KST YYYY-MM-DD)·`updated_at`.
- 코멘트 작업은 업무의 status·version·updated_*·확정 기록을 바꾸지 않는다. 업무 응답(단건·팀 주간 목록)에 `comment_count`(삭제되지 않은 코멘트 전체 건수, 모든 계정 동일)를 추가했다.

## 월간 일정과 반복 회차 (6단계, docs/api_contract_stage6.md, server/events.js · server/recurrence.js)

- 테이블(v8에서 추가): `calendar_events`(시리즈 1행: calendar_id·제목·장소·설명·참석자 JSON·all_day·start/end date·time(KST 로컬 그대로)·rec_freq/end_type/until/count·version·created_*·updated_*·deleted_*, 인덱스 (calendar_id, start_date), calendar_id·created_by·created_at 불변 트리거) / `calendar_event_exceptions`(event_id + occurrence_date, kind `modified|cancelled`, 덮어쓴 필드만 값(NULL = 시리즈 값, 시간은 all_day IS NULL로 묶음), 부분 유니크 (event_id, occurrence_date) WHERE deleted_at IS NULL).
- 권한: 조회는 모든 활성 로그인 임직원. 변경은 `permissions.canEditCalendar(user, calendar_id)` 한 곳 — 팀 캘린더 = 팀원·팀장(전 팀, 남의 일정 포함), `cfo` = CFO만. `/api/calendars`의 `can_edit`도 같은 함수.
- 엔드포인트: `GET /api/calendars/:id/events?month=`(월과 겹치는 회차, `can_edit` 포함), `POST /api/calendars/:id/events`, `GET /api/events/:id?date=`, `PATCH /api/events/:id`(scope `series|occurrence`), `DELETE /api/events/:id?version=&scope=&date=`.
- 회차 계산(`server/recurrence.js`, 순수 함수): 날짜를 1970-01-01부터의 일수(정수)로만 계산(Date 로컬 시간대 미사용). daily·weekly(같은 요일)·monthly(같은 '일', 없는 달 건너뜀). count는 실제 생성 회차 수(건너뛴 달 제외, 개별 삭제 포함), until 포함. 종료 없음은 조회 월만 산술로 계산.
- 월 조회: 예외 반영 후 실제 날짜로 겹침 판단(옮긴 회차는 옮긴 달에), 이전 달에 시작해 걸치는 회차 포함, 시간 일정의 종료 시각은 배타(익일 00:00 종료는 다음 날 미포함). 정렬: 시작일 → 종일 먼저 → 시작 시각 → event_id → occurrence_date.
- 수정: 시리즈 version 하나로 낙관적 잠금(회차 수정·삭제도 +1). 값이 같으면 no-op. 회차 수정은 시리즈와 다른 필드만 저장, 덮어쓴 필드가 없어지면 예외 소프트 삭제. 반복 규칙(시작일·freq·종료) 변경으로 사라질 예외가 있으면 `confirm_remove_exceptions: true` 없이는 409 `EXCEPTIONS_WILL_BE_REMOVED`(`removed_count`, `removed`), 확인 시 같은 트랜잭션에서 소프트 삭제(되돌려도 부활 안 함). 반복 없음 전환은 모든 예외 삭제.
- 처리 순서: 401 → 403 중지 → 404 `CALENDAR_NOT_FOUND`/`EVENT_NOT_FOUND` → 403 `FORBIDDEN` → 400 version → 400 scope·occurrence_date(DELETE는 date: 누락·비문자열·형식 오류·없는 날짜, F14) → 404 `OCCURRENCE_NOT_FOUND`(형식은 맞지만 회차 아님·cancelled. GET `?date=` 형식 오류는 404) → 409 `VERSION_CONFLICT`(`error.current`) → 400 입력 → 409 `EXCEPTIONS_WILL_BE_REMOVED`.
