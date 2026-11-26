# 2단계 API 계약 (첫 화면과 주차 탐색) + 1단계 결정 반영

메인 세션이 정한 계약이다. 1단계 계약(`docs/api_contract_stage1.md`)을 기반으로 하며, 바꿀 필요가 있으면 이 문서를 먼저 갱신한다. 파일 소유는 1단계와 같다 (backend: `server/ scripts/ test/ data/ package.json README.md`, frontend: `public/`, planner: `PRD_stages.md docs/stage*_spec.md`, QA: `docs/qa/ qa/`).

## A. 사용자 결정 반영 (2026-11-24)

| ID | 결정 | 구현 |
|---|---|---|
| I-01 | 명단의 `경영기획팀`은 `기획팀`과 같은 조직. **기획팀으로 통일** | 명단 가져오기에서 소속팀 `경영기획팀`을 `기획팀`(team_id 1)으로 매핑. 화면·DB 팀명은 `기획팀`만 사용 |
| CFO 표시 | CFO의 소속과 역할은 각각 `CFO`로 표시 | `org_label: "CFO"`, `role_label: "CFO"` 유지. 화면은 소속 `CFO`, 역할 `CFO`를 각각 표시 |
| I-03 | 타 부서 직원은 접속하지 않음. **타 부서 계정의 생성·관리는 고려하지 않음** | role `other` 제거(역할은 member/leader/cfo). 가상 계정 `윤영업` 삭제. 명단의 `앱 역할`이 `타 부서`이면 오류(UNSUPPORTED_ROLE). `dept_name` 열 제거 |
| I-04/I-06 | **명단에 없으면 자동 중지** | 명단 반영 시: 명단에 있는 계정은 `사용 여부` 열 값(열이 없으면 `사용`)으로, DB에 있으나 명단에 없는 계정은 `is_active=0`. 삭제하지 않으며 과거 기록 유지. 출력은 건수·user_id만. 오류가 하나라도 있으면 전체 미반영 |
| I-08 | 팀장 코멘트 조회의 "소속 팀 업무"는 **원등록자의 소속 팀** 기준 | `comment_view_scope` 값 `own_team_or_created_task` → `own_or_team_creator_task` (의미: 본인 코멘트 + 원등록자가 본인과 같은 팀인 업무 + 자신이 원등록자인 업무). 실제 필터는 5단계 |
| 핵심가치 | 사용자가 제공한 배너 이미지(`banner.png`, 문구 "자유 소통 행복")를 모든 웹페이지 상단에 표시 | `public/img/`에 웹용 압축본을 두고 모든 화면(로그인 포함) 최상단에 배너로 표시. 배너 문구를 텍스트로도 제공(대체 텍스트·모바일 가독성) |

주의: 실제 명단을 로컬 개발 DB(`data/app.db`)에 반영하지 않는다. 로컬은 계속 `data/virtual_employees.md`만 쓴다.

## B. 주차 규칙 (한국 시간, Asia/Seoul 고정 UTC+9, DST 없음)

- 주는 월~일. 보고일 = 그 주의 금요일. 주간 실적 = 그 주 월~금, 차주 계획 = 다음 주 월~금.
- 기준일(오늘, KST)이 월~일 어느 요일이든 보고일 = 같은 주 월요일 + 4일. (토·일은 직전 금요일, 월요일에 새 주차)
- 예: 2026-11-27 보고 → 실적 2026-11-23~2026-11-27, 계획 2026-11-30~2026-12-04
- 예: 2026-12-31(목) → 보고 2027-01-01, 실적 2026-12-28~2027-01-01, 계획 2027-01-04~2027-01-08
- 서버가 계산의 기준이며, 화면은 서버 응답의 날짜를 표시한다. 테스트를 위해 서버는 환경 변수 `FAKE_NOW`(ISO 시각, dev 전용)로 현재 시각을 고정할 수 있다.

