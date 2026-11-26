# 3단계 기획 명세 · 실적·계획 등록과 공동 편집

2026-11-24 · 작성 `product-planner` · 기준 문서 `PRD_stages.md` 3단계(3차 변경 이력 반영), `docs/api_contract_stage3.md` A~D절, `docs/stage1_spec.md`(R-01~R-07), `docs/stage2_spec.md`(HD-01~HD-09)

> 이 문서는 Git에 커밋된다. 시험 계정은 모두 `data/virtual_employees.md`의 가상 계정(이메일 로컬 부분으로 표기)이다. 실제 직원 정보는 쓰지 않는다.

시험 계정 요약: `fin.member`(김재무, 재무팀 팀원), `fin.member2`(오재무, 재무팀 팀원), `fin.leader`(이재무장, 재무팀 팀장), `plan.member`(박기획, 기획팀 팀원), `plan.leader`(최기획장, 기획팀 팀장), `law.member`(정준법, 준법팀 팀원), `law.leader`(한준법장, 준법팀 팀장), `gildong.fin`·`gildong.plan`(동명이인 홍길동, 재무팀·기획팀), `cfo`(강씨에프오, CFO), `stopped.member`(서중지, 중지).

---

## 1. 업무 규칙

### 1.1 필드와 입력 검증

| ID | 필드 | 규칙 |
|---|---|---|
| TK-01 | 팀(team_id) | 업무가 등록되는 팀 페이지의 팀. 원등록자의 소속과 무관하다(기획팀원이 재무팀 페이지에 등록하면 team_id는 재무팀). 생성 후 바꿀 수 없다(PATCH 본문의 team_id는 무시). 없는 팀은 404 `TEAM_NOT_FOUND`. |
| TK-02 | 대상 주차(report_date) | 보고 금요일 `YYYY-MM-DD`. 금요일이 아니거나 형식 오류면 400 `VALIDATION_ERROR`(`fields.report_date`). 생성 후 바꿀 수 없다. 예정일과 별도이며 예정일을 고쳐도 표시 주차는 그대로다. |
| TK-03 | 유형(kind) | `actual`(주간 실적) / `plan`(차주 계획). 그 외 값 400. 생성 후 바꿀 수 없다. 실적과 계획은 같은 양식을 쓴다. |
| TK-04 | 그룹구분(group_name) | **필수**. 업무 팀의 그룹 중 하나만 허용(기획팀 `IR`·`기획`, 재무팀 `자금`·`회계`, 준법팀 `준법`). 화면은 해당 팀 그룹만 보여주고 준법팀은 `준법`을 기본 선택한다. 다른 팀 그룹·빈 값은 400(`fields.group_name`). |
| TK-05 | 업무명(title) | **필수**. 한 줄. 앞뒤 공백 제거 후 1~100자. 공백만 입력하면 빈 값으로 보아 400(`fields.title`). |
| TK-06 | 예정/완료 일(due_date) | 선택. `YYYY-MM-DD` 또는 비움(NULL). 존재하지 않는 날짜·형식 오류 400. 라벨은 계획 `예정일`, 실적 `완료일`. |
| TK-07 | 주요 내용(content) | 선택. 여러 줄. **0~300자**. 글자 수는 유니코드 코드 포인트 기준이며 줄바꿈도 1자로 센다. CRLF(`\r\n`)는 LF(`\n`)로 바꾼 뒤 센다. 화면에 글자 수 카운터를 표시하고, 서버가 다시 검증한다. 301자 이상은 400(`fields.content`, 메시지 예 "주요 내용은 300자 이하로 입력해 주세요. (현재 301자)"). |
| TK-08 | 등록자(created_by) | 화면에서 입력받지 않는다. 서버가 세션 user_id로 기록하고, 작성 화면에는 로그인 사용자 이름을 읽기 전용으로 표시한다. 목록·상세에도 표시한다. |
| TK-09 | 상태(status) | 신규 항목은 항상 `draft`(회색 원 · 작성중). 확정은 4단계. 본문의 status는 무시한다. |

글자 수 경계 예시(TK-07):

| 입력 | 셈 | 결과 |
|---|---|---|
| 한글 300자 | 300 | 저장 |
| 한글 301자 | 301 | 서버 거부 |
| 한글 290자 + 줄바꿈 10개(LF) | 300 | 저장 |
| 한글 290자 + 줄바꿈 10개(CRLF로 전송) | LF로 바꿔 300 | 저장, 저장값은 LF |
| 한글 291자 + 줄바꿈 10개 | 301 | 서버 거부 |
| 한글 299자 + 이모지 `😀`(U+1F600) 1개 | 300 | 저장 |
| 한글 300자 + `😀` 1개 | 301 | 서버 거부 |

