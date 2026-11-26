# 3단계 QA 보고서 · 실적·계획 등록과 공동 편집 + 3차 결정(회사명·로고·배너·핵심가치)

2026-11-24 · 작성 `qa-reviewer` · 개발자 보고와 별도로 직접 실행해 확인함

## 1. 대상·환경

| 항목 | 내용 |
|---|---|
| 기준 | PRD_stages.md 3단계·2단계 공통 헤더·7단계 W02·U01·P01·U02, docs/stage3_spec.md(S3-xx), docs/stage2_spec.md(HD-01~09, S2-63~65), docs/api_contract_stage3.md |
| 빌드 | 커밋 6b73c38(PRD만 있음) 위의 미커밋 작업 트리. schema_version 3 |
| 실행 환경 | Windows 11 Pro, Node v24.15.0, Chrome 158 headless(CDP), 브라우저 시간대 America/Los_Angeles, FAKE_NOW 2026-11-24T10:00+09:00 |
| 서버·DB | `server/index.js`를 프로세스로 실행. API 3130(`qa/out/s3_api.db`), 화면 3131(`qa/out/s3_ui.db`), 회귀 3100~3123. 매번 새로 만든 DB |
| 계정 | `data/virtual_employees.md` 가상 계정만 사용 |
| 보호 파일 | `data/app.db` sha256 `30a262d4…` 시작·종료 같음. -wal/-shm 생기지 않음. 루트 `banner.png` sha256 `389e8327…`(1376×768) 시작·종료 같음. 실제 명단 파일은 Git 유출 점검에서 읽기만 함(내용은 기록하지 않음) |
| 정리 | 끝난 뒤 남은 QA 서버·Chrome 프로세스 없음, 3100번대·CDP 포트에서 대기 중인 프로세스 없음 |

스크립트: `qa/stage3_api.mjs`(183개 확인), `qa/stage3_ui.mjs`(101개 확인). 기대값만 갱신한 회귀 스크립트: `qa/stage1_ui.mjs`, `qa/stage2_ui.mjs`. 결과 원문: `qa/out/s3_api_stdout.txt`, `qa/out/s3_ui_stdout.txt`, `qa/out/*_s3reg.txt`, `qa/out/npmtest/`.

## 2. 결과 요약

시나리오 단위 **통과 50 · 실패 1 · 미검증 1** (총 52)

- 세부 확인: 3단계 API 183/183, 3단계 화면 101/101, 회귀 stage1_api 79/79, stage1_roster 61/61, stage1_ui 86/86, stage2_api 204/204, stage2_ui 115/115
- 실패 1건은 `npm test` 반복 실행 중 생긴 테스트 환경 결함(D-01, D-02)이다. 제품 기능 결함은 없다.

## 3. 시나리오별 결과

확인 방법: API는 HTTP 직접 호출과 qa DB 직접 조회, 화면은 headless Chrome.

