'use strict';
// PRD 1단계 권한표를 계산하는 단일 지점.
// 화면 표시(capabilities)와 이후 단계 서버 권한 검사 모두 이 모듈만 사용한다.

const ROLES = Object.freeze({
  member: { label: '본부 팀원', sourceLabel: '팀원' },
  leader: { label: '본부 팀장', sourceLabel: '팀장' },
  cfo: { label: 'CFO', sourceLabel: 'CFO' },
});
// 역할은 member/leader/cfo 세 가지다. 타 부서 직원은 접속하지 않으므로 계정을 만들지 않는다(결정 I-03).

// employee_list `앱 역할` 값 -> role 코드
const ROLE_BY_SOURCE_LABEL = Object.freeze(
  Object.fromEntries(Object.entries(ROLES).map(([code, r]) => [r.sourceLabel, code]))
);

const NO_CAPABILITIES = Object.freeze({
  task_view: false,
  task_edit_all_teams: false,
  task_confirm_own: false,
  comment_write: false,
  comment_edit_own: false,
  comment_view_scope: 'none',
  calendar_view: false,
  team_calendar_edit: false,
  cfo_calendar_edit: false,
});

// 권한표 (PRD_stages.md 1단계)
const CAPABILITIES_BY_ROLE = Object.freeze({
  member: Object.freeze({
    task_view: true,
    task_edit_all_teams: true,
    task_confirm_own: true,
    comment_write: true,
    comment_edit_own: true,
    // 5단계 F절(사용자 결정 2026-11-25): 업무를 열람할 수 있는 모든 로그인 임직원이 코멘트 전체 조회.
    comment_view_scope: 'all',
    calendar_view: true,
    team_calendar_edit: true,
    cfo_calendar_edit: false,
  }),
  leader: Object.freeze({
    task_view: true,
    task_edit_all_teams: true,
    task_confirm_own: true,
    comment_write: true,
    comment_edit_own: true,
    comment_view_scope: 'all', // 5단계 F절: 역할별 범위 없음(이전 own_or_team_creator_task 폐지)
    calendar_view: true,
    team_calendar_edit: true,
    cfo_calendar_edit: false,
  }),
  cfo: Object.freeze({
    task_view: true,
    task_edit_all_teams: false,
    task_confirm_own: false,
    comment_write: true,
    comment_edit_own: true,
    comment_view_scope: 'all',
    calendar_view: true,
    team_calendar_edit: false,
    cfo_calendar_edit: true,
  }),
});

/**
 * 사용자 행(users)으로 capabilities를 계산한다.
 * 비활성 계정이나 알 수 없는 역할은 아무 권한도 없다.
 */
function capabilitiesFor(user) {
  if (!user || !user.is_active) return { ...NO_CAPABILITIES };
  const caps = CAPABILITIES_BY_ROLE[user.role];
  return caps ? { ...caps } : { ...NO_CAPABILITIES };
}

// 서버 동작 이름 -> 권한표 항목. capabilities 응답(화면용)은 바꾸지 않고 서버 검사 이름만 추가한다.
// 3단계: 업무 등록·수정·삭제는 본부 팀원·팀장(전 팀, 다른 등록자 항목 포함). CFO·중지 계정은 불가.
const ACTION_ALIASES = Object.freeze({
  task_create: 'task_edit_all_teams',
  task_edit: 'task_edit_all_teams',
  task_delete: 'task_edit_all_teams',
  // 4단계(결정 D4-01): 실적 생성·이월·Drop = 업무 편집 권한. 원본의 확정 여부·등록자와 무관.
  task_to_actual: 'task_edit_all_teams',
  task_carry: 'task_edit_all_teams',
  task_drop: 'task_edit_all_teams',
});

/** 단일 권한 확인: can(user, 'team_calendar_edit'), can(user, 'task_edit') */
function can(user, capability) {
  const key = ACTION_ALIASES[capability] || capability;
  return capabilitiesFor(user)[key] === true;
}

/**
 * 원등록자 확정 권한(3.5단계, docs/api_contract_stage3b.md C절).
 * 확정·확정 해제(원등록자의 임시저장)는 원등록자 본인만 가능하다. 팀장·CFO·다른 사람은 예외 없이 불가.
 * 신원은 세션 user(users 행)의 user_id로만 판별한다.
 */
function canConfirmTask(user, task) {
  if (!user || !task) return false;
  return can(user, 'task_confirm_own') && task.created_by != null && task.created_by === user.user_id;
}