주의: 자바스크립트 `String.length`와 HTML `maxlength`는 UTF-16 단위로 세어 `😀`를 2자로 센다. 화면 카운터와 입력 제한은 서버와 같은 코드 포인트 기준(예: `[...text].length`)이어야 하며, `maxlength="300"`으로 막으면 "299자 + 이모지"를 입력할 수 없어 기준과 어긋난다.

### 1.2 등록자·수정자·삭제자

| ID | 규칙 |
|---|---|
| TK-10 | **원등록자**는 최초 작성 계정이다. `created_by`·`created_at`은 생성 시 서버가 세션으로 기록하고 이후 어떤 요청으로도 바뀌지 않는다. ('담당자' 텍스트 필드는 1차 범위에 없다.) |
| TK-11 | **최종 수정자**는 마지막으로 수정한 계정이다. 수정 성공 시 `updated_by`=세션 user_id, `updated_at`=현재 시각. 생성 직후는 둘 다 NULL. 원등록자 본인이 수정해도 updated_by에 기록한다. |
| TK-12 | 요청 본문의 `created_by`, `updated_by`, `deleted_by`, `status`, 시각 필드, 이름·이메일·user_id 등은 쓰지 않는다(무시가 기본). POST 본문의 `version`도 무시하며(항상 1로 생성), PATCH의 `version`은 충돌 검사용으로만 쓴다(TK-31). 화면이 보낸 이름으로 등록자를 바꿀 수 없다. |
| TK-13 | 등록자·수정자 이름은 조회 시 user_id로 users에서 읽어 `이름 · 소속(org_label)`으로 표시한다. 동명이인은 소속과 user_id로 구분된다. 중지 계정의 과거 기록도 이름을 그대로 표시한다. 소속은 현재 소속을 표시한다(I-08b와 같은 기준). |
| TK-14 | **삭제**는 소프트 삭제다. `deleted_by`=세션 user_id, `deleted_at`=현재 시각을 기록하고 행은 남긴다. 삭제된 항목은 팀 페이지 목록에서 빠지고 `GET/PATCH/DELETE /api/tasks/:id`는 404 `TASK_NOT_FOUND`. 삭제 복구 화면은 1차 범위 밖. |

### 1.3 공동 편집과 권한

| ID | 규칙 |
|---|---|
| TK-20 | 본부 팀원·팀장은 3개 팀 모두에서 업무를 등록할 수 있고, **다른 팀·다른 등록자의 업무도 수정·삭제**할 수 있다. 수정·삭제해도 원등록자는 유지된다. |
| TK-21 | CFO는 모든 업무를 조회할 수 있으나 등록·수정·삭제는 할 수 없다. 서버는 403 `FORBIDDEN`으로 거부하고, 권한 검사는 입력 검증·version 검사보다 먼저 한다(CFO가 잘못된 version을 보내도 409가 아니라 403). 화면은 등록·수정·삭제 버튼을 보이지 않고, 작성·수정 경로를 직접 열면 권한 없음 안내를 표시한다. |
| TK-22 | 중지 계정은 조회를 포함한 모든 요청이 403 `ACCOUNT_INACTIVE`(세션 삭제) 후 401. 로그인하지 않은 요청은 401 `UNAUTHENTICATED`. |
| TK-23 | 항목 응답의 `can_edit`·`can_delete`는 화면 힌트다(팀원·팀장 true, CFO false). 실제 판정은 서버 `can(user, 'task_edit')` 한 곳에서 한다. |

### 1.4 동시 수정(version)

| ID | 규칙 |
|---|---|
| TK-30 | 항목은 version 1로 생성되고 수정 성공마다 +1 된다. |
| TK-31 | 수정(PATCH)은 본문에 `version`, 삭제(DELETE)는 쿼리에 `version`을 보내야 한다. 없거나 정수가 아니면 400 `VALIDATION_ERROR`(`fields.version`). |
| TK-32 | 보낸 version이 현재와 다르면 409 `VERSION_CONFLICT`, 본문에 최신 항목을 포함한다. 아무것도 바뀌지 않는다(수정 내용·updated_by·version 유지, 삭제 안 됨). |
| TK-33 | 화면은 409를 받으면 "다른 사용자가 먼저 수정했습니다" 안내를 표시하고 최신 내용을 다시 불러온다. 사용자가 입력하던 내용을 덮어쓰기 전에 안내를 먼저 보여준다. |

### 1.5 삭제 확인

