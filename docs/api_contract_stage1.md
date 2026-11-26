# 1단계 API 계약 (사용자 식별)

> **갱신 안내 (2026-11-24):** 사용자 결정으로 role `other`(타 부서)·`dept_name`·가상 계정 `윤영업`이 제거되었고(가상 계정 11명), 팀장 `comment_view_scope`는 `own_or_team_creator_task`로 바뀌었다. 명단 반영 규칙(경영기획팀→기획팀, 명단에 없으면 자동 중지)과 2단계 API는 `docs/api_contract_stage2.md`가 우선한다. 아래 본문은 1단계 당시 기록이다.

메인 세션이 정한 1단계 공통 계약이다. backend-developer와 frontend-developer는 이 계약을 따르고, 바꿀 필요가 있으면 이 문서를 먼저 갱신한다.

## 기술 구성

- Node.js 24 + Express 5 (의존성은 express 하나만), DB는 Node 내장 `node:sqlite` (파일 `data/app.db`, Git 제외)
- 화면은 `public/`의 정적 HTML·CSS·바닐라 JS (빌드 단계 없음), 같은 서버가 제공
- 테스트는 Node 내장 `node:test` (`npm test`)
- 서버 주소: `http://127.0.0.1:3000` (환경 변수 `PORT`, `HOST`로 변경)
- 선택 이유: Windows에서 `npm install` 한 번으로 실행되고 별도 DB 설치가 없다. Node와 SQL 스키마는 Windows/Linux 사내 서버 어디로든 옮길 수 있고, 운영 DB가 정해지면 DB 접근 계층만 교체한다.

## 파일 소유

| 담당 | 경로 |
|---|---|
| backend-developer | `package.json`, `server/`, `scripts/`, `data/virtual_employees.md`, `test/` |
| frontend-developer | `public/` |
| product-planner | `docs/stage1_spec.md` |
| qa-reviewer | `docs/qa/`, `qa/` |

## 역할 코드

| employee_list `앱 역할` | role | role_label |
|---|---|---|
| 팀원 | `member` | 본부 팀원 |
| 팀장 | `leader` | 본부 팀장 |
| CFO | `cfo` | CFO |
| 타 부서 | `other` | 타 부서 임직원 |

## 인증 방식 (로컬)

- `AUTH_MODE=dev`(기본값, 로컬 전용)일 때만 가상 계정 전환 로그인 API가 열린다. 운영 로그인 방식은 8단계에서 결정한다.
- 로그인 성공 시 서버가 무작위 세션 토큰을 DB `sessions` 테이블에 저장하고 `HttpOnly; SameSite=Lax` 쿠키 `ww_session`으로 전달한다.
- 모든 보호 API는 요청마다 세션 → users를 다시 조회한다. `is_active=0`이면 403과 함께 세션을 삭제한다. 화면이 보낸 이름·이메일·역할은 신뢰하지 않는다.

## 엔드포인트

공통 오류 형식: `{ "error": { "code": "...", "message": "한국어 메시지" } }`

| 메서드 · 경로 | 인증 | 설명 |
|---|---|---|
| `GET /api/health` | 불필요 | `{ ok: true, auth_mode: "dev" }` |
| `GET /api/dev/accounts` | 불필요(dev 전용) | 가상 계정 목록. 중지 계정도 포함(`is_active:false`)해 거부를 시험할 수 있게 한다 |
| `POST /api/dev/login` body `{ user_id }` | 불필요(dev 전용) | 성공 200 + 쿠키 + `/api/me`와 같은 본문. 중지 계정 403 `ACCOUNT_INACTIVE`, 없는 계정 404 `USER_NOT_FOUND`, user_id 누락·형식 오류 400 `BAD_REQUEST` |
| `POST /api/logout` | 선택 | 세션 삭제, 204 |
| `GET /api/me` | 필요 | 현재 사용자. 미로그인 401 `UNAUTHENTICATED`, 중지 403 `ACCOUNT_INACTIVE` |
| `GET /api/teams` | 필요 | 3개 팀과 업무 그룹 |

