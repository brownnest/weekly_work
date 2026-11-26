# 5단계 QA 보고서 · 업무별 코멘트

2026-11-25 · 작성 `qa-reviewer`(독립 검증, 제품 코드 수정 없음)

## 1. 검증 대상 · 환경

| 항목 | 내용 |
|---|---|
| 대상 | PRD 5단계(업무별 코멘트), 7단계 P02(·P01·W03·W04 관련분) |
| 기준 | `docs/api_contract_stage5.md`(A~E, E절 보충 포함), `docs/stage5_spec.md`(3.1~3.3 대조표, 4.2 세트 K, 4.3 소속 변경, S5-01~72), `PRD_stages.md` 5단계 |
| 빌드 | 커밋 전 작업 트리(HEAD `6b73c38` + 미추적 파일), schema_version 7 |
| 환경 | Windows 11, Node 24, headless Chrome(CDP), `AUTH_MODE=dev`, 가상 계정 11명(`data/virtual_employees.md`)만 사용 |
| 격리 | 3000 포트 서버·`data/app.db` 미사용(스크립트 시작·끝에 app.db 크기·mtime 비교 → 동일). API 3180·3181(같은 DB 두 프로세스)·3182(자정 경계)·3183(마이그레이션), 화면 3185·3186, CDP 9385. DB `qa/out/s5_api.db`, `qa/out/s5_ui.db`, `qa/out/s5_mig.db` |
| 소속 변경 | 저장소 밖 OS 임시 폴더(`%TEMP%\ww_s5_*`)에 가상 명단 사본 → `npm run seed -- <사본>`(DB_PATH=임시 DB 명시) → 기본 `npm run seed`로 원복. 사본은 실행 후 삭제 |
| 스크립트 | `qa/stage5_api.mjs`, `qa/stage5_ui.mjs` (신규) |

## 2. 결과 요약

- **5단계 신규 검증: 통과 95 · 실패 1 · 미검증 0** (API 67/67, 화면 28/29)
- 실패 1건은 저심각도 화면 계약 차이(D5-01, 409 시 `최신 불러오기` 버튼 없음). 조회 범위·권한·데이터 결함은 없음.
- `npm test`: 201/201 통과
- 기존 회귀 13개 스크립트: 기대값(schema_version 6 → 7) 4곳 갱신 후 **전부 통과**(아래 6절)

## 3. 인수 기준별 결과

### 3.1 조회 범위 전수 대조 (핵심)

세트 K(T1~T5, 코멘트 21건, 스펙 4.2 순서대로)를 만들고 **활성 계정 10명 × 업무 5개**를 비교했다. 기대값은 QA가 따로 구현한 판정식으로 계산했고, 먼저 스펙 4.2 기대표 40칸과 같은지 맞춰 봤다(일치).