// ---- 5단계 코멘트 (docs/api_contract_stage5.md F절이 A절 C5-02·C5-09를 대체) ----
// 조회: 업무를 열람할 수 있는(task_view) 활성 로그인 사용자는 삭제되지 않은 업무의 삭제되지 않은 코멘트 전체를 본다.
// 원등록자와의 관계·코멘트 작성자·업무 등록 팀 페이지·소속·직급은 조회 조건이 아니다.
// - canViewComment(): 행 하나를 JS로 판정
// - commentVisibilitySql(): 같은 판정을 SQL WHERE 조각으로(목록·개수). 둘 다 아래 규칙표 한 곳에서 나온다.
const COMMENT_SCOPE_RULES = Object.freeze({
  none: Object.freeze([]),
  all: Object.freeze(['all']),
});

/** 현재 사용자의 코멘트 조회 범위 코드(none | all). 활성 로그인 사용자는 역할과 무관하게 all. */
function commentViewScope(user) {
  if (!can(user, 'task_view')) return 'none';
  const scope = capabilitiesFor(user).comment_view_scope;
  return Object.prototype.hasOwnProperty.call(COMMENT_SCOPE_RULES, scope) ? scope : 'none';
}

/**
 * 코멘트 하나를 볼 수 있는지 = 그 업무를 열람할 수 있는지(활성 로그인 사용자).
 * @param user 세션 users 행
 * @param comment { created_by } (삭제되지 않은 코멘트)
 * @param task 삭제되지 않은 업무(존재 여부만 사용)
 * 네 번째 인자(이전 creatorCurrentTeamId)는 더 이상 쓰지 않는다(호환을 위해 받기만 함).
 */
function canViewComment(user, comment, task) {
  if (!user || !comment || !task) return false;
  return COMMENT_SCOPE_RULES[commentViewScope(user)].includes('all');
}

/**
 * canViewComment와 같은 판정의 SQL WHERE 조각. 반환 { sql, params }.
 * 조회 가능하면 (1 = 1), 아니면 (1 = 0). 삭제 여부 조건은 호출 쪽 SQL이 붙인다.
 */
// eslint-disable-next-line no-unused-vars
function commentVisibilitySql(user, alias = {}) {
  const rules = user ? COMMENT_SCOPE_RULES[commentViewScope(user)] : [];
  return rules.includes('all') ? { sql: '(1 = 1)', params: [] } : { sql: '(1 = 0)', params: [] };
}

/** 코멘트 작성(C5-01): 로그인 임직원(팀원·팀장·CFO). 중지 계정 불가. */
function canWriteComment(user) {
  return can(user, 'comment_write');
}

/** 코멘트 수정·삭제(C5-03): 작성자 본인만. 팀장·CFO도 남의 코멘트 불가. */
function canEditComment(user, comment) {
  if (!user || !comment) return false;
  return can(user, 'comment_edit_own') && comment.created_by != null && comment.created_by === user.user_id;
}

// ---- 6단계 일정 (docs/api_contract_stage6.md C6-02) ----
// 팀 캘린더(team-N) = 팀원·팀장(전 팀, 다른 등록자 일정 포함) — team_calendar_edit
// CFO 캘린더(cfo) = CFO만 — cfo_calendar_edit
// 캘린더 목록의 can_edit와 일정 등록·수정·삭제 서버 검사가 모두 이 함수 하나를 쓴다.
// 캘린더 존재 여부(팀 id가 실제로 있는지)는 호출 쪽이 먼저 확인한다(404 CALENDAR_NOT_FOUND).
const TEAM_CALENDAR_RE = /^team-[1-9][0-9]{0,9}$/;
function canEditCalendar(user, calendarId) {
  if (!user || typeof calendarId !== 'string') return false;
  if (calendarId === 'cfo') return can(user, 'cfo_calendar_edit');
  if (TEAM_CALENDAR_RE.test(calendarId)) return can(user, 'team_calendar_edit');
  return false;
}

function roleLabel(role) {
  return ROLES[role] ? ROLES[role].label : null;
}

module.exports = {
  ROLES,
  ROLE_BY_SOURCE_LABEL,
  CAPABILITIES_BY_ROLE,
  ACTION_ALIASES,
  capabilitiesFor,
  can,
  canConfirmTask,
  COMMENT_SCOPE_RULES,
  commentViewScope,
  canViewComment,
  commentVisibilitySql,
  canWriteComment,
  canEditComment,
  canEditCalendar,
  roleLabel,
};
