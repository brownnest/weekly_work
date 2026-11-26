# 2단계 품질 검증 보고서 · 첫 화면과 주차 탐색 + 1단계 결정 반영

2026-11-24 · 검증 `qa-reviewer` · 기준 `PRD_stages.md` 2단계(갱신 권한표·employee_list 양식·7단계 W01/C01/U02), `docs/stage2_spec.md` S2-01~63, `docs/stage1_spec.md`(2차 갱신) S1-01~33, `docs/api_contract_stage2.md`

> 실제 직원 명단(`employee_list.md`)의 이름·이메일·도메인은 이 문서와 검증 스크립트에 적지 않았다. 실제 파일 관련 결과는 건수만 적는다. 제품 코드는 수정하지 않았다.

## 1. 검증 대상과 환경

| 항목 | 값 |
|---|---|
| 대상 | 미커밋 작업 트리(HEAD `6b73c38`): `server/` `public/` `scripts/` `data/virtual_employees.md` `test/` |
| 실행 환경 | Windows 11 Pro, Node v24.15.0, headless Chrome 157 (CDP), Git Bash / PowerShell 7 |
| 검증 서버 | `qa/out/*.db`(매 실행 초기화), 포트 3100~3105(1단계), 3110~3114(2단계 API), 3120~3122(2단계 화면), CDP 9333/9334 |
| 시간 고정 | `FAKE_NOW`로 서버를 날짜마다 다시 시작. 서버 프로세스 `TZ` 기본(Asia/Seoul)·`UTC`·`America/Los_Angeles` 세 가지에서 W01 표 전체 반복. 브라우저 시간대는 `America/Los_Angeles`로 바꿔 화면이 브라우저 시계를 쓰지 않는지 확인 |
| 2단계 스크립트 | `qa/stage2_api.mjs`(API 204건), `qa/stage2_ui.mjs`(화면 110건), `qa/stage2_realfile_check.mjs`(실제 명단, 건수만) |
| 1단계 회귀 스크립트(갱신) | `qa/stage1_api.mjs`(79건), `qa/stage1_roster.mjs`(61건), `qa/stage1_ui.mjs`(78건), `qa/stage1_git_leak_check.mjs` |
| 결과 원본 | `qa/out/s2_api_results.json`, `s2_ui_results.json`, `api_results.json`, `roster_results.json`, `ui_results.json`, 화면 캡처 `qa/out/s2_*.png` (Git 제외) |

1단계 스크립트 갱신 내용: 가상 계정 12→11명, role `other`·`sales.staff`·`dept_name` 제거 확인(S1-05), 팀장 scope `own_or_team_creator_task`, 로그인 후 `#/` 이동, 핵심가치 헤더 기대값을 배너 + span 항목(자유·소통·행복) + 부제로 변경, 명단 가져오기를 자동 중지·별칭·`UNSUPPORTED_ROLE`·열 없음=사용 기준으로 다시 작성(S1-23 a~d, S1-26, S1-28, S1-30~33 추가).

종료 확인: 검증용 서버·Chrome 모두 종료(3000/3100번대/9333/9334 LISTENING 0건, QA 프로필 Chrome·`server/index.js` 프로세스 0건).

## 2. 결과 요약

| 구분 | 통과 | 실패 | 미검증 |
|---|---|---|---|
| 2단계 시나리오 S2-01~S2-63 (50건) | **49** | **1** (S2-35 일부) | 0 |
| 1단계 시나리오 S1-01~S1-33 (30건, 결정 반영 포함) | **30** | 0 | 0 |
| 7단계 인수 기준 W01 · C01 · U02 | **3** | 0 | 0 |
| `npm test` | 103/103 (기본), 103/103 (`TZ=UTC`) | | |

결함 1건(낮음, frontend). 관찰 9건(차단 아님). **3단계 진행 가능**(6절).

## 3. 시나리오별 결과

### 3.1 기본 주차 W01 (S2-01~S2-16) — API, 서버 TZ 3종

