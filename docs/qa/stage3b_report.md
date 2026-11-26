# 3.5단계 QA 보고서 · 현황 개선 + 저장 시 원등록자 확정

2026-11-25 · 작성 `qa-reviewer` · 개발자 보고와 별도로 직접 실행해 확인함 · 제품 코드 수정 없음

## 1. 대상·환경

| 항목 | 내용 |
|---|---|
| 기준 | `docs/api_contract_stage3b.md`(+ 보충 결정: 작성 화면은 필터 그룹을 기본 선택하고 성공 후 같은 group으로 복귀, 수정 화면 취소는 상세로 가며 group 유지), `PRD_stages.md` 3.5단계 절·7단계 W06~W08·U03·U02(2026-11-25), `docs/stage3_spec.md` 7절(S3B-xx) |
| 빌드 | 커밋 6b73c38 위의 미커밋 작업 트리. schema_version 4 |
| 실행 환경 | Windows 11 Pro, Node v24.15.0, Chrome headless(CDP), 브라우저 시간대 America/Los_Angeles, FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27) |
| 서버·DB | `server/index.js`를 프로세스로 실행. API 3160(`qa/out/s3b_api.db`), 화면 3161(`qa/out/s3b_ui.db`), 높이 측정 3162(`qa/out/ux5_after.db`), 회귀 3100~3152. 모두 새로 만든 임시 DB. 사용자용 3000 서버는 건드리지 않음 |
| 계정 | `data/virtual_employees.md` 가상 계정만 사용(fin.member·fin.member2·fin.leader·plan.member·plan.leader·cfo 등) |
| 보호 파일 | 루트 `banner.png` sha256 `389E8327…` 그대로. `data/app.db`는 열지 않음. 실제 명단 유출 점검(`qa/stage1_git_leak_check.mjs`) 도메인·이메일·이름 모두 0건 |
| 정리 | 끝난 뒤 3000(사용자 서버) 외 QA 서버·CDP 포트 대기 없음 |

새 스크립트: `qa/stage3b_api.mjs`(80개 확인), `qa/stage3b_ui.mjs`(71개 확인). 결과 원문: `qa/out/s3b_api_results.json`, `qa/out/s3b_ui_results.json`, `qa/out/s3b_ui_measure.json`, `qa/out/s3b_logs/`.

## 2. 결과 요약

시나리오 단위 **통과 29 · 실패 0 · 미검증 2**

- 세부 확인: 3.5단계 API 80/80, 3.5단계 화면 71/71
- `npm test`: **150/150 통과**(suites 22, 약 3.3초)
- 회귀(새 계약 반영 후): stage1_api 79/79, stage1_roster 61/61, stage1_ui 86/86, stage2_api 204/204, stage2_ui 125/125, stage3_api 183/183, stage3_ui 102/102, layout_after_check 156/156
- 제품 결함 없음. 회귀 스크립트의 실패는 모두 이번 계약 변경으로 기대값이 바뀐 것이었고(5절), 스크립트를 갱신한 뒤 전부 통과했다.

## 3. 시나리오별 결과

확인 방법: API는 HTTP 직접 호출과 qa DB 직접 조회(readOnly), 화면은 headless Chrome(CDP)에서 실제 클릭·입력.

### 3.1 그룹 필터 (W06)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3B-01 | 재무팀 2026-11-27, `전체 → 회계 → 자금 → 전체` | fin.member | 화면 | 통과 | 라벨 `그룹`, 선택지 전체·자금·회계. 회계: 실적·계획 모두 회계만, 자금: 모두 자금만, 전체: 4건. 주소 `group`이 선택값과 같고 전체면 group 없음. 항목 링크는 `#/task/:id?group=회계`. 그룹을 바꿔도 서버를 다시 부르지 않음(화면 필터) |
| S3B-02 | 회계 상태에서 다음 주 → 이전 주 ×2 → 날짜 선택 → 이번 주 | fin.member | 화면 | 통과 | 매번 group=회계 유지. 12-04: 두 카드 `미등록`. 11-20: 자금만 있는 실적 카드 `해당 그룹의 업무가 없습니다`, 빈 계획 카드 `미등록`. 2026-11-11 선택 → 11-13 보고 |
| S3B-03 | 사이드바로 기획팀, 준법팀, 재무팀 주소에 `group=IR`·`group=없는값` | fin.member | 화면 | 통과 | 기획팀 `#/team/1`, 전체, 선택지 전체·IR·기획. 준법팀 전체·준법. 잘못된 값은 전체로 보이고 주소에서도 group이 빠짐 |

