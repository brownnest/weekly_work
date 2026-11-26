# 4단계 상세 규칙 · 실적 생성·이월·Drop

2026-11-25 · 작성 `product-planner` · 기준: `PRD_stages.md` 4단계·7단계(W03~W05, U02), 계약 `docs/api_contract_stage4.md`(A·F절 + **G절, G절이 A절 D4-03·D4-05의 이월 부분·C절 carry 엔드포인트·E절 이월 화면을 대체**. 이 문서와 다르면 계약이 우선), 3.5단계 저장 규칙 `docs/api_contract_stage3b.md` C절·`docs/stage3_spec.md` 7절.

> **갱신 2026-11-25 (이월 방식 변경, 사용자 결정)** — 상세 화면 `이월` 버튼·`POST /api/tasks/:id/carry` 폐지 → 차주 계획 작성 화면의 `이월할 전주 업무` 드롭다운(직접 입력 + 본인 전주 업무)으로 미리 채우고 저장 시 생성. 후보 = 같은 팀·본인 최초 등록·새 계획보다 정확히 한 주 앞선 주 대상(실적 R·계획 R-7)·삭제/Drop 제외. 중복 키 = 계보 키 + 보고 주차(Q4-01 해결). schema_version 6 보존 마이그레이션. 배너 사용자 표시 제거·`#/login` 전환. 바뀐 곳: 1·2절(R4-01·03·04·05·07·08·09, R4-13~18 신설), 3.2·3.3절, 4·5·6절, 7절(S4-04·05·07·14 일부·15·31 폐지 → S4-50~67), 8·9절.

사용자 결정이 필요한 항목은 확정하지 않고 9절 '쟁점'에 둔다. 시험 계정은 `data/virtual_employees.md`의 가상 계정만 쓴다(실제 명단 사용 금지).

## 1. 용어

| 용어 | 뜻 |
|---|---|
| 원본 | 실적 생성을 실행한 항목, 또는 이월 드롭다운에서 고른 항목 (`source_task_id`가 가리키는 항목) |
| 파생 항목 | 원본과 연결된 새 항목. `source_action` = `to_actual`(실적 생성) 또는 `carry`(이월) |
| 활성 | 삭제되지 않은(`deleted_at IS NULL`) 항목 |
| 원등록자 | 항목의 `created_by`(최초 등록자). 실적 생성 항목은 실행자, 이월 계획은 작성한 본인(= 원본의 원등록자) |
| 동료 | 원등록자가 아닌 활성 팀원·팀장(다른 팀 포함). 팀장도 남의 항목에서는 동료다 |
| 보고일 R | 항목의 `report_date`(금요일). `actual`(R)은 R이 속한 주(월~금)의 실적, `plan`(R)은 R 다음 주(월~금)의 계획 |
| 새 계획 R | 차주 계획 작성 화면의 보고 주차(`week=R`). 새 계획이 다루는 주 = R 다음 주 |
| 이월 후보 | 새 계획 R에 대해 `GET /api/tasks/carry-candidates`가 돌려주는 항목: 같은 팀 T, `created_by` = 본인, `actual`(R) 또는 `plan`(R-7), 활성, `is_dropped = 0` |
| 계보 키 `carry_key` | 같은 업무를 묶는 키. 원본이 plan → 원본 id / 원본이 `to_actual`로 만든 actual → 그 actual의 `source_task_id`(원 계획 id) / 그 외 actual → 원본 id |
| Drop 가능 항목 | `source_action = 'carry'`인 항목(모두 `plan`) |

## 2. 확정 규칙 (R4-xx)