| 비교 항목 | API (`stage5_api`) | 화면 (`stage5_ui`) |
|---|---|---|
| `GET /api/tasks/:id/comments` id 목록·오름차순·`visible_count`·`scope` | 50칸 일치 | 같은 계정 API 재호출 50칸 일치 |
| `GET /api/tasks/:id`의 `comment_count` | 50칸 일치 | — |
| `GET /api/teams/{2,3}/weekly` 항목 `comment_count` | 50칸 일치 | 팀 현황 `코멘트 N`(0이면 표시 없음) 50칸 일치 |
| 상세 `comment-item-<id>` 목록·제목 `코멘트 (N)`·범위 안내 | — | 50칸 일치 |
| 숨긴 코멘트 본문 노출 | 목록·상세·세 팀 주간 응답 전문 검색: 0건 | DOM 전체 + 해당 페이지 모든 `/api/` 응답 본문(CDP): 0건 |
| 수정·삭제 버튼 | `can_edit`·`can_delete` = 본인만 | 본인 코멘트에만 표시 |

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S5-01 | 원등록자는 T1 전체 | fin.member | API·화면 | 통과 | c1~c7, vc 7, scope own_or_created_task |
| S5-02 | 원등록자 아닌 같은 팀 팀원은 본인 것만 | fin.member2 | API·화면 | 통과 | [c2], 상세·주간 count 1, 화면 `코멘트 (1)` |
| S5-03 | 다른 팀원 / 코멘트 없는 팀원 | plan.member, gildong.fin | API·화면 | 통과 | [c3] / 빈 목록·count 0 |
| S5-04 | 원등록자와 같은 팀 팀장은 전체 | fin.leader | API·화면 | 통과 | 7건, scope own_or_team_creator_task |
| S5-05 | 다른 팀 팀장은 본인 것만 | plan.leader, law.leader | API·화면 | 통과 | [c5], [c6] |
| S5-06 | CFO 전체 | cfo | API·화면 | 통과 | 7/6/3/5, scope all |
| S5-07 | 기획팀원이 **재무팀 페이지**에 등록(T2) | plan.leader, fin.leader | API·화면 | 통과 | plan.leader d1~d6 / fin.leader [d4] |
| S5-08 | T2 팀원 | gildong.plan, fin.member | API·화면 | 통과 | [d2] / [d3] |
| S5-09 | 팀장이 원등록(T3) | fin.leader, plan.leader, fin.member2 | API·화면 | 통과 | e1~e3 / [e3] / 빈 목록 |
| S5-10 | T4 이동 전 | law.leader, law.member, plan.leader | API·화면 | 통과 | f1~f5 / f1~f5 / [f3] |
| S5-11 | **원등록자 소속 변경**(정준법 준법팀→기획팀), 재로그인 없이 | 10명 | API(서버 가동 중 seed)·화면 | 통과 | user_id 5 유지·team_id 1. plan.leader(새 팀 팀장) 전체, law.leader(이전 팀 팀장) [f2]만, law.member 전체, fin.leader 빈 목록. 이동 후 전수 40칸 일치. T4 team_id 3·created_by·status·version·updated_at 불변, 준법팀 현황에 계속 표시. 화면: 같은 브라우저 세션으로 plan.leader T4 [f3] → f1~f5, 준법팀 현황 `코멘트 5` |
| S5-12 | 기본 명단 원복 | law.leader, plan.leader | API·화면 | 통과 | 전체 / [f3], 전수 40칸 일치 |
| S5-13 | 화면 = API, 숨긴 코멘트 DOM·네트워크 없음, 역할별 범위 안내 | 10명 | 화면 | 통과 | 위 표. 안내 3종, 숨김 암시 문구 없음 |
| S5-14 | 볼 코멘트 0건 | law.member | 화면 | 통과 | "표시할 코멘트가 없습니다", `코멘트 (0)`, 입력란 보임 |
| 3.1 ⑨ | 원등록자 중지(team_id 유지) | fin.leader, plan.leader | API | 통과 | 같은 팀 팀장 전체 / 다른 팀 팀장 본인 것만 |

### 3.2 작성

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S5-20 | 세 역할 작성 | fin.member, plan.leader, cfo | API·화면 | 통과 | 201, 작성자 이름·등록일 자동 표시, 입력란 비움, 목록·제목 갱신, 요청 본문은 `{"body"}`뿐 |
| S5-21 | 본문에 created_by·이름·이메일·created_at·task_id·version 위조 | fin.member | API | 통과 | 작성자 fin.member(세션), 서버 시각, 경로의 T5, version 1 |
| S5-22 | 본문 경계 | fin.member | API·화면 | 통과 | 빈·공백만·1001자·이모지 1001개·`\u0007` `\u0000` `\u007F`·누락·비문자열 → 400 VALIDATION_ERROR fields.body. 한글 1000·이모지 1000·앞뒤 공백+1000·탭 → 201. 앞뒤 공백 제거·CRLF/CR→LF·NFD→NFC(정규화 뒤 길이). 화면 카운터 코드 포인트 기준(이모지 1000 → `1000 / 1000`), 1001자·공백만은 요청 없이 화면 오류·입력 보존, 제어 문자는 서버 문구 표시 |
| S5-23 | 작성중·확정·Drop·다른 팀 업무 | plan.member | API | 통과 | 모두 201 |
| S5-24 | 코멘트가 업무 상태·버전 불변 | fin.member2, fin.member | API·화면 | 통과 | 작성·수정·삭제·원등록자 작성 매 단계 status·version·updated_by/at·confirmed_by/at 동일. 화면 상세(즉시·새로고침)·현황 녹색 `확정` 유지. 이후 fin.member2가 원래 version으로 업무 PATCH 200(409 아님) |
| S5-25 | 중지 계정 | stopped.member | API·화면 | 통과 | 로그인 403 ACCOUNT_INACTIVE. 사본으로 사용 반영→로그인→기본 명단(중지) 재반영 → 기존 세션 POST·GET·PATCH 401, 코멘트 미생성. 화면은 등록 클릭 시 로그인 화면으로 |
| S5-26 | 미로그인 4개 엔드포인트 | — | API | 통과 | 모두 401 |
| S5-27 | XSS·줄바꿈 | fin.member | API·화면 | 통과 | `<script>`·`<b>`·`<img onerror>` 글자 그대로(자식 요소 0, img 미생성, 대화상자 0), pre-wrap 3줄 |

