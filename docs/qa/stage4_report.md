# 4단계 QA 보고서 · 실적 생성·이월(작성 화면 드롭다운)·Drop

2026-11-25 · 작성 `qa-reviewer` · 개발자 보고와 별도로 직접 실행해 확인함 · 제품 코드 수정 없음

## 1. 대상·환경

| 항목 | 내용 |
|---|---|
| 기준 | `docs/api_contract_stage4.md` A·B·D·F절 + **G1~G7과 사용자 확인 줄**(G가 D4-03·D4-05의 이월 부분, C절 carry 엔드포인트, E절 이월 화면을 대체), `docs/stage4_spec.md`(S4-01~67, 폐지 시나리오 S4-04·05·07·15·31 제외), `PRD_stages.md` 4단계·7단계 W03~W05·U02, 3.5단계 저장 규칙 |
| 빌드 | 커밋 6b73c38 위의 미커밋 작업 트리. schema_version 6 |
| 실행 환경 | Windows 11 Pro, Node v24.15.0, Chrome headless(CDP), 브라우저 시간대 America/Los_Angeles, FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27) |
| 서버·DB | `server/index.js`를 프로세스로 실행. API 3170·3171(같은 DB를 쓰는 두 프로세스, `qa/out/s4_api.db`), 마이그레이션 3172~3174(`qa/out/s4_mig*.db`), 화면 3175(`qa/out/s4_ui.db`), 회귀 3100~3163. 모두 임시 DB. 사용자 3000 서버와 `data/app.db`는 건드리지 않음 |
| v5 원본 DB | `qa/out/s4_v5src/s4_api.db` — 이월 방식 변경 **전** 4단계 코드로 이전 QA(12:50)가 만든 실제 v5 DB(업무 372건, 이월 100, 실적 생성 74, Drop 26, 삭제 29, 두 경로 중복 활성 이월 2쌍). 사본으로만 시험 |
| 계정 | `data/virtual_employees.md` 가상 계정만(fin.member·fin.member2·fin.leader·plan.member·law.member·gildong.fin·gildong.plan·cfo·stopped.member) |
| 보호 파일 | 루트 `banner.png` sha256 `389e83272c17f491…` 그대로. 실제 명단 유출 점검(`qa/stage1_git_leak_check.mjs`) 도메인·이메일·이름 0건 |
| 정리 | 끝난 뒤 3000(사용자 서버) 외 QA 서버·CDP 포트 대기 없음 |

새 스크립트: `qa/stage4_api.mjs`(132개 확인, 이전 carry 방식용 내용을 G절 기준으로 다시 작성), `qa/stage4_ui.mjs`(82개 확인). 결과 원문: `qa/out/s4_api_results.json`, `qa/out/s4_api_concurrency.json`, `qa/out/s4_ui_results.json`, `qa/out/s4_ui_shots.json`, 로그 `qa/out/s4_api.log`, `qa/out/s4_ui.log`, 회귀 로그 `qa/out/s4_regress/`.

## 2. 결과 요약

시나리오 단위 **통과 48 · 실패 0 · 미검증 1**

- 세부 확인: 4단계 API 132/132, 4단계 화면 82/82
- `npm test`: **180/180 통과**
- 회귀(새 계약 반영 후): stage1_api 79/79, stage1_roster 61/61, stage1_ui 74/74, stage2_api 204/204, stage2_ui 125/125, stage3_api 183/183, stage3_ui 102/102, stage3b_api 80/80, stage3b_ui 71/71, stage3b_addchg_ui 44/44, layout_after_check 146/146, layout_measure 정상 종료(`qa/out/s4_layout.json`)
- **제품 결함 없음.** 회귀 실패는 모두 계약 변경(사용자 칩 제거, `#/login`이 로그아웃하지 않음, schema 6)으로 기대값이 바뀐 것이었고, 스크립트를 고친 뒤 전부 통과했다(5절). 관찰 사항 4건은 6절.

## 3. 시나리오별 결과

확인 방법: API = HTTP 직접 호출 + qa DB 직접 조회(readOnly). 화면 = headless Chrome에서 실제 선택·입력·클릭, 보낸 요청 본문은 CDP Network로 캡처.