### 3.1 등록·입력 검증 (W02)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-01 | 재무팀 실적 작성 화면 | fin.member | 화면 | 통과 | 선택지 자금·회계만, 필수 표시는 그룹구분·업무명, 등록자 김재무(읽기 전용), 라벨 완료일, date 입력, 카운터 `0 / 300`, maxlength 없음 |
| S3-02 | 정상 등록→목록 | fin.member | 화면+API | 통과 | 201, draft·v1·created_by=본인·updated null. `week=2026-11-27`로 이동. 주간 실적 영역에 회색 원(rgb 156,163,175)·작성중·자금·업무명·완료일 2026-11-26·등록자 김재무 · 재무팀. POST 본문에 등록자·이름·이메일·status 없음 |
| S3-03 | 그룹 검증 | fin.member | API | 통과 | IR·준법·기획·빈 값·null·X·' 자금'·누락 → 모두 400 `fields.group_name`, 행 수 변화 없음. 기획(IR·기획)·준법(준법) 교차 확인도 통과 |
| S3-04 | 업무명 | fin.member | API | 통과 | 빈 값·공백만·101자·줄바꿈·CR·제어 문자·누락·숫자 → 400. 앞뒤 공백 포함 100자 → 201(trim). 이모지 100개 → 201, 101개 → 400 |
| S3-05 | 한글 300자 | fin.member | API | 통과 | 201, content_length 300, GET 값 같음 |
| S3-06 | 한글 301자 | fin.member | API | 통과 | 400, "주요 내용은 300자 이하로 입력해 주세요. (현재 301자)", 행 수 변화 없음 |
| S3-07 | 줄바꿈 경계 | fin.member | API+화면 | 통과 | 290+LF10 → 300 저장. 290+CRLF10 → 300 저장(`\r` 없음). 291+LF10과 291+CRLF10 → 400(현재 301자). 290+단독 CR10 → 300 저장. 화면 카운터 300/300 |
| S3-08 | 이모지 경계 | fin.member | API+화면 | 통과 | 299+😀 → 201(300자, 이모지 보존). 300+😀 → 400. 화면에서 299+😀 입력 시 카운터 300/300이고 입력이 막히지 않음 |
| Q3-03 등 | NFD·결합 이모지·탭·공백 | fin.member | API+화면 | 통과 | NFD 한글 300자(자모 600개) → 201(NFC로 300). NFD 301자 → 400(현재 301자). 295+가족 이모지(코드 포인트 5) → 300 저장, 296+가족 이모지 → 400. 탭 허용, NUL 거부, 앞뒤 공백 유지. 화면 카운터는 NFD 300자를 300으로 셈. DB 저장값 = 응답값 |
| S3-09 | 수정 시 301자 | plan.member | API | 통과 | 400. 내용·v1·updated_by null 그대로 |
| S3-10 | 준법·기획 작성 | law/plan | API(+회귀 화면) | 통과 | /api/teams: 준법 기본 그룹 `준법`, 기획 IR·기획. 다른 팀 그룹은 400 |
| S3-11 | 기타 필드 | fin.member | API | 통과 | 목요일·형식 오류·없는 날짜의 report_date, foo·누락 kind, 2026-02-30·형식 오류 due_date, 문자열·누락·0·1.5 team_id → 각 필드 400. team 99 → 404 TEAM_NOT_FOUND. text/plain·배열·깨진 JSON → 400 BAD_REQUEST, 100kb 초과 → 413 |
| S3-12 | 화면 오류 표시 | fin.member | 화면 | 통과 | 빈 업무명·301자 → 필드 아래 한국어 오류, 요청 없음. 개발자 도구로 그룹 `IR`을 주입해 서버가 400을 돌려주면 그룹구분 아래 "재무팀의 그룹(자금, 회계)…" 표시, 입력값 유지, 페이지 이동 없음 |

### 3.2 등록자·위조·동명이인 (U01)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-20 | POST 위조 필드 | fin.member | API+DB | 통과 | created_by·updated_by·deleted_by/at·status·display_name·email·user_id·version 9·created_at·task_id를 넣어도 created_by=fin.member, draft, v1, updated null. DB의 deleted_* null이고 목록에 표시됨 |
| S3-21 | PATCH 위조 필드 | plan.member | API | 통과 | title만 바뀜. created_by 김재무, team 2·2026-11-27·actual 유지, updated_by 박기획, v2, created_at 그대로 |
| S3-22 | 동명이인 | gildong.fin/plan | API | 통과 | `홍길동 · 재무팀` / `홍길동 · 기획팀`, user_id 다름 |
| S3-23 | 중지된 원등록자 | fin.member2→fin.member | API | 통과 | 중지 후에도 상세·목록에 `오재무 · 재무팀` 표시. 다른 사람이 수정해도 원등록자 유지 |
| TK-10 | DB 불변 | — | DB | 통과 | qa DB에서 created_by를 직접 UPDATE하면 트리거가 거부함 |