### 3.2 원등록자 저장·임시저장 (W07)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3B-10 | 2주 전(2026-11-13) `group=회계` 현황 → 상세 → 수정 → 업무명 변경 → 임시저장 | fin.member | 화면+DB | 통과 | 버튼 순서 `취소·임시저장·저장`, `저장하면 확정됩니다`. `#/team/2?week=2026-11-13&group=회계`로 복귀, 바뀐 업무명이 회색 원·작성중. PATCH action=draft 1회, 복귀 후 목록 다시 받음 |
| S3B-11 | 다시 열어 변경 없이 저장 → 새로고침 → 상세 | fin.member | 화면+API+DB | 통과 | 같은 현황 복귀, 녹색 원·확정, version +1, confirmed_by 김재무. 새로고침 후 유지(서버 status confirmed). 상세에 `확정자 김재무 · 재무팀`, 확정 시각 표시 |
| W07(계획) | 차주 계획 항목 내용 변경 후 저장 | fin.member | 화면+DB | 통과 | 날짜 라벨 `예정일`, 같은 현황 복귀, 계획 카드 녹색·확정 |
| S3B-12 | 수정 주소 직접 열기(group 없음) → 변경 없이 임시저장 | fin.member | 화면+DB | 통과 | `#/team/2?week=2026-11-13`(업무의 팀·주차, 전체)로 복귀, 확정 → 작성중, confirmed_by/at NULL |
| S3B-13 | 확정 업무에 변경 없이 confirm | fin.member | API | 통과 | 200 no-op, version·confirmed_at 그대로 |
| S3B-14 | 업무명 빈 값 저장 / 301자 임시저장 / 서버 400(그룹 주입) | fin.member | 화면+API | 통과 | 화면 검사 오류는 요청 없이 수정 화면에 남고 입력값 보존. 서버 400(group_name)도 수정 화면 유지, 업무명·내용 보존, DB 그대로. API 400은 상태·version 변화 없음 |
| W07(409) | 수정 중 다른 계정이 먼저 수정 → 저장 | fin.member / fin.member2 | 화면 | 통과 | `다른 사용자가 먼저 수정했습니다` + `최신 내용 불러오기`, 입력값 보존. 누를 때만 최신 값으로 덮어씀. 이후 저장하면 확정 |
| S3B-15 | 작성 화면 `저장` / `임시저장` | fin.member | 화면+API | 통과 | POST confirm → 201 confirmed, confirmed_by 본인. 본문에 넣은 created_by·confirmed_by·status·이름·이메일은 무시됨 |
| 보충(작성) | `group=회계` 현황에서 등록 → 저장 / group 없이 작성 | fin.member | 화면 | 통과 | 등록 링크에 `&group=회계`, 그룹구분 회계가 미리 선택됨, 취소는 같은 group 현황. 저장 후 `#/team/2?week=2026-11-27&group=회계`로 복귀, 녹색. group 없이 열면 재무팀은 그룹 미선택, 임시저장 후 group 없는 현황 |
| S3B-16·보충(취소) | 수정 화면에서 변경 후 취소 | fin.member | 화면+DB | 통과 | `#/task/:id?group=회계`(상세, group 유지)로 이동, PATCH 없음, DB 그대로. 상단 `상세로` 링크도 같은 주소 |