공통 데이터 세트 D(spec 7절, R=11/20): P1 = fin.member plan(11/13) `자금수지 점검`, A1 = P1 실적 생성 actual(11/20), B1 = 직접 등록 actual(11/20) 회계 `결산 준비`, P2 = plan(11/20), A0 = actual(11/13), P0 = plan(11/06), PL = fin.leader plan(11/13), PX = fin.member가 기획팀에 쓴 plan(11/13), PD = 삭제, CD = Drop된 이월 계획(11/13). 여기에 홍길동(재무)·홍길동(기획, 재무팀 페이지에 작성) 업무를 더했다.

### 3.1 이월 — 작성 화면 드롭다운 (W04)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S4-50 | 11/20 보고 차주 계획 작성, 그대로 `직접 입력`으로 저장 | fin.member | 화면·API | 통과 | 라벨 `이월할 전주 업무`, 첫 선택지 `직접 입력`(값 '', 기본 선택), 업무명 줄 바로 위. 저장 요청 본문에 `carry_from_task_id` 키 없음, 201·source null, 상세에 출처 줄 없음, 수정 화면 Drop 체크박스 없음. **P1과 같은 제목(P1이 이미 이월된 상태)도 두 번 저장됨**(제한 없음), API `carry_from_task_id: null`도 일반 작성 |
| S4-51 | 재무팀 업무 없는 계정 | fin.member2 | 화면·API | 통과 | 후보 `items: []`, 드롭다운 `직접 입력`만 + "이월할 전주 업무가 없습니다. 직접 입력해 주세요.", 저장 → 녹색 확정 |
| S4-52 | 그룹 `회계`·예정일 11/26 먼저 정한 뒤 P1 선택, 업무명 수정 후 임시저장 → 수정 화면에서 저장 | fin.member | 화면·API | 통과 | 선택 시 업무명·주요 내용만 P1 값, 그룹 회계·예정일 11/26 유지. `직접 입력`으로 되돌려도 입력 유지. 요청 본문: `carry_from_task_id=P1`, 그룹 회계·예정일·수정 제목, 등록자 필드 없음. 생성 1건 draft·carry·carry_key=P1·created_by 김재무, 현황(`#/team/2?week=2026-11-20`) 복귀. 목록 `이월` 배지 + 회색 원 `작성중`(rgb 156,163,175) → 저장 후 녹색 원 `확정`(rgb 22,163,74), 확정자 김재무. 상세 "이월 출처: 11/13 보고 차주 계획 · 자금수지 점검" + 원본 링크. P1 DB 행 전체 불변. 본문에 created_by·이름·이메일·status·source_*·carry_key·is_dropped·confirmed_by를 넣어도 무시 |
| S4-53 | 후보 조회 R=11/20 | fin.member | API·화면 | 통과 | items = [P1, A1, B1] 순서 정확(plan 먼저, 각 created_at 순). P2·A0·P0(2주 전)·PL·PX·PD·CD·홍길동 2명 업무 없음. 필드 kind_label·group_name·title·content·report_date·status·existing_carry(null). 화면 표기 `자금수지 점검 (계획·자금)` / `자금수지 점검 (실적·자금)` / `결산 준비 (실적·회계)`. 확정 항목도 후보, 보고일보다 먼저 쓴 plan(12/04)도 R=12/11 후보(작성일 무관) |
| S4-54 | 타인 업무 | fin.member, fin.leader, 홍길동 2명 | API·화면 | 통과 | fin.leader 후보 = [PL]만(화면도 같음). fin.member → PL, fin.leader → P1(confirm 포함), fin.member → 홍길동(재무)·홍길동(기획) 업무, 홍길동(기획) ↔ 홍길동(재무)(동명이인) 모두 403 `CARRY_NOT_OWNER`, 생성 없음. 홍길동(재무) 화면 후보는 본인 계획만, 등록자 `홍길동` |
| S4-55 | 다른 팀 원본 | fin.member | API·화면 | 통과 | team 2 + PX → 400 `CARRY_TEAM_MISMATCH`. 기획팀 작성 화면 후보 = [직접 입력, `기획팀 계획 PX (계획·IR)`], team 1로 이월 201 |
| S4-56 | 주차 불일치 | fin.member | API | 통과 | R=11/20에 P2(plan 11/20)·A0(actual 11/13)·P0(plan 11/06)·actual(11/27)·plan(12/04) → 모두 400 `CARRY_WEEK_MISMATCH`, 생성 없음 |
| S4-57 | 선택 후 취소 / 사이드바 이동 | fin.member | 화면 | 통과 | P1 선택 → `취소` → 팀 현황, 업무 수 불변. 선택 후 사이드바 기획팀 → 생성 없음, P1 existing_carry null 유지 |
| S4-58 | 교차 경로 중복 | fin.member | API·화면 | 통과 | ① P1 이월 후 A1 → 409 `DUPLICATE_DERIVED`, existing = P1 이월 계획. 같은 P1 재요청(draft·confirm) 409. 활성 1건. ② 새 세트에서 A1 먼저(201, carry_key = P1) → P1 409. 화면: P1·A1에 `(이미 이월됨)`, A1 선택 시 "이미 이월한 계획이 있습니다 → 11/20 보고 차주 계획 · 자금수지 점검(수정)" 링크, 임시저장·저장 비활성. 비활성 상태에서 click·requestSubmit·submit 이벤트 15회 강제 → 요청 0건. **다른 탭에서 먼저 이월된(화면은 모르는) 후보로 저장** → 409 안내 + `기존 항목 열기` 링크, 입력 유지, 버튼 비활성, 생성 없음 |
| S4-59 | 같은 제목 다른 계보 | fin.member | API·화면 | 통과 | B1 제목을 P1과 같게 바꿔도 existing_carry null, 이월 201(carry_key = B1). 화면에서 B1로 바꾸면 안내 사라지고 버튼 활성 |
| S4-60 | 이월 계획 삭제 후 재이월 | fin.member | API·화면 | 통과 | 삭제 후 후보 `(이미 이월됨)` 사라짐, A1 경로로 재이월 201 새 task_id(carry_key P1), P1 derived에 삭제된 항목 없음 |
| S4-61 | Drop된 CD 지정 | fin.member | API·화면 | 통과 | 409 `TASK_DROPPED`, 후보에도 없음 |
| S4-62 | 실적 작성 화면 / kind=actual + carry_from | fin.member | 화면·API | 통과 | `type=actual` 화면에 드롭다운 없음. API 400 `VALIDATION_ERROR` `fields.carry_from_task_id`, 생성 없음 |
| S4-63 | 권한·형식 | cfo, stopped.member, fin.member | API | 통과 | CFO 후보 조회·이월 POST 403 `FORBIDDEN`. 중지 계정(세션 보유 후 중지) 403 `ACCOUNT_INACTIVE`, dev 로그인 거부. `report_date=2026-11-19` 400 `INVALID_REPORT_DATE`, team 99 404, `abc`·2026-02-30·team_id 누락 400. carry_from `"x"`·`"12"`·0·-1·1.5·true·{}·[id] 400 `fields.carry_from_task_id`. 없는 id·삭제된 PD 404 `CARRY_SOURCE_NOT_FOUND`. 검사 순서(남의 것+다른 팀 → 403, 다른 팀+주차 → 400 TEAM, Drop+주차 → 400 WEEK, 업무명 빈칸 → 400 title) 계약대로 |
| S4-64 | `/carry` 제거·상세 | fin.member, cfo | API·화면 | 통과 | `POST /api/tasks/:id/carry` 404(CFO도, 브라우저 fetch도). 항목·목록 응답에 can_carry 없음, can_to_actual·can_drop·source·derived·is_dropped 유지. 상세에 `이월` 버튼·이월 대화·carry testid 없음, `실적 생성`은 있음 |
| S4-65 | 동시·연타 | fin.member | API·화면 | 통과 | ① 같은 원본 이월 POST 5건 동시(서버 A·B 교차, draft/confirm 섞음) 25회: 매회 201 1 + 409 4(existing = 성공 항목), 활성 1. ② P·A 교차 동시 25회: 매회 201 1 + 409 1(P 승 17, A 승 8). ③ 화면 저장 버튼 연타(클릭 6회 / 저장·임시저장 교대 / submit 이벤트 6회) 22회(매회 새 원본): 매회 요청 1건·생성 1건, 요청 중 버튼 비활성. 동시 요청 전체 500 없음 |
| S4-66 | v5 → v6 마이그레이션 | DB 파일 | 서버 기동·DB 비교 | 통과 | v5 원본 사본으로 기동 → schema 6, 로그 `[migrate] DB 스키마 5 -> 6 완료: 이월 항목 100건 계보 키 채움`. schema_version 값 외 모든 테이블 전 열 불변(372건, carry_key 제외). carry_key 계보 규칙대로, 중복 쌍의 나중 것(task 15·31) NULL + `[migrate][warn]` 로그, 삭제 없음, 이월 외 항목 NULL. 마이그레이션 DB에서 로그인·주간 조회 200. 재기동 시 재실행·변화 없음. v4 DB → "현재 4, 필요 6 … db:reset" 안내 후 종료, 파일 해시 불변. **실패 주입**(weekly_tasks에 carry_key 열을 미리 넣은 v5 사본 → ALTER 실패) → 기동 실패, schema 5·데이터·인덱스(`ux_weekly_tasks_derived`) 원상태. `npm run db:migrate`도 5→6, 두 번째는 "이미 최신" |
| S4-67 | 배너 칩 제거·`#/login` 전환 | fin.member → fin.leader | 화면·API | 통과 | 1280: 홈·팀 현황·작성·상세·수정·`#/me`·없는 업무·없는 주소·`#/login`(로그인 상태), 390·360: 작성·팀·홈·`#/me`·`#/login`에서 `header-user*` 요소 없음, 헤더 글자 없음, 배너 안 다른 요소 없음, 배너 이미지 좌우 끝 = 배너 끝(차이 0px), 장면 오른쪽 끝 = 배너 끝(0px) → 빈 자리 없음(배너 사각형 캡처 `qa/out/s4_ui_1280_banner_rect.png`). 작성·수정 폼 `등록자 김재무`. 로그인 상태에서 `#/login` 직접 이동 → 계정 선택 화면, `/api/me` 200(로그아웃 안 함) → fin.leader 선택 → `/api/me` 이재무장, **이전 세션 토큰 401**, `#/me` 이재무장, 작성 폼 등록자 이재무장. 사이드바 링크 3개뿐, `#/login`·`#/me` 링크 없음 |