### 3.3 공동 편집 (U01·P01)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-30 | 다른 팀원이 수정 | fin.member→plan.member | 화면+API | 통과 | 수정 화면의 그룹은 업무 팀(재무팀) 기준, 등록자 칸은 `김재무 · 재무팀`. 저장 후 상세에 원등록자 김재무 · 재무팀, 최종 수정자 박기획 · 기획팀과 수정 시각 표시. 목록 등록자는 김재무 유지. PATCH 본문은 version과 입력 필드뿐 |
| S3-31 | 팀장이 이어서 수정 | fin.leader | API | 통과 | v3, updated_by 이재무장 |
| S3-32 | 본인 수정 | fin.member | API | 통과 | updated_by=김재무, v4 |
| S3-33 | 기획팀원이 재무팀에 등록 | plan.member | API | 통과 | team_id 2, org_label 기획팀 |
| S3-34 | 준법팀장이 기획 항목 수정 | law.leader | API | 통과 | 원등록자 박기획, 수정자 한준법장 |
| S3-35 | 타 팀원 항목 삭제 | plan.member / fin.leader | API+화면+DB | 통과 | 204, 목록에서 빠짐, DB 행 남음, deleted_by=삭제자, deleted_at 기록, created_by 유지 |

### 3.4 삭제

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-40 | 확인 대화 | fin.leader | 화면 | 통과 | `<dialog>` 모달(window.confirm·브라우저 대화 0회). 재무팀 / 2026년 11월 27일(금) 보고 / 차주 계획 / 업무명 / 김재무 · 재무팀 / "삭제 범위: 이 항목 1건, 코멘트 포함" |
| S3-41 | 취소 | fin.leader | 화면 | 통과 | DELETE 요청 0건, 대화 닫힘, 상세 화면 유지, DB 그대로 |
| S3-42 | 삭제 후 조회 | fin.leader | 화면+API+DB | 통과 | `DELETE ?version=1` 1건 → 팀 페이지(해당 주차)로 이동, 목록에서 빠짐, 같은 주차 다른 항목 유지. GET·PATCH·DELETE 재요청 모두 404 TASK_NOT_FOUND, 재요청 뒤에도 deleted_by/at 그대로. 삭제된 상세 주소는 "업무를 찾을 수 없습니다" |
| S3-43 | 옛 version으로 삭제 | plan.member | API | 통과 | 409, `error.current.version`=2, 삭제 안 됨 |
| S3-44 | version 오류 | plan.member | API | 통과 | 없음·빈 값·abc·0·-1·1.5·중복 쿼리·공백 → 400 `fields.version`, 삭제 안 됨 |

### 3.5 동시 수정

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-50 | 동시 PATCH | 9계정 10요청 | API | 통과 | 같은 version 1로 동시 요청 → 200 1건, 409 9건(모두 current v2). DB는 성공한 요청 값. 동시 DELETE 2건·PATCH 2건 → 성공 1건(204), 나머지 404 |
| S3-50 | 화면 409 | plan.member(+fin.member API) | 화면 | 통과 | "다른 사용자가 먼저 수정했습니다" 안내를 먼저 표시하고 입력 중인 값은 유지. "최신 내용 불러오기"를 누르면 A 변경분 반영 |
| S3-51 | 최신 기준 재저장 | plan.member | 화면+API | 통과 | v4(화면)/v3(API), updated_by 박기획, created_by 김재무 |
| S3-52 | version 형식 | plan.member | API | 통과 | 없음·"x"·"3"(문자열)·0·-1·3.5·null·배열 → 400, 변경 없음. 옛 version+301자 → 409(입력 검증보다 version 검사가 먼저) |
| Q3-01 | 값 변경 없는 PATCH | plan.member | API+DB | 통과 | 같은 값(업무명 앞뒤 공백, 내용 CRLF), version만, 무시 필드만 보낸 요청 → 200. version·updated_by·updated_at 그대로 |