| ID | FAKE_NOW | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-01~S2-16 | 표 16건 전부 | fin.member | API (`/api/weeks/current`) × TZ 기본·UTC·LA | 통과 | 48회 모두 today_kst·report_date·실적/계획 범위·prev/next·is_current true·키 8개 = 명세 표 |
| S2-01~16 | 같음 | fin.member | API (`/api/calendars` today_kst, `/api/teams/2/weekly` 기본 주차, events 기본 월) | 통과 | 16건 모두 week 객체 = /current, items `[]`, events month = KST 월 |
| S2-05/06/07/08 | 일 23:59:59 / 월 00:00:00 (KST·Z 표기) | fin.member | API | 통과 | 23:59:59 → 11-27 보고, 00:00:00 → 12-04 보고 (Z 표기 동일) |
| S2-09~S2-16 | 연말 2026-12-27~2027-01-04 | fin.member | API | 통과 | 2026-12-31(목)·2027-01-01(금)·01-02(토)·01-03(일) → 2027-01-01 보고, 01-04(월) → 01-08 보고 |
| 라벨 | S2-02·06·09·11·15 | fin.member | API | 통과 | 예: S2-09 계획 `2026/12/28(월) ~ 2027/01/01(금)`, S2-11 계획 `01/04(월) ~ 01/08(금)` — 계약 B·C절 규칙(관찰 O-3) |
| TZ 확인 | — | — | node 별도 실행 | 통과 | 같은 env로 띄운 node가 실제 `UTC`·`America/Los_Angeles`로 동작함을 확인(로컬 날짜 29일, KST라면 30일) |
| W01 화면 | S2-04·05·06·08·09·13·15·16 | fin.member | 화면(브라우저 LA 시간대) | 통과 | 첫 화면 좌측 재무팀 클릭 → 보고일 라벨·두 영역 범위·"미등록", 첫 화면 월·오늘 강조가 서버 today_kst 기준 |

### 3.2 지정 주차 (S2-20~S2-26) — FAKE_NOW 2026-11-24T10:00+09:00

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-20 | report_date=2026-11-27 | fin.member | API | 통과 | /current와 동일 객체, is_current true |
| S2-21 | 2027-01-01 | fin.member | API | 통과 | 실적 12-28~01-01, 계획 01-04~01-08, prev 12-25/next 01-08, is_current false, today 2026-11-24 |
| S2-22 | 과거 11-20 / 미래 12-04 (+2028-03-03 윤년 주) | fin.member | API | 통과 | 범위 일치, is_current false, 범위 제한 없음 |
| S2-23 | 목·토·월·일·2027-01-02 | fin.member | API | 통과 | 5건 400 `INVALID_REPORT_DATE` + 한국어 메시지 |
| S2-24 | `20261127`, `2026-13-01`, `2026-02-30`, 빈 값, 쿼리 없음, 중복 쿼리, `report_date[]=`, `2027-02-29` 등 13건 | fin.member | API | 통과 | 모두 400 `BAD_REQUEST` |
| S2-25 | 로그아웃 상태 6개 API, 로그아웃 후 이전 쿠키 | 없음 | API | 통과 | 모두 401 `UNAUTHENTICATED` |
| S2-26 | 로그인 중 중지 | fin.member2 (stopped.member는 로그인 자체가 403) | API·화면 | 통과 | 엔드포인트 5종 각각 첫 요청 403 `ACCOUNT_INACTIVE` → 이후 401, 재로그인 403. 화면: 팀 링크 클릭 시 "사용 중지된 계정입니다…" + `#/login` |

### 3.3 팀 페이지 (S2-30~S2-37)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-30 | 좌측 재무팀 클릭 | fin.member | 화면·API | 통과 | `#/team/2`, `2026년 11월 27일(금) 보고`, `11/23(월) ~ 11/27(금)` / `11/30(월) ~ 12/04(금)`, 두 영역 "미등록", 등록 버튼 2개, "이번 주" 표시 |
| S2-31 | 기획팀·준법팀 | fin.member | 화면·API | 통과 | `#/team/1`·`#/team/3`, 같은 주차, 팀명. 화면·API 응답에 `경영기획팀` 없음 |
| S2-32 | 이전 → 다음 ×2 → 이번 주 | fin.member | 화면 | 통과 | 11-20 → 11-27 → 12-04 → `#/team/2`(기본), 주소 week 매번 변경, 라벨·범위 일치 |
| S2-33 | 날짜 선택 12-30(수), 01-02(토) (+01-01, 11-29(일), 11-30(월)) | fin.member | 화면 | 통과 | 앞 둘 `week=2027-01-01`, 실적 `2026/12/28(월) ~ 2027/01/01(금)`, 계획 `01/04(월) ~ 01/08(금)`. 일→직전 금, 월→그 주 금 |
| S2-34 | `#/team/2?week=2027-01-01` 새로고침 | fin.member | 화면 | 통과 | 같은 주차, "이번 주" 표시 없음 |
| S2-35 | `week=2026-11-26`, `week=abc`, `#/team/99` | fin.member | 화면·API | **실패(일부)** | 서버 400·400·404 정상. 화면: abc → 형식 오류 + "이번 주로 이동"(`#/team/2`), 99 → "팀을 찾을 수 없습니다" + 첫 화면 링크, 배너 유지 — 통과. **목요일 주소는 오류 안내 없이 `week=2026-11-27`로 바뀌어 열림 → D-01** |
| S2-36 | CFO `#/team/2` | cfo | 화면·API | 통과 | 조회 가능, can_edit false, 등록 버튼 없음, "CFO 계정은 업무를 등록·수정할 수 없습니다…" |
| S2-37 | 팀장 `#/team/2` | plan.leader | 화면·API | 통과 | can_edit true, 등록 버튼 보임 |
| 위조 | role·user_id 쿼리·헤더 위조 | 4계정 | API | 통과 | can_edit·calendars 응답 불변 |