| ID | 규칙 |
|---|---|
| TK-40 | 삭제는 화면 안의 확인 대화로 받는다. 브라우저 기본 `confirm()`은 쓰지 않는다. |
| TK-41 | 확인 대화에 대상을 표시한다: **팀**(예: 재무팀), **주차**(보고일 라벨, 예: 2026년 11월 27일(금) 보고), **구분**(주간 실적/차주 계획), **업무명**, **등록자**(원등록자 이름 · 소속). |
| TK-42 | 범위를 표시한다: "이 항목 1건, 코멘트 포함". 다른 주차·다른 항목에는 영향이 없음을 알 수 있어야 한다. |
| TK-43 | 취소하면 아무 요청도 보내지 않고 상세 화면에 머문다. 확인하면 삭제 후 팀 페이지(해당 주차)로 이동하고 목록에서 제외된다. |

### 1.6 목록·상세 표시

| ID | 규칙 |
|---|---|
| TK-50 | 팀 페이지의 주간 실적·차주 계획 영역에 해당 주차·유형의 삭제되지 않은 항목을 created_at 오름차순으로 표시한다. 항목마다 상태(회색 원 · 작성중), 그룹구분, 업무명, 예정일/완료일, 등록자 이름을 보인다. 항목이 없으면 "미등록". |
| TK-51 | 상세 `#/task/:id`는 팀, 주차, 구분, 그룹구분, 업무명, 예정일/완료일, 주요 내용(줄바꿈 유지), 상태, 원등록자·등록 시각, 최종 수정자·수정 시각(없으면 표시 안 함)을 보인다. |
| TK-52 | 사용자 입력(업무명·주요 내용)은 텍스트로만 표시한다(HTML로 해석하지 않음). |
| TK-53 | 작성 저장 성공 시 팀 페이지(해당 주차)로, 수정 저장 성공 시 상세로 이동한다. 서버 검증 오류는 해당 필드 아래 한국어로 표시하고 입력값은 유지한다. |

---

## 2. 역할별 권한표 (3단계 범위)

| 기능 | 본부 팀원 | 본부 팀장 | CFO | 적용 |
|---|---|---|---|---|
| 3개 팀 업무 목록·상세 조회 | 가능 | 가능 | 가능 | 화면·서버 |
| 업무 등록 | 전 팀 | 전 팀 | — (403) | 화면·서버 |
| 업무 수정 (다른 팀·다른 등록자 포함) | 전 팀 | 전 팀 | — (403) | 화면·서버 |
| 업무 삭제 (소프트, 다른 팀·다른 등록자 포함) | 전 팀 | 전 팀 | — (403) | 화면·서버 |
| 등록자 지정·변경 | 불가(서버가 세션으로 기록) | 불가 | 불가 | 서버 |
| 중지 계정 | 모든 요청 거부 | 모든 요청 거부 | 모든 요청 거부 | 서버 |

1단계 권한표와 변경 없음. 확정(본인 등록 항목)은 4단계에서 구현.

---

## 3. 인수 시나리오

공통 전제: `AUTH_MODE=dev`, 서버 `http://127.0.0.1:3000`, `npm run db:reset`으로 가상 계정만 있는 DB, FAKE_NOW `2026-11-24T10:00:00+09:00`(화, 기본 보고 2026-11-27). 서버 거부 시나리오는 화면을 거치지 않고 API를 직접 호출해 확인한다(화면이 막아도 서버가 거부해야 함).

### 3.1 등록과 입력 검증 (W02)