### 3.6 CFO·중지·비로그인 (P01·P03)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3-60 | CFO 조회 | cfo | 화면+API | 통과 | 목록·상세 200, can_edit/can_delete false. 작성·수정·삭제 버튼 없고 읽기 전용 안내 표시 |
| S3-61 | CFO 등록 | cfo | API | 통과 | 403 FORBIDDEN, 행 생성 없음. 잘못된 본문도 403 |
| S3-62 | CFO 수정·삭제 | cfo | API+DB | 통과 | 올바른 version·틀린 version·version 없음·301자로 PATCH → 모두 403. DELETE(version 있음·없음) 403. 없는 항목에 PATCH해도 403. 항목 행은 바이트까지 그대로 |
| S3-63 | CFO 직접 URL | cfo | 화면 | 통과 | 작성·수정 경로를 새로고침으로 열면 권한 없음 안내, 양식·저장 버튼 없음, 변경 요청 0건 |
| S3-64 | 중지 계정 로그인 | stopped.member | API | 통과 | 403 ACCOUNT_INACTIVE, 쿠키 없음 |
| S3-65 | 로그인 중 중지 | fin.member2 | API | 통과 | POST 403 ACCOUNT_INACTIVE(생성 없음) → 다음 GET 401 → 재로그인 403 |
| S3-66 | 비로그인 | — | API | 통과 | GET·POST·PATCH·DELETE 업무 API와 팀 주간 API 모두 401 UNAUTHENTICATED |
| S3-67 | 잘못된 ID | fin.member | API | 통과 | abc·0·999999·-1·1.5·01·1e2·%20 × GET/PATCH/DELETE → 404 TASK_NOT_FOUND |

### 3.7 목록·상세 표시

| ID | 시나리오 | 결과 | 근거 |
|---|---|---|---|
| S3-70 | 등록 순서 | 통과 | 3건이 created_at 오름차순, 모두 draft |
| S3-71 | 예정일 수정 후 주차 | 통과 | 예정일을 12-17로 바꿔도 2026-11-27 보고의 계획에만 표시됨(12-04·12-11·12-18에는 없음) |
| S3-72 | HTML 이스케이프 | 통과 | 목록·상세·삭제 대화에서 `<img onerror>`·`<b>`·`<script>`가 글자 그대로 표시됨. main·dialog 안에 생성된 요소 0, 스크립트 실행 없음(`window.__xss` 없음). 줄바꿈 3줄 유지(pre-wrap) |
| S3-73 | 수정자 표시 | 통과 | 수정하지 않은 항목은 수정자 없음. 수정한 항목은 수정자와 KST 시각(`YYYY-MM-DD HH:mm`, API `+09:00`) |

### 3.8 공통 헤더·배너·로고 (U02, HD-01~09, S2-63~65)

| ID | 시나리오 | 결과 | 근거 |
|---|---|---|---|
| S3-90 | 1280·1920 모든 경로 | 통과 | `#/login`, `#/`, `#/me`, `#/team/2`, 작성, 상세, 수정, 일정 틀, `#/nope`, 삭제 대화, 권한 없음·삭제 항목 오류 화면을 주소 입력과 새로고침으로 열었고 각 화면이 실제로 표시됨을 확인. 배너 표시 크기는 573.3×320, 비율 1.7917(=1376/768). 이미지를 자르는 조상 요소 없음, object-fit fill, 문서 최상단. 앱 바에 WONIK 로고(`/img/wonik-logo.svg`, 비율 유지)와 `원익피앤이`, 앱 이름 표시. 핵심가치 텍스트 자유·소통·행복과 부제, alt 문구 있음 |
| S3-91 | 360 | 통과 | 팀·상세·작성·수정·첫 화면·로그인에서 배너 360×200.9(폭 전체, 비율 같음), scrollWidth 360, 헤더 넘침·말줄임 없음, 핵심가치 16px·부제 14px, 삭제 대화가 화면 안에 들어옴 |
| HD-04 | 헤더 동일 | 통과 | 모든 경로·폭에서 배너·핵심가치·앱 바 제목의 outerHTML이 1종 |
| HD-02 | 공식 핵심가치 | 통과 | 헤더·alt에 "임시"·"확인 필요" 표기 없음 |
| HD-08 | 탭 제목 | 통과(관찰 O-3) | 모든 화면 제목이 `원익피앤이 경영관리본부 주간업무·일정관리`로 끝남. 화면별 접두어가 붙음(예: `업무 상세 · …`) |
| 눈 확인 | 인물·문구·사인 | 통과 | `s3_banner_1920_dpr2.png`, `s3_1920_login.png`, `s3_360_login.png`: 인물 6명 이상(앞줄 5명·뒷줄 3명)이 잘리지 않음. 원본 `banner.png`와 구도가 같음(위아래·좌우 잘림 없음). '자유 소통 행복'과 부제 보임. 기둥 사인은 ZENITH SOLUTIONS 대신 `WONIK 원익피앤이`. 360px에서는 작지만 알아볼 수 있음 |
| S3-92a | 요소 검사 | 통과 | 배너 img에 cover 없음(`cover`는 흐린 배경 장식 `.banner__bg::before`에만 쓰임). 로고 경로는 `public/js/core-values.js` 한 곳에서만 참조. public/에 `ZENITH` 문자열 0, 합성 이미지를 눈으로 봐도 없음 |
| S3-92b | 루트 banner.png Git 추적·불변 | 미검증(일부 통과) | 해시는 작업 전후 같고, `.gitignore`로 제외되지 않아 커밋 대상에 포함됨. 다만 저장소에 PRD 커밋만 있어 아직 추적 파일이 아니므로 `git diff --stat banner.png`로 확인할 수 없음 |
| S2-63 | 이미지 차단 | 통과(회귀) | stage2_ui: 차단해도 핵심가치 텍스트 표시 |

