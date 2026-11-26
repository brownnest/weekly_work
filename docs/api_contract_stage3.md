# 3단계 API 계약 (실적·계획 등록과 공동 편집) + 결정 반영

메인 세션이 정한 계약이다. 1·2단계 계약을 기반으로 하며 바꿀 필요가 있으면 이 문서를 먼저 갱신한다. 파일 소유는 이전과 같다.

## A. 사용자 결정 반영 (2026-11-24, 3차)

| ID | 결정 | 반영 |
|---|---|---|
| I-08b | 원등록자가 다른 팀으로 이동하면 팀장 코멘트 조회는 **원등록자의 현재 소속** 기준 | 5단계 필터는 업무의 `created_by` → users.team_id(현재값)로 판단. 등록 당시 소속을 따로 저장하지 않는다 |
| 회사 | 회사명 **원익피앤이** (WONIK PNE CO., LTD.) | 앱 제목 표기 `원익피앤이 경영관리본부 주간업무·일정관리`, 상단에 회사 로고 표시 |
| 로고 | 원익피앤이 홈페이지(wonikpne.com)는 작업 환경에서 접속 차단. 원익그룹 공식 사이트(wonik.com)의 공식 CI 로고(`/assets/images/common/logo-new.svg`, WONIK 심볼+워드마크)를 사용하고 회사명 `원익피앤이`를 텍스트로 병기 | `public/img/wonik-logo.svg`. 로고 파일은 한 곳에서 교체 가능하게(원익피앤이 전용 로고 파일을 받으면 교체) |
| 핵심가치 | `자유 · 소통 · 행복`은 회사 공식 핵심가치 | 임시/확인 필요 표기 없이 공식 문구로 표시 |
| 배너 | 현재 배너는 크게 잘려 인물이 거의 안 보임 → **원본 이미지 전체(인물 포함)가 보이도록 축소**, 축소해도 핵심가치 문구와 회사 로고는 보이게 | 배너는 잘라내지 않고 전체 비율로 표시(object-fit: contain 또는 비율 유지). 배너 속 가상 회사 로고(ZENITH SOLUTIONS) 자리는 원익 로고로 교체한 합성본을 쓴다. 원본 `banner.png`는 수정하지 않고 Git에 포함한다 |

## B. 업무(주간업무) 데이터

`weekly_tasks` (schema_version 3, dev DB는 `npm run db:reset`으로 재생성)

| 열 | 설명 |
|---|---|
| task_id | PK |
| team_id | 업무 소속 팀(등록한 팀 페이지). 원등록자 소속과 무관 |
| report_date | 대상 주차(보고 금요일, `YYYY-MM-DD`). 예정일과 별도 |
| kind | `actual`(주간 실적) / `plan`(차주 계획) |
| group_name | 그룹구분. 해당 팀 그룹 중 하나 (필수) |
| title | 업무명, 한 줄, 앞뒤 공백 제거 후 1~100자 (필수) |
| due_date | 예정일(plan)/완료일(actual), `YYYY-MM-DD` 또는 NULL |
| content | 주요 내용, 0~300자(유니코드 코드 포인트 기준, 줄바꿈 포함). CRLF는 LF로 정규화 후 셈 |
| status | `draft`(작성중). 확정(`confirmed`)은 4단계 |
| version | 1부터, 수정마다 +1 (동시 수정 감지) |
| created_by, created_at | 원등록자(세션 user_id)·시각. 이후 절대 변경 불가 |
| updated_by, updated_at | 최종 수정자·시각 (생성 시 NULL) |
| deleted_by, deleted_at | 삭제자·시각 (소프트 삭제) |

4단계용 열(confirmed_by/at, is_dropped, source_task_id, source_action)은 4단계에서 추가해도 된다.

## C. 엔드포인트 (모두 로그인 필요, 중지 계정 403, 오류 형식 동일)

| 메서드 · 경로 | 권한 | 설명 |
|---|---|---|
| `GET /api/teams/:team_id/weekly?report_date=` | 로그인 | 2단계 응답의 `actual.items`/`plan.items`에 업무 항목 배열(삭제 제외, created_at 오름차순) |
| `POST /api/tasks` | 팀원·팀장 (CFO 403 `FORBIDDEN`) | 업무 생성. 본문 `{team_id, report_date, kind, group_name, title, due_date?, content?}`. 201 + 항목 |
| `GET /api/tasks/:task_id` | 로그인 | 항목. 없음·삭제됨·형식 오류 404 `TASK_NOT_FOUND` |
| `PATCH /api/tasks/:task_id` | 팀원·팀장 (전 팀, 다른 등록자 항목 포함) | 본문 `{version, group_name?, title?, due_date?, content?}`. 200 + 항목. version 불일치 409 `VERSION_CONFLICT`(본문에 최신 항목 포함) |
| `DELETE /api/tasks/:task_id?version=N` | 팀원·팀장 | 소프트 삭제, 204. version 불일치 409. 이미 삭제 404 |