### 3.4 첫 화면·캘린더 (S2-40~S2-48)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-40 | 로그인 후 `#/` | fin.member | 화면 | 통과 | 로그인 직후 `#/`, 좌측 기획→재무→준법 링크, `2026년 11월` 30칸, 24일만 강조(is-today·aria-current), 선택값 재무팀, 날짜 등록 링크 30개 |
| 월요일 시작 | 계약 확정 | fin.member | 화면 | 통과 | 머리글 월~일, 첫 칸 10-26(월), 11/1은 7번째 열 |
| S2-41 | 드롭다운 순서 | fin.member + 4계정 API | 화면·API | 통과 | CFO, 기획팀, 재무팀, 준법팀 |
| S2-42 | CFO 첫 화면 | cfo | 화면·API | 통과 | 기본 재무팀, can_edit cfo true·팀 false. 팀 캘린더 등록 링크 0개 + 조회 전용 안내, CFO 캘린더 선택 시 30개 |
| S2-43 | CFO 캘린더 선택 | fin.member | 화면(네트워크 기록) | 통과 | `GET /api/calendars/cfo/events?month=2026-11`, 11월 유지, "등록된 일정이 없습니다", **등록 링크 0개**(팀원은 CFO 캘린더 등록 불가) |
| CL-06 / Q-03 | 월 이동 후 캘린더 변경, 화면 이동 후 복귀 | fin.member | 화면 | 통과 | 12월 유지 + team-1 12월 재요청, 같은 탭에서 기획팀 선택 유지 |
| S2-44 | FAKE_NOW 2026-12-31 | fin.member | 화면 | 통과 | 12월 → 2027-01(31칸) → 2027-02(28칸) → 01 → 오늘 12월(31일 강조). 요청 month 2027-01, 2027-02, 2027-01, 2026-12 |
| S2-45 | FAKE_NOW 2026-01-15 이전 달 | fin.member | 화면·API | 통과 | 2025년 12월 31칸, range 2025-12-01~31 |
| S2-46 | FAKE_NOW `2026-12-31T15:00:00Z`, 브라우저 LA(12-31 07:00) | fin.member | 화면 | 통과 | 2027년 1월, 1일 강조 |
| S2-47 | 25일 클릭 | fin.member | 화면 | 통과 | `#/calendar/new?calendar=team-2&date=2026-11-25`, 날짜·캘린더 미리 입력, 저장 비활성 + 안내 |
| S2-48 | team-9 / month=2026-13 / 2026-1 (+TEAM-2, team-02, 2026-00, 일자 포함, 중복) | fin.member | API | 통과 | 404 `CALENDAR_NOT_FOUND` / 400 `BAD_REQUEST` |

### 3.5 상세·작성 경로 (S2-50~S2-55)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-50 | 실적 등록 버튼 | fin.member | 화면 | 통과 | `#/team/2/new?type=actual&week=2026-11-27`, 대상 11/23~11/27, 그룹 자금·회계만, "완료일", 등록자 `김재무` readOnly, 저장 비활성 + 안내, 300자 카운터(305자 입력 → 300) |
| S2-51 | 준법팀 계획 | law.member | 화면 | 통과 | 대상 11/30~12/04, 그룹 `준법` 기본, "예정일", 등록자 정준법 |
| S2-52 | CFO 작성 경로 직접 열기 | cfo | 화면 | 통과 | 권한 없음 안내, 입력 틀 없음 (문구 차이는 O-2) |
| S2-53 | type=foo | fin.member | 화면 | 통과 | "작성 유형이 올바르지 않습니다…", 폼 없음 |
| S2-54 | `#/task/1`, `#/task/abc` | fin.member | 화면·API | 통과 | 둘 다 서버 404 `TASK_NOT_FOUND` 요청 확인 → "업무를 찾을 수 없습니다" |
| S2-55 | 로그아웃 상태 보호 경로 | 없음 | 화면 | 통과 | `#/team/2`, `#/`, 작성, 일정 등록, `#/nope` 직접 열기·새로고침 → `#/login` |