### 3.9 기타

| ID | 시나리오 | 결과 | 근거 |
|---|---|---|---|
| NPM | `npm test` 반복 | **실패** | 정상 환경 43회 중 41회 통과(131/131), 2회 실패(D-01). auth.test.js 전체 실패는 정상 환경에서 재현되지 않았고, 환경 변수가 남아 있으면 재현됨(D-02) |
| 회귀 | stage1·stage2 스크립트 | 통과 | 기대값 갱신: stage1_ui 헤더 검사에 로고·회사명·탭 제목·`.banner__bg` 구조·임시 표기 없음 추가, 라벨 `U02(임시)`→`U02`. stage2_ui S2-50은 저장 활성·안내 문구 제거로, 300자 자르기 기대를 "maxlength 없음, 305/300 표시"로 변경. stage2 `/api/tasks/:id` 404는 빈 DB에서만 성립하므로 의미를 "빈 DB"로 표기(API 스크립트는 그대로 통과) |
| GIT | 유출 점검 | 통과 | `node qa/stage1_git_leak_check.mjs`: 대상 62개 파일 기준 실제 이메일 0·실명 0, Git 이력 0. 도메인 일치 4건은 모두 회사 공개 사이트 URL(로고 출처 표기)이고 `@` 앞붙음 0. 바이너리 4개 중 `조직도.png`는 눈으로 확인해 인원수만 있고 이름 없음. `employee_list.md`·`data/app.db`·`qa/out/`은 무시 대상 |

## 4. 결함

### D-01 `npm test`가 Windows에서 가끔 실패함(임시 디렉터리 삭제 경합) — 중간 · backend-developer

- 재현: PowerShell에서 `npm test`를 반복 실행. 13회 중 2회 실패했다(Git Bash 순차·병렬 30회에서는 0회).
- 실제(원문 `qa/out/npmtest/pwsh_1.txt`, `pwsh_2.txt`):
  - `✖ HOST=localhost는 기동 … Error: ENOTEMPTY, Directory not empty: \\?\C:\Users\PNE\AppData\Local\Temp\ww-test-O6TFz3 … at ChildProcess.<anonymous> (test\startup.test.js:43:14)`
  - `✖ AUTH_MODE=prod + 빈 DB → 계정 0건, 안내 로그 … Error: EPERM, Permission denied: …\ww-test-A5gqrs … at TestContext.<anonymous> (test\startup.test.js:119:8)`
