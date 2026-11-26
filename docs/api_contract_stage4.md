# 4단계 API·화면 계약 (실적 생성·이월·Drop)

메인 세션이 정한 계약이다(2026-11-25). `docs/api_contract_stage3b.md`까지를 기반으로 하며 이 문서가 우선한다. 원등록자 확정(임시저장/저장)은 3.5단계에서 구현됨 — 이번에는 실적 생성·이월·Drop·중복 방지와 동시 요청 검증을 더한다. 파일 소유는 이전과 같다.

## A. 메인 세션이 정한 해석 (PRD 4단계에 명시가 없던 부분)

| ID | 결정 |
|---|---|
| D4-01 | 실적 생성·이월·Drop 권한 = 업무 편집 권한(`task_edit_all_teams`, 팀원·팀장, 전 팀, 다른 등록자 항목 포함). CFO·중지 계정 403. 원본의 확정 여부와 무관하게 실행 가능 |
| D4-02 | **실적 생성**은 `plan` 항목에서만. 원본 계획(report_date R) → 같은 팀 `actual`, report_date **R+7일** (예: 11/27 보고 차주 계획 → 12/04 보고 주간 실적). 복사: group_name, title, due_date, content. `actual` 원본이면 400 `INVALID_SOURCE_KIND` |
| D4-03 | **이월**은 `actual`·`plan` 모두. 대상 = 그 항목이 다루는 주의 바로 다음 주 계획: `actual`(R) → `plan`(R) / `plan`(R) → `plan`(R+7). 복사: group_name, title, content. due_date는 요청 본문 값(생략 시 원본 due_date 그대로, `null` 허용) — 화면이 저장 전에 확인·변경하게 한다 |
| D4-04 | 새 항목: status `draft`, created_by = 실행한 로그인 사용자, version 1, `source_task_id` = 원본, `source_action` = `to_actual` / `carry`. 코멘트·확정 이력·Drop 값은 복사하지 않음. 원본은 그대로(버전·상태 불변) |
| D4-05 | **중복 방지**: 같은 원본·같은 동작의 **삭제되지 않은** 파생 항목이 있으면 생성하지 않고 409 `DUPLICATE_DERIVED`, `error.existing`에 기존 항목. (대상 주차는 원본·동작으로 정해지므로 키 = source_task_id + source_action.) DB 부분 유니크 인덱스(`WHERE deleted_at IS NULL`)로 동시 요청에도 하나만 성공. 파생 항목을 삭제하면 다시 만들 수 있다 |
| D4-06 | **Drop**: `source_action = 'carry'`인 항목(전주에서 이월된 업무)에만 `is_dropped` 선택 가능. 그 외 항목에 `is_dropped: true`를 보내면 400 `fields.is_dropped`. 선택·해제 모두 PATCH 필드(내용 변경)로 처리 → 3.5단계 상태 규칙 그대로(동료·원등록자의 임시저장은 작성중, 원등록자의 저장은 확정). Drop된 항목은 실적 생성·이월 409 `TASK_DROPPED`. 이미 만들어진 파생 항목은 유지 |
| D4-07 | 삭제된 원본에서 실행하면 404 `TASK_NOT_FOUND`. 원본이 삭제되어도 파생 항목은 남고 `source`는 `null`이 아니라 `{ task_id, deleted: true }`로 표시 |

## B. 데이터 (schema_version 5)

`weekly_tasks` 열 추가: `source_task_id`(weekly_tasks.task_id, NULL), `source_action`(`to_actual` | `carry` | NULL, 둘은 함께 NULL이거나 함께 값), `is_dropped`(0/1, 기본 0, `source_action='carry'`일 때만 1 가능 — CHECK). 부분 유니크 인덱스 `(source_task_id, source_action) WHERE deleted_at IS NULL AND source_task_id IS NOT NULL`. dev DB는 `npm run db:reset`(메인 세션이 서버를 내리고 실행).

## C. 엔드포인트

