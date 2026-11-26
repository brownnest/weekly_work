# 5단계 API·화면 계약 (업무별 코멘트)

메인 세션이 정한 계약이다(2026-11-25). 이전 단계 계약(`api_contract_stage1~4.md`, 3b 포함) 위에 더하며 이 문서가 우선한다. 파일 소유는 이전과 같다. 4단계 관찰 O4-1(계보 키는 사람 무관)은 사용자 결정으로 **현행 유지**.

## A. 규칙 (PRD 5단계 + 1단계 권한표)

| ID | 규칙 |
|---|---|
| C5-01 | 모든 로그인 임직원(팀원·팀장·CFO)이 삭제되지 않은 업무(실적·계획, 상태·Drop 무관)에 코멘트 작성 가능. 중지 계정 403(기존 공통 처리) |
| C5-02 | 조회 범위(서버 응답에서 필터, 화면 필터 금지). 판단은 `server/permissions.js` 한 곳: `canViewComment(user, comment, task, creatorCurrentTeamId)`<br>· member `own_or_created_task`: 본인 코멘트 + **본인이 원등록자인 업무**의 모든 코멘트<br>· leader `own_or_team_creator_task`: 본인 코멘트 + 원등록자의 **현재** users.team_id == 본인 team_id 인 업무의 모든 코멘트 + 본인이 원등록자인 업무의 모든 코멘트<br>· cfo `all`: 전체<br>업무가 등록된 팀 페이지(task.team_id)는 판단에 쓰지 않는다. 원등록자가 팀을 옮기면 새 팀 팀장이 전체를 보고 이전 팀 팀장은 본인 것만 본다(등록 당시 팀 저장 안 함) |
| C5-03 | 수정·삭제는 코멘트 작성자 본인만(팀장·CFO도 남의 코멘트 불가). 403 `COMMENT_FORBIDDEN` |
| C5-04 | 본문: NFC 정규화, CRLF→LF, 앞뒤 공백 제거 후 1~1000자(코드 포인트), 제어 문자(줄바꿈·탭 제외) 400. 오류 400 `VALIDATION_ERROR` `fields.body` |
| C5-05 | 코멘트 작성·수정·삭제는 업무의 status·version·updated_by/at에 **영향 없음**(4단계 3항) |
| C5-06 | 삭제는 소프트 삭제(deleted_by/at), 삭제된 코멘트는 어떤 응답에도 나오지 않음. 업무가 삭제되면 그 업무의 코멘트도 조회·작성 불가(404 `TASK_NOT_FOUND`) |
| C5-07 | 코멘트 수정은 version 낙관적 잠금(409 `VERSION_CONFLICT`, `error.current`). 수정 시 `updated_at` 기록 |
| C5-08 | 답글·조치완료·알림은 범위 밖. 실적 생성·이월 시 코멘트는 복사하지 않음(4단계 기존) |
| C5-09 | 보이지 않는 코멘트의 존재·개수도 노출하지 않는다(개수는 본인이 볼 수 있는 것만) |

## B. 데이터 (schema_version 7, v6 → v7 **데이터 보존 자동 마이그레이션**, 기존 방식 따름)

`task_comments`: comment_id PK, task_id(FK weekly_tasks), body, version(1~), created_by(users, 불변 트리거), created_at, updated_at(NULL), deleted_by, deleted_at. 인덱스 (task_id, created_at).