### 3.3 동료·팀장·CFO (W08, W03 저장 경로)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3B-20 | 원등록자가 확정한 업무의 수정 화면 | plan.member(다른 팀), fin.member2(같은 팀), fin.leader(팀장) | 화면 | 통과 | `저장` 버튼과 `저장하면 확정됩니다` 없음, `원등록자만 확정할 수 있습니다` 표시, 버튼은 `취소·임시저장`, 등록자 칸 김재무 |
| S3B-21 | 업무명 변경 후 임시저장 | 위 3개 계정 + plan.leader(API) | 화면+API+DB | 통과 | 목록에서 들어오면 group 현황, 직접 주소로 들어오면 `#/team/2?week=2026-11-13`로 복귀. 회색·작성중, created_by 김재무 그대로, updated_by = 수정한 계정, confirmed_by/at NULL. 본문의 created_by·confirmed_by·status 위조는 무시 |
| S3B-22 | 확정 업무를 같은 값으로 임시저장 | 동료 4개 계정 | API | 통과 | 200 no-op, 확정·version 유지 |
| S3B-23 | API `action:"confirm"`(맞는 version, 틀린 version, 잘못된 입력 포함) | plan.member, fin.member2, fin.leader, plan.leader | API+DB | 통과 | 모두 403 `CONFIRM_FORBIDDEN` "원등록자만 확정할 수 있습니다."(틀린 version도 409 아님, 입력 오류도 400 아님). DB 행 전체 그대로. version 누락이면 400(계약 순서대로) |
| E절(403 화면) | 화면 힌트 `can_confirm`을 위조해 동료에게 저장 버튼을 띄우고 누름 | plan.member | 화면(CDP 응답 변조)+DB | 통과 | 서버 403 → 수정 화면에 `원등록자만 확정할 수 있습니다…` 오류, 입력값 보존, DB 그대로 |
| S3B-24 | 팀장 본인 업무 저장 → 팀원 수정·임시저장 → 팀원 confirm → 팀장 confirm | fin.leader, fin.member | API | 통과 | 확정 → 작성중 → 팀원 403 → 팀장 확정(confirmed_by 팀장) |
| S3B-25 | CFO confirm / draft / 생략, 없는 업무에 confirm, 작성 confirm, 수정 주소 | cfo | API+화면 | 통과 | 모두 403 `FORBIDDEN`(404보다 먼저). 수정 화면은 권한 없음 안내, 저장 버튼 없음 |
| S3B-26 | action `publish`·`""`·`CONFIRM`·1·true·배열·객체 | fin.member | API | 통과 | 400 `VALIDATION_ERROR`, `fields.action`, DB 그대로 |
| B·D절 | schema 4, 응답 필드, DB 불변식 | — | API+DB | 통과 | schema_meta 4, confirmed_by·confirmed_at 열 있음. schema 3 DB로 기동하면 "현재 3, 필요 4 … db:reset" 안내 후 종료. 단건·주간 items 모두 status·status_label·confirmed_by·confirmed_at·can_confirm 포함(동료·팀장·CFO는 can_confirm false). 서버 weekly는 group 쿼리를 무시하고 전체를 반환. DB 전 행에서 확정이면 confirmed_by·at가 있고 confirmed_by = created_by |

### 3.4 상단 박스·사이드바 (U03, U02)

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S3B-30 | 1920·1440·1280에서 `#/team/2` 상단 박스 | fin.member | 화면 측정 | 통과 | 높이 50.0 / 80.5 / 80.5px(모두 123.2 미만, 아래 표). 안내 문구가 화면 글자로 없음(날짜 선택의 `title` 속성에만 있음, 계약 허용). 그룹 필터 세로 중심이 이전 주 버튼·날짜 선택과 같은 줄 |
| S3B-31 | 390·360(추가로 320) 모바일 | fin.member | 요소 사각형 | 통과 | 제목·보고일·이전/이번/다음 주·날짜 선택·그룹 필터·각 라벨 사이에 겹침 0, 박스·화면 밖으로 넘침 0, scrollWidth = clientWidth(390/360/320). 320에서는 `다음 주`가 줄바꿈되며 겹치지 않음 |
| S3B-32 | 현황·작성·상세·수정·`#/me`·없는 경로·`#/`·기획팀 화면의 사이드바 | fin.member | 화면(computed style) | 통과 | 링크는 정확히 기획팀·재무팀·준법팀(`#/team/1·2·3`)뿐, 제목 요소·`홈` 링크 없음, nav·ul·li 배경 투명·테두리 0·그림자 없음, 카드 안에 있지 않음. 강조: 재무팀 화면(작성·상세·수정 포함)은 재무팀, 기획팀 화면은 기획팀, #/me·없는 경로·#/는 강조 없음. 배너 클릭 → `#/` 첫 화면 |