| 메서드 · 경로 | 설명 |
|---|---|
| `POST /api/tasks/:id/to-actual` | 본문 없음(무시). 201 + 새 항목 |
| `POST /api/tasks/:id/carry` | 본문 `{ due_date? }` (`YYYY-MM-DD` 또는 null, 생략 시 원본 값). 201 + 새 항목 |
| `PATCH /api/tasks/:id` | 기존 + `is_dropped`(boolean) 필드 |

처리 순서(파생): 403 FORBIDDEN → 404 → 400 `INVALID_SOURCE_KIND` → 409 `TASK_DROPPED` → 400 입력 검증(due_date) → 409 `DUPLICATE_DERIVED`. 권한은 `server/permissions.js` 한 곳.

## D. 업무 항목 응답 추가 필드

```json
{
  "is_dropped": false,
  "source_action": "carry",
  "source_action_label": "이월",
  "source": { "task_id": 7, "team_id": 2, "report_date": "2026-11-20", "kind": "plan", "kind_label": "차주 계획", "title": "…", "deleted": false },
  "derived": [ { "task_id": 15, "action": "to_actual", "action_label": "실적 생성", "report_date": "2026-12-04", "kind": "actual" } ],
  "can_to_actual": true,
  "can_carry": true,
  "can_drop": true
}
```

- `source_action_label`: `to_actual`=`실적 생성`, `carry`=`이월`, 원본 없음이면 `source_action:null`, `source:null`.
- `derived`: 삭제되지 않은 파생 항목(생성 순). `can_to_actual`: 편집 권한 && kind=plan && !is_dropped && 활성 to_actual 파생 없음. `can_carry`: 편집 권한 && !is_dropped && 활성 carry 파생 없음. `can_drop`: 편집 권한 && source_action=carry. 모두 화면 힌트(서버가 다시 검사).
- 팀 주간 목록 `items`도 같은 형식.

## E. 화면 (`public/`)

- **상세** `#/task/:id`: 권한 있으면 `실적 생성`(plan만)·`이월` 버튼. 이미 파생 항목이 있으면 버튼 대신 "이미 실적을 생성했습니다 → 12/04 보고 주간 실적" 같은 링크. Drop된 항목은 두 버튼 없이 "Drop된 업무는 실적 생성·이월할 수 없습니다".
- **실적 생성**: 화면 안 확인 대화(브라우저 confirm 금지)에 대상(팀·`12월 4일(금) 보고 주간 실적`·업무명)과 "원본은 그대로 남고 새 항목은 작성중으로 만들어집니다" 표시 → 확인 시 POST → 성공하면 새 항목 **수정 화면**(`#/task/<새id>/edit?group=..`)으로 이동해 본문을 실제 결과로 고치게 한다.
- **이월**: 확인 대화에 대상(`…보고 차주 계획`)과 **예정일 입력**(기본값 원본 예정일, 비우기 가능) → POST → 성공하면 새 항목 수정 화면으로.
- 409 `DUPLICATE_DERIVED`: "이미 만들어진 항목이 있습니다" + 기존 항목 링크(중복 생성 안 함). 409 `TASK_DROPPED`, 403은 한국어 안내.
- **목록 항목**: 원본이 있으면 작은 배지 `이월` 또는 `실적 생성`(출처), Drop이면 `Drop` 배지. 상태는 기존대로 → Drop + 확정이면 `Drop · 🟢 확정`처럼 함께 보인다(색만으로 구분 금지).
- **수정 화면**: `can_drop`인 항목에 `Drop(업무 중단)` 체크박스. 변경 시 기존 임시저장/저장 규칙.
- **상세**: 원본 링크(`이월 출처: 11/20 보고 차주 계획 · 업무명`, 삭제됐으면 "원본 삭제됨"), 파생 항목 링크 목록, Drop 표시.
- 그룹 필터·group 전달·복귀 규칙은 3.5단계 그대로.