### 3.2 실적 생성 (W04, 변경 없음 확인)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S4-01 | plan(11/27) 저장 후 실적 생성 | fin.member | API | 통과 | 201 actual(12/04) draft v1, 4필드 복사, to_actual, carry_key NULL, 원본 행 불변 |
| S4-02 | 타인이 실적 생성 | plan.member | API | 통과 | created_by 박기획, 재무팀 |
| S4-03 | 재요청 | fin.member, fin.leader | API | 통과 | 409 `DUPLICATE_DERIVED` existing, 생성 없음 |
| S4-06 | actual에서 to-actual | fin.member | API | 통과 | 400 `INVALID_SOURCE_KIND` |
| S4-08 | CFO | cfo | API | 통과 | 실재 id·99999 모두 403, can_to_actual·can_drop false |
| S4-09 | 중지 계정 | stopped.member | API | 통과 | 403 `ACCOUNT_INACTIVE`(S4-63과 함께) |
| S4-10 | 삭제 원본 | fin.member | API | 통과 | 404 `TASK_NOT_FOUND` |
| S4-11 | 파생 삭제 후 재생성 | fin.member | API | 통과 | 삭제 전 409, 후 201 새 id, derived엔 새 항목만 |
| S4-12 | 이월 원본 삭제 | fin.member | API | 통과 | 이월 계획 유지, `source = {task_id, deleted:true}`. 삭제된 P1은 후보에서 빠지고 A1은 남아 existing_carry = 그 이월 계획 |
| S4-13 | 연말 | fin.member | API | 통과 | plan(12/25) → actual(2027-01-01). R=2027-01-01 후보에 plan(12/25)·actual(2027-01-01), R=12/25 후보에 actual(12/25)·plan(12/18)(plan(12/25) 없음). 연도 경계 이월 201, carry_key = plan(12/25) |
| S4-14 | 화면 실적 생성 | fin.member | 화면 | 통과 | 상세 `실적 생성` 버튼, `이월` 버튼 없음. 화면 안 대화에 재무팀·`12월 4일(금) 보고 주간 실적`·업무명·"원본은 그대로…", 브라우저 대화 0건. 확인 → 새 실적 수정 화면, `저장` 보임 |