| ID | 시험 계정 | Given / When | Then (기대 결과) |
|---|---|---|---|
| S3-01 | `fin.member` | 재무팀 페이지 주간 실적 작성 버튼 → `#/team/2/new?type=actual&week=2026-11-27` | 그룹 선택지는 `자금`·`회계` 두 개뿐, 필수 표시(그룹구분·업무명), 등록자 `김재무` 읽기 전용, 날짜 라벨 `완료일`, 카운터 `0/300` |
| S3-02 | `fin.member` | 그룹 `자금`, 업무명 "11월 자금수지 점검", 완료일 2026-11-26, 주요 내용 입력 후 저장 | `POST /api/tasks` 201. status `draft`, version 1, created_by.user_id = fin.member, updated_by·updated_at null. 팀 페이지 `week=2026-11-27`로 이동, 주간 실적 영역에 회색 원 · 작성중 · 자금 · 업무명 · 11/26 · 김재무 표시 |
| S3-03 | `fin.member` | API로 team_id 2에 group_name `IR` / `준법` / 빈 값 / 누락 | 모두 400 `VALIDATION_ERROR`, `fields.group_name`. 항목 생성 안 됨 |
| S3-04 | `fin.member` | 업무명 빈 값 / 공백만 / 101자 / 앞뒤 공백 포함 100자 | 앞의 셋은 400 `fields.title`. 마지막은 201, 저장값은 앞뒤 공백 제거된 100자 |
| S3-05 | `fin.member` | 주요 내용 한글 300자로 등록 → 상세 새로고침 | 201, `content_length` 300, 상세에 300자 전부 그대로 표시. 화면 카운터 `300/300` |
| S3-06 | `fin.member` | API로 주요 내용 한글 301자 등록 | 400, `fields.content`에 "300자 이하" 및 "(현재 301자)" 취지 메시지. 팀 페이지 항목 수 변화 없음 |
| S3-07 | `fin.member` | 주요 내용 (a) 한글 290자+LF 10개 (b) 한글 290자+CRLF 10개 (c) 한글 291자+LF 10개 | (a) 201, length 300 (b) 201, length 300, 저장된 content에 `\r` 없음 (c) 400 `fields.content` (현재 301자) |
| S3-08 | `fin.member` | 주요 내용 (a) 한글 299자+`😀` (b) 한글 300자+`😀`. 화면에서도 (a)를 입력 | (a) 201, length 300, 이모지 보존. 화면 카운터 `300/300`이고 입력이 막히지 않음 (b) 400 (현재 301자) |
| S3-09 | `plan.member` | S3-05 항목을 version 1로 PATCH, content 한글 301자 | 400 `fields.content`. 기존 내용·version 1·updated_by null 유지 |
| S3-10 | `law.member` / `plan.member` | `#/team/3/new?type=plan&week=2026-11-27` / `#/team/1/new?type=plan&week=2026-11-27` | 준법팀: `준법` 기본 선택, 라벨 `예정일`. 기획팀: 선택지 `IR`·`기획`만 |
| S3-11 | `fin.member` | API로 report_date `2026-11-26`(목) / kind `foo` / due_date `2026-02-30` / team_id 99 | 400 `fields.report_date` / 400 `fields.kind` / 400 `fields.due_date` / 404 `TEAM_NOT_FOUND` |
| S3-12 | `fin.member` | 작성 화면에서 업무명을 비우고 저장, 서버 오류를 받는 상황(예: 개발자 도구로 301자 전송) | 해당 필드 아래 한국어 오류 표시, 입력값 유지, 페이지 이동 없음 |

### 3.2 등록자 자동 기록·위조 불가·동명이인 (U01 전제)

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-20 | `fin.member` | `POST /api/tasks` 본문에 `created_by: <cfo user_id>`, `updated_by`, `status: "confirmed"`, `display_name: "강씨에프오"`, `email: "cfo@example.com"`, `version: 9` 포함 | 201(또는 400 거부 — 무시가 기본). 생성되면 created_by = fin.member, status `draft`, version 1, updated_by null |
| S3-21 | `plan.member` | fin.member 항목 PATCH 본문에 `created_by: <plan.member id>`, `team_id: 1`, `report_date: "2026-12-04"`, `kind: "plan"`, `status`와 정상 변경(title) 포함 | 200. title만 바뀜. created_by = fin.member, team_id 2·report_date 2026-11-27·kind actual 유지, updated_by = plan.member |
| S3-22 | `gildong.fin`, `gildong.plan` | 두 계정이 각각 재무팀 2026-11-27 계획에 항목 등록 | 목록·상세에 `홍길동 · 재무팀`, `홍길동 · 기획팀`으로 구분 표시. 응답 created_by.user_id 서로 다름 |
| S3-23 | `fin.member2` → `fin.member` | fin.member2가 항목 등록 → 서버에서 fin.member2 중지 → fin.member가 목록·상세 조회 | 등록자 `오재무 · 재무팀` 그대로 표시, 항목 조회 정상 |

### 3.3 공동 편집 (U01·P01 업무 부분)

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-30 | `fin.member` → `plan.member` | fin.member가 재무팀 항목 등록(v1). plan.member가 상세 → 수정에서 업무명·주요 내용 변경 후 저장 | 200, version 2. created_by `김재무 · 재무팀` 유지, updated_by `박기획 · 기획팀`, updated_at 기록. 상세에 등록자 김재무, 최종 수정자 박기획 구분 표시. 목록 등록자도 김재무 |
| S3-31 | `fin.leader` | S3-30 항목을 이어서 수정 | version 3, updated_by `이재무장`, created_by 김재무 유지 |
| S3-32 | `fin.member` | 본인 항목 수정 | updated_by = 김재무(원등록자와 같아도 기록), created_by 불변 |
| S3-33 | `plan.member` | 재무팀 페이지에서 항목 등록 | team_id 2(재무팀 목록에 표시), created_by.org_label `기획팀` |
| S3-34 | `law.leader` | 기획팀 항목(plan.member 등록) 수정 | 200, 원등록자 박기획 유지, 수정자 한준법장 |
| S3-35 | `plan.member` | fin.member가 등록한 재무팀 항목을 상세에서 삭제(확인 대화 확인) | 204, 재무팀 페이지로 이동, 목록에서 제외. DB 행 존재, deleted_by = plan.member, deleted_at 기록, created_by 김재무 유지 |