### 3.6 공통 헤더·배너 U02 (S2-60~S2-63)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S2-60 | 13개 경로 주소 입력 + 새로고침: `#/login`, `#/`, `#/me`, `#/team/1`, `#/team/2?week=2027-01-01`, `#/team/2/new?type=plan&week=2026-11-27`, `#/task/1`, `#/calendar/new?calendar=cfo&date=2026-11-25`, `#/calendar/event/1`, `#/nope`, 오류 화면 `?week=abc`·`#/team/99`·`type=foo` | 없음 → fin.member | 화면 | 통과 | 모든 경로에서 이동·새로고침 둘 다: 배너가 문서 최상단(top 0)·이미지 로드, 그 아래 핵심가치 띠 `자유 · 소통 · 행복` + 부제, alt에 "자유 소통 행복"·부제. 헤더 블록 서명 1종(HD-04 동일) |
| S2-61 | 360px·320px: `#/login`, `#/`, `#/team/2`, 작성, 일정 등록, `#/me`, `#/nope` | fin.member | 화면 + 스크린샷 육안 | 통과 | scrollWidth = 뷰포트(가로 스크롤 없음), 핵심가치 요소 화면 밖·말줄임·넘침 0건, 부제는 줄바꿈되어 전부 보임. 배너 이미지 속 "자유 소통 행복" 문구 잘림 없음(1280·768·1920·360·320 육안). 글자 크기 권장치는 O-1 |
| S2-62 | 배너 요소 | 없음 | 화면·API | 통과 | src `/img/banner.jpg`, srcset `/img/banner-768.jpg 768w, /img/banner.jpg 1376w`, `/banner.png` 404, index.html이 원본 참조 안 함(주석 제외) |
| S2-63 | `*/img/*` 차단 | fin.member | 화면 | 통과 | naturalWidth 0, 핵심가치 텍스트·부제 그대로 표시 |

### 3.7 1단계 결정 반영 (S1-01~S1-33 회귀)

| ID | 시나리오 | 방법 | 결과 | 근거 |
|---|---|---|---|---|
| S1-01 | 가상 계정 11건(중지 1), role은 member·leader·cfo만 | API·화면 | 통과 | `/api/dev/accounts` 11건, 화면 11행 |
| S1-02~04 | 역할별 /api/me = PRD 권한표 | API·화면 | 통과 | 팀장 scope `own_or_team_creator_task`. CFO 헤더 `강씨에프오 · CFO · CFO`, 본문 소속 CFO·역할 CFO |
| S1-05 | sales.staff·role other·dept_name 없음 | API·DB·화면 | 통과 | users 열에 dept_name 없음, role CHECK가 other 삽입 거부, 목록에 "타 부서" 없음 |
| S1-06~18 | 식별·거부 경로 | API·화면 | 통과 | 1단계 결과와 동일, 로그인 후 `#/` 이동 반영 |
| S1-20~22, 27 | 필수값·중복·역할값·필수 열 | 가상 명단 | 통과 | 오류 시 DB 불변, 빠진 행 자동 중지도 없음 |
| S1-23 | (a)팀원+CFO (b)CFO+재무팀 (c)팀장+영업팀 (d)CFO+빈 소속 (+CFO+경영기획팀, `기획 팀`) | 가상 명단 | 통과 | INVALID_TEAM_FOR_ROLE / UNKNOWN_TEAM / REQUIRED_MISSING, DB 불변 |
| S1-24·25 | 재적용 user_id 유지 | 가상 명단 | 통과 | "명단에 없어 중지한 계정 0건" |
| S1-26 | 한 행 삭제 재적용 | 가상 명단 + 서버 | 통과 | is_active=0(행 유지), `명단에 없어 중지한 계정 1건: user_id 5`, 해당 세션 삭제 → 기존 쿠키 401, 로그인 403. 재적용 시 "이미 중지 상태인 계정 1건". import:check는 "중지 예정 1건"만 보고·DB 불변 |
| S1-28 | (a) 사용/중지 (b) `Y` (c) 열 없음 | 가상 명단 | 통과 | (c) 신규 생성·기존 갱신, 이전 중지 계정 포함 모두 1, 명단에 없는 계정은 중지 |
| S1-29 | Git 유출 | 스캔 | 통과 | 6절 참조 |
| S1-30 | 경영기획팀 별칭 | 가상 명단 + 서버 | 통과 | 팀원·팀장 행 오류 0, team_id 1, /api/me 기획팀, DB·API 어디에도 `경영기획팀` 없음 |
| S1-31 | 타 부서 행 | 가상 명단 | 통과 | `UNSUPPORTED_ROLE [11행]`, 자동 중지 포함 DB 불변 |
| S1-32 | 행 삭제 + 오류 | 가상 명단 | 통과 | 전체 미반영, 삭제 행 계정 사용 유지, "중지 예정 1건" 보고만 |
| S1-33 | 자동 중지 계정 재추가(열 없음) | 가상 명단 + 서버 | 통과 | 같은 user_id로 is_active=1, 로그인 200 |