### 3.3 수정·삭제

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S5-30 | 본인 수정 | fin.member2 | API·화면 | 통과 | version 2, updated_at(+09:00), `· 수정됨`, 등록일 유지 |
| S5-31 | no-op | fin.member2 | API | 통과 | 앞뒤 공백만 다른 본문 → version·updated_at 불변 |
| S5-32 | 같은 팀 팀장이 남의 코멘트 | fin.leader | API·화면 | 통과 | PATCH·DELETE 403 COMMENT_FORBIDDEN, 화면 c2에 버튼 없음(본인 c4만) |
| S5-33 | CFO가 남의 코멘트 | cfo | API | 통과 | 403 COMMENT_FORBIDDEN |
| S5-34 | 업무 원등록자가 남의 코멘트 | fin.member | API | 통과 | 403 |
| S5-35 | 볼 수 없음 / 없음 / 형식 오류 | plan.leader 외 | API | 통과 | 6건 모두 404 COMMENT_NOT_FOUND, 응답 본문 바이트 동일. 범위 밖이면 version 누락이어도 404가 먼저 |
| S5-36 | 두 탭 409 | fin.member2 | API·화면 | **부분 통과** | API 409 + error.current 정상. 화면: 입력 보존·안내·최신 본문 표시 정상. **`최신 불러오기` 버튼 없음 → D5-01** |
| S5-37 | 처리 순서 | fin.leader, fin.member2 | API | 통과 | 403(version 검사보다 먼저) → 409(본문 400보다 먼저) → version 누락·형식 400 → 본문 400 |
| S5-38 | 화면 삭제 | fin.member2 | API·화면 | 통과 | 화면 안 `<dialog>`, 브라우저 confirm 0, 204, 네 계정 응답에서 사라지고 count 1 감소, deleted_by·deleted_at 기록, 재삭제·PATCH 404 |
| S5-39 | DELETE version | fin.member2 | API | 통과 | 누락 400 / 형식 400 / 낡은 version 409 |
| S5-40 | 중지 뒤 코멘트 유지 | fin.member | API | 통과 | 이름 `서중지`로 계속 표시, 재로그인 403 |
| C5-07 동시 | 같은 DB 서버 2개 프로세스 | fin.member2 | API | 통과 | 동시 PATCH 25회 매번 200+409, 동시 DELETE 25회 매번 204 하나 |
| B | 작성자 불변 | — | DB | 통과 | `UPDATE task_comments SET created_by` → 트리거가 거부 |

### 3.4 업무 삭제·존재 숨김·KST·회귀

| ID | 시나리오 | 계정 | 방법 | 결과 | 근거 |
|---|---|---|---|---|---|
| S5-50 | 업무 삭제 후 | fin.member, cfo | API·화면 | 통과 | GET·POST 404 TASK_NOT_FOUND(CFO 포함), 목록에서 빠짐, 상세는 기존 '없는 업무' 화면(코멘트 영역 없음). 상세를 연 채 삭제되면 등록 시 안내·입력 보존 |
| S5-51 | 삭제된 업무에 남은 코멘트 PATCH·DELETE | fin.member2 | API | 통과 | 404 COMMENT_NOT_FOUND(Q5-05) |
| S5-52 | 없는·형식 오류 task_id | fin.member | API | 통과 | 999999·abc·0·1.5 → 404 TASK_NOT_FOUND. 없는 업무 + 빈 본문도 404가 먼저 |
| S5-53 | 개수·필드 비노출 | law.member, fin.member2 | API·화면 | 통과 | 상세·주간 항목의 코멘트 관련 필드는 `comment_count`뿐. GET 키는 comments·scope·task_id·visible_count뿐 |
| S5-60 | KST 자정 경계 | fin.member | API | 통과 | 같은 DB에 FAKE_NOW 서버를 바꿔 띄움: 23:59:59 KST → `2026-11-25`(DB 14:59:59Z), 00:00:00 KST → `2026-11-26`(DB 15:00:00Z), created_at `+09:00` |
| S5-61 | 브라우저 시간대 무관 | fin.member | 화면 | 통과 | LA·UTC·서울 모두 `2026-11-25`/`2026-11-26` |
| S5-62 | 다음 날 수정 | fin.member | API·화면 | 통과 | 등록일 11-25 유지, updated_at 11-26T00:00:00+09:00, `· 수정됨` |
| S5-70 | 실적 생성·이월 시 비복사 | fin.member | API | 통과 | 새 항목 0건(CFO 기준), 원본 2건 유지 |
| S5-71 | v6 → v7 자동 마이그레이션 | — | API·DB | 통과 | 4단계 코드가 만든 v6 DB(업무 407·이월 키 111) → schema 7, users·weekly_tasks·sessions 전체 해시 동일, task_comments 0건, 로그 `6 -> 7`. 마이그레이션된 DB에서 코멘트 201·count 1. (실패 시 원상태는 `npm test` migration 테스트로 확인됨) |
| S5-72 | 회귀 | — | 실행 | 통과 | 6절 |
| 모바일 390 | 상세·편집 중·삭제 대화·현황 | fin.member | 화면 | 통과 | 가로 스크롤 0, 요소 겹침 0, 화면 밖 요소 0 |
| 공통 | alert/confirm/prompt · 스크립트 예외 | — | 화면 | 통과 | 실행 전체에서 0건 / 0건 |