### 3.4 삭제

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-40 | `fin.leader` | 재무팀 2026-11-27 계획 항목 상세에서 삭제 버튼 | 화면 안의 확인 대화(브라우저 confirm 아님)에 팀 `재무팀`, 주차 `2026년 11월 27일(금) 보고`, 구분 `차주 계획`, 업무명, 등록자 이름 · 소속, 범위 "이 항목 1건, 코멘트 포함" 표시 |
| S3-41 | `fin.leader` | S3-40 대화에서 취소 | DELETE 요청 없음, 상세 화면 유지, 항목 그대로 |
| S3-42 | `fin.leader` | 확인으로 삭제 후 `GET /api/teams/2/weekly?report_date=2026-11-27`, `GET/PATCH/DELETE /api/tasks/:id` | 목록에 없음. 단건 GET·PATCH·재DELETE 모두 404 `TASK_NOT_FOUND`. DB에 deleted_by = fin.leader, deleted_at(KST) 기록. 같은 주차의 다른 항목은 그대로 |
| S3-43 | `plan.member` | 항목이 다른 사용자 수정으로 version 2인데 `DELETE ?version=1` | 409 `VERSION_CONFLICT`(최신 항목 포함), 삭제 안 됨 |
| S3-44 | `plan.member` | `DELETE /api/tasks/:id`(version 없음) / `?version=abc` | 400 `fields.version`, 삭제 안 됨 |

### 3.5 동시 수정

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-50 | `fin.member`(브라우저 A), `plan.member`(브라우저 B) | 같은 항목(v1)의 수정 화면을 A·B에서 열고 A 저장 → B 저장 | A 200(v2). B는 409, 화면에 "다른 사용자가 먼저 수정했습니다" 안내 후 최신 내용(A 변경분) 표시. A의 변경 유지, updated_by = fin.member |
| S3-51 | `plan.member` | S3-50 후 B에서 최신 내용 기준으로 다시 수정·저장 | 200, v3, updated_by = plan.member, created_by 불변 |
| S3-52 | `plan.member` | API로 PATCH 본문에 version 없음 / `"version": "x"` | 400 `fields.version`, 변경 없음 |

### 3.6 CFO·중지 계정·비로그인 거부 (P01·P03 업무 부분)

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-60 | `cfo` | 재무팀 페이지와 fin.member 항목 상세 조회 | 200, 목록·상세 정상 표시. 작성·수정·삭제 버튼 없음. 항목 `can_edit`·`can_delete` false |
| S3-61 | `cfo` | `POST /api/tasks`(정상 본문) | 403 `FORBIDDEN`, 항목 생성 안 됨 |
| S3-62 | `cfo` | fin.member 항목에 `PATCH`(올바른 version) / `PATCH`(틀린 version) / `DELETE ?version=<현재>` | 모두 403 `FORBIDDEN`(틀린 version도 409 아님). 내용·version·updated_by 그대로, 삭제 안 됨 |
| S3-63 | `cfo` | `#/team/2/new?type=plan&week=2026-11-27`, `#/task/:id/edit` 직접 열기 | 권한 없음 안내, 입력 양식·저장 버튼 없음 |
| S3-64 | `stopped.member` | 로그인 시도 | 403 `ACCOUNT_INACTIVE`, 세션 없음 |
| S3-65 | `fin.member2` | 로그인 후 서버에서 중지 처리 → `POST /api/tasks` → 다시 `GET /api/tasks/:id` | 첫 요청 403 `ACCOUNT_INACTIVE`(항목 생성 안 됨), 다음 요청 401 `UNAUTHENTICATED` |
| S3-66 | 없음(로그아웃) | `GET /api/tasks/:id`, `POST /api/tasks`, `PATCH`, `DELETE` | 모두 401 `UNAUTHENTICATED` |
| S3-67 | `fin.member` | `GET/PATCH/DELETE /api/tasks/abc`, `/api/tasks/0`, 없는 번호 | 404 `TASK_NOT_FOUND` |