## C. 엔드포인트 (모두 로그인 필요)

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /api/tasks/:task_id/comments` | 볼 수 있는 코멘트만, created_at 오름차순. `{ task_id, comments: [...], visible_count, scope: "own_or_created_task" }` |
| `POST /api/tasks/:task_id/comments` | 본문 `{ body }`. 201 + 코멘트 |
| `PATCH /api/comments/:comment_id` | 본문 `{ body, version }`. 200 + 코멘트. no-op(값 동일)은 version 유지 |
| `DELETE /api/comments/:comment_id?version=N` | 204 |

- 처리 순서(PATCH/DELETE): 404 `COMMENT_NOT_FOUND`(없음·삭제됨·형식 오류·**조회 권한 밖**도 404 — 존재 숨김) → 403 `COMMENT_FORBIDDEN`(볼 수는 있으나 작성자 아님) → version 400 → 409 → 입력 400.
- POST: 업무 없음·삭제 404 `TASK_NOT_FOUND` → 입력 400. 본문의 created_by·이름 등은 무시.
- `GET /api/tasks/:id`와 `GET /api/teams/:id/weekly` 항목에 `comment_count`(현재 사용자가 볼 수 있는 개수) 추가.

### 코멘트 응답

```json
{
  "comment_id": 3, "task_id": 12,
  "body": "여러 줄\n본문",
  "version": 1,
  "created_by": { "user_id": 2, "display_name": "김재무", "org_label": "재무팀" },
  "created_at": "2026-11-25T10:00:00+09:00",
  "created_date": "2026-11-25",
  "updated_at": null,
  "can_edit": true, "can_delete": true
}
```

## D. 화면 (`public/`)

- 업무 상세 `#/task/:id` 아래에 `코멘트 (N)` 영역: 목록(작성자 **이름만**, 등록일 `YYYY-MM-DD`(KST, 서버 `created_date`), 수정됐으면 `· 수정됨`), 본문은 줄바꿈 보존·HTML 이스케이프.
- 작성 입력란(여러 줄, 1000자 카운터) + `등록` 버튼. CFO 포함 모든 로그인 사용자에게 표시. 등록 후 입력란 비우고 목록 갱신(업무 상태 표시는 그대로).
- 본인 코멘트에만 `수정`(그 자리에서 편집 → 저장/취소, version 전송, 409 시 안내와 최신 불러오기, 입력 보존)·`삭제`(화면 안 확인 대화, 브라우저 confirm 금지).
- 볼 수 있는 코멘트가 없으면 "표시할 코멘트가 없습니다". 범위 안내 한 줄(예: 팀원: "본인 코멘트와 본인이 등록한 업무의 코멘트가 표시됩니다").
- 팀 현황 목록 항목에 `comment_count > 0`이면 작은 `코멘트 N` 표시(볼 수 있는 개수).
- testid: `comment-section`, `comment-list`, `comment-item-<id>`, `comment-author-<id>`, `comment-date-<id>`, `comment-body-<id>`, `comment-input`, `comment-submit`, `comment-counter`, `comment-edit-<id>`, `comment-delete-<id>`, `comment-edit-input-<id>`, `comment-edit-save-<id>`, `comment-empty`, `comment-scope-note`, 목록 `task-comment-count-<task_id>`.

## E. 보충 (메인 세션, stage5_spec Q5-04~09)
- Q5-04: comment_id 일련번호 간격은 1차 허용(7단계 미결 사항에 기록).
- Q5-05: 삭제된 업무의 코멘트 PATCH·DELETE → 404 `COMMENT_NOT_FOUND`.
- Q5-06: 코멘트 created_at/updated_at은 앱 시계(`createApp`의 now — dev에서 FAKE_NOW 반영)로 기록해 자정 경계를 시험 가능하게 한다. created_date는 그 시각의 KST 날짜.
- Q5-08: 값이 같은 PATCH는 no-op(updated_at·수정됨 표시 불변).
- Q5-09: GET 응답 `scope`는 요청자 역할의 comment_view_scope 값.
- Q5-01(동명이인 표시)은 사용자 결정 대기 — 현재는 이름만.

## F. 조회 정책 변경 (사용자 결정, 2026-11-25 — **C5-02·C5-09와 E절 Q5-09를 대체**)

- **업무를 열람할 수 있는 모든 로그인 임직원(팀원·팀장·CFO)은 그 업무의 삭제되지 않은 코멘트 전체를 조회**한다. 원등록자와의 관계, 코멘트 작성자, 업무가 등록된 팀 페이지, 소속·직급은 조회 조건에서 제외. (타 부서 임직원은 결정 I-03에 따라 계정이 없으므로 별도 규칙 없음 — 생기더라도 같은 기준.)
- 서버: 코멘트 목록·`visible_count`·업무 응답의 `comment_count`에서 역할별 필터 제거 → 삭제되지 않은 코멘트 전체 건수. 기존 저장 데이터에 즉시 적용(마이그레이션 불필요, schema 7 유지).
- `capabilities.comment_view_scope`와 GET 응답 `scope`는 모든 역할에서 `"all"`. 권한 판정은 여전히 `server/permissions.js` 한 곳(`canViewComment` → 업무 열람 가능 여부만).
- 작성(모든 로그인 임직원)·수정·삭제(작성자 본인만, 403 `COMMENT_FORBIDDEN`)·중지 계정 403·미로그인 401은 기존 그대로. PATCH/DELETE의 404는 이제 없음·삭제됨·형식 오류에만 해당(조회 권한 밖 사유 없음) → 볼 수 있는 남의 코멘트는 403.
- 화면: 범위 안내 문구를 모든 역할 공통으로 바꾸거나 삭제(예: "이 업무의 모든 코멘트가 표시됩니다."). 목록·건수는 서버 값 그대로.
- 이전 쟁점 Q5-02(다른 팀 페이지 등록)·Q5-03(원등록자 팀 이동·중지·CFO 승진)은 이 공통 규칙으로 해소. Q5-04(id 간격 추정)도 숨김이 없어져 해소.