## C. 엔드포인트 (모두 로그인 필요, 오류 형식은 1단계와 동일)

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /api/weeks/current` | 오늘(KST) 기준 기본 보고 주차 |
| `GET /api/weeks?report_date=YYYY-MM-DD` | 지정 보고 주차. 금요일이 아니면 400 `INVALID_REPORT_DATE`, 형식 오류 400 `BAD_REQUEST` |
| `GET /api/calendars` | 캘린더 목록(드롭다운 순서)과 기본값 |
| `GET /api/calendars/:calendar_id/events?month=YYYY-MM` | 해당 월 일정. 2단계는 저장 기능이 없으므로 `events: []`. 없는 캘린더 404, 월 형식 오류 400 |
| `GET /api/teams/:team_id/weekly?report_date=YYYY-MM-DD` | 팀 주간 화면 데이터. report_date 생략 시 기본 주차. 2단계는 `items: []`. 없는 팀 404 |
| `GET /api/tasks/:task_id` | 2단계는 저장 기능이 없으므로 항상 404 `TASK_NOT_FOUND` (경로 연결 확인용) |

### 주차 객체 (`week`)

```json
{
  "report_date": "2026-11-27",
  "report_label": "2026년 11월 27일(금) 보고",
  "today_kst": "2026-11-24",
  "is_current": true,
  "actual": { "start": "2026-11-23", "end": "2026-11-27", "label": "11/23(월) ~ 11/27(금)" },
  "plan":   { "start": "2026-11-30", "end": "2026-12-04", "label": "11/30(월) ~ 12/04(금)" },
  "prev_report_date": "2026-11-20",
  "next_report_date": "2026-12-04"
}
```

`GET /api/weeks/current`, `GET /api/weeks`는 이 객체를 그대로 반환한다. 범위의 시작과 종료 연도가 다를 때만 양쪽 모두 연도를 붙인다(예: `2026/12/28(월) ~ 2027/01/01(금)`). 그 외에는 연도 없이 표시한다(연도는 report_label에 있음).

구현 확정(backend 제안 채택): `/api/weeks`에 report_date 없음 400 `BAD_REQUEST`(기본 주차는 `/current`). events의 month 생략 시 현재 KST 월. 쿼리 값 중복 400. 오류 코드 `CALENDAR_NOT_FOUND`·`TEAM_NOT_FOUND`(404, team_id 형식 오류 포함, calendar_id는 정확히 일치). FAKE_NOW는 `YYYY-MM-DD` 또는 시간대 포함 ISO만 허용(잘못되면 기동 거부), dev 외 모드에서는 무시. 스키마 버전 불일치 시 서버는 안내 후 종료하며 `npm run db:reset`으로 dev DB를 재생성한다.

추가 확정(메인 세션): 없는 날짜(`2026-02-30`)는 400 `BAD_REQUEST`. `/api/tasks/:task_id`의 task_id가 양의 정수가 아니면 404 `TASK_NOT_FOUND`. 월간 캘린더는 **월요일 시작** 그리드. 캘린더 드롭다운 선택은 같은 브라우저 탭 세션 동안 유지(sessionStorage, 실패해도 기본값으로 동작).

### `GET /api/calendars`

```json
{
  "default_calendar_id": "team-2",
  "today_kst": "2026-11-24",
  "calendars": [
    { "calendar_id": "cfo",    "name": "CFO",   "kind": "cfo",  "team_id": null, "can_edit": false },
    { "calendar_id": "team-1", "name": "기획팀", "kind": "team", "team_id": 1,    "can_edit": true },
    { "calendar_id": "team-2", "name": "재무팀", "kind": "team", "team_id": 2,    "can_edit": true },
    { "calendar_id": "team-3", "name": "준법팀", "kind": "team", "team_id": 3,    "can_edit": true }
  ]
}
```

`can_edit`는 현재 사용자 기준(팀원·팀장: 팀 캘린더 true·CFO false, CFO: CFO true·팀 false). 화면 힌트이며 실제 저장 권한 검사는 6단계 서버에서 한다.

### `GET /api/calendars/:calendar_id/events?month=2026-11`

```json
{ "calendar_id": "team-2", "month": "2026-11", "range": { "start": "2026-11-01", "end": "2026-11-30" }, "events": [] }
```

### `GET /api/teams/:team_id/weekly`

```json
{
  "team": { "team_id": 2, "team_name": "재무팀", "groups": ["자금", "회계"], "default_group": null },
  "week": { "...": "주차 객체" },
  "can_edit": true,
  "actual": { "start": "2026-11-23", "end": "2026-11-27", "items": [] },
  "plan":   { "start": "2026-11-30", "end": "2026-12-04", "items": [] }
}
```

`can_edit`: 팀원·팀장 true, CFO false.

## D. 화면 경로 (해시 라우팅, `public/`)

| 경로 | 화면 |
|---|---|
| `#/login` | 계정 전환 |
| `#/` | 첫 화면: 좌측 팀 링크(기획팀·재무팀·준법팀), 가운데 현재 월 캘린더 (드롭다운 CFO→기획팀→재무팀→준법팀, 기본 재무팀, 이전 달·다음 달·오늘) |
| `#/me` | 현재 사용자·권한 (1단계 화면, 헤더 사용자 표시에서 이동) |
| `#/team/:team_id?week=YYYY-MM-DD` | 팀 주간: 주간 실적·차주 계획 두 영역, 각 영역 날짜 범위, 이전·다음 주·이번 주·날짜 선택, 빈 목록은 "미등록" |
| `#/team/:team_id/new?type=actual|plan&week=YYYY-MM-DD` | 업무 작성 화면 틀 (저장은 3단계, 저장 버튼 비활성 + 안내) |
| `#/task/:task_id` | 업무 상세 틀 (2단계는 서버 404를 받아 "업무를 찾을 수 없습니다" 표시) |
| `#/calendar/new?calendar=ID&date=YYYY-MM-DD` | 일정 등록 화면 틀 (날짜·캘린더 미리 입력, 저장은 6단계) |
| `#/calendar/event/:event_id` | 일정 상세 틀 (6단계) |

모든 경로(로그인 포함)는 같은 배너와 핵심가치 텍스트를 최상단에 표시한다(U02).