### 3.7 목록·상세 표시

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-70 | `fin.member` | 재무팀 2026-11-27 실적에 3건을 차례로 등록 | 등록 순서(created_at 오름차순)로 표시, 각 항목 회색 원 · 작성중 |
| S3-71 | `fin.member` | 2026-11-27 계획에 예정일 2026-12-10 항목 등록 → 예정일을 2026-12-17로 수정 | 계속 2026-11-27 보고의 차주 계획 영역에 표시(2026-12-04·12-11 보고에는 없음) |
| S3-72 | `fin.member` | 주요 내용에 줄바꿈 3줄과 `<b>굵게</b><script>alert(1)</script>` 입력 후 상세 | 줄바꿈 유지, 태그는 글자 그대로 보이고 실행·서식 적용 안 됨 |
| S3-73 | `fin.member` | 수정하지 않은 항목 상세 / 수정한 항목 상세 | 전자는 최종 수정자 표시 없음, 후자는 최종 수정자·수정 시각(KST) 표시 |

### 3.8 공통 헤더·배너 (U02, 3단계 화면 포함)

| ID | 시험 계정 | Given / When | Then |
|---|---|---|---|
| S3-90 | `fin.member` | 데스크톱 폭 1280px·1920px에서 `#/login`, `#/`, `#/team/2`, `#/team/2/new?type=plan&week=2026-11-27`, `#/task/:id`, `#/task/:id/edit`, 삭제 확인 대화 | 모든 화면 최상단 동일 헤더(4차). 배너는 높이 약 160px 가로형으로 콘텐츠 폭 전체에 이어짐, 비율 왜곡 없음(렌더링된 이미지 가로:세로 = 원본 비율), 배너 속 '자유·소통·행복' 문구가 잘리지 않고 온전히 보임(인물 등 가장자리 일부 잘림 허용). 별도 핵심가치 텍스트 띠 없음, 앱 바에 WONIK 로고·앱 제목 링크 없음. 로그인 후 화면에 사용자 이름·소속·역할 표시(`#/me` 이동)와 왼쪽 탐색 '홈' 링크 (HD-01~HD-06) |
| S3-91 | `fin.member` | 개발자 도구 모바일 폭 360px에서 S3-90의 `#/login`, `#/team/2`, `#/task/:id` | 가로 스크롤 없음. 배너는 비율 왜곡 없이 배너 속 '자유·소통·행복' 문구가 잘리지 않고 온전히 보임(높이는 160px보다 작아도 됨). `#/team/2`는 실적·계획 카드 한 열 (HD-03, TM-08) |
| S3-92 | 없음 → `fin.member` | 요소 검사 | 배너 `object-fit`이 `fill` 아님, 렌더링 비율 왜곡 없음, alt에 핵심가치 문구 포함. 앱 바에 로고 이미지·앱 제목 링크 없음, 핵심가치 HTML 텍스트 띠 없음. 배너 합성본에 `ZENITH SOLUTIONS` 없음. 루트 `banner.png`는 Git 추적 대상이며 변경 없음 (HD-01, HD-02, HD-05~HD-07) |

---

## 4. 7단계 인수 기준 연결

| 7단계 ID | 3단계 시나리오 |
|---|---|
| W02 | S3-01~S3-12 (재무팀 자금·회계만, 300자 저장·301자 서버 거부, 줄바꿈·이모지 경계) |
| U01 (업무 부분) | S3-20~S3-23, S3-30~S3-32, S3-34, S3-51, S3-73 |
| P01 (업무 부분) | S3-30, S3-33~S3-35, S3-42, S3-60~S3-67 |
| P03 (CFO 업무 작성 거부) | S3-61, S3-63 |
| U02 | S3-90~S3-92 (2단계 S2-60~S2-65와 함께) |
| 3단계 완료 조건(삭제 후 목록 제외·삭제 기록) | S3-35, S3-40~S3-44 |

---

## 5. 결정·확인 필요

| ID | 내용 | 기획 권고안 | 시점 |
|---|---|---|---|
| Q3-01 | 값이 하나도 바뀌지 않은 PATCH(같은 값으로 저장) 처리 | 200으로 현재 항목 반환, version·updated_by·updated_at 변경 없음. 4단계 "실제로 변경되면 작성중 복귀" 규칙과 맞추기 위함 | 4단계 착수 전, 3단계 구현 시 권고안 적용 가능 |
| Q3-02 | 업무명에 줄바꿈 문자가 들어온 경우(API 직접 호출) | 400 `fields.title`("업무명은 한 줄로 입력해 주세요") | 사용자 확인 권장 |
| Q3-03 | 주요 내용 유니코드 정규화(NFD 한글 입력 시 자모 단위로 세어 300자 미만에서 거부될 수 있음) | 서버가 NFC로 정규화한 뒤 세고 저장. 화면 카운터도 NFC 후 셈 | backend 검토 |
| Q3-04 | 주요 내용의 앞뒤 공백·빈 줄 | 제거하지 않고 입력 그대로 저장(CRLF→LF만) | 사용자 확인 권장 |
| Q3-05 | 결합 이모지(예: 가족 이모지, 피부색 수식) | 코드 포인트 기준이라 화면에 1개로 보여도 여러 자로 셈. 카운터가 같은 기준이면 허용 | 참고 |