- 서버는 본문의 `created_by`, `updated_by`, `status`, `team_id`(PATCH), `report_date`(PATCH), `kind`(PATCH), 이름·이메일 등 허용되지 않은 필드를 무시하거나 400으로 거부한다(무시를 기본). 원등록자·수정자는 세션 user_id로만 기록.
- 검증 오류: 400 `VALIDATION_ERROR`, `error.fields`에 필드별 한국어 메시지 (예: `{"content": "주요 내용은 300자 이하로 입력해 주세요. (현재 301자)"}`). 그룹이 팀 그룹이 아니면 `group_name` 오류. report_date가 금요일이 아니면 `report_date` 오류. 없는 팀 404 `TEAM_NOT_FOUND`.
- 확정(메인 세션, stage3_spec Q3-01~04 권고 채택): 값이 실제로 바뀌지 않은 PATCH는 200으로 현재 항목을 반환하고 version·updated_by·updated_at을 바꾸지 않는다. 업무명에 줄바꿈이 있으면 400. 문자열은 NFC 정규화 후 저장·계산한다. 주요 내용의 앞뒤 공백은 그대로 저장한다(업무명만 trim). 권한 검사(CFO 403)는 version 검사보다 먼저. PATCH·DELETE에 version 누락 시 400.
- 409 `VERSION_CONFLICT`(PATCH·DELETE)의 최신 항목은 `error.current`에 담는다. 그 사이 삭제되었으면 404. 처리 순서: 403 → 404 → version 400 → 409 → 입력 검증 400. team_id 형식 오류는 `fields.team_id`, 업무명·주요 내용의 제어 문자는 400.
- 권한 판정은 `server/permissions.js`의 `can(user, 'task_edit')` 등 한 곳에서.

### 업무 항목 응답

```json
{
  "task_id": 12,
  "team_id": 2,
  "team_name": "재무팀",
  "report_date": "2026-11-27",
  "kind": "plan",
  "kind_label": "차주 계획",
  "group_name": "자금",
  "title": "12월 자금수지 계획 수립",
  "due_date": "2026-12-02",
  "due_date_label": "예정일",
  "content": "여러 줄\n텍스트",
  "content_length": 8,
  "status": "draft",
  "status_label": "작성중",
  "version": 1,
  "created_by": { "user_id": 1, "display_name": "김재무", "org_label": "재무팀" },
  "created_at": "2026-11-24T15:40:00+09:00",
  "updated_by": null,
  "updated_at": null,
  "can_edit": true,
  "can_delete": true
}
```

- 시각은 KST ISO 문자열(`+09:00`). `due_date_label`은 plan=`예정일`, actual=`완료일`.
- `created_by.display_name`은 조회 시 users에서 가져온다(이름이 같아도 user_id로 구분). 비활성 사용자의 기록도 그대로 표시.

## D. 화면

- 팀 페이지 목록 항목: 상태 표시(회색 원 · 작성중), 그룹구분, 업무명, 예정일/완료일, 등록자 이름. 클릭 → `#/task/:id`.
- 작성 `#/team/:id/new?type=&week=`: 저장 연결. 필수(그룹구분·업무명) 표시, 300자 카운터, 서버 검증 오류를 필드 아래에 표시, 저장 성공 시 팀 페이지(해당 주차)로 이동.
- 상세 `#/task/:id`: 모든 필드, 등록자(원등록자), 최종 수정자·수정 시각, 상태. 권한 있으면 수정·삭제 버튼.
- 수정 `#/task/:id/edit`: 작성과 같은 양식(그룹은 업무 팀의 그룹), version 전송. 409 시 "다른 사용자가 먼저 수정했습니다" 안내와 최신 내용 다시 불러오기.
- 삭제: 화면 안의 확인 대화(브라우저 confirm 금지)로 대상(팀·주차·구분·업무명·등록자)과 범위("이 항목 1건, 코멘트 포함")를 보여주고 확인 후 삭제 → 팀 페이지로 이동, 목록에서 제외.
- CFO: 등록·수정·삭제 버튼 없음. 직접 URL로 열면 권한 없음 안내.
