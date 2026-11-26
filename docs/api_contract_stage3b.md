# 3.5단계 API·화면 계약 (현황 화면 개선 + 저장 시 원등록자 확정)

메인 세션이 정한 계약이다(2026-11-25). `docs/api_contract_stage3.md`를 갱신하며, 이 문서가 우선한다. 4단계 기능 중 **저장 시 원등록자 확정만** 포함한다(실적 생성·이월·Drop·중복 방지는 4단계에 그대로 남는다). 파일 소유는 이전과 같다.

## A. 사용자 요청 (2026-11-25)

1. 팀 현황 상단 박스에 그룹 필터(전체 + 팀 그룹), 실적·계획 동시 적용, 안내 문구 삭제, 박스 높이 축소
2. 수정 화면에서 저장·임시저장 성공 시 해당 팀·보고 주차·그룹 필터의 현황으로 복귀
3. 왼쪽 사이드바: 기획팀/재무팀/준법팀 링크만, '홈'·'팀' 제목·흰 배경·테두리·그림자 제거, 현재 팀 강조 유지
4. 임시저장(작성중, 회색 원)과 저장(확정, 녹색 원) 구분. 확정은 원등록자만, 화면·서버 양쪽 검사

## B. 데이터 (schema_version 4)

`weekly_tasks`에 열 추가: `confirmed_by`(users.user_id, NULL), `confirmed_at`(KST ISO, NULL). `status`는 `draft` | `confirmed`. dev DB는 `npm run db:reset`으로 재생성한다(기존 3 → 4, 서버는 버전 불일치 시 안내 후 종료하는 기존 방식 유지).

## C. 저장 규칙 (서버가 기준)

PATCH `/api/tasks/:id` 본문에 `action` 추가: `"draft"`(임시저장, 생략 시 기본) | `"confirm"`(저장=확정). 그 외 값은 400 `VALIDATION_ERROR`(`fields.action`).

| 요청자 | action | 결과 |
|---|---|---|
| 원등록자(created_by == 세션 user_id, 팀원·팀장) | `confirm` | 입력 필드 반영 + `status=confirmed`, `confirmed_by=본인`, `confirmed_at=지금`을 **한 트랜잭션**으로. version +1, updated_by/at 갱신. 필드 변경이 없어도(임시저장본을 그대로 저장) 확정된다. 이미 확정이고 필드 변경도 없으면 no-op(200, version 그대로) |
| 원등록자 | `draft` | 입력 필드 반영 + `status=draft`, `confirmed_by/at=NULL`. 확정 업무를 필드 변경 없이 임시저장해도 작성중으로 돌아간다(상태 변경이므로 version +1). 이미 작성중이고 필드 변경도 없으면 no-op |
| 원등록자가 아닌 팀원·팀장 | `draft` | 필드 반영. **필드가 실제로 바뀌면** `status=draft`, `confirmed_by/at=NULL`(확정 업무였어도 작성중으로). 바뀐 게 없으면 no-op(상태 유지). created_by는 절대 불변 |
| 원등록자가 아닌 팀원·팀장 | `confirm` | 403 `CONFIRM_FORBIDDEN` "원등록자만 확정할 수 있습니다." — 아무 것도 반영하지 않음 |
| CFO | 모두 | 403 `FORBIDDEN` (기존) |

- 처리 순서: 403 FORBIDDEN → 404 → version 누락 400 → 403 CONFIRM_FORBIDDEN → 409 VERSION_CONFLICT → 입력 검증 400. (확정 권한은 충돌 검사보다 먼저 거부)
- 권한 판정은 `server/permissions.js` 한 곳: 예 `canConfirmTask(user, task)` = `can(user,'task_confirm_own') && task.created_by === user.user_id`. 팀장도 예외 없음.
- POST `/api/tasks`도 `action`을 받는다: 생략·`draft` → draft, `confirm` → 등록자가 곧 원등록자이므로 확정 상태로 생성(confirmed_by=본인). 새 작성 화면도 같은 두 버튼을 쓴다.
- DELETE·기타 규칙은 3단계와 같다.