---

## 6. 개발자 전달 사항

- backend-developer: 권한 검사(403) → 존재 확인(404) → version(409) → 입력 검증(400) 순서를 권장하되, CFO는 version과 무관하게 403(TK-21). content 길이는 CRLF→LF 후 코드 포인트로 셈. 본문의 created_by 등은 무시. 소프트 삭제 행은 모든 단건 API에서 404.
- frontend-developer: 카운터는 `[...text].length`(CRLF→LF 후), `maxlength` 사용 금지. 삭제는 화면 내 대화(TK-41·42). 409 시 안내 후 최신 내용 다시 불러오기. 배너는 4차 결정에 따라 데스크톱 약 160px 가로형·폭 전체·비율 왜곡 없이 '자유·소통·행복' 문구 온전히 표시(stage2_spec HD-01~09 최신본 기준).
- qa-reviewer: 서버 거부 시나리오는 API 직접 호출로 확인. S3-07·S3-08은 바이트 단위가 아닌 코드 포인트 경계로 테스트 데이터를 만든다. 배너는 1280·1920·모바일 폭 각각 캡처.

---

## 7. 보충 · 3.5단계 (2026-11-25, 현황 개선 + 저장 시 원등록자 확정)

기준: `PRD_stages.md` 3단계 '3.5단계 추가' 절, `docs/api_contract_stage3b.md`(이 문서 1~6절보다 우선). 시험 계정은 위 가상 계정 요약과 같다.

### 7.1 바뀐 3단계 규칙

| 기존 | 변경 |
|---|---|
| TK-09 신규 항목은 항상 `draft`, 확정은 4단계 | 본문 `status`는 여전히 무시. `action`(생략·`draft` → 작성중, `confirm` → 작성자가 원등록자이므로 확정으로 생성, confirmed_by = 본인) |
| TK-53 수정 저장 성공 시 상세로 이동 | 수정 화면 `저장`·`임시저장` 성공 시 `#/team/<team_id>?week=<report_date>&group=<넘겨받은 group>`(group 없으면 생략)으로 복귀, 목록은 서버에서 새로 받음 |
| TK-50 상태 표시 회색 원 · 작성중만 | 작성중(회색 원 · `작성중`)과 확정(녹색 원 · `확정`) |
| TK-51 상세 표시 항목 | 확정자·확정 시각 추가(작성중이면 표시 안 함) |
| 2절 권한표 "확정은 4단계" | 확정(원등록자 본인만, 팀원·팀장 동일, CFO 불가)을 3.5단계에서 화면·서버 적용 |
| Q3-01 변경 없는 PATCH | 계약 C절대로 확정: 상태도 바뀌지 않으면 no-op(200, version 유지). 단 원등록자의 `draft`로 확정→작성중, `confirm`으로 작성중→확정은 상태 변경이므로 version +1 |
| 2단계 4차 '홈' 링크 | 사이드바는 세 팀 링크만, '홈'·'팀' 제목·흰 배경·테두리·그림자 삭제 |

저장 버튼 의미가 바뀌었으므로 S3-02·S3-70의 "저장" 조작은 `임시저장`으로 읽는다(기대 결과 draft 유지). 기존 `qa/stage3_*.mjs`가 `저장` 버튼으로 draft를 기대하면 qa-reviewer가 스크립트를 새 의미에 맞게 고친다.

### 7.2 인수 시나리오

공통 전제: 3절과 같음(FAKE_NOW `2026-11-24T10:00:00+09:00`, 기본 보고 2026-11-27), `npm run db:reset`(schema_version 4). 과거 주차는 2026-11-20 보고를 쓴다.