### 3.3 Drop (W05)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S4-20 | 동료 Drop 임시저장 | plan.member | API | 통과 | is_dropped true, draft, 확정 비움, created_by 김재무, updated_by 박기획 |
| S4-21 | 원등록자 저장 | fin.member | API·화면 | 통과 | confirmed + Drop. 목록 `Drop · 확정`(녹색 원, 글자 병기) + `이월` 배지 |
| S4-22 | Drop된 항목 | fin.member, fin.leader | API·화면 | 통과 | to-actual 409 `TASK_DROPPED`, 다음 주 후보에 없음(API·화면), 이월 POST 409, fin.leader는 403 `CARRY_NOT_OWNER`. 상세에 실적 생성 버튼 없음 + Drop 안내. 같은 계보의 A1은 후보 유지(G7 항목 단위) |
| S4-23 | carry 아닌 항목 | fin.member | API·화면 | 통과 | 직접 입력 plan·A1·to_actual 실적: true 400 `fields.is_dropped`, false 무시(version 불변). 수정 화면 체크박스 없음 |
| S4-24 | C' 생성 후 C Drop·해제 | fin.member | API | 통과 | C' 유지, C derived에 C'. 해제 후 후보 existing_carry = C', POST 409. C' 삭제 후 201 |
| S4-25 | 팀장 Drop + confirm | fin.leader | API | 통과 | 403 `CONFIRM_FORBIDDEN`, 변화 없음 |
| S4-26 | Drop + 저장 한 요청 | fin.member | API·화면 | 통과 | is_dropped 1 + confirmed, version +1(화면 체크박스 → 저장도 같음) |
| S4-27 | 확정·Drop 해제 임시저장 | fin.member | API | 통과 | is_dropped false, draft, 다음 주 후보 재표시 |
| S4-28 | CFO is_dropped | cfo | API | 통과 | 403 `FORBIDDEN` |