## 4. 결함

### D5-01 409 충돌 시 `최신 불러오기` 버튼 없음 (저심각도 · `frontend-developer`)

- 근거: 계약 D절 "409 시 안내와 최신 불러오기, 입력 보존", 스펙 S5-36 "`최신 불러오기`를 누를 때만 덮어씀".
- 재현: `fin.member2`로 로그인 → 확정 업무 T1 상세 → 본인 코멘트 `수정` → 입력 변경 → (다른 탭 또는 API로 같은 코멘트를 먼저 저장) → 화면 `저장`.
- 기대: 입력 보존 + 안내 + `최신 불러오기` 버튼. 누를 때만 입력란을 최신 본문으로 바꿈.
- 실제: 입력 보존·안내·`최신 내용:` 상자에 최신 본문 표시는 정상. 버튼은 `저장`·`취소`뿐이라 최신 본문을 입력란에 가져올 수단이 없다. 화면이 version을 조용히 최신으로 바꿔 두어서, 다시 `저장`하면 다른 탭의 수정을 확인 조작 없이 덮어쓴다(`qa/out/s5_ui_s5_36_conflict.png`, DB: 탭 A version 3 → 화면 재저장으로 version 4 덮어씀). 안내 문구가 있어 데이터 유실 위험은 낮다.
- 처리: 버튼 추가 또는 계약·스펙 문구를 현재 동작(최신 본문 자동 표시, 다시 저장하면 덮어씀)으로 고칠지 메인 세션이 정한다.

### 관찰(결함 아님, 기록)

- O5-1 (Q5-01 사용자 결정 대기): 화면은 작성자 이름만 보여서 홍길동(재무)·홍길동(기획) 코멘트를 화면에서 구분할 수 없다. 응답에는 `org_label`이 있다.
- O5-2 (dev 전용): FAKE_NOW를 켜면 코멘트 등록일은 FAKE_NOW 기준인데 업무의 등록·확정 시각은 실제 시계 기준이라 같은 상세 화면에 날짜가 섞여 보인다(예: 업무 등록 2026-11-25, 코멘트 2026-11-24). 운영에는 영향 없음.
- O5-3 (Q5-04 수용됨): comment_id가 일련번호라 id 간격으로 숨긴 코멘트 수를 추정할 수 있다. 7단계 미결 사항에 기록돼 있어야 한다.
- O5-4: 서버를 끄지 않고 `npm run seed -- <사본>`을 실행해도 다음 요청부터 새 소속이 반영됐다(세션·캐시에 소속을 저장하지 않음).

## 5. 미검증

없음. (S5-36의 '두 탭'은 화면 1개 + 같은 사용자 API 요청으로 대신했다. 서버 입장에서는 같은 동작이다.)

## 6. 회귀

