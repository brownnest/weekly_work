# 6단계 API·화면 계약 (월간 일정과 반복 회차)

메인 세션이 정한 계약이다(2026-11-26). 이전 단계 계약(`api_contract_stage1~5.md`, 3b 포함) 위에 더하며 이 문서가 우선한다. 2단계 계약의 `GET /api/calendars`·`GET /api/calendars/:id/events`·`#/calendar/new`·`#/calendar/event/:id` 틀을 실제 기능으로 바꾼다. 파일 소유는 이전과 같다(backend: `server/ scripts/ test/ data/ package.json README.md`, frontend: `public/`).

## A. 규칙 (PRD 6단계 + 1단계 권한표, 메인 세션 해석 포함)

| ID | 규칙 |
|---|---|
| C6-01 | **조회**: 모든 활성 로그인 임직원(팀원·팀장·CFO)이 4개 캘린더(CFO·기획팀·재무팀·준법팀) 일정을 모두 조회. 미로그인 401, 중지 계정 403(기존 공통 처리) |
| C6-02 | **변경(등록·수정·삭제)**: 팀 캘린더(`team-N`) = 팀원·팀장, **전 팀**, 다른 등록자 일정 포함 / CFO 캘린더(`cfo`) = CFO만. 그 외 403 `FORBIDDEN`. 판정은 `server/permissions.js` 한 곳: `canEditCalendar(user, calendar_id)` (`team_calendar_edit`/`cfo_calendar_edit`). 기존 일정의 권한은 그 일정의 calendar_id 기준 |
| C6-03 | 일정의 calendar_id는 등록 후 **변경 불가**(PATCH에서 무시). 캘린더를 옮기려면 삭제 후 새로 등록 |
| C6-04 | **등록자** = 세션 user_id(created_by, 불변). 반복 일정의 모든 회차(개별 수정 회차 포함)는 원본 일정의 등록자를 표시. 수정자는 updated_by/at(회차 수정 시에도 기록, C6-13) |
| C6-05 | **필드 검증**(NFC, CRLF→LF): 제목 앞뒤 공백 제거 1~100자·줄바꿈 금지(필수) / 장소 0~100자 한 줄 / 설명 0~1000자 / 참석자 = 문자열 배열, 각 앞뒤 공백 제거 1~30자 한 줄, 빈 값 제거, 완전 중복 제거(첫 순서 유지), 최대 30명 / 제어 문자(설명의 줄바꿈·탭 제외) 400. 오류 400 `VALIDATION_ERROR` + `fields.<필드>` 한국어 |
| C6-06 | **시간**(모두 KST 로컬, 시간대 변환 없음): `all_day=true` → `start_date`, `end_date`(YYYY-MM-DD, 포함 범위, end ≥ start), 시간은 null. `all_day=false` → `start_date`+`start_time`, `end_date`+`end_time`(HH:MM, 00:00~23:59), 종료 시각 > 시작 시각(같으면 400 `fields.end`). 한 회차 길이 최대 31일(종일은 end-start ≤ 30일). 없는 날짜 400 |
| C6-07 | **반복** `recurrence`: `{ freq: "none"|"daily"|"weekly"|"monthly", end_type: "never"|"until"|"count", until: "YYYY-MM-DD"|null, count: 1~500|null }`. freq=none이면 end 값 무시(저장 시 never/null). until ≥ start_date이고 start_date + 5년 이내. 반복 일정의 한 회차 길이는 반복 간격 이하(daily: 종일은 하루, 시간 일정은 24시간 이하 / weekly ≤ 7일 / monthly ≤ 28일) — 위반 400 `fields.recurrence` |
| C6-08 | **회차 계산**(한국 시간, 시작일 기준): daily = 매일, weekly = start_date와 같은 요일 매주, monthly = start_date의 '일'과 같은 날 매월 — **그 날짜가 없는 달은 건너뜀**(31일 → 31일 있는 달만, 29·30일 → 2월 건너뜀(29일은 윤년 2월 포함)). `count` = 실제 생성된 회차 수(건너뛴 달은 세지 않음, 개별 삭제된 회차는 셈에 포함). `until` = 회차 시작일 포함 상한. 회차의 종료 = 회차 시작 + 원본 길이 |
| C6-09 | **월 조회**: `month`(YYYY-MM)의 1일~말일과 **겹치는** 회차를 모두 반환(월 경계를 넘는 일정은 해당 월의 겹치는 날짜에 표시). 종료 없음은 조회할 월에 필요한 회차만 계산(시작~월말 전부를 만들지 않음 — 산술로 첫 후보로 건너뜀. count 종료는 최대 500회라 순회 허용) |
| C6-10 | **회차 식별** = `event_id` + `occurrence_date`(그 회차의 **원래** 시작일, 개별 수정으로 날짜를 옮겨도 불변). 반복 없는 일정은 occurrence_date = start_date. 화면 경로·API는 `?date=occurrence_date` |
| C6-11 | **이 일정만 수정**(scope=`occurrence`): 회차 예외(`modified`)를 만들거나 갱신. 저장 내용 = 시리즈 값과 **다른 필드만**(같은 필드는 시리즈 값을 따름 — 시리즈 공통 정보를 바꾸면 덮어쓰지 않은 필드는 함께 바뀜). 시간은 묶음(all_day·start_date·start_time·end_date·end_time 중 하나라도 다르면 다섯 개 모두 덮어씀). 반복 설정은 바꿀 수 없음(보내면 400 `fields.recurrence`). 다른 날짜로 옮길 수 있고 월을 이동해도 유지 |
| C6-12 | **이 일정만 삭제**: 회차 예외(`cancelled`) — 그 회차만 숨김, 나머지 유지. 이미 cancelled인 회차는 404 `OCCURRENCE_NOT_FOUND` |
| C6-13 | **반복 일정 전체 수정**(scope=`series`): 시리즈 행 갱신. 기존 회차 예외(수정·삭제 모두) **보존**. 단 반복 규칙(start_date·freq·end·until·count)이 바뀌어 **더 이상 생성되지 않는 occurrence_date의 예외는 같은 트랜잭션에서 소프트 삭제**(표시 대상 제외, 규칙을 되돌려도 부활하지 않음). 시간만 바꾸면 덮어쓰지 않은 회차는 새 시간, 시간을 덮어쓴 회차는 유지 |
| C6-14 | **반복 일정 전체 삭제**: 시리즈 소프트 삭제(deleted_by/at) → 모든 회차·예외가 일반 화면·API에서 제외. 반복 없는 일정 삭제도 같음 |
| C6-15 | **동시 수정**: 시리즈 행 `version`(1~) 하나로 낙관적 잠금. 시리즈 수정, 회차 수정·삭제 모두 version을 보내고 성공 시 시리즈 version +1(회차 변경도 +1), updated_by/at 갱신. 불일치 409 `VERSION_CONFLICT` + `error.current`(시리즈 상세). 값이 같은 PATCH는 no-op(version 유지) |
| C6-16 | 초대장·참석 응답·알림·외부 캘린더 연동 없음. 참석자는 이름 텍스트일 뿐 users와 연결하지 않고 권한 근거로 쓰지 않음 |
| C6-17 | 처리 순서: 401 → 403(중지) → 404 `CALENDAR_NOT_FOUND`/`EVENT_NOT_FOUND`(없음·삭제·형식 오류) → 403 `FORBIDDEN`(캘린더 변경 권한) → 400 version 누락 → 404 `OCCURRENCE_NOT_FOUND`(scope=occurrence의 date가 현재 규칙의 회차가 아니거나 cancelled) → 409 → 입력 400. 본문의 created_by·updated_by·calendar_id(PATCH)·이름 등은 무시 |