- 원인 추정: 자식 프로세스 종료 직후 SQLite 파일 핸들이나 백신 검사가 남아 있는 상태에서 `fs.rmSync(dir, {recursive, force})`를 재시도 없이 호출한다. `test/helpers.js`의 `stop()`도 같은 방식으로 `child.once('exit')` 콜백 안에서 `rmSync`를 부른다. 여기서 예외가 나면 테스트 밖의 uncaught 예외가 되어 그 파일(예: auth.test.js)의 `after`가 실패하고 파일 전체가 실패로 보일 수 있다.
- 기대: 제품과 무관한 정리 단계 때문에 테스트가 실패하지 않아야 한다. `rmSync(..., { maxRetries: 5, retryDelay: 100 })` 또는 try/catch로 정리 실패를 무시하는 방안을 권고한다.

### D-02 테스트가 셸 환경 변수 `SEED_FILE`·`SESSION_TTL_HOURS`에 영향을 받음(auth.test.js 전체 실패 재현) — 중간 · backend-developer

- 재현: `SEED_FILE=qa/out/none.md npm test`(PowerShell은 `$env:SEED_FILE='…'; npm test`) → 85 통과 / 23 실패, `✖ AUTH_MODE=dev 서버`(auth.test.js 스위트 전체)·스키마 버전·2단계 API 실패(`qa/out/npmtest/env_SEED_FILE.txt`). `SESSION_TTL_HOURS=0`이면 40건 실패(`env_SESSION_TTL_HOURS.txt`).
- 원인: `test/helpers.js`·`startup.test.js`가 `...process.env`를 그대로 넘기고 PORT·HOST·DB_PATH·AUTH_MODE만 덮어쓴다. CLAUDE.md 안내처럼 PowerShell 세션에서 `$env:…`를 설정한 뒤 같은 세션에서 `npm test`를 실행하면 결과가 달라진다. 백엔드가 겪은 auth.test.js 전체 실패의 가장 유력한 원인이다(원문이 없어 확정은 못 함).
- 위험: `SEED_FILE`이 실제 명단을 가리키는 세션에서 테스트를 돌리면 임시 DB에 실명이 들어가고 assert 실패 출력에 실명·이메일이 찍힐 수 있다(이번 검증에서는 실제 명단으로 시도하지 않음).
- 기대: 테스트용 서버 환경에서 `SEED_FILE`·`SESSION_TTL_HOURS`·`COOKIE_SECURE`·`FAKE_NOW`(테스트가 직접 주는 경우 제외)를 명시적으로 지우거나 고정한다.

제품 기능(API·화면) 결함은 없다.

## 5. 관찰(결함 아님, 판단 필요)

| ID | 내용 | 담당 |
|---|---|---|
| O-1 | 데스크톱 배너 높이 상한이 320px이라 1920px에서도 573×320(폭의 약 30%)으로 표시된다. HD-05가 상한을 허용하고 잘림이 없으며 문구·사인도 보이지만, 사인 글자는 작다. 키울지 기획 확인 권장 | product-planner / frontend |
| O-2 | DB의 `deleted_at`·`updated_at`이 UTC ISO(`…Z`)로 저장된다. 시각 자체는 정확하고 API 응답은 KST(+09:00)로 바꿔 준다. S3-42의 "deleted_at(KST) 기록"을 저장 형식으로 볼지 확인 필요(삭제 시각을 보여 주는 화면은 1차 범위 밖) | backend / planner |
| O-3 | 탭 제목이 `화면명 · 원익피앤이 경영관리본부 주간업무·일정관리` 형식이다. HD-08 문구는 제목 그 자체만 요구하므로 접두어 허용 여부 확인 권장(1·2단계부터 같은 방식) | planner |
| O-4 | PATCH 순서: 본문이 JSON 객체가 아니면 없는 항목보다 400이 먼저 나온다(계약 순서 403→404…와 조금 다름). 영향 낮음 | backend |
| O-5 | 데스크톱(DPR 1)에서는 `sizes` 설정 때문에 768w 이미지가 선택된다. 1920·DPR2에서는 1376w. 선명도에는 문제없음 | 참고 |

## 6. 미검증