| ID | 시험 계정 | Given / When | Then (기대 결과) | 7단계 |
|---|---|---|---|---|
| S3B-01 | `fin.member` | 재무팀 2026-11-27 실적·계획에 각각 `자금` 1건·`회계` 1건 이상 등록. `#/team/2?week=2026-11-27`에서 그룹 `전체` → `회계` → `자금` | `회계`: 실적·계획 두 카드 모두 회계만. `자금`: 두 카드 모두 자금만. `전체`: 전부. 주소 `group` 값이 선택값과 같음 | W06 |
| S3B-02 | `fin.member` | S3B-01 상태(그룹 `회계`)에서 다음 주 → 이전 주 → 날짜 선택 | 매번 그룹 `회계` 유지. 업무 없는 2026-12-04 주차 카드는 `미등록`. 회계 업무가 없고 자금만 있는 카드는 `해당 그룹의 업무가 없습니다` | W06 |
| S3B-03 | `fin.member` | 그룹 `회계` 상태에서 사이드바 `기획팀` / 주소에 `#/team/2?group=IR`·`group=없는값` 직접 입력 | 기획팀은 `전체`, 선택지 전체·IR·기획. 재무팀 주소의 IR·없는 값은 `전체`로 표시 | W06 |
| S3B-10 | `fin.member` | 2026-11-20 실적에 `회계` 업무를 `임시저장`으로 등록. `#/team/2?week=2026-11-20&group=회계`에서 항목 → 상세 → 수정, 업무명 변경 후 `임시저장` | 200. `#/team/2?week=2026-11-20&group=회계`로 복귀, 바뀐 업무명이 회색 원 · 작성중 | W07 |
| S3B-11 | `fin.member` | S3B-10 항목을 다시 열어 변경 없이 `저장` → F5 새로고침 → 상세 | 같은 주소로 복귀, 녹색 원 · 확정. 새로고침 후 유지. `GET /api/tasks/:id` status `confirmed`, confirmed_by = fin.member, confirmed_at 기록, version +1. 상세에 확정자 김재무 · 확정 시각 | W07 |
| S3B-12 | `fin.member` | 확정 항목을 변경 없이 `임시저장` | 작성중으로 돌아감, confirmed_by/at null, version +1 | W07 |
| S3B-13 | `fin.member` | 확정 항목을 변경 없이 API `action: "confirm"` | 200 no-op, version·confirmed_at 그대로 | — |
| S3B-14 | `fin.member` | 수정 화면에서 업무명 비우고 `저장` / 주요 내용 301자 `임시저장` | 400, 수정 화면에 머무름, 입력값 그대로, 필드 아래 오류. 상태·version 변화 없음 | W07 |
| S3B-15 | `fin.member` | 새 작성 화면에서 `저장` | 201, status `confirmed`, confirmed_by = fin.member | — |
| S3B-16 | `fin.member` | 수정 화면에서 내용 변경 후 `취소` | 요청 없음, 서버 값·상태 그대로 | — |
| S3B-20 | `plan.member` | fin.member의 확정 항목 수정 화면 열기 | `저장` 버튼 없음, `원등록자만 확정할 수 있습니다` 안내, `임시저장`·`취소`만 | W08 |
| S3B-21 | `plan.member` | 같은 항목 업무명 변경 후 `임시저장` | 200, status `draft`, confirmed_by/at null, created_by 김재무 유지, updated_by 박기획. 현황으로 복귀 후 회색 | W08, W03 |
| S3B-22 | `plan.member` | 확정 항목을 변경 없이 `임시저장`(API `action: "draft"`, 같은 값) | 200 no-op, 확정 유지, version 그대로 | W08 |
| S3B-23 | `plan.member`, `fin.leader` | fin.member 항목에 API `action: "confirm"`(올바른 version, 내용 변경 포함) / 틀린 version | 둘 다 403 `CONFIRM_FORBIDDEN`(틀린 version도 409 아님). 내용·상태·version 그대로 | W08, W03 |
| S3B-24 | `fin.leader` → `fin.member` | 팀장이 본인 항목 `저장`(확정) → fin.member가 수정 후 `임시저장` → fin.member가 API confirm | 팀장 항목 확정 → 작성중 → fin.member 403. 팀장 본인만 다시 확정 가능 | W03 |
| S3B-25 | `cfo` | API `action: "confirm"` / `"draft"` | 403 `FORBIDDEN` | P01 |
| S3B-26 | `fin.member` | API `action: "publish"` | 400 `VALIDATION_ERROR`, `fields.action` | — |
| S3B-30 | `fin.member` | 1920·1440·1280px에서 `#/team/2` 상단 박스 높이 측정(getBoundingClientRect) | 각 폭에서 123.2px 미만. 안내 문구 텍스트 없음. 그룹 필터가 주차 조작과 같은 줄 | U03 |
| S3B-31 | `fin.member` | 360px 폭에서 `#/team/2` | 그룹 필터·날짜 선택·이전/이번/다음 주 버튼 사각형끼리 교차 없음, 가로 스크롤 없음 | U03 |
| S3B-32 | `fin.member` | 현황·작성·상세·수정·`#/me`·없는 경로 화면의 사이드바 | 세 팀 링크만, '홈'·'팀' 제목·흰 배경·테두리·그림자 없음, 현재 팀 강조, 배너 등으로 `#/` 이동 가능 | U02 |