## B. 데이터 (schema_version 8, v7 → v8 **데이터 보존 자동 마이그레이션**, 기존 방식)

`calendar_events`: event_id PK, calendar_id TEXT(`cfo`|`team-<id>`), title, location(''), description(''), attendees(JSON 배열 TEXT), all_day 0/1, start_date, start_time(NULL), end_date, end_time(NULL), rec_freq(`none|daily|weekly|monthly`), rec_end_type(`never|until|count`), rec_until(NULL), rec_count(NULL), version, created_by(불변 트리거), created_at, updated_by, updated_at, deleted_by, deleted_at. 인덱스 (calendar_id, start_date).

`calendar_event_exceptions`: exception_id PK, event_id FK, occurrence_date, kind(`modified|cancelled`), 덮어쓴 필드(title·location·description·attendees·all_day·start_date·start_time·end_date·end_time — NULL = 시리즈 값 사용, 시간 묶음은 all_day IS NULL 여부로 판단), created_by, created_at, updated_by, updated_at, deleted_by, deleted_at. 부분 유니크 (event_id, occurrence_date) WHERE deleted_at IS NULL. 시각 기록은 앱 시계(FAKE_NOW 반영).

## C. 엔드포인트 (모두 로그인 필요)

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /api/calendars` | 기존. `can_edit`가 실제 권한(C6-02)과 같음 |
| `GET /api/calendars/:calendar_id/events?month=YYYY-MM` | 그 월과 겹치는 회차 목록(C6-09). `{ calendar_id, month, range:{start,end}, can_edit, events:[회차 요약] }`. 정렬: 회차 시작일 → 종일 먼저 → 시작 시각 → event_id → occurrence_date |
| `POST /api/calendars/:calendar_id/events` | 본문 `{ title, all_day, start_date, start_time?, end_date, end_time?, location?, description?, attendees?, recurrence? }` (recurrence 생략 = none). 201 + 일정 상세 |
| `GET /api/events/:event_id?date=YYYY-MM-DD` | 일정 상세. date가 있으면 그 회차 값(`occurrence`)도 포함, 회차가 아니거나 cancelled면 404 `OCCURRENCE_NOT_FOUND`. date 생략 = 시리즈(반복 없으면 그 일정) |
| `PATCH /api/events/:event_id` | 본문 `{ version, scope: "series"|"occurrence", occurrence_date?, ...필드 }`. scope 생략 = series. 반복 없는 일정에 occurrence는 400 `fields.scope`. occurrence는 occurrence_date 필수. 200 + 일정 상세(occurrence면 그 회차 포함) |
| `DELETE /api/events/:event_id?version=N&scope=series|occurrence&date=YYYY-MM-DD` | 204. scope 생략 = series |

### 회차 요약 (목록)

```json
{
  "event_id": 12, "occurrence_date": "2026-12-04", "calendar_id": "team-2",
  "title": "주간 자금 회의", "all_day": false,
  "start_date": "2026-12-04", "start_time": "10:00", "end_date": "2026-12-04", "end_time": "11:00",
  "location": "본관 3층",
  "is_recurring": true, "is_exception": false,
  "created_by": { "user_id": 2, "display_name": "김재무", "org_label": "재무팀" }
}
```

### 일정 상세

```json
{
  "event_id": 12, "calendar_id": "team-2", "calendar_name": "재무팀",
  "title": "...", "location": "...", "description": "여러 줄", "attendees": ["홍길동", "김철수"],
  "all_day": false, "start_date": "2026-11-27", "start_time": "10:00", "end_date": "2026-11-27", "end_time": "11:00",
  "recurrence": { "freq": "weekly", "end_type": "until", "until": "2026-12-31", "count": null, "label": "매주 금요일 · 2026-12-31까지" },
  "is_recurring": true, "version": 3,
  "created_by": { "user_id": 2, "display_name": "김재무", "org_label": "재무팀" }, "created_at": "...+09:00",
  "updated_by": null, "updated_at": null,
  "can_edit": true, "can_delete": true,
  "occurrence": {
    "occurrence_date": "2026-12-04", "is_exception": true, "overridden": ["title", "time"],
    "title": "...", "location": "...", "description": "...", "attendees": [], "all_day": false,
    "start_date": "2026-12-04", "start_time": "14:00", "end_date": "2026-12-04", "end_time": "15:00",
    "updated_by": { ... } | null, "updated_at": "..." | null
  }
}
```

- `recurrence.label` 예: `반복 없음`, `매일 · 종료 없음`, `매주 금요일 · 10회`, `매월 31일 · 2027-06-30까지 (해당 날짜가 없는 달은 건너뜀)`.
- `occurrence.updated_by/at`: 그 회차 예외의 마지막 변경자(없으면 null). 상단 updated_by/at는 시리즈 기준(회차 변경 시에도 갱신 — C6-15).

## D. 화면 (`public/`)

- **첫 화면 캘린더**(`#/?calendar=&month=`): 선택 캘린더의 회차를 날짜 칸에 표시. 시간 일정 `10:00 제목`, 종일 `제목`, 반복 회차 앞에 `↻`(접근성 이름에 "반복" 포함), 여러 날 일정은 겹치는 각 날짜 칸에 표시(이달 칸만). 한 칸이 넘치면 `+N건` 등으로 줄여도 됨(클릭 시 그 날 목록 또는 칸 확장). 일정 클릭 → `#/calendar/event/<id>?date=<occurrence_date>`. `can_edit`인 캘린더만 날짜 칸의 등록(+) 링크, 아니면 기존 읽기 전용 안내(예: 팀원이 CFO 캘린더 선택 시 "CFO 일정은 조회만 할 수 있습니다").
- **등록** `#/calendar/new?calendar=&date=`: 등록자(로그인 이름, 읽기 전용), 캘린더(드롭다운 — 변경 권한 있는 캘린더만 선택 가능, 주소의 캘린더가 권한 밖이면 안내하고 저장 없음), 제목*, 종일 체크, 시작(날짜·시간)·종료(날짜·시간) — 기본값 선택 날짜 09:00~10:00, 종일이면 시작·종료 날짜 = 선택 날짜, 장소, 설명(1000자 카운터), 참석자(여러 이름 입력 — 쉼표·줄바꿈 구분 또는 칩 방식, 저장 전 미리보기), 반복(반복 없음·매일·매주·매월) + 종료(종료 없음·종료일·횟수). 서버 오류는 필드 아래. 저장 성공 → `#/?calendar=<id>&month=<시작 월>`. `취소` → 캘린더.
- **상세** `#/calendar/event/:id?date=`: 캘린더, 제목, 일시(종일/시간, 여러 날), 장소, 설명(줄바꿈 보존·이스케이프), 참석자 목록, 반복 설명(`recurrence.label`), 등록자(원본 등록자 이름), 최종 수정자·시각, 회차 날짜와 "이 회차는 개별 수정됨" 표시. 권한 있으면 `수정`·`삭제`. 없는 일정·회차는 안내 + 첫 화면 링크.
- **수정** `#/calendar/event/:id/edit?date=&scope=occurrence|series`: 반복 일정에서 `수정`을 누르면 화면 안 선택 대화(`이 일정만` / `반복 일정 전체`, 브라우저 confirm 금지) 후 해당 scope로 이동. occurrence는 회차 값으로 채우고 반복 영역 숨김(안내 "이 회차만 바뀝니다"). series는 시리즈 값(시작일 = 첫 회차)으로 채움, 안내 "개별 수정한 회차는 유지됩니다. 반복 규칙을 바꿔 없어지는 회차의 개별 변경은 사라집니다". 저장 성공 → 그 회차(또는 시리즈 첫 회차)의 월 캘린더. 409 → "다른 사용자가 먼저 수정했습니다" + `최신 불러오기`(누를 때만 덮어씀, 입력 보존), 400·403 입력 보존.
- **삭제**: 화면 안 확인 대화. 반복 일정은 `이 일정만`(그 날짜 표시) / `반복 일정 전체` 선택. 성공 → 그 월 캘린더.
- CFO: 팀 캘린더는 조회만(등록 링크·수정·삭제 없음), CFO 캘린더는 등록·수정·삭제. 팀원·팀장: CFO 캘린더 조회만. 권한 밖 수정 URL 직접 접근 시 권한 없음 안내.
- 사이드바·배너·`#/login` 전환은 기존과 같음. 화면 최상단 사용자 표시 없음(4단계 G6).
- testid(기존 유지 + 추가): `calendar-event-<event_id>-<occurrence_date>`(칸마다 같은 회차가 여러 칸에 있으면 칸 날짜를 붙여 `calendar-event-<id>-<occ>-<cell_date>`도 허용, QA에 알림), `calendar-add-<date>`, `event-form`, `event-registrant`, `event-calendar`, `event-title`, `event-all-day`, `event-start-date`, `event-start-time`, `event-end-date`, `event-end-time`, `event-location`, `event-description`, `event-description-counter`, `event-attendees`, `event-recurrence-freq`, `event-recurrence-end`, `event-recurrence-until`, `event-recurrence-count`, `event-save`, `event-cancel`, `event-error-<field>`, `event-detail`, `event-detail-title`, `event-detail-when`, `event-detail-location`, `event-detail-description`, `event-detail-attendees`, `event-detail-recurrence`, `event-detail-registrant`, `event-detail-updated`, `event-detail-exception`, `event-edit`, `event-delete`, `event-scope-dialog`, `event-scope-occurrence`, `event-scope-series`, `event-delete-dialog`, `event-delete-confirm`, `event-conflict`, `event-reload-latest`, `event-forbidden`, `event-not-found`.