### 3.4 동시 요청·W03

| ID | 시나리오 | 결과 | 근거(25회 반복, 서버 A·B 교차) |
|---|---|---|---|
| S4-30 | 동시 to-actual | 통과 | 매회 201 1 + 409 1, 활성 1 |
| S4-32 | 버전 충돌 저장(화면) | 통과 | 팀장이 먼저 수정 → 저장 → 확정 안 됨, 한국어 안내, 입력 보존(`qa/out/s4_ui_1280_w03_conflict.png`) |
| S4-33 | 같은 version confirm vs 팀장 변경 임시저장 | 통과 | 매회 하나만 200(confirm 승 24, 임시저장 승 1), '확정 + 팀장 내용' 0건 |
| S4-34 | Drop vs 이월 POST | 통과 | 매회 (Drop 200 + 409 TASK_DROPPED) 9회 또는 (201 + Drop 200) 16회 |
| S4-35 | draft plan confirm vs to-actual | 통과 | 매회 둘 다 성공, P version 2 |
| S4-41 | 팀장 저장 → 팀원 변경 → 팀원 confirm → 팀장 저장 | 통과 | confirmed → draft → 403 → confirmed(확정자 이재무장) |

### 3.5 회귀·공통

| ID | 시나리오 | 결과 | 근거 |
|---|---|---|---|
| S4-40 | `npm test` + 이전 QA 스크립트 | 통과 | 2절 수치. schema 6 |
| 공통 | alert/confirm/prompt | 통과 | 화면 검증 전 과정 브라우저 대화 0건, 페이지 스크립트 예외 0건 |
| 공통 | 모바일 390·360 작성 화면(후보 선택 상태) | 통과 | 가로 스크롤 없음, 폼 줄 겹침 0, 컨트롤 화면 안(드롭다운 328/300px) |
| 6절 | 후보 조회 실패 | 통과 | 후보 API 차단 시 "이월 후보를 불러오지 못했습니다 … 직접 입력으로 계속 작성할 수 있습니다" + `다시 불러오기`, 드롭다운 `직접 입력` 활성, 직접 입력 저장 성공 |