### 3.8 실제 명단 확인 (건수만, `qa/stage2_realfile_check.mjs`)

- `npm run import:check -- employee_list.md`: 종료코드 0, 데이터 행 19건 · 유효 19 · **오류 0** (1단계에서는 `경영기획팀` 5건이 UNKNOWN_TEAM이었음), 역할별 member 15 · leader 3 · cfo 1, 사용 여부 열 없음 → 19건 모두 사용.
- `경영기획팀` 행 5건(팀장 1·팀원 4)이 메모리 파싱에서 모두 team_id 1(기획팀)로 매핑. 출력에 `경영기획팀` 문자열 없음.
- `data/app.db`(가상 계정 11명) 대비 **중지 예정 10건 + 이미 중지 1건**(가상 계정 전원이 실제 명단에 없으므로 예상대로).
- 출력에 실제 이름·이메일·로컬 부분·도메인 0건. 실제 파일 해시 불변. `data/app.db` 본 파일 해시 불변(`3678d678…`, 작업 시작 시와 동일). 단 -shm/-wal 보조 파일 생성(O-5).

## 4. 결함

### D-01 주소의 금요일 아닌 week 값이 오류 안내 없이 다른 주차로 바뀜 (S2-35, TM-07)

- 심각도: 낮음 (W01·C01·U02에는 영향 없음, 서버는 정상 400)
- 담당: **frontend-developer** (명세를 바꾸기로 하면 product-planner가 TM-07·S2-35 수정)
- 재현:
  1. `AUTH_MODE=dev FAKE_NOW=2026-11-24T10:00:00+09:00`로 서버 시작, `fin.member`로 로그인
  2. 주소창에 `http://127.0.0.1:<포트>/#/team/2?week=2026-11-26` 입력 후 새로고침
- 기대(S2-35·TM-07): 한국어 오류 안내 + "이번 주로 이동" 링크, 배너 유지. 서버 응답 400 `INVALID_REPORT_DATE`(확인됨)
- 실제: 주소가 `#/team/2?week=2026-11-27`로 바뀌고 11-27 보고 화면이 정상 표시됨. `week-invalid` 요소 없음. 서버 요청 자체를 하지 않음(`public/js/app.js` `resolveWeekParam`이 금요일 아닌 날짜를 `fridayOfWeek`로 바꿔 replace 이동). `#/team/2/new?type=plan&week=2026-11-26`도 같은 방식으로 11-27로 바뀜.
- 참고: 날짜 선택(TM-04)의 금요일 변환은 의도된 동작이고 정상이다. 주소 직접 입력은 TM-07이 오류 안내를 요구하므로 둘 중 하나로 맞춰야 한다. 캡처 `qa/out/s2_team_week_thursday.png`.

## 5. 관찰 (차단 아님)