## F. 보충 (메인 세션, stage4_spec Q4-02·03)

- 실적 생성·이월의 새 항목은 원본과 같은 `team_id`.
- carry가 아닌 항목에 `is_dropped: false`는 오류 없이 무시(변경 없음), `true`만 400 `fields.is_dropped`.
- Q4-01(두 경로로 같은 주 계획에 두 건 생성 가능)은 사용자 결정 대기 — 결정 전까지 현재 키(원본+동작) 유지, QA는 관찰로 기록.

## G. 이월 방식 변경 (사용자 결정, 2026-11-25 — **D4-03·D4-05의 이월 부분, C절 carry 엔드포인트, E절 이월 화면을 대체**)

### G1. 흐름
- 상세 화면의 `이월` 버튼·이월 확인 대화는 **삭제**. `POST /api/tasks/:id/carry`는 제거(404). 이월은 **차주 계획 작성 화면**(`#/team/:id/new?type=plan&week=R`)에서만 한다.
- 작성 화면(kind=plan)의 업무명 영역 위(또는 업무명 자리)에 드롭다운 `이월할 전주 업무`: 첫 선택지 `직접 입력`(기본), 그 아래 후보(G2). 후보가 0건이어도 직접 입력 가능.
- 후보 선택 = **미리 채우기**: 선택 항목의 `업무명`·`주요 내용`을 입력란에 채움(둘 다 수정 가능). 그룹·예정일은 현재 폼 값 유지. `직접 입력`으로 되돌리면 연결만 해제(입력값은 사용자가 지우지 않는 한 유지해도 됨 — 단 서버로 carry_from_task_id를 보내지 않음).
- `임시저장`/`저장`을 눌러야 생성(작성중/확정 규칙 그대로). `취소`는 생성 안 함. 저장 성공 시 3.5단계처럼 현황으로 복귀.
- 실적 작성 화면(kind=actual)에는 이월 드롭다운 없음.

### G2. 후보 조회 `GET /api/tasks/carry-candidates?team_id=T&report_date=R`
- R = 새 계획의 보고일(금요일). 새 계획이 다루는 주 = R 다음 주. 후보 = 그 **바로 앞 주(R이 속한 주)를 대상으로 한** 항목:
  - `kind=actual AND report_date=R` 또는 `kind=plan AND report_date=R-7`
  - `team_id=T`, `created_by = 세션 user_id`(최초 등록자), 삭제 제외, `is_dropped=0` 제외. 작성일·수정일 무관.
  - 예: R=11/20 → 새 계획 11/23~27, 후보는 11/16~20 대상 = actual(11/20)·plan(11/13).
- 응답 `{ team_id, report_date, items: [ { task_id, kind, kind_label, group_name, title, content, report_date, status, existing_carry: null | { task_id, report_date, title } } ] }` — 정렬: plan 먼저 그다음 actual, 각 created_at 오름차순. `existing_carry`는 같은 계보(G3)의 활성 이월 계획이 이미 있을 때.
- 권한: 업무 편집 권한(팀원·팀장). CFO 403. 형식 오류 400, 없는 팀 404, 금요일 아님 400 `INVALID_REPORT_DATE`.
- 화면 표시: `업무명 (실적·자금)` / `업무명 (계획·회계)`처럼 구분 + 이미 이월된 후보는 `(이미 이월됨)` 표시, 선택 시 "이미 이월한 계획이 있습니다 → 링크" 안내하고 저장 버튼 비활성(서버도 409).

