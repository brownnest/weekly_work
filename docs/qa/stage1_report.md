# 1단계 품질 검증 보고서 · 로컬 실행 환경과 사용자 식별

2026-11-24 · 검증 `qa-reviewer` · 기준 `PRD_stages.md` 1단계(완료 조건 81행), `docs/stage1_spec.md` S1-01~S1-29, `docs/api_contract_stage1.md`

> 실제 직원 명단(`employee_list.md`)의 이름·이메일·도메인은 이 문서와 검증 스크립트에 적지 않았다. 실제 파일 관련 결과는 건수만 기록한다.

## 1. 검증 대상과 환경

| 항목 | 값 |
|---|---|
| 대상 | 1단계 구현 (`server/`, `public/`, `scripts/`, `data/virtual_employees.md`, `test/`, `README.md`) — 미커밋 작업 트리, HEAD `6b73c38` |
| 실행 환경 | Windows 11 Pro, Node v24.15.0, Git Bash / PowerShell 7, headless Chrome 158 (CDP) |
| 검증 서버 | `DB_PATH=qa/out/qa.db`, `qa/out/qa_ui.db` (매 실행 초기화), `PORT=3100`(dev) / `3101`(`AUTH_MODE=prod`) |
| 기본 명령 확인 | `npm start` (127.0.0.1:3000, `data/app.db`) 1회 기동 → `/`, `/api/health` 확인 후 종료 |
| 실제 명단 없는 실행 | `qa/out/clean/`에 커밋 대상 파일만 복사(실제 명단 없음) → `npm ci --offline`, `npm test`, `npm start`(3102) |
| 검증 스크립트 | `qa/stage1_api.mjs`(API 77건), `qa/stage1_roster.mjs`(명단 38건), `qa/stage1_ui.mjs`(화면 61건), `qa/stage1_realfile_check.mjs`, `qa/stage1_git_leak_check.mjs`, 공통 `qa/lib.mjs` |
| 결과 원본 | `qa/out/api_results.json`, `roster_results.json`, `ui_results.json`, 화면 캡처 `qa/out/ui_*.png` (Git 제외) |

모든 검증 서버·Chrome 종료 확인(3000/3100/3101/3102/9333 리스닝 0건). 제품 코드는 수정하지 않았다.

## 2. 결과 요약

> **재검증(1차) 반영 최종 판정: 시나리오 26건 통과 26 · 실패 0 · 미검증 0, 결함 D-01~D-03 해소 — 상세 §8.** 아래는 1차 검증 당시 결과다.

시나리오 ID 기준(S1-01~S1-29, 26건): **통과 23 · 실패 3 · 미검증 0**
추가 확인 항목(N-01~N-07, 7건): **통과 7**
결함 3건(보통 1, 낮음 2) — 차단 결함 없음. 1단계 완료 조건 3개(서버 식별·중지 계정 거부·실제 명단 없이 실행) 모두 충족.

## 3. 시나리오별 결과

### 3.1 실행·식별