## 4. 결함 목록

없음.

## 5. 회귀 스크립트 갱신 내역 (기대값 변경만)

| 파일 | 바뀐 계약 | 갱신 |
|---|---|---|
| `qa/lib.mjs` | G6 사용자 칩 제거 | `HEADER4_PROBE`·`header4Ok`: 로그인 전후 모두 `header-user*` 없음, 헤더 글자 없음, 배너 안 다른 요소 없음, 배너 이미지·장면이 배너 끝까지(빈 자리 없음). 공용 `meIsExpr`(/api/me 이름)·`waitAsync` 추가 |
| `qa/stage1_ui.mjs` | G6, `#/login` 비로그아웃 | '로그인 전' 칩·헤더 이름/소속/역할 검사 → 칩 없음. `#/me`는 주소로 이동. S1-16 "계정 전환 클릭 → 401" → "진입만으로 세션 유지(200)" |
| `qa/stage2_ui.mjs` | G6 | 헤더 사용자 검사 → 칩 없음, I-02(CFO 소속·역할 CFO)는 `#/me` 본문으로 확인 |
| `qa/stage3_ui.mjs`, `qa/stage3b_ui.mjs`, `qa/stage3b_addchg_ui.mjs` | G6 | 로그인 완료 대기를 `header-user-name` → `/api/me` 이름으로. ADD-23 칩 검사 → 칩 없음 + `#/me` 소속 |
| `qa/stage3b_api.mjs` | schema 6 | schema_version 기대값 5 → 6, 안내 문구 "필요 6" |
| `qa/layout_after_check.mjs`, `qa/layout_measure.mjs` | G6 | 칩 위치·칩 클릭 → 칩 없음·빈 자리 없음, `#/me` 주소 이동, 계정 전환 후 `/api/me`로 확인. 768px에서 사인이 다 보이지 않는 것은 기존처럼 정보로만 표시 |
| `qa/stage4_api.mjs` | G 전체 | 구 `/carry` 기준 내용을 G절 기준으로 다시 작성 |

상세 이월 버튼 검사는 기존 회귀 스크립트에 없었다(4단계 스크립트에서만 확인). 원본은 `qa/out/s4_regress/*.mjs.bak`.

## 6. 관찰 사항 (결함 아님, 판단 필요 시 메인 세션·사용자)

| ID | 내용 | 관련 |
|---|---|---|
| O4-1 | **계보 키가 사람을 가리지 않음.** 박기획의 plan P를 김재무가 실적 생성(A, 원등록자 김재무)하고 A를 11/20에 이월하면, 박기획이 자기 P를 같은 주에 이월하려 할 때 409(existing = 김재무의 이월 계획)이고 후보에 `(이미 이월됨)`. G3 규칙대로이나, 본인 업무만 이월(G7)과 실적 생성 = 실행자 원등록자(Q4-04)가 겹치면 원 담당자가 막힌다 | Q4-04, Q4-10 |
| O4-2 | 후보를 골라도 그룹은 채우지 않고(G1, 사용자 확인), 재무팀·기획팀은 기본 그룹이 없어 매번 그룹을 골라야 저장된다(안 고르면 '그룹' 입력 오류로 저장 안 됨). 의도대로 동작 | Q4-08 |
| O4-3 | 중지 계정은 첫 거부 응답에서 서버가 세션을 지워 다음 요청은 401이 된다(1단계 규칙). 중지 계정이 `#/login`에서 계정을 고르면 기존 세션 쿠키도 지워진다 | 1단계 |
| O4-4 | 768px 폭에서 배너 장면의 원익피앤이 사인이 일부 가려진다(G6 이전부터, 칩과 무관) | layout |

## 7. 미검증

| 항목 | 사유 |
|---|---|
| 회사 서버·운영 로그인에서의 계정 확인·전환 | `#/login`은 dev 전용. 8단계 결정 사항(Q4-13) |

## 8. 판단

4단계(이월 방식 변경 포함) 인수 기준 W03·W04·W05·U02 관련 시나리오를 모두 통과했다. 다음 단계(5단계) 진행 가능. 회사 서버 이전은 7단계 인수 기준 전체 통과 후에 판단한다.