| ID | 규칙 | 근거 |
|---|---|---|
| R4-01 | 실적 생성·Drop 권한 = 업무 편집 권한(`task_edit_all_teams`). 팀원·팀장, 전 팀, 다른 등록자 항목 포함, 원본 확정 여부 무관. **이월은 같은 권한 + 원본의 created_by = 세션 user_id**(타인 원본 403 `CARRY_NOT_OWNER`). CFO 403 `FORBIDDEN`, 중지 계정 403 `ACCOUNT_INACTIVE`, 미로그인 401 | D4-01, G2·G3 |
| R4-02 | 실적 생성은 `plan`(R) → 같은 팀 `actual`(R+7). 복사: group_name, title, due_date, content. `actual` 원본은 400 `INVALID_SOURCE_KIND` | D4-02 |
| R4-03 | (변경) 이월은 **차주 계획 작성 화면**(`#/team/:id/new?type=plan&week=R`)에서만. 드롭다운 `이월할 전주 업무`: 첫 선택지 `직접 입력`(기본) + 후보. 후보 선택 = 업무명·주요 내용 미리 채우기(수정 가능), 그룹·예정일은 폼 값 유지. `직접 입력`으로 되돌리면 `carry_from_task_id`를 보내지 않음. `임시저장`/`저장`을 눌러야 생성, `취소`는 미생성. 실적 작성 화면에는 드롭다운 없음 | G1 |
| R4-04 | (변경) 실적 생성 항목: status `draft`, created_by = 실행자, version 1. 이월 계획: 일반 작성과 같음(임시저장 → draft, 원등록자 = 본인의 저장 → confirmed, 확정자 본인). 둘 다 source 연결 저장, 코멘트·확정 이력·is_dropped 미복사(새 항목 is_dropped 0), 원본은 version·status·updated_by/at 불변. 이월 계획의 필드는 **요청 본문 값**(서버가 원본 내용을 강제 복사하지 않음) | D4-04, G1·G3 |
| R4-05 | (변경) 중복 방지. 실적 생성: 키 (source_task_id, `to_actual`), 활성 파생 있으면 409 `DUPLICATE_DERIVED` + `error.existing`. 이월: 키 (carry_key, report_date) — 같은 계보의 활성 이월 계획이 같은 보고 주차에 있으면 409 `DUPLICATE_DERIVED` + `error.existing`. 둘 다 DB 부분 유니크 인덱스로 동시 요청에도 1건만, 위반은 409로 변환(500 금지). 삭제하면 다시 생성 가능 | D4-05(실적 생성), G3 |
| R4-06 | Drop 선택·해제는 `PATCH`의 `is_dropped` 필드 = 내용 변경. 3.5단계 저장 규칙 그대로. Drop 가능 항목이 아닌데 `is_dropped: true` → 400 `fields.is_dropped`, `false`는 무시(변경 없음) | D4-06, F절 |
| R4-07 | (변경) Drop된 항목: 실적 생성 409 `TASK_DROPPED`, 이월 후보에서 제외, 직접 `carry_from_task_id`로 보내면 409 `TASK_DROPPED`. 이미 만들어진 파생 항목은 유지. Drop 해제하면 다시 가능 | D4-06, G2·G3 |
| R4-08 | (변경) 삭제된 원본: 실적 생성 404 `TASK_NOT_FOUND`, 이월 후보 제외·직접 요청 404(코드는 9절 Q4-12). 원본이 삭제돼도 파생은 남고 `source` = `{ task_id, deleted: true }`, 화면 "원본 삭제됨" | D4-07, G3 |
| R4-09 | 실적 생성 처리 순서: 401/403(계정) → 403 `FORBIDDEN` → 404 → 400 `INVALID_SOURCE_KIND` → 409 `TASK_DROPPED` → 409 `DUPLICATE_DERIVED`. CFO는 없는 id에도 403 | 계약 C절 |
| R4-10 | 상태 표시는 `Drop` 배지 + 회색 원 · `작성중` 또는 녹색 원 · `확정`(글자 병기, 'Drop · 🟢 확정'). Drop + 확정 항목은 작성 완료 판단에 포함 | PRD 4단계, 계약 E절 |
| R4-11 | 확정은 등록자가 확인한 version에만 적용. 다르면 409 `VERSION_CONFLICT`, `error.current` | PRD 등록자 확정 5항 |
| R4-12 | 파생 생성은 원본을 바꾸지 않으므로 원본 version 검사를 하지 않는다 | D4-04 |
| R4-13 | (신설) 이월 후보 조회 `GET /api/tasks/carry-candidates?team_id=T&report_date=R`: `team_id=T`, `created_by=본인`, (`actual` AND report_date=R) 또는 (`plan` AND report_date=R-7), 활성, is_dropped 0. 작성일·수정일·확정 여부 무관. 정렬 plan 먼저 → actual, 각 created_at 오름차순. 이미 같은 계보로 R에 활성 이월 계획이 있으면 `existing_carry` = `{task_id, report_date, title}`. 권한: 편집 권한(CFO 403). 형식 오류 400, 없는 팀 404, 금요일 아님 400 `INVALID_REPORT_DATE` | G2 |
| R4-14 | (신설) 이월 생성 `POST /api/tasks` + `carry_from_task_id` 검증 순서: 기존 POST 검증(계정·CFO 403 등) → `carry_from_task_id` 형식 400 `fields.carry_from_task_id` → kind≠plan 400 → 원본 없음·삭제 404 → 원본 created_by ≠ 본인 403 `CARRY_NOT_OWNER` → 원본 team_id ≠ T 400 `CARRY_TEAM_MISMATCH` → 주차 조건 불일치 400 `CARRY_WEEK_MISMATCH` → Drop 409 `TASK_DROPPED` → 중복 409 `DUPLICATE_DERIVED` | G3 |
| R4-15 | (신설) `POST /api/tasks/:id/carry`는 제거(404). 항목 응답의 `can_carry` 제거 또는 항상 false. 상세에 `이월` 버튼 없음. `can_to_actual`·`can_drop`·`source`·`derived`·`is_dropped`는 유지 | G1, G5 |
| R4-16 | (신설) 화면 후보 표시 `업무명 (실적·자금)` / `업무명 (계획·회계)`. `existing_carry`가 있는 후보는 `(이미 이월됨)`, 고르면 "이미 이월한 계획이 있습니다 → 링크" + 저장·임시저장 비활성(서버도 409) | G2 |
| R4-17 | (신설) schema_version 6 마이그레이션: v5 DB를 기동 시(또는 `npm run db:migrate`) 자동 변환, 트랜잭션·실패 시 원상태. `carry_key` 추가·기존 carry 항목에 계보 규칙대로 채움·carry 유니크 인덱스 교체. 기존 두 경로 중복 활성 이월은 가장 먼저 만든 것만 carry_key, 나머지 NULL + 경고 로그, **삭제 금지**. v5 미만은 안내 후 종료 | G4 |
| R4-18 | (신설) 공통 배너의 사용자 칩(이름·소속·역할) 제거, 빈 자리 없음. 폼의 읽기 전용 `등록자: 이름` 유지. `#/login`은 로그인 상태에서도 열리고 계정 선택 시 세션 교체. 새 링크 추가 없음(사이드바 세 링크 유지), `#/me`는 주소로만 | G6 |

## 3. 상태 변경표

### 3.1 PATCH·DELETE (임시저장·저장·Drop 선택/해제·삭제)

공통: 모든 요청은 올바른 version을 포함한다고 가정한다(틀린 version은 3.3절). "변경"은 group_name·title·due_date·content·is_dropped 중 하나라도 실제로 바뀐 경우. "+1"은 version 증가, "no-op"은 200·version 그대로. (이번 변경으로 바뀐 행 없음)