| ID | 계정 | 방법 | 기대 | 실제 | 결과 |
|---|---|---|---|---|---|
| S1-01 | 없음 | API·화면, 실제 명단 없는 복사본 | health 200 `{ok:true,auth_mode:"dev"}`, 계정 12건(중지 1), 계정 선택 화면 | 동일. 복사본에서도 시드 12건·health 200·`/` 200. 계정 항목 필드 7개 = 계약 | 통과 |
| S1-02 | fin.member | API | role member·본부 팀원·재무팀, capabilities = PRD 권한표, HttpOnly·SameSite=Lax 쿠키 | `/api/me` 본문이 PRD 권한표에서 독립적으로 옮긴 기대값과 완전 일치. 로그인 응답 = `/api/me` | 통과(API) |
| S1-02 | fin.member | 화면 | 상단에 `김재무 · 재무팀 · 본부 팀원` | 상단 헤더 `김재무 [본부 팀원]` — **소속 없음**. 본문 카드에는 이름·소속·역할·ID 표시 | **실패 (D-01)** |
| S1-03 | plan.leader (+fin.leader, plan.member) | API·화면 | leader·기획팀, scope `own_team_or_created_task` | API 일치. 본문에 이름·기획팀·본부 팀장 표시 | 통과 |
| S1-04 | cfo | API·화면 | team null, org CFO, 업무 편집·확정·팀 일정 false, CFO 일정 true, scope all | 일치. 화면 권한 목록 일치 | 통과 |
| S1-05 | sales.staff | API·화면 | other, team null, org 영업팀, 변경 권한 false, scope own | 일치. 본문에 영업팀·타 부서 임직원 | 통과 |
| S1-06 | law.member, law.leader | API·화면 | 준법팀, `/api/teams` 기획→재무→준법, 준법 default `준법` | 일치 | 통과 |
| S1-07 | gildong.fin, gildong.plan | API | 이름 같고 user_id·email·team 다름 | ID 8/재무팀, ID 9/기획팀 | 통과(API) |
| S1-07 | 동일 | 화면 | 계정 목록과 **상단 표시**에 소속이 함께 보여 구분 | 계정 목록·본문은 ID·이메일·소속으로 구분됨. 상단 헤더는 두 계정 모두 `홍길동 [본부 팀원]`으로 동일 | **실패 (D-01)** |

### 3.2 거부 경로

| ID | 계정 | 방법 | 기대 | 실제 | 결과 |
|---|---|---|---|---|---|
| S1-10 | stopped.member | API | 403 ACCOUNT_INACTIVE, 토큰 쿠키 없음, sessions 미생성 | 403 + 한국어 메시지. Set-Cookie는 삭제 지시(`ww_session=; Expires=1970`)뿐, sessions 10→10. 로그인된 상태에서 중지 계정 선택 시 기존 세션도 폐기(이후 401) | 통과 |
| S1-10 | stopped.member | 화면 | 한국어 오류, 로그인 상태로 전환 안 됨 | `서중지(...) 계정은 로그인할 수 없습니다. 사용이 중지된 계정입니다...` 표시, `#/login` 유지, 헤더 `로그인 전`, 쿠키 없음, `/api/me` 401, 버튼 재활성 | 통과 (D-03 관찰) |
| S1-11 | fin.member2 | API (qa DB에서 is_active=0) | 첫 요청 403·세션 삭제, 다음 401, `/api/teams` 동일 | 200→403, 해당 사용자 세션 2개(두 클라이언트) 모두 삭제, 이후 둘 다 401. `/api/teams` 403→401. 재로그인 403. users 행·이름 유지 | 통과 |
| S1-11 | fin.member2 | 화면 | 사용 중지 안내 후 계정 선택 화면 | 새로고침 시 `사용 중지된 계정입니다. 다른 계정으로 로그인해 주세요.` + `#/login`, 쿠키 제거 | 통과 |
| S1-12 | 없음 | API·화면 | `/api/me`, `/api/teams` 401 공통 오류 형식, 계정 선택 화면 | 401 `{error:{code:"UNAUTHENTICATED",message:"로그인이 필요합니다."}}`, 화면 `#/login` | 통과 |
| S1-13 | fin.member | API | 쿼리·헤더·본문 위조에도 본인 | 쿼리 `user_id/email/role`, 헤더 `x-user-id·x-email·x-role·x-forwarded-user·remote-user·authorization`, GET 본문 CFO 정보 → member 그대로. 로그인 본문에 CFO 이메일·역할·이름 추가 → user_id 계정으로만 로그인. 중복 쿠키 시 첫 세션만 사용 | 통과 |
| S1-14 | 없음 | API | 위조·로그아웃 후 토큰 401 | 임의 문자열, 43자 위조, 1글자 변조, DB 해시값 자체, 널 문자·SQL 문자열, 로그아웃 전 복사 토큰 모두 401 | 통과 |
| S1-15 | 없음 | API | `{}`/`"abc"`/email → 400, 없는 ID → 404 | 위 + `1.5, -1, 0, true, [1], "1 ", null`, 배열 본문, 깨진 JSON 모두 400 BAD_REQUEST, 999999 → 404. 모두 쿠키·세션 없음. 이메일로 로그인 불가 확인 | 통과 |
| S1-16 | fin.member 외 6계정 | API·화면 | 204 후 401, 계정 선택 화면 | 204→401. 화면 `계정 전환` 클릭 → `#/login`, 서버 `/api/me` 401 | 통과 |
| S1-17 | 없음 | API·화면 (`AUTH_MODE=prod`) | `/api/dev/*` 404, 전환 화면 미노출 | GET accounts·POST login 404, health `auth_mode:"prod"`, `/api/me` 401. 화면은 계정 목록 없이 `가상 계정 전환은 로컬 개발 모드에서만...` | 통과 |
| S1-18 | stopped.member | API·화면·DB | 목록에 is_active false, users 행 유지 | 일치, 화면 `사용 중지` 표시 | 통과 |