**상단 박스(`section.week-nav`) 높이 전후 비교** — 같은 스크립트 `qa/layout_measure.mjs`, 같은 조건(FAKE_NOW 2026-11-24, fin.member, `#/team/2?week=2026-11-27`, `--seed` 가상 업무 3건)

| 폭 | 변경 전(`qa/out/ux5_before.json`) | 변경 후(`qa/out/ux5_after.json`) | 차이 | 가로 스크롤(후) |
|---|---|---|---|---|
| 1920×1080 | 123.2px | **50.0px** | −73.2px | 없음 |
| 1440×900 | 123.2px | **80.5px** | −42.7px | 없음 |
| 1280×800 | 123.2px | **80.5px** | −42.7px | 없음 |
| 390×844 모바일 | 218.7px | **177.8px** | −40.9px | 없음 |
| 360×760 모바일(stage3b_ui) | — | 177.8px | — | 없음 |

- 1920은 제목·보고일과 조작 영역이 한 줄, 1440·1280은 제목 줄 + 조작 줄(그룹 필터는 조작 줄 안)이다.
- 변경 후에도 데스크톱 주차 영역 양 끝 = 두 카드 바깥선(차이 0), 팀 메뉴 176px, 실적·계획 카드 1:1, 배너 160px 그대로.
- 측정 명령: `node qa/layout_measure.mjs --start --fresh --seed --port 3162 --prefix ux5_after --cdp 9362`

## 4. 결함 목록

없음.

참고(결함 아님): 같은 version으로 원등록자 확정과 동료 수정을 동시에 보내면 하나만 200, 다른 하나는 409이고 version은 2다(`qa/stage3b_api.mjs` '정보'). 동시 확정 검증 자체는 4단계 범위다.

## 5. 회귀 스크립트 갱신 내역(새 계약 기대값 반영)

갱신 전 실행 결과: stage2_ui는 `home-link` 클릭에서 예외로 중단, stage3_ui는 `task-save`가 없어 9/10에서 중단, layout_after_check는 97 통과·42 실패. 실패는 모두 아래 계약 변경 항목이었고, 다른 원인의 실패는 없었다.

| 스크립트 | 바꾼 기대값 |
|---|---|
| `qa/stage2_ui.mjs` | S2-40 사이드바 = 팀 링크 3개만(홈 없음), S2-60 각 화면 '홈' 링크 없음 + 배너 홈 링크 `#/`, 캘린더 선택 유지 확인에서 홈 이동을 배너 링크로, S2-50 저장 버튼 `task-save` → `save-draft`/`save-confirm` 활성, S2-63 이미지 차단 시 홈 링크 대신 배너 홈 링크 |
| `qa/stage3_ui.mjs` | 저장 버튼 `task-save` → `save-draft`(stage3_spec 7.1: S3-02 '저장'은 '임시저장'으로 읽고 draft 기대), 수정 성공 후 이동 위치 상세 → `#/team/2?week=2026-11-27`(현황) 복귀를 확인한 뒤 상세를 따로 열어 원등록자·수정자 검사, CFO 화면 저장 버튼 없음 검사를 새 testid로 |
| `qa/layout_after_check.mjs` | HD-02/06·HD-06/S2-60·D-2: '홈' 링크 있음 → 없음(팀 링크 3개), HD-09 배너 차단 시 배너 홈 링크, S2-66 '홈' 클릭 → 배너 클릭, 등록 저장 `task-save` → `save-draft` |

- schema 4·응답 키(`confirmed_by`/`confirmed_at`/`can_confirm`)·`week-picker-help` 제거는 기존 스크립트 판정에 영향이 없었다(stage3_api 183/183 그대로 통과). 새 판정은 stage3b 스크립트에 넣었다.
- `qa/layout_measure.mjs`와 `qa/lib.mjs`의 `home-link` 참조는 측정·정보용(판정 없음)이라 그대로 두었다.

## 6. 미검증 항목과 사유