| 항목 | 사유 |
|---|---|
| S3-92b 루트 `banner.png` Git 추적 상태·`git diff` | 아직 커밋 전이라 추적 파일이 없다. 해시가 변하지 않았고 무시 대상이 아님은 확인함. 첫 커밋 뒤 `git ls-files banner.png`로 재확인 필요 |
| auth.test.js 전체 실패의 원래 원문 | 정상 환경 43회에서 재현되지 않음. 같은 증상은 D-02 조건에서 재현했고, D-01도 같은 영향을 줄 수 있는 경로로 확인함 |
| 실제 명단 대조(stage1/2 realfile 스크립트) | `data/app.db` 옆에 -wal/-shm을 만드는 경로라 이번에는 실행하지 않음(3단계 변경과 무관) |

## 7. 판단

- 3단계 인수 기준(W02, U01·P01 업무 부분, 삭제 후 목록 제외·삭제 기록)과 3차 결정 반영(U02, HD-01~09, S2-63~65)은 기능상 모두 통과했다.
- **4단계 진행 가능.** 단, D-01·D-02(테스트 안정성·격리)는 4단계 테스트가 늘기 전에 backend-developer가 고친 뒤 `npm test`를 PowerShell 10회 이상 반복해 재검증하기를 권고한다. S3-92b는 첫 커밋 뒤 확인한다.
- 회사 서버 이전은 7단계 전 항목을 통과하기 전까지 권고하지 않는다.

## 8. 주요 스크린샷 (`qa/out/`)

`s3_1280_login.png`, `s3_1280_team_list.png`, `s3_1280_task_detail.png`, `s3_1280_task_edit.png`, `s3_1280_task_new_server_error.png`, `s3_1280_version_conflict.png`, `s3_1280_delete_dialog.png`, `s3_1280_xss_detail.png`, `s3_1280_cfo_team.png`, `s3_1280_cfo_new_forbidden.png`, `s3_1920_login.png`, `s3_1920_team.png`, `s3_1920_delete_dialog.png`, `s3_360_login.png`, `s3_360_team.png`, `s3_360_task_detail.png`, `s3_360_task_new.png`, `s3_360_task_edit.png`, `s3_360_home.png`, `s3_360_delete_dialog.png`, `s3_banner_1920_dpr2.png`, `s3_appbar_logo.png`

## 9. 재검증(1차) · D-01·D-02 수정 확인

2026-11-24 · 작성 `qa-reviewer`

### 9.1 대상·환경

| 항목 | 내용 |
|---|---|
| 변경 범위 | `test/helpers.js`(childEnv·rmDir·spawnTracked·waitClose·killAndWait 추가), `test/startup.test.js`·`schema.test.js`·`roster.test.js`·`stage2.test.js`가 이를 사용, D-02 회귀 테스트 1건 추가. 이 보고서 최초 작성 시각 이후 바뀐 파일을 찾아 보니 `test/` 아래 5개 파일뿐이었다. `server/`·`scripts/`·`public/`·`data/` 변경 없음 |
| 확인 | 테스트 파일 전체에서 자식 프로세스를 띄우는 곳(spawn·spawnSync)은 모두 `childEnv()`를 사용하고, `...process.env` 직접 전달은 없음. 임시 폴더 삭제는 모두 `rmDir()`(maxRetries 10, 실패 시 경고만)을 거침 |
| 실행 환경 | Windows 11 Pro, PowerShell 7, Node v24.15.0. 테스트 132개(suites 20) |
| 보호 파일 | `data/app.db` sha256 `30a262d4…` 시작·종료 같음, -wal/-shm 없음. `banner.png` `389e8327…` 같음 |
| 정리 | 끝난 뒤 weekly_work 관련 node·Chrome 프로세스 0, 3100~3140·CDP 포트 대기 0. 오염 변수는 `finally`에서 모두 해제했고 해제 후 남은 변수 0 |

### 9.2 결과