`AUTH_MODE`가 dev가 아니면 `/api/dev/*`는 404.

`GET /api/dev/accounts` 응답 항목: `{ user_id, display_name, email, org_label, role, role_label, is_active }` 배열.

DB `sessions`에는 원문 토큰이 아니라 sha256 해시(`token_hash`)만 저장한다.

### `GET /api/me` 응답

```json
{
  "user_id": 2,
  "email": "fin.member@example.com",
  "display_name": "김재무",
  "team": { "team_id": 2, "team_name": "재무팀" },
  "org_label": "재무팀",
  "role": "member",
  "role_label": "본부 팀원",
  "is_active": true,
  "capabilities": {
    "task_view": true,
    "task_edit_all_teams": true,
    "task_confirm_own": true,
    "comment_write": true,
    "comment_edit_own": true,
    "comment_view_scope": "own_or_created_task",
    "calendar_view": true,
    "team_calendar_edit": true,
    "cfo_calendar_edit": false
  }
}
```

- `team`은 본부 3개 팀 소속일 때만 객체, CFO·타 부서는 `null`
- `org_label`: 화면 표시용 소속. 팀 소속이면 팀 이름, CFO는 `"CFO"`, 타 부서는 users의 `dept_name`(예: `"영업팀"`)
- `comment_view_scope`: member `own_or_created_task`, leader `own_team_or_created_task`, cfo `all`, other `own`
- 모든 `comment_view_scope`는 본인 코멘트를 항상 포함한다 (PRD 5단계)
- `task_edit_all_teams`는 3개 팀 업무의 등록·수정·삭제·실적 생성·이월·Drop을 포함한다
- capabilities는 PRD 1단계 권한표를 서버 한 곳(`server/permissions.js`)에서 계산한다. 화면 표시용 힌트이며, 이후 단계의 모든 변경 API는 요청마다 서버에서 다시 판정한다 (확정은 `created_by == 현재 user_id`, 팀장도 예외 없음)

### `GET /api/teams` 응답

```json
[
  { "team_id": 1, "team_name": "기획팀", "groups": ["IR", "기획"], "default_group": null },
  { "team_id": 2, "team_name": "재무팀", "groups": ["자금", "회계"], "default_group": null },
  { "team_id": 3, "team_name": "준법팀", "groups": ["준법"], "default_group": "준법" }
]
```

업무 그룹은 업무 등록 시 선택하는 값이며 직원 소속(그룹)과 무관하다. users에는 그룹 열을 두지 않는다.

## 가상 계정 (`data/virtual_employees.md`)

employee_list.md와 같은 열에 로컬 검증용 `사용 여부` 열을 추가한 형식. 이메일은 모두 `@example.com`, 이름은 가상.

| 이름 | 회사 이메일(로그인 계정) | 소속팀 | 앱 역할 | 사용 여부 |
|---|---|---|---|---|
| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 사용 |
| 이재무장 | fin.leader@example.com | 재무팀 | 팀장 | 사용 |
| 박기획 | plan.member@example.com | 기획팀 | 팀원 | 사용 |
| 최기획장 | plan.leader@example.com | 기획팀 | 팀장 | 사용 |
| 정준법 | law.member@example.com | 준법팀 | 팀원 | 사용 |
| 한준법장 | law.leader@example.com | 준법팀 | 팀장 | 사용 |
| 오재무 | fin.member2@example.com | 재무팀 | 팀원 | 사용 |
| 홍길동 | gildong.fin@example.com | 재무팀 | 팀원 | 사용 |
| 홍길동 | gildong.plan@example.com | 기획팀 | 팀원 | 사용 |
| 강씨에프오 | cfo@example.com | CFO | CFO | 사용 |
| 윤영업 | sales.staff@example.com | 영업팀 | 타 부서 | 사용 |
| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 중지 |

- 동명이인 `홍길동` 2명은 user_id로 구분되는지 확인하는 용도
- `앱 역할`이 `타 부서`이면 `소속팀`은 dept_name으로 저장하고 team_id는 NULL