| 항목 | 사유 |
|---|---|
| 실제 모바일 기기·Edge | headless Chrome 기기 에뮬레이션(390·360·320, mobile·touch)으로만 확인했다 |
| W03 동시 확정 요청 | PRD상 4단계에서 확인한다. 3.5단계에서는 저장·임시저장 경로만 확인했다(위 3.3, 통과) |

## 7. 판단

3.5단계 인수 기준(W06~W08, U03, 2026-11-25 U02 사이드바, 저장 의미가 바뀐 S3-02 재검증)을 모두 통과했다. **4단계로 진행해도 된다.** 회사 서버 이전은 7단계 인수 기준을 모두 통과한 뒤에 판단한다.

## 8. 스크린샷 (`qa/out/`)

- 필터: `s3b_1280_filter_all.png`, `s3b_1280_filter_acct.png`, `s3b_1280_filter_fund.png`, `s3b_1280_next_week_acct.png`(미등록), `s3b_1280_prev_week_filter_empty.png`(해당 그룹의 업무가 없습니다), `s3b_1280_plan_team_all.png`
- 원등록자: `s3b_1280_edit_owner.png`, `s3b_1280_after_draft.png`, `s3b_1280_after_confirm.png`, `s3b_1280_detail_confirmed.png`, `s3b_1280_edit_400.png`, `s3b_1280_edit_409.png`, `s3b_1280_new_group_default.png`
- 동료: `s3b_1280_edit_peer_plan_member.png`, `s3b_1280_edit_peer_fin_leader.png`, `s3b_1280_after_peer_draft.png`, `s3b_1280_edit_403_tampered.png`
- 상단 박스·사이드바: `s3b_1920_week_nav.png`, `s3b_1440_week_nav.png`, `s3b_1280_week_nav.png`, `s3b_1920_team.png`, `s3b_390_team.png`, `s3b_360_team.png`, `s3b_320_team.png`, `s3b_1280_sidebar_team.png`, `s3b_1280_sidebar_edit.png`
- 전후 전체 화면: `ux5_before_{1920,1440,1280,390}.png`, `ux5_after_{1920,1440,1280,390}.png`

## 9. 추가 변경(필터 위치·등록자 이름) — 2026-11-25

작성 `qa-reviewer` · frontend-developer의 `public/js/app.js`·`public/css/app.css` 변경(11:44)을 직접 실행해 확인 · 제품 코드 수정 없음

### 9.1 대상·환경

| 항목 | 내용 |
|---|---|
| 요청 | ① 상단 박스(`section.week-nav`) 왼쪽부터 `○○팀 주간업무` → `그룹 [전체 ▾]` → `YYYY년 M월 D일(요일) 보고` → `이번 주` 배지, 오른쪽 `이전 주 / 이번 주 / 다음 주` + `날짜로 이동`. 데스크톱 한 줄, 좁은 화면 겹침 없는 줄바꿈, 3개 팀 ② 등록자 이름만(작성·수정 화면 읽기 전용 값, 현황 실적·계획 목록). 그룹 배지·상세·사용자 칩·소속 데이터는 그대로 |
| 빌드 | 커밋 6b73c38 위 미커밋 작업 트리(schema_version 4) |
| 환경 | Windows 11 Pro, Node v24.15.0, Chrome headless(CDP), 브라우저 시간대 America/Los_Angeles, FAKE_NOW 2026-11-24T10:00+09:00 |
| 서버·DB | 추가 검증 3163(`qa/out/s3b_add.db`, CDP 9363), 높이 측정 3164(`qa/out/ux6_after.db`, CDP 9364), 회귀는 각 스크립트 기본 포트. 모두 새 임시 DB. 사용자용 3000 서버는 건드리지 않음 |
| 계정 | 가상 계정만(fin.member·fin.member2·plan.member·law.member) |
| 보호 파일 | 루트 `banner.png` sha256 `389E8327…` 그대로. 유출 점검: 이메일·이름 0건, git 이력 0건(도메인 문자열 3건은 PRD·api_contract_stage3·core-values.js의 회사 도메인 표기로 이번 변경과 무관, 기존과 같음) |

새 스크립트 `qa/stage3b_addchg_ui.mjs`(44개 확인). 결과 `qa/out/s3b_add_results.json`, 측정 `qa/out/s3b_add_measure.json`, 로그 `qa/out/addchg_logs/`.