### 3.3 명단 가져오기 (가상 명단, `npm run seed -- <파일>` / `npm run import:check -- <파일>`, `DB_PATH=qa/out/roster/roster.db`)

| ID | 입력 | 기대 | 실제 | 결과 |
|---|---|---|---|---|
| S1-20 | 이름·이메일·소속팀·앱 역할 각각 빈 행 | 행 번호·열 보고, DB 변경 없음 | `REQUIRED_MISSING 9행(열 이름)`, DB 스냅샷 동일, 종료코드 1. 같은 파일의 정상 신규 행도 미반영 | 통과 |
| S1-21 | 같은 이메일 / 대소문자·앞뒤 공백만 다른 이메일 | 중복 오류, DB 변경 없음 | `DUPLICATE_EMAIL 12행(최초 7행)`, DB 동일 | 통과 |
| S1-22 | `부장`, `팀 원`, `member` | 역할값 오류 | `INVALID_ROLE`, DB 동일 | 통과 |
| S1-23 | (a)팀원+CFO (b)CFO+재무팀 (c)타 부서+재무팀 (d)팀장+경영기획팀 (e)타 부서+빈 소속 (+f 팀원+영업팀, g 타 부서+CFO) | 조합·미정의 팀 오류 | a·b·c·g `INVALID_TEAM_FOR_ROLE`, d·f `UNKNOWN_TEAM`, e `REQUIRED_MISSING(소속팀)` — 모두 거부·DB 동일. 정상 타 부서는 dept_name 저장·team_id NULL | 통과 |
| S1-24 | 정상 명단 2회 적용 | 건수·user_id 불변 | 1회 `추가 5`, 2회 `동일 5`, 스냅샷 동일. 대소문자·공백만 다른 이메일 재적용도 같은 user_id | 통과 |
| S1-25 | 이름·소속팀·앱 역할 변경 재적용 | 같은 user_id에서 갱신 | user_id 1 유지, 이름·team_id 3·leader 갱신, 5건 유지 | 통과 |
| S1-26 | 한 행 삭제 후 재적용 | 계정 미삭제 + "명단에 없는 기존 계정 1건" 보고 | 계정 유지됨. 그러나 출력에 해당 보고 없음 (`DB 반영: 추가 0, 변경 0, 동일 4`) | **실패 (D-02)** |
| S1-27 | `# 조직도` 제목 / 제목 없음 / 소속팀 열 없음 | 앞 둘 인식, 뒤 오류 | 앞 둘 정상 반영 5건, 뒤 `MISSING_COLUMN 3행(소속팀)` | 통과 |
| S1-28 | 사용 여부 열 있음(`사용`/`중지`/`Y`) / 열 없음 | 값대로 반영·그 외 오류 / 열 없으면 쓰기 거부(README·지시 기준) | 사용=1·중지=0 반영, `Y`는 `INVALID_ACTIVE_VALUE`. 열 없음: seed 종료코드 1·DB 동일·사유 출력, import:check는 `검증 통과 / DB 반영 안 함` | 통과 (명세 문구 차이는 관찰 O-2) |
| S1-29 | 저장소 상태 | 실제 명단·DB 무시, 커밋 대상에 실제 정보 없음 | `git check-ignore`: employee_list.md, data/app.db(-wal/-shm), node_modules, qa/out 모두 무시. porcelain에 해당 경로 0건, 추적 파일 0건. 커밋 대상 36개 파일 + 전체 Git 이력에서 실제 명단 도메인·이메일·실명 **발견 0건**. 바이너리 `조직도.png`는 육안 확인 — 인명 없음 | 통과 |