| 스크립트 | 결과 | 비고 |
|---|---|---|
| `npm test` | 201/201 | |
| stage1_api / stage1_roster / stage1_ui | 79 / 61 / 74 통과 | |
| stage2_api / stage2_ui | 204 / 125 통과 | |
| stage3_api / stage3_ui | 183 / 102 통과 | |
| stage3b_api | 80 통과 | 기대값 갱신 2곳: schema_version 6 → 7, 구 DB 오류 문구 '필요 6' → '필요 7' |
| stage3b_ui / stage3b_addchg_ui | 71 / 44 통과 | |
| stage4_api | 132 통과 | 기대값 갱신 2곳: schema_version 6 → 7, v5 DB 마이그레이션 결과 6 → 7(v5→v6→v7 연속) |
| stage4_ui | 82 통과 | |
| layout_after_check | 146 통과 | 사이드바 세 팀 링크만(3.5단계 결정) 정상 |
| stage1_git_leak_check | 실제 명단 이름·이메일·도메인 0건 | |

로그: `qa/out/s5_regress/*.log`, `summary.txt`.

## 7. 산출물

- 스크립트: `qa/stage5_api.mjs`, `qa/stage5_ui.mjs`
- 결과: `qa/out/s5_api_results.json`, `qa/out/s5_api_matrix.json`(계정×업무 대조 원본), `qa/out/s5_ui_results.json`, `qa/out/s5_ui_matrix.json`, `qa/out/s5_npm_test.log`
- v6 원본 사본: `qa/out/s5_v6src/s4_api.db`(stage4_api 재실행 전 보존)
- 스크린샷(`qa/out/`): `s5_ui_detail_fin_member2_T1.png`(본인 것 1건), `s5_ui_detail_fin_leader_T1.png`(전체), `s5_ui_detail_plan_leader_T2.png`(타 팀 페이지 등록 업무 전체), `s5_ui_detail_cfo_T1.png`, `s5_ui_team2_law_member.png` / `s5_ui_team2_fin_member2.png` / `s5_ui_team2_cfo.png`(현황 `코멘트 N` 차이), `s5_ui_s5_14_law_member_T1_empty.png`, `s5_ui_s5_20_cfo_after_submit.png`, `s5_ui_s5_22_counter_over.png`, `s5_ui_s5_27_xss_literal.png`, `s5_ui_s5_24_team2_confirmed_green.png`, `s5_ui_s5_36_conflict.png`, `s5_ui_s5_38_delete_dialog.png`, `s5_ui_s5_61_kst_boundary_LA.png`, `s5_ui_s5_11_moved_plan_leader_T4.png`, `s5_ui_s5_11_moved_plan_leader_team3.png`, `s5_ui_s5_11_moved_law_leader_T4.png`, `s5_ui_s5_50_deleted_task.png`, `s5_ui_s5_mobile390_detail.png`, `s5_ui_s5_mobile390_editing.png`, `s5_ui_s5_mobile390_delete_dialog.png`, `s5_ui_s5_mobile390_team2.png`

## 8. 판단

- 5단계 조회 범위·권한·데이터 요구(P02 서버·화면, 소속 변경 포함)는 모두 충족했다. 남은 것은 저심각도 화면 차이 D5-01 하나이고, 메인 세션 결정에 따라 고치거나 문서를 고치면 된다. **6단계 진행 가능**하다고 판단한다(D5-01은 병행 처리).
- 회사 서버 이전은 7단계 인수 기준 전체 통과 전이라 권고하지 않는다.

## 9. 재검증 (2026-11-25, D5-01 수정 후)

수정 내용(개발자 보고): `public/js/app.js` — 409가 나도 편집 중인 version은 그대로 두고, `최신 불러오기`(testid `comment-reload-latest-<id>`)를 눌러야 최신 본문·version으로 바뀐다. 1차와 같은 조건(PORT 3185, `qa/out/s5_ui.db` 매번 초기화, FAKE_NOW 2026-11-24T10:00+09:00, CDP 9385, 세트 K)으로 다시 검증했다.

`qa/stage5_ui.mjs` S5-36 기대값 갱신: 1차의 '버튼 없이 다시 저장하면 version 4' 대신 아래 세 단계를 확인한다.

| 확인 | 결과 | 근거 |
|---|---|---|
| 409 안내에 `최신 불러오기` 버튼 있음 | 통과 | 버튼: 최신 불러오기·저장·취소 |
| 버튼을 누르기 전에 다시 저장 → PATCH 1회가 다시 409, DB(탭 A·version 3) 그대로, 입력 보존, 안내·버튼 계속 표시 | 통과 | `{"patches":1,"db":{"body":"탭 A가 먼저 저장","version":3}}` |
| `최신 불러오기` 클릭 → 입력란이 최신 본문(탭 A)으로 바뀌고 안내 사라짐. 이 조작만으로는 저장 안 됨(DB version 3) | 통과 | `qa/out/s5_ui_s5_36_after_reload_latest.png` |
| 다시 입력하고 저장 → 200, version 4 | 통과 | `{"body":"탭 B 입력(보존돼야 함)","version":4}` |