### 9.2 결과 요약

시나리오 단위 **통과 9 · 실패 0 · 미검증 1** · 세부 44/44 · 제품 결함 없음

- `npm test` 150/150
- 회귀: stage1_api 79/79, stage1_roster 61/61, stage1_ui 86/86, stage2_api 204/204, stage2_ui 125/125, stage3_api 183/183, stage3_ui 102/102(갱신 후), stage3b_api 80/80, stage3b_ui 71/71(갱신 후), layout_after_check 156/156
- 갱신 전 실패는 stage3_ui 2건(S3-30 174·188행), stage3b_ui 3건(S3B-20 3계정)뿐이었고 모두 '등록자 = 김재무 · 재무팀' 기대 → 이번 요청으로 바뀐 기대값(9.5)

### 9.3 항목별 결과

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| ADD-01 | 1920·1440·1280 × 기획·재무·준법팀 상단 박스 요소 순서·한 줄 | fin.member | 화면(요소 사각형) | 통과 | 9개 모두 x좌표가 요청 순서대로 증가(겹침 없이 앞 요소 right ≤ 다음 left), 모든 요소 세로 중심이 이전 주 버튼 범위 안(한 줄). 조작 영역 오른쪽 끝 = 박스 안쪽 오른쪽 끝(차이 0), 제목 = 안쪽 왼쪽 끝. 문구 `재무팀 주간업무`·`그룹`·`전체`·`2026년 11월 27일(금) 보고`·`이번 주`·`날짜로 이동`. 1280 x: 제목 255.4 → 그룹 386.8 → 드롭다운 419.6 → 보고일 499.6 → 배지 679.7 → 이전 759 → 이번 846 → 다음 914.1 → 라벨 1004.3 → 날짜 1084. 가로 스크롤 없음 |
| ADD-01(보충) | 이번 주가 아닌 주(2026-12-04, 배지 없음) 1280 | fin.member | 화면 | 통과 | 배지만 빠지고 같은 순서·한 줄 |
| ADD-02 | 390·360·320 모바일 × 3팀 | fin.member | 화면(요소 사각형) | 통과 | 요소 간 겹침 0, 박스·화면 밖 넘침 0, scrollWidth = clientWidth, 읽기 순서(위→아래, 같은 줄 왼→오) 유지. 390·360: 1줄 제목+그룹, 2줄 보고일+배지, 3줄 이전/이번/다음, 4줄 날짜로 이동. 320: `다음 주`만 다음 줄로 내려감(겹침 없음) |
| ADD-10 | 재무팀 전체 → 회계 → 자금 | fin.member | 화면 | 통과 | 전체 실적 2·계획 2(주소 group 없음), 회계: 실적·계획 모두 회계만 `#/team/2?week=2026-11-27&group=회계`, 자금: 모두 자금만 `group=자금`. 이전/이번/다음 주 링크에 group 유지, 그룹 변경 시 weekly 재요청 0회, 새로고침 후에도 group=자금·양쪽 필터 유지 |
| ADD-20 | 현황 목록 등록자 표시(기존 업무) | fin.member | 화면 | 통과 | 실적 `완료일 미정 · 등록자 김재무`, 계획 `예정일 2026-12-02 · 등록자 김재무`, 그룹 배지 자금·회계 유지, 항목·카드 어디에도 `· 재무팀` 없음. aria-label도 `등록자 김재무` |
| ADD-21 | 작성 화면 실적·계획 × 임시저장·저장 | fin.member | 화면+DB | 통과 | 등록자 칸 `김재무`(readOnly). 4건 모두 현황 복귀 후 목록 `… · 등록자 김재무`, 그룹 배지 회계, DB status draft/confirmed, created_by 본인. POST 본문에 등록자·이름 없음 |
| ADD-22 | 수정 화면 등록자 칸(원등록자·동료), 동료 임시저장 후 목록 | fin.member, fin.member2 | 화면+DB | 통과 | 실적·계획 모두 `김재무`(readOnly). 동료 수정·임시저장 후 목록 `등록자 김재무`, created_by 그대로 |
| ADD-23 | 상세·사용자 칩·소속 데이터 | fin.member | 화면+API | 통과 | 상세 등록자 `김재무 · 재무팀`(실적·계획), 배너 칩 `김재무 · 재무팀 · 본부 팀원`, `/api/me` org_label 재무팀 |
| 회귀 | npm test + qa 회귀 10개 | — | 자동 | 통과 | 9.2 |