### 3.4 추가 확인

| ID | 항목 | 방법 | 결과 |
|---|---|---|---|
| N-01 | `npm test` | 작업 트리·실제 명단 없는 복사본 각각 실행 | 34/34 통과 (양쪽 동일) |
| N-02 | 기본 명령 `npm start` | 127.0.0.1:3000 기동 → `/` 200 text/html(제목 한국어), `/api/health` 200, `/js/app.js` 200, LAN 주소 접속 불가(루프백 바인딩) → 종료 | 통과 |
| N-03 | 실제 명단에 `import:check` | 건수만 기록. 출력에 실제 이메일·로컬부·도메인·이름 포함 0건, `data/app.db*` 해시 불변, 실제 파일 불변 | 통과. 결과: 데이터 19건, 유효 14, 오류 5(`UNKNOWN_TEAM` — 쟁점 I-01), 사용 여부 열 없음, 검증 실패·DB 미반영 |
| N-04 | 서버·테스트가 실제 명단을 참조하지 않음 | `server/ public/ scripts/ test/` 검색: `employee_list`는 주석 2곳뿐, 코드 참조 0. 복사본 실행으로 확인 | 통과 |
| N-05 | 세션 저장·쿠키 | sessions에 원문 토큰 없음·sha256 해시만, 쿠키 HttpOnly·SameSite=Lax·Path=/, `document.cookie`로 읽기 불가, 만료 세션 401, `/api` 응답 `Cache-Control: no-store` | 통과 |
| N-06 | 공통 임시 핵심가치 헤더 | 계정 전환·7개 계정 내 정보·prod 화면에서 상단(top 0)에 `핵심가치` + `임시 문구 · 공식 문구 확정 전` + 임시 3개 문구 순서 동일. 360px 폭에서 가로 넘침 없음 | 통과 |
| N-07 | 한국어 표시 | `lang="ko"`, 제목·표 머리글·오류 메시지·권한 설명 한국어 | 통과 |

## 4. 결함

### D-01 상단 헤더 현재 사용자 표시에 소속이 없어 동명이인을 상단에서 구분할 수 없음
- 심각도: 보통 · 담당: **frontend-developer** (`public/js/app.js` `setHeaderUser`)
- 근거: `docs/stage1_spec.md` S1-02 화면 기대 "상단에 `김재무 · 재무팀 · 본부 팀원` 형태", S1-07 "계정 선택 목록과 상단 표시에 소속이 함께 보여 두 사람을 구분", R-05 "화면에는 이름과 함께 소속(org_label)을 표시"
- 재현:
  1. `npm start` → `http://127.0.0.1:3000/` 접속 (계정 전환 화면)
  2. `홍길동 (ID 8)` 재무팀 행의 `이 계정으로 로그인` 클릭 → 상단 오른쪽 확인
  3. `계정 전환` → `홍길동 (ID 9)` 기획팀 로그인 → 상단 확인
- 기대: `홍길동 · 재무팀 · 본부 팀원` / `홍길동 · 기획팀 · 본부 팀원`
- 실제: 두 경우 모두 `홍길동 [본부 팀원]` (`header-user` innerText `현재 사용자: 홍길동 본부 팀원`). 본문 카드에는 소속·ID가 보이므로 기능 차단은 아님. 2단계에서 공통 헤더가 모든 화면에 들어가므로 그때 함께 수정 권고 (`data-testid="header-user-org"` 추가 권고)