| ID | 내용 | 담당 |
|---|---|---|
| O-1 | HD-03 권장 글자 크기: 360/320px에서 제목 `자유 · 소통 · 행복` 16px(충족), 부제 13.6px(`.85rem`, 권장 14px 미만), "핵심가치" 라벨 13.6px. 잘림·스크롤은 없음 | frontend (선택) |
| O-2 | 문구가 명세와 다름(의미 같음): CFO 작성 경로 "업무 등록 권한이 없습니다…"(명세 "작성 권한이 없습니다"), 저장 안내 "저장 기능은 3단계에서 연결됩니다"·"일정 저장 기능은 6단계에서 연결됩니다"(명세 "다음 단계에서 제공됩니다") | planner·frontend 중 한쪽으로 맞춤 |
| O-3 | `docs/stage2_spec.md` 3.1 라벨 표 S2-09 계획·S2-11 실적이 `12/28(월) ~ 2027/01/01(금)`(종료에만 연도)인데 계약 C절은 양쪽 연도(`2026/12/28(월) ~ 2027/01/01(금)`). 구현·테스트는 계약을 따름. Q-01(같은 해 범위는 연도 없음)도 계약으로 정해졌으니 명세 표 갱신 필요 | product-planner |
| O-4 | 오래된 문서: `CLAUDE.md`(가상 계정 12명, npm test 51개, I-01·I-03 미결로 기재), `docs/api_contract_stage1.md`(role other·dept_name·`own_team_or_created_task`·sales.staff 남아 있음, 2단계 계약 A절이 대체). README는 갱신됨 | 메인 세션·backend |
| O-5 | `npm run import:check`가 `data/app.db`를 읽기 전용으로 열 때 `app.db-shm`(32KB)·`app.db-wal`(0바이트) 보조 파일이 생긴다. 본 파일 해시는 그대로이고 Git 제외 대상이다. 정리 삭제는 권한 확인에서 거부되어 그대로 두었다(서버를 끈 상태라면 삭제해도 되고, 두어도 무해) | 참고 |
| O-6 | 배너 이미지 속 회사명·로고(`ZENITH SOLUTIONS`)와 화이트보드 문구 노출 — HD-05·8단계 확인 항목. 루트 원본 `banner.png`(약 2MB)는 무시 대상이 아니어서 `git add .` 시 커밋된다(유출 정보는 아님, 커밋 여부 결정 필요) | 사용자·planner |
| O-7 | 월요일 시작 그리드에서 1월 화면 앞쪽의 이전 달 칸(12/31)도 오늘로 강조된다(S2-44에서 12/31 기준). 동작상 문제 없음 | 참고 |
| O-8 | 핵심가치 텍스트는 `자유 · 소통 · 행복`(가운뎃점 구분)로 표시되고 명세 HD-02의 제목은 `자유 소통 행복`. 순서·단어 동일, alt는 명세 문구 그대로 | 참고 |
| O-9 | 로그인 전에 열려던 경로로 복귀하는 기능이 있다(2단계 필수 아님). 같은 탭에서 보호 경로를 열었다 로그인하면 `#/`가 아니라 그 경로로 간다. 검증에서는 sessionStorage를 비운 뒤 로그인 후 `#/` 이동을 확인함 | 참고 |

## 6. Git 유출 점검 (재실행)

- `git check-ignore`: `employee_list.md`, `data/app.db`(-shm/-wal 포함), `qa/out/`, `node_modules/`, `.claude/settings.local.json` 모두 무시 대상.
- 커밋 대상 53개 파일(추적 + 미추적·비무시, 신규 `qa/stage2_*.mjs`·`docs/qa/stage2_report.md` 포함)과 전체 Git 이력: 실제 명단 도메인·이메일·이름 **0건**. 바이너리 4개(`banner.png`, `public/img/banner*.jpg`, `조직도.png`)는 문자열 검사 제외, 배너는 육안으로 인명 없음 확인.

## 7. 미검증

없음. (시나리오가 요구한 "stopped.member 세션"은 중지 계정이 로그인할 수 없으므로 fin.member2를 로그인 후 중지해 같은 조건을 만들었고, "개발자 도구 모바일 폭"은 CDP 기기 에뮬레이션으로 대신했다.)

## 8. 판단

- 2단계 완료 조건 **W01·C01 통과**, 로그인·홈·팀 페이지를 포함한 전 경로 **U02 통과**(360·320px 포함). 사용자 결정 6건(기획팀 통일, CFO 표시, 타 부서 없음, 명단에 없으면 자동 중지, 팀장 scope 값, 배너)이 서버·화면·명단 가져오기에 반영된 것을 직접 확인했다.
- 남은 결함 D-01은 낮음 등급이고 인수 기준 ID에 걸리지 않으므로 **3단계 착수를 권고한다.** D-01(또는 명세 수정)과 O-2·O-3·O-4 문서 정리는 3단계 중 처리하고, 처리 후 `node qa/stage2_ui.mjs`로 재검증한다.
- 회사 서버 이전은 해당 없음(7단계 전).

## 9. 재현 명령

```bash
npm test
node qa/stage1_api.mjs; node qa/stage1_roster.mjs; node qa/stage1_ui.mjs
node qa/stage2_api.mjs; node qa/stage2_ui.mjs
node qa/stage2_realfile_check.mjs; node qa/stage1_git_leak_check.mjs   # 실제 명단이 있을 때만, 건수만 출력
```