**D5-01 해결.** 재검증 결과(로그 `qa/out/s5_recheck/`):

| 대상 | 결과 |
|---|---|
| stage5_ui | 31/31 (1차 28/29 → 체크 2개 추가) |
| stage5_api | 67/67 |
| stage1_ui / stage2_ui / stage3_ui | 74 / 125 / 102 통과 |
| stage3b_ui / stage3b_addchg_ui / stage4_ui | 71 / 44 / 82 통과 |
| layout_after_check | 146 통과 |
| `npm test` | 201/201 |

3000 포트 서버와 `data/app.db`는 쓰지 않았다(스크립트 안전 체크 통과).

**최종 판단:** 5단계 신규 검증 통과 98 · 실패 0 · 미검증 0. 5단계 인수 완료, 6단계 진행 가능. 회사 서버 이전은 7단계 인수 기준 전체 통과 전이라 권고하지 않는다.

## 10. 조회 정책 변경 재검증 (2026-11-25, 계약 F절)

### 10.1 대상 · 환경

- 기준: `docs/api_contract_stage5.md` F절(C5-02·C5-09·Q5-09 대체), `docs/stage5_spec.md` 갱신본(4.2 기대표 "활성 10계정 모두 같음", S5-01~16·35·38·41·53·73), PRD 5단계 완료 조건·7단계 P02.
- 코드: 커밋 전 작업 트리(HEAD 6b73c38 + 미커밋). 서버 `server/permissions.js`·`server/comments.js`(15:03 수정), 화면 `public/js/app.js`·`format.js`(15:03 수정). Node v24.15.0, Windows 11, headless Chrome(CDP 9385).
- 서버: API PORT 3180/3181(동시성)/3182(자정)/3183(v6 마이그레이션)/**3187(정책 변경 전 v7 DB)**, 화면 PORT 3185/3186/**3188(정책 변경 전 v7 DB)**. DB는 모두 `qa/out/` 임시 DB(매 실행 초기화). 3000 포트·`data/app.db` 미사용(각 스크립트 안전 체크: 크기·mtime 동일). FAKE_NOW 2026-11-24T10:00+09:00. 가상 계정만, 명단 사본은 OS 임시 폴더에 만들고 끝나면 삭제.
- **정책 변경 전 v7 DB**: 이전 구현(역할별 필터)으로 14:29에 만든 `qa/out/s5_api.db`·`s5_ui.db`를 서버 수정 확인 직후·재실행 전에 `qa/out/s5_policy_v7src/`로 보존(당시 결과표 `s5_api_matrix.json` 포함 — T1 건수가 계정별 7/1/0/7/1/0/1/0/1/7로 달랐음). 시험은 사본(`s5_policy_oldv7_api.db`, `s5_policy_oldv7_ui.db`)으로만 했다.

### 10.2 QA 스크립트 갱신 (제품 코드 수정 없음)

| 파일 | 갱신 |
|---|---|
| `qa/stage5_api.mjs` | 판정식 = 활성 계정 전체, 4.2 기대표 갱신, `scope`·`comment_view_scope` 모두 `all`, S5-02~12 새 기대, S5-35 c4 → 403(없는 id·형식 오류만 404), 이전 '범위 밖' 조합(version 누락 포함) → 403, ⑨ 두 팀장 모두 전체. 추가: S5-15(API), S5-16, 남의 코멘트 전수 PATCH/DELETE 403 + DB 불변, S5-38 7계정 동시 감소, S5-41, S5-73 |
| `qa/stage5_ui.mjs` | 범위 안내 = 공통 문구 1종, 전수 50칸 기대 갱신, S5-14 대상 T5, S5-24 목록 `코멘트 8`, S5-11/12 화면 새 기대. 추가: S5-15 화면(4계정·T2·작성자/등록일·삭제 후 감소·원등록자 이동·중지·원복), S5-73 화면 |
| `qa/stage1_api.mjs` | PRD 권한표 기대 `comment_view_scope` 팀원·팀장 `own_or_*` → `all` |

### 10.3 결과 요약

**stage5_api 72/72, stage5_ui 38/38 통과.** 10.5 인수 기준 표 기준: 통과 14 · 실패 0 · 미검증 1(타 부서 임직원).

### 10.4 계정별 결과 (S5-15 핵심 시나리오)

세트 K: T1 = `fin.member` 원등록·재무팀 페이지·확정, 코멘트 c1~c7(7명 각각 작성). T2 = `plan.member`(기획팀)가 **재무팀 페이지**에 등록, d1~d6.

| 계정 | 관계 | API 목록 T1 / T2 (`visible_count`, `scope`) | 업무 단건·주간 목록 `comment_count` T1 / T2 | 화면 상세 목록 · 제목 | 화면 현황 `코멘트 N` | 남의 코멘트 수정·삭제 |
|---|---|---|---|---|---|---|
| `fin.member` | T1 원등록자 | 7 / 6, `all` | 7·7 / 6·6 | c1~c7 · `코멘트 (7)`, T2 6건 | 코멘트 7 / 6 | 403 `COMMENT_FORBIDDEN`(c3 등), 버튼은 c1에만 |
| `fin.member2` | 같은 팀 동료 | 7 / 6, `all` | 7·7 / 6·6 | 동일 | 코멘트 7 / 6 | 403, 버튼은 c2에만 |
| `plan.leader` | 다른 팀 팀장 | 7 / 6, `all` | 7·7 / 6·6 | 동일(작성자 7명 이름·등록일 2026-11-24) | 코멘트 7 / 6 | 403(c4 등), 버튼은 c5에만 |
| `cfo` | CFO | 7 / 6, `all` | 7·7 / 6·6 | 동일 | 코멘트 7 / 6 | 403(c1 등), 버튼은 c7에만 |

- comment_id 목록·순서·작성자가 네 계정에서 완전히 같다. 나머지 활성 6계정 포함 **10계정 × T1~T5 전수(API 50칸, 화면 50칸 + 현황)** 모두 일치.
- c2 삭제(`fin.member2`, 화면 대화 → 204): 네 계정 상세에서 c2 사라짐, 모두 `코멘트 (7)`·현황 `코멘트 7`·API 7(8→7). API로는 7계정이 같은 건수로 1 감소. 재삭제·PATCH 404.
- 원등록자 소속 변경(명단 사본으로 김재무 → 기획팀): 네 계정 T1 상세·재무팀 현황 7건 그대로. 정준법(T4 원등록자) 이동·원복도 10계정 전수 불변(f1~f6).
- 원등록자 중지(명단 사본으로 김재무 중지): 동료·다른 팀 팀장·CFO 모두 7건 그대로, 작성자 이름 `김재무` 유지, 김재무 로그인 403. 원복 후 동일(S5-41).
- 남의 코멘트 변경 거부: 6계정(원등록자·동료·다른 팀 팀장·같은 팀 팀장·준법팀장·CFO)이 세트 K의 남의 코멘트 전부에 현재 version으로 PATCH·DELETE → **전부 403 `COMMENT_FORBIDDEN`, `task_comments` 전체 불변**. version 누락이어도 403이 먼저(이전 '범위 밖 404' 없어짐). 없는 id·형식 오류만 404.
- 작성: 팀원·팀장·CFO 201, 본문의 created_by·이름·이메일·시각 무시(S5-21). 미로그인 4개 엔드포인트 401. 중지 계정 로그인 403 `ACCOUNT_INACTIVE`, 중지 반영 후 기존 세션 요청 401(세션 삭제, 계약상 401 또는 403 허용) · 코멘트 생성 없음.
- S5-16: `GET /api/me` `capabilities.comment_view_scope`와 GET 응답 `scope`가 팀원·팀장·CFO 모두 `all`. 화면 안내는 모든 역할 "이 업무의 모든 코멘트가 표시됩니다." 1종.
- **S5-73**: 정책 변경 전 구현이 만든 schema 7 DB 사본을 그대로 기동 → 마이그레이션 로그 없음, schema 7 유지, 활성 10계정 × 코멘트 있는 업무 9건 = 90칸 모두 DB의 삭제되지 않은 코멘트 전체와 일치(`visible_count`·`comment_count` 포함, `scope` all). 화면 사본에서도 5계정이 8건 업무를 상세 `코멘트 (8)`·현황 `코멘트 8`로 같게 봄.

### 10.5 인수 기준별 결과

| ID | 시나리오 | 계정 | 확인 | 결과 |
|---|---|---|---|---|
| S5-01~10 | 세트 K 전수 조회 | 활성 10 | API | 통과 |
| S5-11·12 | T4 원등록자 이동·원복 | 10 / 4 | API·화면 | 통과 |
| S5-13 | 상세·현황 전수 | 활성 10 | 화면 | 통과 |
| S5-14(변경) | T5 0건 | law.member | 화면 | 통과 |
| S5-15 | 4계정 동일 + 삭제 감소 + 원등록자 이동·중지 | 원등록자·동료·타팀 팀장·CFO | API·화면 | 통과 |
| S5-16 | scope all | 팀원·팀장·CFO | API·화면 | 통과 |
| S5-20·21 | 작성·위조 필드 무시 | 3역할 | API·화면 | 통과 |
| S5-25·26 | 중지 403·미로그인 401 | stopped / 없음 | API·화면 | 통과 |
| S5-32~35 | 남의 코멘트 403(변경: c4 403) | 팀장·CFO·원등록자 | API·화면(버튼 없음) | 통과 |
| C5-03/F | 남의 코멘트 전수 403·DB 불변 | 6계정 | API·DB | 통과 |
| S5-38 | 삭제 후 모든 계정 감소 | 7계정 / 4계정 | API·화면 | 통과 |
| S5-40·41 | 작성자·원등록자 중지 후 조회 | 다수 | API·화면 | 통과 |
| S5-53 | 주간 목록 comment_count | law.member·fin.member2 | API·화면 | 통과 |
| S5-73 | 정책 변경 전 v7 DB 즉시 적용 | 10 / 5 | API·화면 | 통과 |
| (타 부서) | 타 부서 임직원 조회 | — | — | **미검증**: 결정 I-03으로 타 부서 계정이 없어 시험 대상 없음 |

### 10.6 결함

없음. (관찰, 결함 아님) 업무 상세의 `등록 시각`은 FAKE_NOW가 아닌 실제 시각(예: 2026-11-25 15:12)이고 코멘트 등록일은 FAKE_NOW(2026-11-24)라 dev 화면에서 둘이 어긋나 보일 수 있다. 4단계 이전부터의 동작이며 이번 범위 밖.

### 10.7 회귀 (같은 작업 트리, 순차 실행, 로그 `qa/out/s5_policy_reg_*.log`)

| 대상 | 결과 |
|---|---|
| `npm test` | 201/201 (`qa/out/s5_policy_npm_test.log`) |
| stage1_api / stage1_roster / stage1_ui | 79 / 61 / 74 통과 |
| stage2_api / stage2_ui | 204 / 125 통과 |
| stage3_api / stage3_ui | 183 / 102 통과 |
| stage3b_api / stage3b_ui / stage3b_addchg_ui | 80 / 71 / 44 통과 (addchg는 일괄 실행 중 셸이 127로 기동 실패해 단독 재실행, 출력 없이 끝났던 것으로 스크립트 실패 아님) |
| stage4_api / stage4_ui | 132 / 82 통과 |
| layout_after_check | 146 통과 |

### 10.8 스크린샷 (`qa/out/`)

`s5_ui_s5_15_fin_member_T1.png`, `s5_ui_s5_15_fin_member2_T1.png`, `s5_ui_s5_15_plan_leader_T1.png`, `s5_ui_s5_15_cfo_T1.png`, `s5_ui_s5_15_cfo_T2_other_team_page.png`, `s5_ui_s5_15_cfo_team2.png`, `s5_ui_s5_15_after_delete_plan_leader_T1.png`, `s5_ui_s5_15_creator_moved_plan_leader_T1.png`, `s5_ui_s5_15_creator_stopped_plan_leader_T1.png`, `s5_ui_s5_15_creator_restored_plan_leader_T1.png`, `s5_ui_s5_73_oldv7_fin_member2.png`, `s5_ui_s5_14_law_member_T5_empty.png`, `s5_ui_s5_11_moved_*`. 결과 JSON: `s5_api_results.json`, `s5_api_matrix.json`, `s5_ui_results.json`, `s5_ui_matrix.json`.

### 10.9 판단

조회 정책 변경(F절)은 서버 응답(목록·`visible_count`·`scope`·`comment_count`)과 화면(상세 목록·제목·현황 건수·공통 안내)에서 모든 역할·관계·등록 팀 페이지·원등록자 이동/중지 조건에서 같게 동작하고, 기존 v7 데이터에도 즉시 적용된다. 남의 코멘트 수정·삭제 거부와 작성·중지·미로그인 규칙은 그대로다. **5단계 인수 유지, 6단계 진행 가능.** 회사 서버 이전은 7단계 인수 기준 전체 통과 전이라 권고하지 않는다.