| ID | 시나리오 | 방법 | 결과 | 근거 |
|---|---|---|---|---|
| D-01 | PowerShell에서 `npm test` 순차 반복 | `npm test` 25회 | **통과** | 25/25 종료 코드 0, 매회 132/132. ENOTEMPTY·EPERM 0, 정리 실패 경고 0 |
| D-01 | 임시 폴더 누수 | 매회 `%TEMP%\ww-test-*` 개수 | **통과** | 전 과정(정상 25회 + 오염 10회) 146 → 146, 증가 0(146개는 수정 전 실행에서 남은 것) |
| D-02 | 오염 환경 일괄 | `SEED_FILE=qa/out/none.md`, `SESSION_TTL_HOURS=0`, `FAKE_NOW=2026-12-31T10:00:00+09:00`, `COOKIE_SECURE=1`, `TZ=America/Los_Angeles`, `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3999`, `AUTH_MODE=prod`, `DB_PATH=qa/out/leak_should_not_exist.db`를 함께 설정하고 4회, 이어서 `FAKE_NOW=2026-12-31`로 바꿔 2회 | **통과** | 6/6 종료 코드 0, 132/132. `leak_should_not_exist.db` 생기지 않음(DB_PATH 비상속 확인) |
| D-02 | 수정 전 재현 조건 단독 | `SEED_FILE`(수정 전 23건 실패), `SESSION_TTL_HOURS=0`(수정 전 40건 실패), `COOKIE_SECURE=1`, `FAKE_NOW=2026-12-31` 각각 1회 | **통과** | 4/4 132/132 |
| D-02 | 회귀 테스트 | 코드 확인 + 실행 | **통과** | `startup.test.js` "테스트 헬퍼: 자식 프로세스 환경 변수 격리(D-02)"가 앱 변수 10종에 `leaked-*`를 넣고 childEnv 결과에 없음·명시값만 있음·PATH 유지를 확인하며, 매회 통과 |
| 회귀 | 3단계 API·화면 | `qa/stage3_api.mjs`, `qa/stage3_ui.mjs` | 통과 | 183/183, 101/101 |
| 회귀 | 2단계 API·화면 | `qa/stage2_api.mjs`, `qa/stage2_ui.mjs` | 통과 | 204/204, 115/115 |
| 회귀 | 1단계 API·명단·화면 | `qa/stage1_api.mjs`, `qa/stage1_roster.mjs`, `qa/stage1_ui.mjs` | 통과 | 79/79, 61/61, 86/86 |

요약: **통과 8 · 실패 0 · 미검증 0**. `npm test`는 PowerShell에서 총 35회(정상 25, 오염 10) 모두 통과. 3.9 NPM 항목은 실패에서 **통과**로 바뀐다. D-01·D-02 종결.

원문: 실패가 없어 `qa/out/npmtest/`에 새로 저장한 실패 원문은 없다. 회귀 출력은 `qa/out/stage3_api_r1.txt`, `stage3_ui_r1.txt`, `stage2_api_r1.txt`, `stage2_ui_r1.txt`, `stage1_api_r1.txt`, `stage1_roster_r1.txt`, `stage1_ui_r1.txt`.

### 9.3 참고(결함 아님)

- 오염 변수는 `npm test`를 돌리는 테스트 실행 프로세스 자신에게도 들어간다. 지금은 프로세스 안에서 도는 테스트(weeks·permissions 등)도 영향을 받지 않았지만, 4단계에서 서버 모듈을 직접 require하는 테스트를 추가할 때는 같은 격리 원칙(환경 변수에 의존하지 않고 값을 인자로 넘김)을 지켜야 한다.
- QA 스크립트(`qa/lib.mjs`)는 지금도 `...process.env`를 상속한다. QA는 정리된 셸에서 실행했으므로 결과에는 영향이 없다(QA 소유 파일, 제품 무관).
- 6장의 미검증 항목(S3-92b, 실제 명단 대조)은 이번 재검증 범위 밖이라 그대로 남는다.

### 9.4 판단

- D-01·D-02 수정이 확인되었고 회귀가 없다. **4단계 진행 가능.**
- S3-92b는 첫 커밋 뒤 확인한다. 회사 서버 이전은 7단계 전 항목을 통과하기 전까지 권고하지 않는다.