주요 스크린샷: `qa/out/s2_desktop_home.png`, `qa/out/s2_desktop_team.png`, `qa/out/s2_mobile360_home.png` (그 외 `s2_mobile320_home.png`, `s2_mobile360_team.png`, `s2_mobile360_login.png`, `s2_desktop_home_cfo.png`, `s2_desktop_team_cfo.png`, `s2_w768_home.png`, `s2_w1920_home.png`, `s2_desktop_home_img_blocked.png`, `s2_team_week_thursday.png`).

---

## 재검증(1차) · 2026-11-24 15:15~15:22

결함 D-01과 관찰 O-1·O-2·O-3·O-4·O-7 수정 보고를 받고 처음 검증과 같은 조건(`qa/out/*.db` 매 실행 초기화, 포트 3100~3122, `FAKE_NOW`, 서버 TZ 3종, headless Chrome 157 + 브라우저 LA 시간대, CDP 9333/9334)에서 다시 실행했다. 대상은 미커밋 작업 트리(HEAD `6b73c38`)이며 수정 파일은 `public/js/app.js`·`public/css/app.css`(15:12), `docs/stage2_spec.md`·`CLAUDE.md`·`docs/api_contract_stage1.md`(15:12)이다. 제품 코드는 수정하지 않았다.

### R1. 결과 요약

| 구분 | 통과 | 실패 | 미검증 |
|---|---|---|---|
| 2단계 시나리오 S2-01~S2-63 (50건) | **50** | 0 | 0 |
| 1단계 시나리오 S1-01~S1-33 (30건) | **30** | 0 | 0 |
| 7단계 인수 기준 W01 · C01 · U02 | **3** | 0 | 0 |
| 스크립트 검사 수 | `stage2_api` 204/204, `stage2_ui` 115/115(이전 110, 재검증 항목 추가), `stage1_api` 79/79, `stage1_roster` 61/61, `stage1_ui` 78/78 | 0 | 0 |
| `npm test` | 103/103(기본), 103/103(`TZ=UTC`) | 0 | |

### R2. 결함·관찰별 재검증

| ID | 확인 내용 | 방법 | 결과 | 근거 |
|---|---|---|---|---|
| D-01 (S2-35·TM-07) | `#/team/2?week=2026-11-26`(목) 주소 입력 + 새로고침 | 화면 + CDP 네트워크 기록 | **해결** | 주소 그대로 유지, 화면이 `GET /api/teams/2/weekly?report_date=2026-11-26`을 보내 **400** 수신, `week-invalid` "보고 주차를 열 수 없습니다. 주소의 주차 날짜는 보고일인 금요일이어야 합니다…", 링크 "이번 주로 이동" href `#/team/2`, 주차 라벨 없음, 배너·핵심가치 유지. 링크 클릭 → `#/team/2` "2026년 11월 27일(금) 보고". 토(11-28)·월(11-23)도 같은 안내 |
| D-01 (작성 화면) | `#/team/2/new?type=plan&week=2026-11-26` | 화면 + 네트워크 | **해결** | 주소 유지, 서버 400, 같은 오류 안내 + `#/team/2` 링크, 입력 틀 없음, 배너 유지. 캡처 `qa/out/s2_task_new_week_thursday.png` |
| D-01 회귀 (TM-04) | 날짜 선택기 12-30·01-02·01-01·11-29(일)·11-30(월) | 화면 | 통과 | 각각 그 주 금요일(`2027-01-01`, `2026-11-27`, `2026-12-04`)로 변환 이동 유지 |
| D-01 회귀 | `week=abc`·`2026-02-30`·`#/team/99`·`#/team/abc`·`#/team/99/new` | 화면·API | 통과 | 형식 오류 안내(+`#/team/2`) / 팀 없음 안내(+`#/`), 서버 400·400·404 |
| O-1 (HD-03) | 360·320px `#/` 핵심가치 글자 크기 | 화면(getComputedStyle) | **해결** | 제목 16px, 부제 14px, "핵심가치" 라벨 14px(이전 13.6px). 가로 스크롤·잘림 0건 유지 |
| O-7 | FAKE_NOW 2026-12-31, 2027년 1월 화면 | 화면 | **해결** | 1월·2월 화면 `td.is-today` 0개(이전 달 칸 12/31 강조 없음), 12월 화면에서는 31일만 강조 |
| O-2 | 문구 기대값을 갱신 명세에 맞춤 | 화면 | 통과 | S2-52 "업무 등록 권한이 없습니다. CFO 계정은…", S2-50 "저장 기능은 3단계에서 연결됩니다." 취지, S2-47 "일정 저장 기능은 6단계에서 연결됩니다." |
| O-3 | 명세 3.1 라벨 표·연도 규칙 | 문서 대조 + API | 통과 | 명세 S2-09 계획·S2-11 실적이 `2026/12/28(월) ~ 2027/01/01(금)`(양쪽 연도)로 갱신, 계약 C절 규칙 문장 추가. API 라벨 5건 일치. WK-06·S2-24 "report_date 없음 400 `BAD_REQUEST`" 명시, API 400 `BAD_REQUEST` 확인 |
| O-4 | 문서 갱신 | 문서 확인 | 통과 | `CLAUDE.md` 가상 계정 11명·npm test 103개. `docs/api_contract_stage1.md` 머리에 갱신 안내(other·dept_name·윤영업 제거, scope 변경, 2단계 계약 우선) 추가 — 본문은 "1단계 당시 기록"으로 남김(참고) |
| O-5 | `data/app.db` 보조 파일 | 파일 시각·해시 | 이번에는 생성 안 함 | 실제 명단 확인을 `DB_PATH=qa/out/appdb_copy.db`(본 파일 복사본)로 실행. `data/` 파일 시각·`app.db` 해시(`3678d678…`) 실행 전후 동일. 기존 `app.db-shm`·`-wal`(15:07, 이전 작업에서 생김)은 그대로 둠(Git 무시 대상). 복사본은 실행 후 삭제 |
| O-6·O-8·O-9 | — | — | 변경 없음 | 참고 사항으로 유지(O-6 배너 회사명·`banner.png` 커밋 여부는 8단계·사용자 결정) |