| 현재 상태 | is_dropped | 동작 | 원등록자(팀원·팀장) | 동료(팀원, 다른 팀 포함) | 동료(팀장) | CFO |
|---|---|---|---|---|---|---|
| draft | 0/1 | 임시저장, 변경 있음 | draft, +1 | draft, +1 | draft, +1 | 403 `FORBIDDEN` |
| draft | 0/1 | 임시저장, 변경 없음 | no-op | no-op | no-op | 403 |
| draft | 0/1 | 저장(confirm), 변경 유무 무관 | **confirmed**, 확정자 본인·확정 시각 지금, +1 | 403 `CONFIRM_FORBIDDEN`, 반영 없음 | 403 `CONFIRM_FORBIDDEN` | 403 |
| confirmed | 0/1 | 임시저장, 변경 있음 | draft, 확정자·시각 비움, +1 | draft, 확정자·시각 비움, +1 | 같음 | 403 |
| confirmed | 0/1 | 임시저장, 변경 없음 | **draft**(원등록자는 변경 없어도 작성중), +1 | no-op(확정 유지) | no-op | 403 |
| confirmed | 0/1 | 저장, 변경 있음 | confirmed(새 내용), 확정 시각 갱신, +1 | 403 `CONFIRM_FORBIDDEN` | 403 | 403 |
| confirmed | 0/1 | 저장, 변경 없음 | no-op | 403 `CONFIRM_FORBIDDEN` | 403 | 403 |
| draft/confirmed | 0 → 1 | Drop 선택 + 임시저장 (carry 항목) | draft, is_dropped 1, +1 | draft, is_dropped 1, +1 | 같음 | 403 |
| draft/confirmed | 0 → 1 | Drop 선택 + 저장 (carry 항목) | **confirmed**, is_dropped 1, +1 (한 번에) | 403 `CONFIRM_FORBIDDEN` | 403 | 403 |
| draft/confirmed | 1 → 0 | Drop 해제 + 임시저장 | draft, is_dropped 0, +1 | draft, is_dropped 0, +1 | 같음 | 403 |
| draft/confirmed | 1 → 0 | Drop 해제 + 저장 | confirmed, is_dropped 0, +1 | 403 `CONFIRM_FORBIDDEN` | 403 | 403 |
| 모든 상태 | 0 | `is_dropped: true` (carry 아닌 항목) | 400 `fields.is_dropped` | 400 | 400 | 403 |
| 모든 상태 | 0 | `is_dropped: false` (carry 아닌 항목) | 무시(다른 필드 규칙대로) | 같음 | 같음 | 403 |
| 모든 상태 | 0/1 | 삭제(DELETE ?version=N) | 204 소프트 삭제 | 204 | 204 | 403 |

- 원등록자(created_by)는 어떤 경우에도 바뀌지 않는다. updated_by/at은 +1인 경우에만 갱신.
- 저장 거부(403 `CONFIRM_FORBIDDEN`)는 version 충돌·입력 검증보다 먼저다.
- 삭제 시 그 항목의 파생·원본은 그대로. 삭제된 항목이 파생이었다면 다시 만들 수 있다(R4-05). 원본이었다면 파생의 `source.deleted = true`.
- PATCH로 출처(`carry_from_task_id`)를 바꾸거나 붙일 수 없다(9절 Q4-15).

### 3.2 실적 생성 (`POST /api/tasks/:id/to-actual`)

요청자: 원등록자·동료(팀원·팀장) 모두 같은 결과. CFO는 모든 행 403 `FORBIDDEN`. 원본 status 무관.

| 원본 | is_dropped | 활성 to_actual 파생 | 결과 |
|---|---|---|---|
| plan(R) | 0 | 없음 | 201 → actual(R+7), draft |
| plan(R) | 0 | 있음 | 409 `DUPLICATE_DERIVED`(existing) |
| plan(R) | 1 | 무관 | 409 `TASK_DROPPED` |
| actual(R) | 0 | 무관 | 400 `INVALID_SOURCE_KIND` |
| 삭제된 항목 | — | — | 404 `TASK_NOT_FOUND` |

### 3.3 이월 (차주 계획 작성 화면 → `POST /api/tasks` + `carry_from_task_id`)

새 계획: 팀 T, 보고일 R, kind `plan`. 요청자 = 로그인 사용자 U. CFO는 모든 행 403 `FORBIDDEN`(기존 POST 검증). `action`이 `draft`(임시저장)면 결과 status draft, `confirm`(저장)이면 confirmed(U = 원등록자).

| 고른 원본 X | 조건 | 결과 |
|---|---|---|
| (직접 입력, carry_from 없음) | — | 일반 작성. source 없음, Drop 불가 |
| X = U 소유 plan(R-7), 팀 T, 활성, Drop 아님 | 같은 계보(X.id)·R 활성 이월 없음 | 201, source_action `carry`, source X, carry_key = X.id |
| X = U 소유 actual(R), 팀 T, X는 plan P에서 `to_actual` | 같은 계보(P.id)·R 활성 이월 없음 | 201, carry_key = P.id |
| X = U 소유 actual(R), 출처 없음(직접 등록) | 같은 계보(X.id)·R 없음 | 201, carry_key = X.id |
| 위 세 경우 | 같은 계보·R 활성 이월 있음 | 409 `DUPLICATE_DERIVED`(existing) |
| X 형식 오류(문자, 0, 음수 등) | — | 400 `fields.carry_from_task_id` |
| kind=actual + carry_from | — | 400(코드 Q4-12) |
| X 없음·삭제됨 | — | 404(코드 Q4-12) |
| X.created_by ≠ U (팀장이 팀원 업무 포함) | — | 403 `CARRY_NOT_OWNER` |
| X.team_id ≠ T | — | 400 `CARRY_TEAM_MISMATCH` |
| X가 actual(R)·plan(R-7) 아님 (예: plan(R), actual(R-7), plan(R-14)) | — | 400 `CARRY_WEEK_MISMATCH` |
| X.is_dropped = 1 | — | 409 `TASK_DROPPED` |

- 생성 시 기존 필수 입력 검증(그룹·업무명·300자 등)은 그대로다. 미리 채운 내용이 300자를 넘으면 사용자가 줄여야 한다.
- 원본 X는 바뀌지 않는다(version·status 불변).

### 3.4 동시·버전 관련 결과