## D. 업무 항목 응답 추가 필드

```json
{
  "status": "confirmed",
  "status_label": "확정",
  "confirmed_by": { "user_id": 1, "display_name": "김재무", "org_label": "재무팀" },
  "confirmed_at": "2026-11-25T10:00:00+09:00",
  "can_confirm": true
}
```

- 작성중이면 `confirmed_by: null`, `confirmed_at: null`. `can_confirm`은 현재 사용자 기준 화면 힌트(실제 검사는 서버).
- `GET /api/teams/:id/weekly`의 `items`도 같은 항목 형식(상태 포함). 그룹 필터는 **화면에서** 적용한다(서버 API 변경 없음).

## E. 화면 (`public/`)

- 팀 현황 URL: `#/team/:id?week=YYYY-MM-DD&group=<그룹명>`. `group` 없음·팀 그룹이 아닌 값 → `전체`. 이전/이번/다음 주·날짜 선택으로 주차를 바꿀 때 `group` 유지. 사이드바의 다른 팀 링크는 `group` 없이(전체로 시작).
- 그룹 드롭다운: 라벨 `그룹`, 선택지 `전체` + 팀 groups 순서(재무팀 전체/자금/회계, 기획팀 전체/IR/기획, 준법팀 전체/준법). 실적·계획 카드에 동시 적용. 필터 결과가 비면 그 카드에 `해당 그룹의 업무가 없습니다`(원래 목록 자체가 비어 있으면 기존 `미등록`).
- 상단 박스: `고른 날짜가 속한 주의 금요일 보고를 엽니다.` 문구 삭제(접근성 설명이 필요하면 `aria-label`/`title`로). 보고일, 이전 주·이번 주·다음 주, 날짜 선택 유지. 넓은 화면에서는 그룹 필터를 기존 조작 영역과 같은 줄에, 상하 패딩·줄 간격 축소 → 데스크톱 박스 높이 123.2px(변경 전 실측, 1920/1440/1280 동일)보다 실제로 작게. 좁은 화면은 겹침 없이 줄바꿈.
- 목록 항목 링크와 상세→수정 이동에 현재 `group`을 이어 붙인다: `#/task/:id?group=회계`, `#/task/:id/edit?group=회계`. 수정 화면 저장·임시저장 성공 → `#/team/<task.team_id>?week=<task.report_date>&group=<전달받은 group>`(group 없으면 생략). 직접 수정 URL이면 업무 데이터의 team_id·report_date로 복귀. 복귀 후 목록은 서버에서 새로 받는다(캐시 금지).
- 저장 실패(400)·충돌(409)·확정 거부(403)는 입력값을 그대로 두고 수정 화면에 오류 표시. 409는 "다른 사용자가 먼저 수정했습니다" + 최신 내용 다시 불러오기(누를 때만 덮어씀).
- 버튼: `취소`(저장 안 함, 기존 동작) · `임시저장` · `저장`. `저장` 옆에 짧은 안내 `저장하면 확정됩니다`. 원등록자가 아니면(`can_confirm=false`) `저장` 버튼을 두지 않고 `원등록자만 확정할 수 있습니다` 안내. 새 작성 화면은 작성자가 원등록자이므로 두 버튼 모두 표시.
- 상태 표시: 작성중 = 회색 원 · `작성중`, 확정 = 녹색 원 · `확정` (목록·상세 공통, 색만으로 구분하지 않게 글자 병기). 상세에 확정자·확정 시각 표시.
- 사이드바: `기획팀 / 재무팀 / 준법팀` 세 링크만. `홈` 링크와 `팀` 제목 삭제, 감싸는 흰 배경·테두리·그림자 제거, 현재 팀 강조 유지. 사이드바를 쓰는 모든 화면(현황·작성·상세·수정·#/me·오류 화면 등)에 일관 적용. 홈(캘린더)으로 가는 길은 배너 클릭 등 기존 수단이 있으면 유지하고, 없으면 배너 이미지를 `#/` 링크로 한다.