## F. 보충 (메인 세션, stage6_spec K1~K13·Q6-08~12 — 위 절과 충돌하면 이 절이 우선)

- **F1 (K1)** 종료 > 시작은 **날짜+시각을 합쳐** 비교(23:00 ~ 익일 01:00 허용).
- **F2 (K2·K6)** 반복 간격 상한(숫자): 종일 `end-start` ≤ 0일(daily)·6일(weekly)·27일(monthly) / 시간 일정 길이 ≤ 24·168·672시간. 반복 일정의 **회차 수정(occurrence)에도 같은 상한** 적용. 일반 상한 C6-06(31일)은 그대로.
- **F3 (K3)** 시리즈를 반복 없음(freq=none)으로 바꾸면 그 일정의 **모든 예외를 같은 트랜잭션에서 소프트 삭제**.
- **F4 (K4)** 월 조회는 **예외 반영 후의 실제 날짜**로 겹침을 판단(다른 달로 옮긴 회차는 옮긴 달에 표시, 원래 달에서는 빠짐). 조회 월 이전에 시작해 그 달에 걸치는 회차 포함(첫 후보를 회차 길이만큼 앞당겨 계산).
- **F5 (K5·Q6-08)** 시간 일정의 종료 시각은 **배타**: 익일 00:00에 끝나는 일정은 다음 날 칸·다음 달 조회에 나오지 않음. 종일 end_date는 포함.
- **F6 (K7)** '시리즈와 다른 필드' 비교는 서버 정규화(C6-05) 후 값 비교, 참석자는 순서 포함 배열 비교. **(K10)** 덮어쓴 필드가 하나도 없게 된 modified 예외는 소프트 삭제(is_exception false).
- **F7 (K8)** until 상한 = start_date의 5년 뒤 같은 월·일, 없으면 그 달 말일(2028-02-29 → 2033-02-28).
- **F8 (K11)** 처리 순서 보강: … → 400 version 누락 → 400 `fields.scope`(반복 없는 일정에 occurrence)·`fields.occurrence_date`(누락·형식) → 404 `OCCURRENCE_NOT_FOUND` → 409 → 입력 400 → F10의 409.
- **F9 (K9·Q6-09)** 수정 저장 후 이동: 수정을 **시작한 회차의 월**(series도 `?date=`로 들어온 회차 기준, date 없으면 시리즈 시작 월). 회차를 옮겼으면 옮긴 회차의 시작 월.
- **F10 (Q6-05·K13, 경고)** 시리즈 수정이 기존 예외(수정·삭제 회차)를 없애게 되면 서버는 본문에 `confirm_remove_exceptions: true`가 없을 때 저장하지 않고 **409 `EXCEPTIONS_WILL_BE_REMOVED`**, `error.removed_count`, `error.removed: [{occurrence_date, kind}]`를 돌려준다. 화면은 화면 안 대화 "개별 변경한 회차 N건이 사라집니다. 계속할까요?" → 확인 시 같은 본문 + 플래그로 재전송(입력 보존). F3(반복 없음 전환)도 예외가 있으면 같은 절차. 예외가 사라지지 않으면 플래그 없이 바로 저장.
- **F11 (Q6-10)** 회차를 옮기는 날짜 범위 제한 없음(F2·C6-06 길이 상한만).
- **F12 (Q6-12)** 등록 진입은 날짜 칸의 `+` 링크(필수) + 칸 빈 영역 클릭(권장, can_edit일 때만).
- **F13 (K12)** 목록 회차 testid는 `calendar-event-<event_id>-<occurrence_date>-<cell_date>` **하나로 고정**(여러 날 일정은 칸마다 cell_date가 다름).
- **F14 (D6-01)** 형식 오류 코드: PATCH `occurrence_date`·DELETE `date`가 누락·문자열 아님·`YYYY-MM-DD` 형식 아님·없는 날짜이면 **400 `VALIDATION_ERROR`**(`fields.occurrence_date` / `fields.date`). 형식은 맞지만 현재 규칙의 회차가 아니거나 cancelled면 404 `OCCURRENCE_NOT_FOUND`. GET `?date=`는 조회이므로 형식 오류도 404 유지.
- Q6-01~04·07(상한값·calendar_id 변경 불가·시리즈 단일 version·입력 한도)은 계약 값으로 구현, 사용자 확인 대기. Q6-11 동명이인은 Q5-01 결정을 따름(현재 이름만). Q6-13(모든 회차 개별 삭제한 시리즈)은 그대로.

## G. 사용자 결정 (2026-11-26)

메인 세션 권고를 그대로 채택: Q6-01(반복 횟수 1~500, 종료일 5년 이내), Q6-02(한 회차 최대 31일, 반복 회차는 간격 이하), Q6-03(등록 후 calendar_id 변경 불가 — 옮기려면 삭제 후 재등록), Q6-04(시리즈 단일 version 잠금), Q6-05(규칙 변경 시 예외 소프트 삭제 + F10 사전 경고), Q6-07(제목·장소 100자, 설명 1000자, 참석자 30명·각 30자) 모두 **현행 계약 값 확정**. Q6-11 일정 등록자 동명이인 표시는 현행(이름만) 유지 — Q5-01과 함께 실제 명단 반영(8단계) 시 동명이인이 있으면 재검토.

## E. 범위 밖

초대·참석 응답·알림, 구글 등 외부 연동, "이후 모든 일정" 범위 수정, 매월 N번째 요일, 격주 등 간격 반복, 공휴일 표시, 캘린더 간 이동.