### G3. 생성 `POST /api/tasks` + `carry_from_task_id`
- 본문 `{ team_id, report_date: R, kind: "plan", group_name, title, due_date?, content?, action, carry_from_task_id }`.
- 서버 검증(순서): 기존 POST 검증(403 CFO 등) → `carry_from_task_id` 형식 오류 400 `fields.carry_from_task_id` → kind≠plan이면 400 → 원본 없음·삭제 **404 `CARRY_SOURCE_NOT_FOUND`**(G7 확정) → 원본 created_by ≠ 본인 403 `CARRY_NOT_OWNER` → 원본 team_id ≠ T 400 `CARRY_TEAM_MISMATCH` → 원본이 G2 주차 조건 불일치 400 `CARRY_WEEK_MISMATCH` → Drop 409 `TASK_DROPPED` → 중복 409 `DUPLICATE_DERIVED`(+`error.existing`).
- 새 항목: `source_task_id`=선택 원본, `source_action='carry'`, created_by=본인, 입력 필드는 **요청 본문 값**(서버가 원본 내용을 강제 복사하지 않음).
- **계보 키 `carry_key`**(새 열): 원본이 plan이면 원본 id, 원본이 `source_action='to_actual'`로 만든 actual이면 그 actual의 `source_task_id`(원 계획 id), 그 외 actual이면 원본 id. 활성 이월 유일성: 부분 유니크 인덱스 `(carry_key, report_date) WHERE deleted_at IS NULL AND source_action='carry'`. → 계획 P와 P에서 만든 실적 A 중 어느 쪽을 골라도 같은 주차에 이월 계획은 1건. 제목만 같은 다른 업무·직접 입력은 무관. 동시·중복 클릭도 1건(위반은 409로 변환).
- `to_actual` 파생의 기존 유니크(`source_task_id, source_action`) 규칙은 to_actual에 한해 유지.

### G4. DB (schema_version 6) — **기존 데이터 보존 마이그레이션**
- v5 DB를 서버 기동 시(또는 `npm run db:migrate`) 자동으로 v6로 올린다: `carry_key` 열 추가, 기존 carry 항목에 계보 규칙대로 채움, carry용 기존 유니크 인덱스를 G3 인덱스로 교체. 기존에 두 경로로 이미 중복된 활성 이월이 있으면 가장 먼저 만든 것만 carry_key를 갖고 나머지는 NULL(경고 로그, 데이터 삭제 금지). v5 미만은 기존처럼 안내 후 종료. 마이그레이션은 트랜잭션, 실패 시 원상태.

### G5. 응답·기타
- 항목 응답에서 `can_carry` 제거(또는 항상 false). `can_to_actual`, `can_drop`, `source`, `derived`, `is_dropped` 유지. 상세의 출처·파생 링크, 목록 `이월`·`Drop` 배지, 수정 화면 Drop 체크박스 유지.

### G6. 배너 사용자 표시 제거
- 공통 배너 오른쪽 위 사용자 칩(`김재무 · 재무팀 · 본부 팀원`)을 모든 화면에서 제거, 빈 자리 없음. 작성·수정 폼의 읽기 전용 `등록자: 김재무`는 유지.
- 계정 전환: `#/login`(dev 계정 선택 화면)으로 직접 이동해 전환 가능해야 한다(로그인 상태에서도 열리고, 선택 시 기존 세션을 바꿔 로그인). 화면에 새 링크를 추가하지 않는다(사이드바 세 링크 유지). `#/me`는 주소로만 접근.

### G7. 보충 (메인 세션, stage4_spec Q4-11·12)
- 원본 없음·삭제됨 → **404 `CARRY_SOURCE_NOT_FOUND`**. kind≠plan에 carry_from_task_id → **400 `VALIDATION_ERROR`, `fields.carry_from_task_id`**. 형식 오류도 같은 400 fields.
- Drop은 **항목 단위**(Drop된 그 항목만 후보·파생에서 제외). 같은 계보의 다른 항목은 영향 없음.
- (사용자 확인, 2026-11-25) 그룹 미복사·이월 계획도 저장 시 확정·본인 업무만 이월 — 세 가지 모두 동의. 이월 후보는 **전주(새 계획보다 정확히 한 주 앞선 주) 업무로만 한정**(2주 이상 전 업무는 후보 아님, 서버도 CARRY_WEEK_MISMATCH로 거부).