| 상황 | 결과 |
|---|---|
| 확정 요청의 version ≠ 현재 (원등록자) | 409 `VERSION_CONFLICT`, `error.current`, 확정 안 됨 |
| 동료의 confirm + 틀린 version | 403 `CONFIRM_FORBIDDEN` |
| 같은 version으로 원등록자 confirm과 동료 내용 변경 임시저장 동시 | 하나만 성공, 다른 하나 409. 동료 내용이 확정 상태로 남는 경우 없음 |
| 같은 원본 to-actual 동시 n건 | 1건 201, 나머지 409 `DUPLICATE_DERIVED`. 활성 1건 |
| (변경) 같은 X로 이월 생성 동시 n건(중복 클릭 포함) | 1건 201, 나머지 409 `DUPLICATE_DERIVED`(existing = 성공 항목). 활성 이월 1건 |
| (신설) 같은 계보의 plan P와 그 실적 A를 각각 고른 이월 생성이 동시에 | 1건 201, 1건 409. 활성 이월 1건 |
| X의 Drop 선택 PATCH와 X로 이월 생성이 동시에 | Drop 먼저 → 409 `TASK_DROPPED`, 생성 없음. 생성 먼저 → 201 + Drop 200, 이월 계획 유지. Drop 커밋 후 생성된 이월 없음 |
| 원본 DELETE와 파생 생성이 동시에 | 삭제 먼저 → 404. 생성 먼저 → 201 후 204, `source.deleted = true` |

## 4. 주차 계산 예시

보고일은 금요일, 주는 월~금(KST). 공휴일 보정 없음.

### 4.1 이월 후보 (새 계획 R → 후보)

| 작성 화면(새 계획 R) | 새 계획이 다루는 주 | 바로 앞 주 | 후보 = actual(R) | 후보 = plan(R-7) |
|---|---|---|---|---|
| **2026-11-20 보고** | 11/23~11/27 | 11/16~11/20 | actual(2026-11-20) | plan(2026-11-13) |
| 2026-11-27 보고 | 11/30~12/04 | 11/23~11/27 | actual(2026-11-27) | plan(2026-11-20) |
| 2026-12-04 보고 | 12/07~12/11 | 11/30~12/04 | actual(2026-12-04) | plan(2026-11-27) |
| 2026-12-25 보고 | 12/28~2027-01-01 | 12/21~12/25 | actual(2026-12-25) | plan(2026-12-18) |
| 2027-01-01 보고 | 2027-01-04~01-08 | 12/28~2027-01-01 | actual(2027-01-01) | plan(2026-12-25) |

- 11/20 보고 화면의 후보가 **아닌** 예: plan(11/20)(다루는 주 11/23~27 = 새 계획과 같은 주), actual(11/13)(11/09~13, 두 주 앞), plan(11/06)(11/09~13).
- PRD 예 "11월 30일 시작 주차 업무 이월 → 12월 7일 시작 주차" = 12/04 보고 화면에서 actual(12/04)·plan(11/27)을 고르는 경우.
- 연말: 2027-01-01 보고 화면은 2026년의 plan(12/25)을 후보로 보여야 한다(연도 경계).

### 4.2 실적 생성 (변경 없음)

| 원본 | 결과 | 결과가 다루는 주 |
|---|---|---|
| plan(2026-11-27) | actual(2026-12-04) | 11/30~12/04 |
| plan(2026-12-25) | actual(2027-01-01) | 12/28~2027-01-01 |

### 4.3 계보 키 예

| 상황 | 고른 원본 | carry_key | 결과 |
|---|---|---|---|
| plan P(11/13) → to_actual → actual A(11/20). 11/20 보고 화면에서 P 이월 | P | P | 201 plan(11/20) |
| 이어서 같은 화면에서 A 선택 | A | P(A.source_task_id) | `(이미 이월됨)`, 서버 409 |
| 같은 팀·본인의 직접 등록 actual B(11/20), 제목이 P와 같음 | B | B | 201(다른 업무) |
| 11/27 보고 화면에서 위 이월 계획 C(11/20)를 다시 이월 | C | C | 201 plan(11/27) — 다른 보고 주차 |

## 5. 중복 방지·동시 요청 규칙

1. 실적 생성 키 = (source_task_id, `to_actual`). 이월 키 = (carry_key, report_date) — `source_action='carry'` 활성 항목만.
2. 활성 항목만 센다. 삭제 후 재생성 가능(새 task_id).
3. 최종 보장은 DB 부분 유니크 인덱스. 사전 조회(`existing_carry`, `can_to_actual`)는 화면 힌트일 뿐이다. 유니크 위반은 409 `DUPLICATE_DERIVED` + existing.
4. Drop·삭제·소유자·팀·주차 확인과 삽입은 한 트랜잭션.
5. 화면은 요청 중 저장·임시저장 버튼을 비활성화한다. 그래도 들어온 두 번째 요청은 409이고 화면은 기존 항목 링크를 보인다.
6. 마이그레이션으로 carry_key가 NULL이 된 기존 중복 이월 계획은 중복 판단에 쓰이지 않는다(9절 Q4-14).

## 6. 화면 규칙 요약 (계약 E·G절 대조)

- 상세: 권한이 있으면 `실적 생성`(plan만). **`이월` 버튼 없음**. 활성 to_actual 파생이 있으면 버튼 대신 링크. Drop이면 "Drop된 업무는 실적 생성할 수 없습니다"(문구는 frontend, 이월 언급 정리). CFO는 버튼 없음.
- 실적 생성 확인 대화: 화면 안 대화(브라우저 confirm 금지), 대상 팀·보고 주차·업무명 + 안내문 → 성공 시 `#/task/<새id>/edit?group=..`.
- 차주 계획 작성 화면: 업무명 위 `이월할 전주 업무` 드롭다운(R4-03, R4-16). 후보 조회 실패 시에도 `직접 입력`으로 작성 가능해야 한다. 성공 시 3.5단계처럼 현황 복귀.
- 목록·상세: 출처 배지 `이월`/`실적 생성`, `Drop` 배지, 상태 글자 병기. 상세에 원본 링크(삭제 시 "원본 삭제됨")와 파생 링크.
- 수정 화면: `can_drop`인 항목에만 `Drop(업무 중단)` 체크박스. 출처 변경 드롭다운 없음.
- 공통: 배너에 사용자 칩 없음, `#/login`으로 전환(R4-18).

## 7. 인수 시나리오 (S4-xx)

공통 전제: `AUTH_MODE=dev`, 빈 DB `npm run db:reset`(schema_version 6, S4-66 제외), FAKE_NOW `2026-11-24T10:00:00+09:00`(기본 보고 2026-11-27). 이월 시나리오는 작성 화면을 `#/team/2/new?type=plan&week=2026-11-20`으로 직접 연다. 서버 거부는 API 직접 호출로 확인. 팀 id: 기획팀 1, 재무팀 2, 준법팀 3. 계정은 이메일 앞부분(`fin.member` = 김재무, `fin.leader` = 이재무장, `plan.member` = 박기획, `fin.member2` = 오재무 등).