### R3. 스크립트 변경 (`qa/stage2_ui.mjs`)

- CDP `Network.responseReceived` 기록 추가. S2-35 목요일을 "주소 유지 + 서버 400 + 안내 + `#/team/2` 링크 + 클릭 시 이번 주" 판정으로 강화, 토·월 주소 추가, 작성 화면 목요일(TM-07(작성))을 기록용 통과에서 실제 판정으로 바꿈.
- S2-52(문구) "업무 등록 권한이 없습니다", S2-50 `/3단계에서 연결/`, S2-47 `/6단계에서 연결/`로 기대값 갱신(갱신 명세 1.5·CL-07).
- HD-03에 라벨 ≥14px 추가. S2-44에서 1월 화면 이전 달 칸 강조 없음(O-7)을 필수 조건으로 바꿈.
- `stage2_api.mjs`·1단계 스크립트는 기대값 변경 없음(라벨·S2-24는 이미 갱신 명세와 같은 값).

### R4. 실제 명단·Git 유출 점검(재실행)

- `qa/stage2_realfile_check.mjs`(DB 복사본 사용): 데이터 행 19 · 유효 19 · 오류 0, 역할 member 15 · leader 3 · cfo 1, 별칭 행 5건 모두 team_id 1, 중지 예정 10 + 이미 중지 1. 출력의 실제 이름·이메일·로컬 부분·도메인 0건, 실제 파일·`data/app.db` 불변.
- `qa/stage1_git_leak_check.mjs`: 커밋 대상 53개 파일(바이너리 4개 제외)과 Git 이력에서 도메인·이메일·이름 0건. `git check-ignore`: `employee_list.md`, `data/app.db`(-shm/-wal), `qa/out/`, `node_modules/`, `.claude/settings.local.json` 모두 무시 대상.

### R5. 미검증

없음.

### R6. 판단

- D-01 해결, O-1·O-2·O-3·O-4·O-7 반영 확인. 2단계 50건·1단계 30건·W01/C01/U02 전부 통과, 회귀 실패 0건. 남은 결함 없음.
- **3단계 진행 가능.** 회사 서버 이전은 해당 없음(7단계 전).
- 종료 확인: 검증용 서버·Chrome 모두 종료(3000/3100번대/9333/9334 LISTENING 0건, `server/index.js`·QA 프로필 Chrome 프로세스 0건).
- 최신 캡처: `qa/out/s2_desktop_home.png`, `qa/out/s2_desktop_team.png`, `qa/out/s2_mobile360_home.png`, `qa/out/s2_team_week_thursday.png`(D-01 수정 후 오류 화면), `qa/out/s2_task_new_week_thursday.png`.