### D-02 명단 재적용 결과에 "명단에 없는 기존 계정 N건" 보고 없음
- 심각도: 낮음 · 담당: **backend-developer** (`server/roster.js` `applyRoster`/`formatReport`)
- 근거: R-10, S1-26
- 재현:
  1. 가상 명단 5행(사용 여부 열 포함)을 `DB_PATH=qa/out/roster/roster.db node scripts/seed.js <파일>`로 적용
  2. 한 행을 지운 파일로 다시 적용
- 기대: 해당 계정은 유지되고 출력에 `명단에 없는 기존 계정 1건`
- 실제: 계정은 유지됨(정상). 출력은 `데이터 행: 4건 ... DB 반영: 추가 0, 변경 0, 동일 4`로 빠진 계정 보고 없음. 실제 명단 적용(8단계) 전 퇴사·전보자 확인에 필요

### D-03 중지 계정 오류 메시지가 화면 밖에 표시됨
- 심각도: 낮음 · 담당: **frontend-developer** (`public/js/app.js` `renderLogin`의 `showError`)
- 재현: 1280×900 창에서 계정 전환 화면 → 목록 맨 아래 `서중지 (ID 12)`의 `이 계정으로 로그인` 클릭
- 기대: 오류 메시지가 사용자 시야에 보임
- 실제: 오류 상자는 표 위쪽에 표시되고 포커스는 클릭한 버튼(맨 아래)으로 돌아가 오류 상자 대부분이 화면 밖 (`qa/out/ui_stopped_error.png`). `role="alert"`이라 화면 낭독기는 읽음. 오류 상자로 스크롤하거나 해당 행 근처에 표시 권고

## 5. 관찰 사항 (결함 아님, 후속 결정·문서 정리)

- O-1 (backend, 8단계): `AUTH_MODE`가 dev가 아니어도 빈 DB면 가상 계정 12건을 시드한다(`server/index.js` → `seedIfEmpty`). 운영 DB에 가상 계정이 생기지 않도록 8단계에서 dev 전용으로 제한 필요.
- O-2 (product-planner): S1-28 명세는 "열이 없으면 기존 계정 유지, 신규 계정 중지 생성(잠정)"이지만 구현·README는 "열이 없으면 DB에 쓰지 않음". 지시받은 기준(쓰기 거부)으로 통과 처리했으며 명세 문구를 구현에 맞게 갱신 필요.
- O-3: S1-23 (e) 타 부서+빈 소속은 조합 오류가 아니라 `REQUIRED_MISSING`으로 거부된다. 거부·행 보고 목적은 충족.
- O-4: 실제 명단은 `경영기획팀` 5행 때문에 검증 실패하고 사용 여부 열이 없어 반영 불가 — I-01·I-04 결정 전 예상된 결과.
- O-5 (backend, 8단계): `AUTH_MODE=dev`로 루프백이 아닌 HOST에 바인딩하면 경고만 하고 기동한다. 운영 이전 시 거부로 바꾸는 것을 권고.
- O-6: `/api/dev/accounts`는 인증 없이 가상 계정 이메일을 노출하지만 로컬 전용이며 prod 모드 404 확인.
- O-7: 작업 트리에서 `PRD.md`가 삭제 상태(HEAD에는 추적 중). 이력 검사 결과 실제 명단 정보 0건.

## 6. 미검증과 사유

| 항목 | 사유 |
|---|---|
| Edge 브라우저 화면 | Chrome으로만 실행. 같은 Chromium 계열이라 우선순위 낮음 |
| 실제 마우스·키보드 조작, 화면 낭독기 | CDP `element.click()`으로 조작. 키보드 탐색·낭독 확인은 범위 밖 |
| 기본 세션 만료(12시간) 실제 경과 | DB의 expires_at을 과거로 바꿔 만료 동작만 확인 |
| `npm install` 온라인 설치 | 복사본은 `npm ci --offline`(로컬 캐시)으로 설치 |
| 운영 인증·사내망 접근 제한·실제 명단 반영 | 8단계 범위(I-01·I-03·I-04·I-06·I-07 결정 필요) |