**이월 데이터 세트 D** (재무팀, API로 준비): P1 = fin.member plan(11/13) 자금 `자금수지 점검` / A1 = fin.member가 P1에서 실적 생성한 actual(11/20) / B1 = fin.member 직접 등록 actual(11/20) 회계 `결산 준비` / P2 = fin.member plan(11/20) / A0 = fin.member actual(11/13) / P0 = fin.member plan(11/06) / PL = fin.leader plan(11/13) / PX = fin.member가 **기획팀** 페이지에 등록한 plan(11/13) / PD = fin.member plan(11/13) 후 삭제 / CD = fin.member가 11/13 보고 작성 화면에서 P0을 이월해 만든 plan(11/13) 후 Drop.

### 7.1 실적 생성

| ID | 시험 계정 | Given / When | Then (기대 결과) | 7단계 |
|---|---|---|---|---|
| S4-01 | `fin.member` | 재무팀 plan(11/27) P를 `저장`(확정). P에서 `실적 생성` | 201 actual(12/04), draft, created_by 김재무, version 1, 필드 동일, source_action `to_actual`. P 불변. 목록에 회색 원 · 작성중 + `실적 생성` 배지 | W04 |
| S4-02 | `plan.member` | fin.member의 plan P2(재무팀 11/27)에서 실적 생성 | 201, created_by 박기획, team_id 재무팀 | W04, P01 |
| S4-03 | `fin.member`, `fin.leader` | S4-01 직후 같은 P에 재요청 | 409 `DUPLICATE_DERIVED`, existing = S4-01 항목. 활성 1건 | W04 |
| S4-04 | — | **폐지**(상세 이월 → S4-52로 대체) | — | — |
| S4-05 | — | **폐지**(plan 이월 재요청 → S4-58·60) | — | — |
| S4-06 | `fin.member` | actual에서 `POST /to-actual` | 400 `INVALID_SOURCE_KIND`. 상세에 버튼 없음 | — |
| S4-07 | — | **폐지**(이월 due_date 형식 → 일반 POST 검증, 3단계 시나리오로 충분) | — | — |
| S4-08 | `cfo` | 임의 plan에서 to-actual / 없는 id 99999 | 403 `FORBIDDEN`. 상세에 버튼 없음 | P01 |
| S4-09 | `stopped.member` | dev 로그인 시도, 중지 반영 후 to-actual | 403 `ACCOUNT_INACTIVE` | P01 |
| S4-10 | `fin.member` | plan P3 삭제 후 to-actual | 404 `TASK_NOT_FOUND` | — |
| S4-11 | `fin.member` | P4 실적 생성 → A4 삭제 → 다시 실적 생성 | 삭제 전 409, 삭제 후 201 새 task_id. `derived`엔 새 항목만 | W04 |
| S4-12 | `fin.member` | S4-52로 만든 이월 계획의 원본 P1 삭제 → 이월 계획 상세 | 이월 계획 유지, `source` = `{ task_id: P1, deleted: true }`, "원본 삭제됨" | — |
| S4-13 | `fin.member` | plan(12/25)에서 실적 생성. 2027-01-01 보고 작성 화면에서 후보 확인(plan(12/25)·actual(2027-01-01) 준비) | actual(2027-01-01) 생성. 2027-01-01 보고 화면 후보에 plan(12/25)와 actual(2027-01-01) 표시, 2026-12-25 보고 화면 후보엔 actual(12/25)·plan(12/18) | W01, W04 |
| S4-14 | `fin.member` | 화면: 상세 `실적 생성` → 확인 대화 → 확인 | 브라우저 confirm 없음, 대화에 팀·`12월 4일(금) 보고 주간 실적`·업무명·안내문, 성공 후 수정 화면, `저장` 보임. (이월 부분 폐지: 상세에 `이월` 버튼이 없음을 확인) | W04 |
| S4-15 | — | **폐지**(동료가 남의 업무 이월 → 불가, S4-54) | — | — |

### 7.2 Drop

공통 Given: 데이터 세트 D 후, fin.member가 11/20 보고 작성 화면에서 P1을 골라 `임시저장`한 이월 계획 C(plan 11/20, created_by 김재무, source_action carry).