참고(결함 아님): 수정 화면 상단 메타 줄은 `원등록자 김재무 · 재무팀`(동명이인 구분용, 코드 주석에 의도 명시)이다. 요청 범위(읽기 전용 등록자 값)는 이름만으로 바뀌었으므로 통과로 판정했다. 메타 줄도 이름만으로 할지는 사용자 확인 사항이다.

### 9.4 상단 박스 높이(같은 스크립트 `qa/layout_measure.mjs`, 같은 조건)

| 폭 | 최초(`ux5_before.json`) | 직전(`ux5_after.json`) | 이번(`ux6_after.json`) | 가로 스크롤 |
|---|---|---|---|---|
| 1920×1080 | 123.2px | 50.0px | **48.4px** | 없음 |
| 1440×900 | 123.2px | 80.5px | **48.4px** | 없음 |
| 1280×800 | 123.2px | 80.5px | **48.4px** | 없음 |
| 390×844 | 218.7px | 177.8px | **150.4px** | 없음 |
| 360×760(stage3b_addchg_ui) | — | 177.8px | **150.4px** | 없음 |
| 320×640(stage3b_addchg_ui) | — | — | **188.8px** | 없음 |

측정 명령: `node qa/layout_measure.mjs --start --fresh --seed --port 3164 --prefix ux6_after --cdp 9364`

### 9.5 회귀 스크립트 기대값 갱신

| 스크립트 | 바꾼 기대값 |
|---|---|
| `qa/stage3_ui.mjs` S3-30(174행) | 수정 화면 등록자 칸 `김재무 · 재무팀` → `김재무`, 메타 줄 `원등록자 김재무 · 재무팀`은 그대로 확인 |
| `qa/stage3_ui.mjs` S3-30(188행) | 목록 등록자 `김재무 · 재무팀` 포함 → `등록자 김재무`와 정확히 일치 |
| `qa/stage3b_ui.mjs` S3B-20(295행) | 동료·팀장 수정 화면 등록자 칸 `김재무 · 재무팀` → `김재무` |

상단 박스 순서 관련 기존 판정(S3B-30 그룹 필터가 주차 버튼과 같은 줄, S3B-31 겹침 없음, layout_after_check)은 새 배치에서도 그대로 통과해 바꾸지 않았다. 새 순서·한 줄·오른쪽 정렬 판정은 `qa/stage3b_addchg_ui.mjs`에 넣었다.

### 9.6 미검증

| 항목 | 사유 |
|---|---|
| 실제 모바일 기기·Edge | headless Chrome 에뮬레이션(390·360·320)으로만 확인 |

### 9.7 판단

추가 변경 두 건 모두 요청대로 동작하고 회귀 실패가 없다. 3.5단계 판단(4단계 진행 가능)은 그대로다.

### 9.8 스크린샷(`qa/out/`)

- 상단 박스: `s3b_add_1920_week_nav.png`, `s3b_add_1440_week_nav.png`, `s3b_add_1280_week_nav.png`
- 팀 화면: `s3b_add_1920_team2.png`, `s3b_add_1440_team2.png`, `s3b_add_1280_team2.png`, `s3b_add_1280_team1.png`, `s3b_add_1280_team3.png`, `s3b_add_390_team2.png`, `s3b_add_360_team2.png`, `s3b_add_320_team2.png`
- 필터: `s3b_add_1280_filter_acct.png`, `s3b_add_1280_filter_fund.png`
- 등록자: `s3b_add_1280_after_actual_confirm.png`, `s3b_add_1280_after_plan_confirm.png`, `s3b_add_1280_list_names.png`, `s3b_add_1280_edit_peer.png`, `s3b_add_1280_detail.png`
- 높이 측정 전체 화면: `ux6_after_{1920,1440,1280,390}.png`