## 7. 판단

> 재검증(1차) 후 갱신된 판단은 §8.7 참고.

**2단계 진행 가능.** 1단계 완료 조건(가상 계정별 이름·소속·역할 서버 식별, 사용 중지 계정 접근 거부, 실제 명단 없이 로컬 실행)이 API·화면·DB에서 모두 확인되었고, 서버 측 신원 위조·중지·미로그인 거부에는 결함이 없다.
- D-01은 2단계 공통 헤더 작업에서 함께 수정하고 2단계 검증 때 재확인한다.
- D-02, O-1, O-5는 실제 명단 적용·회사 서버 이전(8단계) 전까지 처리해야 한다.
- O-2는 product-planner가 명세를 갱신한다.

재검증 명령: `node qa/stage1_api.mjs`, `node qa/stage1_roster.mjs`, `node qa/stage1_ui.mjs` (각각 3100/3101 포트 사용, 종료 시 서버 자동 종료).

---

## 8. 재검증(1차) · 2026-11-24

### 8.1 대상과 환경

| 항목 | 값 |
|---|---|
| 대상 | D-01·D-02·D-03 수정, O-1·O-5 조치, O-2 명세 갱신 — 미커밋 작업 트리, HEAD `6b73c38` (커밋 없음) |
| 환경 | 1차와 동일: Windows 11 Pro, Node v24.15.0, headless Chrome(CDP 9333), `DB_PATH=qa/out/*.db`(매 실행 초기화), 포트 3100(dev)/3101(prod) |
| 스크립트 변경(QA 소유) | `qa/stage1_ui.mjs`: D-01 `header-user-org`·`이름 · 소속 · 역할` 순서 7건, D-03 1280×900·1280×600 뷰포트/포커스 8건, 360px 로그인 후 헤더 넘침 3건 추가. `qa/stage1_roster.mjs`: D-02 seed·import:check 보고 10건 추가 |
| 결과 원본 | `qa/out/api_results.json`, `roster_results.json`, `ui_results.json`, `ui_stopped_error_1280.png`, `ui_stopped_error_1280x600.png`, `ui_mobile_me_sales.png` |
| 제품 코드 | 수정하지 않음. 띄운 서버·Chrome 모두 종료(3000/3100/3101/3102/9333 리스닝 0건 확인) |

### 8.2 결과 요약

- 실행 결과: `npm test` **51/51**, `stage1_api.mjs` **77/77**, `stage1_roster.mjs` **48/48**, `stage1_ui.mjs` **79/79**, 실제 명단 없는 복사본 `npm test` 51/51
- 시나리오 ID(S1-01~S1-29, 26건): **통과 26 · 실패 0 · 미검증 0** (1차 실패 S1-02 화면·S1-07 화면·S1-26 → 통과)
- 추가 확인(N-01~N-07): **통과 7**
- 결함 D-01·D-02·D-03 **모두 해소**, 관찰 O-1·O-2·O-5 **해소**. 신규 결함 없음, 신규 관찰 3건(O-8~O-10, 모두 낮음·비차단)

### 8.3 결함·관찰별 재검증