| ID | 시험 계정 | Given / When | Then (기대 결과) | 7단계 |
|---|---|---|---|---|
| S4-20 | `fin.member` → `plan.member` | fin.member가 C `저장`. plan.member가 Drop 선택 후 `임시저장` | 200, is_dropped true, draft, 확정 비움, created_by 김재무, updated_by 박기획. `Drop` 배지 + 회색 원 · 작성중 | W05 |
| S4-21 | `fin.member` | S4-20 후 변경 없이 `저장` | confirmed, `Drop` 배지 + 녹색 원 · `확정`, 새로고침 후 유지 | W05 |
| S4-22 | `fin.member`, `fin.leader` | Drop된 C: to-actual API, 11/27 보고 작성 화면 후보 조회, C로 이월 POST(fin.member) | to-actual 409 `TASK_DROPPED`. 후보에 C 없음. 이월 POST 409 `TASK_DROPPED`(fin.leader는 403 `CARRY_NOT_OWNER`가 먼저). 생성 없음 | W05 |
| S4-23 | `fin.member` | carry 아닌 plan·actual(A1 포함)에 `is_dropped: true` / `false` | true 400 `fields.is_dropped`, false는 변경 없음. 체크박스 없음 | — |
| S4-24 | `fin.member` | 11/27 보고 화면에서 C 이월(C') 후 C Drop → C' 확인 → C Drop 해제 후 다시 C 이월 시도 | C' 유지, C의 `derived`에 C'. 해제 후 후보에 C가 `(이미 이월됨)`, POST 409. C' 삭제 후 201 | W05, W04 |
| S4-25 | `fin.leader` | C에 Drop + `action: "confirm"` | 403 `CONFIRM_FORBIDDEN`, 변화 없음 | W05, W03 |
| S4-26 | `fin.member` | Drop 안 된 C를 Drop 선택 후 `저장` | 한 요청으로 is_dropped true + confirmed, version +1 | W05 |
| S4-27 | `fin.member` | 확정·Drop된 C 해제 후 `임시저장` | is_dropped false, draft. 이후 to-actual·11/27 후보 표시 가능 | — |
| S4-28 | `cfo` | C에 `is_dropped: true` | 403 `FORBIDDEN` | P01 |

### 7.3 이월 (작성 화면 드롭다운, 신설)

| ID | 시험 계정 | Given / When | Then (기대 결과) | 7단계 |
|---|---|---|---|---|
| S4-50 | `fin.member` | 11/20 보고 차주 계획 작성 화면을 연다 → 드롭다운 그대로 `직접 입력`, 업무명·내용 입력 후 `임시저장` | 드롭다운 기본값 `직접 입력`. 201, source_action·source null, 상세에 출처 없음, 수정 화면에 Drop 체크박스 없음 | W04 |
| S4-51 | `fin.member2` (재무팀 업무 없음) | 같은 화면 열기 → 후보 조회 API → 직접 입력으로 `저장` | 후보 `items: []`, 드롭다운엔 `직접 입력`만, 오류·빈 화면 없음. 저장 성공, 녹색 원 · 확정 | W04 |
| S4-52 | `fin.member` | 데이터 세트 D. 드롭다운에서 `자금수지 점검 (계획·자금)`(P1) 선택. 그룹을 `회계`, 예정일 11/26으로 먼저 정해 둔 상태. 업무명 일부 수정 후 `임시저장` → 다시 열어 `저장` | 선택 시 업무명·주요 내용만 P1 값으로 채워지고 그룹 `회계`·예정일 11/26 유지. 201 plan(11/20) draft, title = 수정한 값, source_action `carry`, source.task_id = P1, created_by 김재무. P1 version·status 불변. 저장 후 confirmed(확정자 김재무). 현황 복귀, 목록에 `이월` 배지 | W04 |
| S4-53 | `fin.member` | 데이터 세트 D. 후보 조회 `team_id=2&report_date=2026-11-20` | items = [P1, A1, B1] 순서(plan 먼저, 이어서 actual created_at 순). P2·A0·P0·PL·PX·PD·CD 없음. 각 항목 kind_label·group_name·title·content·status 포함, existing_carry null. 화면 표기 `… (계획·자금)` / `… (실적·자금)` / `… (실적·회계)` | W04 |
| S4-54 | `fin.member`, `fin.leader` | fin.leader의 PL은 fin.member 후보에 없음. fin.member가 API로 `carry_from_task_id = PL` 생성 요청. fin.leader가 fin.member의 P1로 요청 | 둘 다 403 `CARRY_NOT_OWNER`, 생성 없음. fin.leader 후보에는 PL만(본인 것) | W04, P01 |
| S4-55 | `fin.member` | 재무팀 화면 후보에 PX 없음 확인 → `team_id=2`, carry_from = PX 요청 → 기획팀(`#/team/1/new?type=plan&week=2026-11-20`) 후보 조회 | 재무팀 요청 400 `CARRY_TEAM_MISMATCH`. 기획팀 후보에는 PX 있음 | W04 |
| S4-56 | `fin.member` | R=11/20에 carry_from = P2(plan 11/20) / A0(actual 11/13) / P0(plan 11/06) | 각각 400 `CARRY_WEEK_MISMATCH` | W04 |
| S4-57 | `fin.member` | P1 선택 → `취소` / 선택 후 사이드바로 다른 팀 이동 | 생성 없음(재무팀 plan(11/20) 건수 불변), P1의 existing_carry null 유지 | W04 |
| S4-58 | `fin.member` | ① P1으로 이월 저장 → 같은 화면 다시 열어 A1 선택 ② (새 세트) A1로 먼저 이월 → P1 선택 | ① 후보에서 P1·A1 모두 `(이미 이월됨)`, A1 선택 시 "이미 이월한 계획이 있습니다 → 링크", 저장·임시저장 비활성. API로 A1 POST → 409 `DUPLICATE_DERIVED`, existing = ①의 계획. ② 반대 순서도 같음(carry_key = P1). 두 경우 모두 활성 이월 1건 | W04 |
| S4-59 | `fin.member` | P1 이월 후 B1(제목을 P1과 같게 수정해 둠) 선택해 저장 | 201(다른 계보). B1의 existing_carry는 저장 전 null | W04 |
| S4-60 | `fin.member` | S4-52 계획 삭제 → 다시 P1 이월 | 후보에서 `(이미 이월됨)` 사라짐, 201 새 task_id | W04 |
| S4-61 | `fin.member` | CD(Drop된 이월 계획 plan 11/13)를 11/20 화면에서 API로 지정 | 409 `TASK_DROPPED`(후보에도 없음) | W05 |
| S4-62 | `fin.member` | 주간 실적 작성 화면(`type=actual&week=2026-11-20`) / API kind=actual + carry_from = P1 | 화면에 드롭다운 없음. API 400(코드 Q4-12), 생성 없음 | — |
| S4-63 | `cfo`, `stopped.member`, `fin.member` | CFO 후보 조회·이월 POST / 중지 계정 후보 조회 / fin.member `report_date=2026-11-19`, `team_id=99`, `report_date=abc`, carry_from=`"x"` | CFO 403 `FORBIDDEN`, 중지 403 `ACCOUNT_INACTIVE`, 400 `INVALID_REPORT_DATE`, 404, 400, 400 `fields.carry_from_task_id` | P01 |
| S4-64 | `fin.member` | `POST /api/tasks/<P1>/carry` / 업무 상세 / 항목 응답 | 404, 상세에 `이월` 버튼·이월 대화 없음, `can_carry` 없음 또는 false. `can_to_actual`·`can_drop`·`source`·`derived` 유지 | — |
| S4-65 | `fin.member` | ① 같은 P1로 이월 POST 5건 동시(Promise.all) ② P1·A1을 각각 고른 POST 동시 ③ 화면에서 `저장` 빠르게 두 번 클릭. 각 20회 이상(매회 새 세트) | ① 1건 201, 4건 409(existing = 201 항목) ② 1건 201, 1건 409 ③ 생성 1건, 버튼은 요청 중 비활성. 모두 500 없음, DB 활성 이월(같은 carry_key·R) 1건 | W04 |
| S4-66 | — (DB 파일) | v5 dev DB(4단계 구 코드로 만든 것: 일반 항목·to_actual·구 carry·Drop·확정·코멘트·삭제 항목, 두 경로로 중복된 활성 이월 1쌍 포함)를 백업 후 새 코드로 기동 → 재기동 / v4 DB로 기동 | schema_version 6. 모든 테이블 행 수·task_id·내용·status·version·created_by·confirmed_*·is_dropped·comment 불변(전후 비교). 구 carry 항목 carry_key가 계보 규칙대로, 중복 쌍은 먼저 만든 쪽만 값·나중 쪽 NULL + 경고 로그, 삭제 없음. 재기동 시 변화 없음. v4는 안내 후 종료, 파일 불변. (가능하면) 마이그레이션 중 실패 주입 시 v5 그대로 | W04 |
| S4-67 | `fin.member` → `fin.leader` | 홈·팀 현황·작성·상세·수정·`#/me`·오류 화면 열기(데스크톱·모바일 360px). 로그인 상태에서 주소 `#/login` 입력 → `fin.leader` 선택 | 어느 화면에도 사용자 이름·소속·역할 칩 없음, 그 자리 빈 공간 없음. 작성·수정 폼에 `등록자: 김재무`. `#/login`이 열리고 선택 후 세션 교체(`#/me`·`GET /api/me`가 이재무장, 작성 폼 등록자 이재무장). 사이드바 세 링크만, 로그인·내 정보 링크 없음 | U02 |

### 7.4 동시 요청 (실적 생성·확정·Drop)

API 스크립트로 동시에 보내고(Promise.all) 각 20회 이상 반복.

| ID | 시험 계정 | Given / When | Then | 7단계 |
|---|---|---|---|---|
| S4-30 | `fin.member`, `plan.member` | 새 plan P마다 동시 to-actual | 1건 201, 1건 409. 활성 1건, 500 없음 | W04 |
| S4-31 | — | **폐지**(동시 carry → S4-65) | — | — |
| S4-32 | `fin.member`, `fin.leader` | fin.member가 version N 읽음 → fin.leader 임시저장(N+1) → fin.member N으로 `저장` | 409 `VERSION_CONFLICT`, 확정 안 됨, 화면 입력 보존 | W03 |
| S4-33 | `fin.member`, `fin.leader` | 같은 version N으로 confirm과 내용 변경 임시저장 동시 | 하나만 200. confirmed + fin.leader 내용인 경우 없음 | W03 |
| S4-34 | `fin.member`, `plan.member` | Drop 안 된 이월 계획 C(fin.member 소유)마다 plan.member Drop 임시저장과 fin.member의 C 이월 POST(다음 보고 주차) 동시 | (Drop 200 + 409 `TASK_DROPPED`) 또는 (201 + Drop 200). Drop 이후 생성된 이월 없음 | W05 |
| S4-35 | `fin.member`, `plan.member` | draft plan P confirm과 to-actual 동시 | 둘 다 성공, P version +1 한 번 | — |

### 7.5 회귀

| ID | 시험 계정 | Given / When | Then | 7단계 |
|---|---|---|---|---|
| S4-40 | — | `npm test`, `node qa/stage1~3_*.mjs` | 모두 통과, schema_version 6. 이전 QA 스크립트 중 배너 사용자 칩·상세 이월 버튼을 기대하던 검사는 새 규칙(R4-15·18)으로 갱신 후 통과 | W03, W06~W08, U02 |
| S4-41 | `fin.leader` → `fin.member` | 팀장 본인 업무 `저장` → fin.member 내용 변경 `임시저장` → fin.member confirm → fin.leader `저장` | 녹색 → 회색 → 403 → 녹색 | W03 |

## 8. 7단계 인수 기준 연결

| 7단계 | 시나리오 |
|---|---|
| W03 | S4-25, S4-32, S4-33, S4-41 |
| W04 | S4-01~03, S4-11, S4-13, S4-14, S4-24, S4-30, S4-50~60, S4-65, S4-66 (교차 경로 = S4-58, 동시·중복 클릭 = S4-65, 마이그레이션 = S4-66) |
| W05 | S4-20~22, S4-24~26, S4-34, S4-61 |
| W01 | S4-13 (연말 경계) |
| U02 | S4-67, S4-40 |
| P01 | S4-02, S4-08, S4-09, S4-28, S4-54, S4-63 |

## 9. 쟁점

### 9.1 해결·종결

| ID | 내용 | 처리 |
|---|---|---|
| Q4-01 | 같은 업무가 '계획 이월'과 '계획→실적 생성→실적 이월' 두 경로로 같은 주 계획에 두 건 | **해결(사용자 결정 2026-11-25, 계약 G3)**: 계보 키(carry_key) + 보고 주차 유일. 계획·실적 어느 쪽을 골라도 1건, 직접 입력·제목만 같은 다른 업무는 무관. 기존 중복은 G4 마이그레이션에서 보존(S4-58·65·66) |
| Q4-02 | 이월 대상 팀 | 해결: 같은 팀(F절, G2 `team_id=T`, 다른 팀 원본 400) |
| Q4-03 | carry 아닌 항목 `is_dropped: false` | 해결: 무시(F절) |
| Q4-04 | 파생 항목 원등록자 | 이월은 본인 업무만 고를 수 있어 원등록자 = 원본 원등록자로 일치 → 이월 부분 해소. **실적 생성**은 여전히 실행자가 원등록자(동료가 대신 실적 생성하면 담당자가 확정 불가) — 사용자 확인 권장으로 유지 |

### 9.2 남은 쟁점 (사용자 또는 메인 세션 결정 필요)

| ID | 쟁점 | 내용 | 선택지 (정보) |
|---|---|---|---|
| Q4-05 | 실적 생성 시 due_date 복사 | 예정일이 완료일 칸에 그대로 들어감 | ① 현행 ② 비워 두기 — 사용자 |
| Q4-06 | 원본 status 무관 | 작성중 계획에서도 실적 생성, 작성중 업무도 이월 후보(G2 status 조건 없음). 충돌 아님, 참고 | — |
| Q4-07 | Drop 가능 범위 | 이월 계획만 Drop 가능. 직접 입력 계획(후보 0건이라 직접 쓴 경우 포함)은 Drop 불가 → 삭제로만 중단 처리 | 현행 유지 여부 — 사용자 |
| Q4-08 | **이월 시 그룹을 채우지 않음** (사용자 확인) | PRD 원문 "헤더와 주요 내용 복사"와 달리 G1은 업무명·내용만 채우고 그룹은 폼 값 유지. 원본 `회계` 업무를 고르면서 폼 기본 그룹(`자금`)을 못 보고 저장하면 그룹이 바뀐다. 드롭다운 표기에 원본 그룹이 보이기는 함 | ① G1 그대로 ② 그룹도 미리 채우기(수정 가능) — 사용자 결정 |
| Q4-09 | **이월 계획이 바로 확정될 수 있음** (사용자 확인) | 기존 PRD "실적 생성·이월로 만든 새 항목은 작성중으로 생성"을 G1에 맞춰 "이월은 작성 화면 규칙(저장 = 확정)"으로 고쳤다. 내용을 확인하고 저장하는 흐름이라 의도에 맞아 보이나 사용자 확인 권장 | ① 현행(G1) ② 이월은 항상 작성중 |
| Q4-10 | **본인 업무만 이월** — 부재자 대체 불가 (사용자 확인) | 팀장·동료는 팀원 업무를 이월할 수 없어 직접 입력만 가능 → 출처 연결·Drop·중복 방지가 적용되지 않음. 권한표의 '전환·이월 전 팀'은 '이월은 본인 업무만'으로 고쳤다 | ① 현행 ② 팀장 대리 이월 허용(원등록자는 누구로?) |
| Q4-11 | Drop과 계보 | Drop은 그 항목만 후보에서 뺀다. 예: 이월 계획 C에서 실적 A를 만든 뒤 C를 Drop해도 A(actual)는 다음 주 후보에 남아 이월된다. PRD "Drop하면 이후 이월 대상에서 제외"를 계보 전체로 볼지 | ① 항목 단위(G2 문구 그대로) ② 계보 단위 제외 — 메인 세션·사용자 |
| Q4-12 | **계약 G3 오류 코드 모호** (메인 세션) | 원본 없음·삭제: "404 `TASK_NOT_FOUND`(또는 400 fields — 계약상 404 `CARRY_SOURCE_NOT_FOUND`)"로 세 가지가 섞여 있음. kind≠plan + carry_from의 400 코드도 미지정(`fields.kind`? `fields.carry_from_task_id`?). 이 문서는 시나리오에서 코드 판정을 보류 | 메인 세션이 계약에 하나로 확정 |
| Q4-13 | 계정 확인·전환 수단 (8단계 연계) | 사용자 표시 제거로 현재 계정은 작성·수정 폼 `등록자`와 주소 `#/me`로만 확인. `#/login` 전환은 dev 전용이므로 운영에서는 로그아웃·계정 확인 방법을 8단계에서 정해야 함. 또 CLAUDE.md의 4차 결정 문구 "사용자 칩은 배너 안"이 G6과 충돌 → 메인 세션이 CLAUDE.md 갱신 필요 | 8단계 결정, CLAUDE.md 갱신 |
| Q4-14 | 마이그레이션의 carry_key NULL 항목 | 기존 중복 이월 중 나중 것은 carry_key NULL로 남아 중복 판단·`existing_carry`에 쓰이지 않음. 그 항목 자체는 Drop·실적 생성·다음 주 이월 원본으로 계속 쓸 수 있음. dev DB만 해당(운영 데이터 없음)이라 영향 작음 | 현행 유지(정보) |
| Q4-15 | 출처 변경 불가 | 작성 후 PATCH로 이월 출처를 붙이거나 바꿀 수 없음. 잘못 고르면 삭제 후 다시 작성 | 현행 유지(정보) |
| Q4-16 | 후보 범위가 '정확히 한 주 앞'만 | 2주 이상 밀린 업무(예: 11/06 계획)는 후보에 없음 → 직접 입력 또는 중간 주에 먼저 이월해야 함. 사용자 지시("정확히 한 주 앞")와 일치, 참고 | — |

## 10. 개발자·QA 전달

- backend: 후보 조회 조건(R4-13)과 생성 검증 순서(R4-14), carry_key 계산(원본 to_actual actual → source_task_id), 유니크 위반 → 409, 소유자·팀·주차·Drop·삭제 확인과 삽입을 한 트랜잭션, `/carry` 제거, v5 → v6 보존 마이그레이션(트랜잭션·중복 보존·경고 로그·재기동 무변화). Q4-12 코드는 메인 세션 확정 후 반영.
- frontend: 차주 계획 작성 화면 드롭다운(기본 `직접 입력`, 후보 0건·조회 실패에도 작성 가능), 미리 채우기는 업무명·내용만(그룹·예정일 유지 — Q4-08 결정 시 변경), `(이미 이월됨)` 시 저장 비활성·링크, 요청 중 버튼 비활성, 상세 `이월` 버튼·대화 제거, 배너 사용자 칩 제거·`#/login` 로그인 상태에서도 동작, Drop 안내 문구에서 '이월' 정리.
- qa-reviewer: S4-50~67 신설·S4-04/05/07/15/31 폐지 반영, S4-65는 20회 이상 반복하며 매회 DB 활성 이월 수 확인, S4-66은 마이그레이션 전후 전체 행 비교. 이전 QA 스크립트(stage1~3 UI, layout)의 사용자 칩 기대값은 새 규칙으로 갱신 대상. Q4-12 코드 미확정 항목은 상태 코드(404/400)만 판정.