| ID | 확인 내용 | 계정·입력 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| D-01 | 상단 헤더 `이름 · 소속 · 역할`, `data-testid="header-user-org"` | fin.member, plan.leader, cfo, sales.staff, law.leader, gildong.fin, gildong.plan | 화면 | **통과** | 헤더 innerText `현재 사용자: 김재무 · 재무팀 · 본부 팀원` 등 7계정 모두 일치. 동명이인: `홍길동 · 재무팀 · 본부 팀원` / `홍길동 · 기획팀 · 본부 팀원`. `header-user-org` = org_label(CFO는 `CFO`, 타 부서는 `영업팀`). 360px 폭에서 sales.staff·cfo·gildong.plan 로그인 후 페이지 가로 넘침 없음(scrollWidth 360 = clientWidth) |
| D-02 | seed·import:check에 `명단에 없는 기존 계정 N건: user_id …`, 삭제·중지 없음, 이름·이메일 미출력, import:check 읽기 전용 | 가상 명단 5행 → 1행 삭제·2행 삭제·누락 없음·검증 실패 파일·DB 없음 | 명령 출력·DB | **통과** | seed `명단에 없는 기존 계정 1건: user_id 5 (삭제·중지하지 않음, 확인 필요)`, 해당 행 값 전부 불변(is_active 1 유지). import:check 같은 줄 출력, 종료코드 0. 2건 누락 `2건: user_id 4, 5`, 누락 없음 `0건`. 검증 실패 파일에서도 seed가 누락 2건 보고·DB 불변·종료코드 1. 출력에 `@`·가상 이름 0건. import:check 전후 DB 본 파일 sha256 동일·users 행 동일. DB 파일이 없으면 `비교 생략(DB 파일 없음: …)`만 출력하고 파일 생성 안 함. 실제 명단 import:check: 출력 `명단에 없는 기존 계정 12건: user_id 1…12`(로컬 data/app.db의 가상 계정), 실제 이메일·로컬부·도메인·이름 누출 0건, `data/app.db*` 해시 불변 |
| D-03 | 맨 아래 중지 계정 선택 시 오류 상자가 뷰포트 안 + `document.activeElement` = 오류 상자 | stopped.member | 화면(1280×900, 1280×600) | **통과** | 오류 상자 `tabindex="-1"`·`role="alert"`. 1280×900: 클릭 전 scrollY 76 → 클릭 후 0, 상자 258~307px(뷰포트 900 안), activeElement `login-error`. 1280×600: 클릭 전 scrollY 376(수정 전 동작이면 상자 하단이 화면 위 -69px) → 클릭 후 상자 258~307px, activeElement `login-error`. 오류 후 `#/login` 유지·쿠키 없음·버튼 재활성, 이어서 정상 계정 로그인 성공 |
| O-1 | `AUTH_MODE`≠dev면 빈 DB 자동 시드 안 함 | 빈 DB, `prod`/`DEV`/`production` | 서버 기동·DB | **해소** | 세 경우 모두 기동·health 200, users 0건, 로그 `가상 계정 자동 시드를 하지 않습니다(dev 전용). 현재 사용자 계정 0건.` prod + 기존 3건 DB → 3건 유지. `dev`·미설정 → 12건 시드 |
| O-5 | dev + 비루프백 HOST 기동 거부(exit 1) | HOST `0.0.0.0`, `::`, `192.168.0.10`, `127.0.0.2`, `example.test`, ` 127.0.0.1`(앞 공백) | 서버 기동 | **해소** | `AUTH_MODE=dev`와 `AUTH_MODE` 미설정 모두 종료코드 1, 리스닝 없음, DB 파일 미생성, 한국어 오류 출력. `127.0.0.1`·`localhost`·`::1`은 정상 기동 |
| O-2 | `docs/stage1_spec.md` S1-26·S1-28·I-04·I-06·R-10·R-12 갱신 | — | 문서 대조 | **해소** | S1-28 "열 없으면 DB에 쓰지 않음, 적용 명령 실패 종료"가 구현과 일치(seed 종료코드 1·DB 불변, import:check 종료코드 0·`DB 반영 안 함`). S1-26·I-06 "삭제·중지 없이 건수·user_id 보고"가 구현과 일치. 1차 §3.3 S1-28 판정의 "명세 문구 차이"는 해소 |

### 8.4 회귀 확인

| 항목 | 결과 |
|---|---|
| S1-01~S1-18 API(위조·중지·미로그인·로그아웃·prod 404 등) | 77/77 통과 — 1차와 동일 |
| S1-20~S1-28 명단 검증·반영 | 기존 38건 통과 유지 |
| 화면(계정 목록·역할별 내 정보·권한표·핵심가치 헤더·S1-11 중지 안내·prod 화면) | 기존 61건 통과(1차 실패 7건은 D-01 수정으로 통과) |
| N-01 `npm test` | 작업 트리 51/51, 실제 명단 없는 복사본(`qa/out/clean`, `npm ci --offline`) 51/51 |
| S1-01 실제 명단 없는 실행 | 복사본 `PORT=3102` 기동 → 시드 12건(중지 1), `/` 200, `/api/health` 200 → 종료 |
| N-02 기본 `npm start` | 127.0.0.1:3000 리스닝, `/` 200 `text/html`, `/api/health` 200 `{"ok":true,"auth_mode":"dev"}`, LAN 주소 접속 불가 → 종료 |
| S1-29 Git 유출 점검 | `git check-ignore`: employee_list.md, data/app.db·-wal·-shm, node_modules, qa/out 모두 무시. 추적 파일 중 해당 경로 0건. 커밋 대상 39개 파일(바이너리 `조직도.png` 1개 제외) + 전체 Git 이력에서 실제 명단 도메인·이메일·실명 **0건** |

### 8.5 신규 관찰 (결함 아님)

- O-8 (backend, 낮음): `import:check`가 DB를 읽기 전용으로 열면 WAL 모드 DB 옆에 빈 `-wal`(0바이트)·`-shm` 파일이 생기고 남는다. DB 내용·본 파일 해시는 불변이고 `data/*.db-*`는 Git 무시 대상이라 영향 없음. 운영 서버에서 파일 권한을 엄격히 둘 경우 참고.
- O-9 (backend, 낮음): `AUTH_MODE=`(빈 문자열)은 미설정과 같이 dev로 처리되어 빈 DB면 가상 계정을 시드한다. O-5에 의해 루프백에서만 기동되므로 위험은 낮다. 8단계 운영 설정에서 `AUTH_MODE`를 명시하도록 운영 문서에 적을 것을 권고.
- O-10 (product-planner, 낮음): S1-28 명세는 `"사용 여부 열 없음 — DB 반영 안 함"` 문구를 인용하지만 실제 출력은 `사용 여부 열: 없음` / `DB 반영 안 함: 사용 여부 열이 없어 활성 상태를 정할 수 없음(검증만 수행)` 두 줄이다. 의미는 같아 통과 처리. 문구를 일치시키거나 "취지" 표기로 바꿀 것.
- 참고: 1차 보고 D-03은 1280×900에서 재현했다고 적었으나, 이번 환경의 headless 1280×900 뷰포트에서는 맨 아래로 스크롤해도 76px만 이동해 수정 전 동작이라도 오류 상자 일부가 보였을 조건이다. 그래서 1280×600(수정 전이면 상자 전체가 화면 밖)을 추가해 수정 효과를 확인했다.

### 8.6 미검증과 사유

§6과 동일(Edge, 실제 키보드·화면 낭독기, 12시간 실경과, 온라인 `npm install`, 운영 인증·사내망·실제 명단 반영). 추가로 `AUTH_MODE=prod` + 비루프백 HOST(`0.0.0.0`) 실기동은 LAN 노출을 피하려고 직접 실행하지 않았다 — `test/startup.test.js`의 해당 단위 시험(통과)으로만 확인.

### 8.7 판단 (갱신)

**1단계 인수 완료, 2단계 진행 가능.** 1단계 시나리오 26건과 추가 확인 7건이 모두 통과했고 1차 결함 3건이 API·명령 출력·화면에서 해소되었다. 1차 판단에서 8단계 전 처리 조건으로 남겼던 D-02·O-1·O-5도 해소되었다. 남은 O-8~O-10은 비차단이며 각각 8단계 운영 문서·명세 정리 때 반영하면 된다. 회사 서버 이전 판단은 7단계 인수 기준 전체 통과 후에 한다.
