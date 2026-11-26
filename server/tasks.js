'use strict';
// 3단계: 주간업무(실적·계획) 저장·수정·삭제. docs/api_contract_stage3.md B·C절.
// 3.5단계: 저장 시 원등록자 확정(action = draft | confirm). docs/api_contract_stage3b.md B·C·D절.
// 4단계: 실적 생성(to-actual)·이월·Drop·중복 방지. docs/api_contract_stage4.md.
// 4단계 G(2026-11-25 변경): 이월은 POST /api/tasks + carry_from_task_id(차주 계획 작성 화면)로만 한다.
//   후보 조회 GET /api/tasks/carry-candidates. 중복 방지 키 = 계보 키(carry_key) + 대상 주차.
// - 권한 판정은 permissions.js의 can()·canConfirmTask()만 사용한다.
// - 원등록자(created_by)·수정자(updated_by)·삭제자(deleted_by)는 세션 user_id로만 기록한다.
//   요청 본문의 created_by/updated_by/status/user 정보 등 허용되지 않은 필드는 무시한다.
const { can, canConfirmTask } = require('./permissions');
const { ApiError } = require('./errors');
const { nowIso, withTransaction } = require('./db');
const weeks = require('./weeks');

const KINDS = Object.freeze({ actual: '주간 실적', plan: '차주 계획' });
const DUE_LABELS = Object.freeze({ actual: '완료일', plan: '예정일' });
const STATUS_LABELS = Object.freeze({ draft: '작성중', confirmed: '확정' });
const TITLE_MAX = 100;
const CONTENT_MAX = 300;
// 수정 가능한 업무 입력 필드(4단계 '실제 변경 시 작성중 복귀' 판단에도 사용)
const EDITABLE_FIELDS = Object.freeze(['group_name', 'title', 'due_date', 'content']);

// 4단계 파생 동작. 대상 주차·종류는 원본(report_date R, kind)으로 정해진다(D4-02·D4-03).
const SOURCE_ACTION_LABELS = Object.freeze({ to_actual: '실적 생성', carry: '이월' });

/**
 * 파생 대상(순수 함수). 반환: { kind, report_date } | null(실적 생성은 plan 원본만).
 * - to_actual: plan(R) -> actual(R+7)
 * - carry: actual(R) -> plan(R), plan(R) -> plan(R+7)
 * 날짜 계산은 weeks.js(날짜 일수)로 하므로 월말·연말을 정확히 넘긴다.
 */
function deriveTarget(source, action) {
  const day = weeks.parseDate(source.report_date);
  if (day === null) return null;
  if (action === 'to_actual') {
    if (source.kind !== 'plan') return null;
    return { kind: 'actual', report_date: weeks.formatDate(day + 7) };
  }
  if (action === 'carry') {
    return { kind: 'plan', report_date: weeks.formatDate(source.kind === 'actual' ? day : day + 7) };
  }
  return null;
}

/**
 * 이월 계보 키(G3, 순수 함수). 원본(이월 출처) 행 -> 정수.
 * - 원본이 plan이면 원본 id
 * - 원본이 실적 생성(to_actual)으로 만든 actual이면 그 원본(원 계획) id
 * - 그 외 actual이면 원본 id
 * server/db.js stepV5toV6의 백필 SQL과 같은 규칙이다.
 */
function carryKeyOf(source) {
  if (source.kind !== 'plan' && source.source_action === 'to_actual' && source.source_task_id != null) {
    return source.source_task_id;
  }
  return source.task_id;
}

/** sqlite 오류가 실적 생성 유니크 인덱스(ux_weekly_tasks_to_actual) 위반인지 */
function isDerivedUniqueViolation(err) {
  return Boolean(err && /UNIQUE constraint failed: weekly_tasks\.source_task_id/.test(String(err.message)));
}

/** sqlite 오류가 이월 계보 유니크 인덱스(ux_weekly_tasks_carry) 위반인지 */
function isCarryUniqueViolation(err) {
  return Boolean(err && /UNIQUE constraint failed: weekly_tasks\.carry_key/.test(String(err.message)));
}

// 저장 동작: draft(임시저장, 기본) | confirm(저장 = 확정)
const ACTIONS = Object.freeze(['draft', 'confirm']);

const ID_RE = /^[1-9][0-9]{0,15}$/;
// 제어 문자: 업무명은 모두 금지, 주요 내용은 줄바꿈(\n)·탭(\t)만 허용
const TITLE_BAD_CHARS = /[\u0000-\u001F\u007F]/;
const CONTENT_BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/;

/** 유니코드 코드 포인트 수(이모지 한 개 = 1, 서로게이트 쌍을 1자로 셈) */
function codePointLength(s) {
  let n = 0;
  // eslint-disable-next-line no-unused-vars
  for (const _ of s) n += 1;
  return n;
}

/** CRLF·단독 CR을 LF로 정규화(NFC 정규화는 각 check 함수에서) */
function normalizeNewlines(s) {
  return s.replace(/\r\n?/g, '\n');
}

/** UTC ISO -> KST ISO('YYYY-MM-DDTHH:mm:ss+09:00'). null은 null. */
function toKstIso(iso) {
  if (iso == null) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + weeks.KST_OFFSET_MS).toISOString().slice(0, 19) + '+09:00';
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 본문이 JSON 객체인지 확인. 아니면 400 BAD_REQUEST. */
function requireJsonObject(req) {
  if (!isPlainObject(req.body)) {
    throw new ApiError(400, 'BAD_REQUEST', '요청 본문은 JSON 객체여야 합니다(Content-Type: application/json).');
  }
  return req.body;
}

// ---- 필드 검증(순수 함수). 반환: { value } | { error: 한국어 메시지 } ----

function checkTitle(v) {
  if (v === undefined || v === null) return { error: '업무명을 입력해 주세요.' };
  if (typeof v !== 'string') return { error: '업무명은 문자열이어야 합니다.' };
  const t = v.normalize('NFC').trim();
  if (t === '') return { error: '업무명을 입력해 주세요.' };
  if (/[\r\n]/.test(t)) return { error: '업무명은 한 줄로 입력해 주세요.' };
  if (TITLE_BAD_CHARS.test(t)) return { error: '업무명에 사용할 수 없는 제어 문자가 있습니다.' };
  const n = codePointLength(t);
  if (n > TITLE_MAX) return { error: `업무명은 ${TITLE_MAX}자 이하로 입력해 주세요. (현재 ${n}자)` };
  return { value: t };
}

function checkGroupName(v, team) {
  if (v === undefined || v === null || v === '') return { error: '그룹구분을 선택해 주세요.' };
  if (typeof v !== 'string') return { error: '그룹구분은 문자열이어야 합니다.' };
  v = v.normalize('NFC');
  if (!team.groups.includes(v)) {
    return { error: `그룹구분은 ${team.team_name}의 그룹(${team.groups.join(', ')}) 중에서 선택해 주세요.` };
  }
  return { value: v };
}

function checkDueDate(v, kind) {
  const label = DUE_LABELS[kind] || '날짜';
  if (v === undefined || v === null || v === '') return { value: null };
  if (typeof v !== 'string' || weeks.parseDate(v) === null) {
    return { error: `${label}은 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.` };
  }
  return { value: v };
}

function checkContent(v) {
  if (v === undefined || v === null) return { value: '' };
  if (typeof v !== 'string') return { error: '주요 내용은 문자열이어야 합니다.' };
  // NFC 정규화 + CRLF/CR -> LF. 앞뒤 공백·빈 줄은 그대로 둔다(업무명만 trim).
  const c = normalizeNewlines(v.normalize('NFC'));
  if (CONTENT_BAD_CHARS.test(c)) return { error: '주요 내용에 사용할 수 없는 제어 문자가 있습니다.' };
  const n = codePointLength(c);
  if (n > CONTENT_MAX) return { error: `주요 내용은 ${CONTENT_MAX}자 이하로 입력해 주세요. (현재 ${n}자)` };
  return { value: c };
}

function checkKind(v) {
  if (v === undefined || v === null || v === '') return { error: '구분(실적·계획)을 지정해 주세요.' };
  if (typeof v !== 'string' || !Object.prototype.hasOwnProperty.call(KINDS, v)) {
    return { error: '구분은 actual(주간 실적) 또는 plan(차주 계획)이어야 합니다.' };
  }
  return { value: v };
}

function checkReportDate(v) {
  if (v === undefined || v === null || v === '') return { error: '대상 주차(보고일)를 지정해 주세요.' };
  if (typeof v !== 'string') return { error: '보고일은 YYYY-MM-DD 형식이어야 합니다.' };
  const day = weeks.parseDate(v);
  if (day === null) return { error: '보고일은 YYYY-MM-DD 형식의 올바른 날짜여야 합니다.' };
  if (weeks.weekday(day) !== 5) return { error: '보고일은 금요일이어야 합니다.' };
  return { value: v };
}

/** 양의 정수(숫자). PATCH 본문 version 등. */
function checkPositiveInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

/**
 * 업무 입력 필드 중 실제로 바뀐 필드 이름 목록(EDITABLE_FIELDS 순서).
 * before: DB 행, after: 검증·정규화된 값(생략 필드는 before 값을 유지한 것으로 본다).
 * 4단계에서 '확정 후 실제 변경 시에만 작성중으로 복귀' 판단에 사용한다.
 */
function changedFields(before, after) {
  return EDITABLE_FIELDS.filter((f) => Object.prototype.hasOwnProperty.call(after, f) && (after[f] ?? null) !== (before[f] ?? null));
}

/** 본문 action 검사. 생략(undefined·null)은 draft. 그 외 값은 error. */
function checkAction(v) {
  if (v === undefined || v === null) return { value: 'draft' };
  if (typeof v !== 'string' || !ACTIONS.includes(v)) {
    return { error: 'action은 draft(임시저장) 또는 confirm(저장·확정)이어야 합니다.' };
  }
  return { value: v };
}

function validationError(fields) {
  return new ApiError(400, 'VALIDATION_ERROR', '입력값을 확인해 주세요.', { fields });
}

/**
 * 라우트 등록.
 * @param {import('express').Express} app
 * @param {object} deps
 * @param {import('node:sqlite').DatabaseSync} deps.db
 * @param {Function} deps.requireAuth
 * @param {() => object[]} deps.teamList  [{team_id, team_name, groups, default_group}]
 * @param {(u: object) => string} deps.orgLabel
 * @param {(taskId: number, user: object) => number} [deps.commentCount] 5단계: 현재 사용자가 볼 수 있는 코멘트 개수
 */
function registerTaskRoutes(app, { db, requireAuth, teamList, orgLabel, commentCount = () => 0 }) {
  const SELECT_TASK = `
    SELECT t.*, tm.team_name,
           cu.display_name AS c_name, cu.role AS c_role, cu.team_id AS c_team_id, ct.team_name AS c_team_name,
           uu.display_name AS u_name, uu.role AS u_role, uu.team_id AS u_team_id, ut.team_name AS u_team_name,
           fu.display_name AS f_name, fu.role AS f_role, fu.team_id AS f_team_id, ft.team_name AS f_team_name
      FROM weekly_tasks t
      JOIN teams tm ON tm.team_id = t.team_id
      JOIN users cu ON cu.user_id = t.created_by
      LEFT JOIN teams ct ON ct.team_id = cu.team_id
      LEFT JOIN users uu ON uu.user_id = t.updated_by
      LEFT JOIN teams ut ON ut.team_id = uu.team_id
      LEFT JOIN users fu ON fu.user_id = t.confirmed_by
      LEFT JOIN teams ft ON ft.team_id = fu.team_id`;

  const q = {
    activeById: db.prepare(`${SELECT_TASK} WHERE t.task_id = ? AND t.deleted_at IS NULL`),
    listWeek: db.prepare(
      `${SELECT_TASK} WHERE t.team_id = ? AND t.report_date = ? AND t.deleted_at IS NULL ORDER BY t.created_at, t.task_id`
    ),
    insert: db.prepare(
      `INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, due_date, content, status, version,
                                created_by, created_at, confirmed_by, confirmed_at, source_task_id, source_action, carry_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`
    ),
    // 이월 후보(G2): 본인이 최초 등록한 같은 팀 항목 중 actual(R)·plan(R-7), 삭제·Drop 제외. plan 먼저, created_at 순.
    carryCandidates: db.prepare(
      `SELECT task_id, team_id, report_date, kind, group_name, title, content, status, source_task_id, source_action
         FROM weekly_tasks
        WHERE team_id = ? AND created_by = ? AND deleted_at IS NULL AND is_dropped = 0
          AND ((kind = 'actual' AND report_date = ?) OR (kind = 'plan' AND report_date = ?))
        ORDER BY CASE kind WHEN 'plan' THEN 0 ELSE 1 END, created_at, task_id`
    ),
    activeCarry: db.prepare(
      `SELECT task_id, report_date, title FROM weekly_tasks
        WHERE carry_key = ? AND report_date = ? AND source_action = 'carry' AND deleted_at IS NULL
        ORDER BY created_at, task_id LIMIT 1`
    ),
    carrySourceById: db.prepare(
      `SELECT task_id, team_id, report_date, kind, created_by, is_dropped, source_task_id, source_action, deleted_at
         FROM weekly_tasks WHERE task_id = ?`
    ),
    // 4단계 파생 항목: 항상 작성중, 확정 이력·Drop 없음.
    insertDerived: db.prepare(
      `INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, due_date, content, status, version,
                                created_by, created_at, source_task_id, source_action)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?)`
    ),
    activeDerived: db.prepare(
      `SELECT task_id FROM weekly_tasks
        WHERE source_task_id = ? AND source_action = ? AND deleted_at IS NULL`
    ),
    derivedOf: db.prepare(
      `SELECT task_id, source_action, report_date, kind FROM weekly_tasks
        WHERE source_task_id = ? AND deleted_at IS NULL ORDER BY created_at, task_id`
    ),
    sourceById: db.prepare(
      `SELECT task_id, team_id, report_date, kind, title, deleted_at FROM weekly_tasks WHERE task_id = ?`
    ),
    // 조건부 UPDATE: 같은 version으로 동시에 들어온 요청 중 하나만 성공한다.
    // 입력 필드·상태·확정자·확정 시각을 한 문장(= 한 트랜잭션)으로 바꾼다. 일부만 반영되는 일이 없다.
    update: db.prepare(
      `UPDATE weekly_tasks
          SET group_name = ?, title = ?, due_date = ?, content = ?, is_dropped = ?,
              status = ?, confirmed_by = ?, confirmed_at = ?,
              updated_by = ?, updated_at = ?, version = version + 1
        WHERE task_id = ? AND version = ? AND deleted_at IS NULL`
    ),
    softDelete: db.prepare(
      `UPDATE weekly_tasks SET deleted_by = ?, deleted_at = ?, version = version + 1
        WHERE task_id = ? AND version = ? AND deleted_at IS NULL`
    ),
  };

  function person(userId, name, role, teamId, teamName) {
    if (userId == null) return null;
    return { user_id: userId, display_name: name, org_label: orgLabel({ role, team_id: teamId, team_name: teamName }) };
  }

  /** 원본 요약. 원본이 삭제됐으면 { task_id, deleted: true } (D4-07). */
  function sourceInfo(row) {
    if (row.source_task_id == null) return null;
    const s = q.sourceById.get(row.source_task_id);
    if (!s || s.deleted_at != null) return { task_id: row.source_task_id, deleted: true };
    return {
      task_id: s.task_id,
      team_id: s.team_id,
      report_date: s.report_date,
      kind: s.kind,
      kind_label: KINDS[s.kind],
      title: s.title,
      deleted: false,
    };
  }

  function toItem(row, user) {
    const derived = q.derivedOf.all(row.task_id).map((d) => ({
      task_id: d.task_id,
      action: d.source_action,
      action_label: SOURCE_ACTION_LABELS[d.source_action],
      report_date: d.report_date,
      kind: d.kind,
    }));
    const dropped = row.is_dropped === 1;
    const hasDerived = (action) => derived.some((d) => d.action === action);
    return {
      task_id: row.task_id,
      team_id: row.team_id,
      team_name: row.team_name,
      report_date: row.report_date,
      kind: row.kind,
      kind_label: KINDS[row.kind],
      group_name: row.group_name,
      title: row.title,
      due_date: row.due_date,
      due_date_label: DUE_LABELS[row.kind],
      content: row.content,
      content_length: codePointLength(row.content),
      status: row.status,
      status_label: STATUS_LABELS[row.status],
      confirmed_by: person(row.confirmed_by, row.f_name, row.f_role, row.f_team_id, row.f_team_name),
      confirmed_at: toKstIso(row.confirmed_at),
      version: row.version,
      created_by: person(row.created_by, row.c_name, row.c_role, row.c_team_id, row.c_team_name),
      created_at: toKstIso(row.created_at),
      updated_by: person(row.updated_by, row.u_name, row.u_role, row.u_team_id, row.u_team_name),
      updated_at: toKstIso(row.updated_at),
      can_edit: can(user, 'task_edit'),
      can_delete: can(user, 'task_delete'),
      can_confirm: canConfirmTask(user, row),
      is_dropped: dropped,
      source_action: row.source_action ?? null,
      source_action_label: row.source_action ? SOURCE_ACTION_LABELS[row.source_action] : null,
      source: sourceInfo(row),
      derived,
      // 화면 힌트(서버가 파생·PATCH 때 다시 검사)
      // can_carry는 G5로 제거(이월은 차주 계획 작성 화면에서만)
      can_to_actual: can(user, 'task_to_actual') && row.kind === 'plan' && !dropped && !hasDerived('to_actual'),
      can_drop: can(user, 'task_drop') && row.source_action === 'carry',
      // 5단계 C5-09: 현재 사용자가 볼 수 있는 코멘트 개수만(보이지 않는 코멘트의 존재·개수는 노출하지 않음)
      comment_count: commentCount(row.task_id, user),
    };
  }

  function notFound() {
    return new ApiError(404, 'TASK_NOT_FOUND', '업무를 찾을 수 없습니다.');
  }

  /** 경로의 task_id로 삭제되지 않은 업무 행. 형식 오류·없음·삭제됨은 404. */
  function loadActive(rawId) {
    if (!ID_RE.test(rawId)) throw notFound();
    const row = q.activeById.get(Number(rawId));
    if (!row) throw notFound();
    return row;
  }

  function requireCan(user, action) {
    if (!can(user, action)) {
      throw new ApiError(403, 'FORBIDDEN', '업무를 등록·수정·삭제할 권한이 없습니다. (본부 팀원·팀장만 가능)');
    }
  }

  function conflict(taskId, user) {
    const latest = q.activeById.get(taskId);
    if (!latest) return notFound(); // 그 사이 삭제됨
    return new ApiError(409, 'VERSION_CONFLICT', '다른 사용자가 먼저 수정했습니다. 최신 내용을 다시 불러온 뒤 수정해 주세요.', {
      current: toItem(latest, user),
    });
  }

  /** 팀 주간 화면의 items. kind별로 나눠 반환. */
  function weeklyItems(teamId, reportDate, user) {
    const rows = q.listWeek.all(teamId, reportDate);
    return {
      actual: rows.filter((r) => r.kind === 'actual').map((r) => toItem(r, user)),
      plan: rows.filter((r) => r.kind === 'plan').map((r) => toItem(r, user)),
    };
  }

  // ---- POST /api/tasks ----
  app.post('/api/tasks', requireAuth, (req, res) => {
    requireCan(req.user, 'task_create');
    const body = requireJsonObject(req);
    const fields = {};

    let team = null;
    if (body.team_id === undefined || body.team_id === null || body.team_id === '') {
      fields.team_id = '팀을 지정해 주세요.';
    } else if (!checkPositiveInt(body.team_id)) {
      fields.team_id = '팀 ID는 양의 정수여야 합니다.';
    } else {
      team = teamList().find((t) => t.team_id === body.team_id);
      if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '해당 팀을 찾을 수 없습니다.');
    }

    const out = {};
    const apply = (name, r) => {
      if (r.error) fields[name] = r.error;
      else out[name] = r.value;
    };
    apply('report_date', checkReportDate(body.report_date));
    apply('kind', checkKind(body.kind));
    if (team) apply('group_name', checkGroupName(body.group_name, team));
    apply('title', checkTitle(body.title));
    apply('due_date', checkDueDate(body.due_date, out.kind));
    apply('content', checkContent(body.content));
    apply('action', checkAction(body.action));
    // 4단계 G3: 이월 원본. 생략(undefined·null)이면 직접 입력. 형식 오류·kind≠plan은 400 fields.carry_from_task_id.
    const carryFrom = body.carry_from_task_id;
    const isCarry = carryFrom !== undefined && carryFrom !== null;
    if (isCarry) {
      if (!checkPositiveInt(carryFrom)) fields.carry_from_task_id = '이월할 업무 ID는 양의 정수여야 합니다.';
      else if (out.kind !== undefined && out.kind !== 'plan') fields.carry_from_task_id = '이월은 차주 계획 작성에서만 할 수 있습니다.';
    }
    if (Object.keys(fields).length) throw validationError(fields);

    // 등록자 = 세션 사용자 = 원등록자. confirm이면 확정 상태로 생성(확정자 = 본인).
    // 현재 권한표상 task_create 권한자는 모두 task_confirm_own도 있지만, 판정은 permissions로 한다.
    const confirm = out.action === 'confirm';
    if (confirm && !canConfirmTask(req.user, { created_by: req.user.user_id })) {
      throw new ApiError(403, 'CONFIRM_FORBIDDEN', '원등록자만 확정할 수 있습니다.');
    }
    const insertTask = (carry) => {
      const now = nowIso();
      const r = q.insert.run(
        team.team_id,
        out.report_date,
        out.kind,
        out.group_name,
        out.title,
        out.due_date,
        out.content,
        confirm ? 'confirmed' : 'draft',
        req.user.user_id,
        now,
        confirm ? req.user.user_id : null,
        confirm ? now : null,
        carry ? carry.source_task_id : null,
        carry ? 'carry' : null,
        carry ? carry.carry_key : null
      );
      return Number(r.lastInsertRowid);
    };

    if (!isCarry) {
      const row = q.activeById.get(insertTask(null));
      return res.status(201).json(toItem(row, req.user));
    }

    // ---- 이월 생성(G3). 입력 필드는 요청 본문 값(원본 내용을 강제 복사하지 않음) ----
    const src = checkCarrySource(carryFrom, req.user, team.team_id, out.report_date);
    const key = carryKeyOf(src);
    const duplicate = (existingId) => {
      const existing = existingId != null ? q.activeById.get(existingId) : null;
      return new ApiError(409, 'DUPLICATE_DERIVED', '이미 이월한 계획이 있습니다.', {
        existing: existing ? toItem(existing, req.user) : null,
      });
    };
    let newId;
    try {
      // 확인과 삽입을 한 트랜잭션(BEGIN IMMEDIATE)으로. 최종 보장은 부분 유니크 인덱스 ux_weekly_tasks_carry.
      newId = withTransaction(db, () => {
        checkCarrySource(carryFrom, req.user, team.team_id, out.report_date); // 다른 연결의 삭제·Drop 대비 재확인
        const ex = q.activeCarry.get(key, out.report_date);
        if (ex) throw duplicate(ex.task_id);
        return insertTask({ source_task_id: src.task_id, carry_key: key });
      });
    } catch (err) {
      if (isCarryUniqueViolation(err)) {
        const ex = q.activeCarry.get(key, out.report_date);
        throw duplicate(ex ? ex.task_id : null);
      }
      throw err;
    }
    res.status(201).json(toItem(q.activeById.get(newId), req.user));
  });

  /**
   * 이월 원본 검사(G3 순서). 통과하면 원본 행.
   * 404 CARRY_SOURCE_NOT_FOUND -> 403 CARRY_NOT_OWNER -> 400 CARRY_TEAM_MISMATCH -> 400 CARRY_WEEK_MISMATCH -> 409 TASK_DROPPED
   */
  function checkCarrySource(sourceId, user, teamId, reportDate) {
    const s = q.carrySourceById.get(sourceId);
    if (!s || s.deleted_at != null) {
      throw new ApiError(404, 'CARRY_SOURCE_NOT_FOUND', '이월할 전주 업무를 찾을 수 없습니다(삭제되었을 수 있습니다).');
    }
    if (s.created_by !== user.user_id) {
      throw new ApiError(403, 'CARRY_NOT_OWNER', '본인이 최초 등록한 업무만 이월할 수 있습니다.');
    }
    if (s.team_id !== teamId) {
      throw new ApiError(400, 'CARRY_TEAM_MISMATCH', '같은 팀의 업무만 이월할 수 있습니다.');
    }
    const target = deriveTarget(s, 'carry');
    if (!target || target.report_date !== reportDate) {
      throw new ApiError(400, 'CARRY_WEEK_MISMATCH', '바로 앞 주를 대상으로 한 업무만 이월할 수 있습니다.');
    }
    if (s.is_dropped === 1) {
      const cur = q.activeById.get(s.task_id);
      throw new ApiError(409, 'TASK_DROPPED', 'Drop된 업무는 이월할 수 없습니다.', { current: cur ? toItem(cur, user) : null });
    }
    return s;
  }

  // ---- GET /api/tasks/carry-candidates?team_id=T&report_date=R (4단계 G2) ----
  // '/api/tasks/:task_id'보다 먼저 등록해야 한다(경로 충돌 방지).
  // 순서: 403 FORBIDDEN -> 400 BAD_REQUEST(team_id 형식) -> 404 TEAM_NOT_FOUND -> 400 BAD_REQUEST(report_date 형식)
  //       -> 400 INVALID_REPORT_DATE(금요일 아님)
  app.get('/api/tasks/carry-candidates', requireAuth, (req, res) => {
    if (!can(req.user, 'task_carry')) {
      throw new ApiError(403, 'FORBIDDEN', '업무를 이월할 권한이 없습니다. (본부 팀원·팀장만 가능)');
    }
    const rawTeam = req.query.team_id;
    if (typeof rawTeam !== 'string' || !/^[1-9][0-9]{0,9}$/.test(rawTeam)) {
      throw new ApiError(400, 'BAD_REQUEST', 'team_id는 양의 정수여야 합니다.');
    }
    const team = teamList().find((t) => t.team_id === Number(rawTeam));
    if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', '해당 팀을 찾을 수 없습니다.');
    const rd = req.query.report_date;
    const day = typeof rd === 'string' ? weeks.parseDate(rd) : null;
    if (day === null) throw new ApiError(400, 'BAD_REQUEST', 'report_date는 YYYY-MM-DD 형식의 날짜여야 합니다.');
    if (weeks.weekday(day) !== 5) throw new ApiError(400, 'INVALID_REPORT_DATE', '보고일은 금요일이어야 합니다.');

    const rows = q.carryCandidates.all(team.team_id, req.user.user_id, rd, weeks.formatDate(day - 7));
    const items = rows.map((r) => {
      const ex = q.activeCarry.get(carryKeyOf(r), rd);
      return {
        task_id: r.task_id,
        kind: r.kind,
        kind_label: KINDS[r.kind],
        group_name: r.group_name,
        title: r.title,
        content: r.content,
        report_date: r.report_date,
        status: r.status,
        existing_carry: ex ? { task_id: ex.task_id, report_date: ex.report_date, title: ex.title } : null,
      };
    });
    res.json({ team_id: team.team_id, report_date: rd, items });
  });

  // ---- GET /api/tasks/:task_id ----
  app.get('/api/tasks/:task_id', requireAuth, (req, res) => {
    res.json(toItem(loadActive(req.params.task_id), req.user));
  });

  // ---- PATCH /api/tasks/:task_id ----
  // version 필수. 업무 입력 필드(group_name·title·due_date·content) 중 보낸 것만 바꾼다.
  // action: draft(기본, 임시저장) | confirm(저장 = 확정, 원등록자만). 결과표는 docs/api_contract_stage3b.md C절.
  // 바뀌는 것(필드·상태)이 없으면 저장하지 않는다(version·updated_by·updated_at 그대로, 200 + 현재 항목).
  app.patch('/api/tasks/:task_id', requireAuth, (req, res) => {
    requireCan(req.user, 'task_edit');
    const body = requireJsonObject(req);
    const row = loadActive(req.params.task_id);
    const team = teamList().find((t) => t.team_id === row.team_id);

    // 순서: 권한(403 FORBIDDEN) -> 존재(404) -> version 누락·형식/action 값(400)
    //       -> 확정 권한(403 CONFIRM_FORBIDDEN) -> version 불일치(409) -> 입력 검증(400)
    const pre = {};
    if (body.version === undefined || body.version === null) pre.version = '수정 기준 version이 필요합니다.';
    else if (!checkPositiveInt(body.version)) pre.version = 'version은 양의 정수여야 합니다.';
    const act = checkAction(body.action);
    if (act.error) pre.action = act.error;
    if (Object.keys(pre).length) throw validationError(pre);
    const action = act.value;
    const isCreator = canConfirmTask(req.user, row);
    if (action === 'confirm' && !isCreator) {
      throw new ApiError(403, 'CONFIRM_FORBIDDEN', '원등록자만 확정할 수 있습니다.');
    }
    if (body.version !== row.version) throw conflict(row.task_id, req.user);

    const fields = {};
    const out = {};
    const apply = (name, r) => {
      if (r.error) fields[name] = r.error;
      else out[name] = r.value;
    };
    if (body.group_name !== undefined) apply('group_name', checkGroupName(body.group_name, team));
    if (body.title !== undefined) apply('title', checkTitle(body.title));
    if (body.due_date !== undefined) apply('due_date', checkDueDate(body.due_date, row.kind));
    if (body.content !== undefined) apply('content', checkContent(body.content));
    // 4단계 Drop(D4-06): boolean만, true는 이월(carry) 파생 항목에만. 내용 변경으로 보고 3.5단계 상태 규칙 적용.
    if (body.is_dropped !== undefined) {
      if (typeof body.is_dropped !== 'boolean') fields.is_dropped = 'is_dropped는 true 또는 false여야 합니다.';
      else if (body.is_dropped && row.source_action !== 'carry') fields.is_dropped = 'Drop은 전주에서 이월된 업무에만 선택할 수 있습니다.';
      else if (!can(req.user, 'task_drop')) throw new ApiError(403, 'FORBIDDEN', '업무를 Drop할 권한이 없습니다.');
      else out.is_dropped = body.is_dropped ? 1 : 0;
    }
    if (Object.keys(fields).length) throw validationError(fields);

    const changed =
      changedFields(row, out).length > 0 || (out.is_dropped !== undefined && out.is_dropped !== row.is_dropped);
    let nextStatus;
    if (action === 'confirm') {
      // 원등록자(위에서 확인): 필드 변경이 없어도 확정. 이미 확정이고 변경도 없으면 no-op.
      nextStatus = 'confirmed';
      if (!changed && row.status === 'confirmed') return res.json(toItem(row, req.user));
    } else {
      // 임시저장: 원등록자는 필드 변경이 없어도 확정 -> 작성중으로 되돌린다.
      // 원등록자가 아니면 필드가 실제로 바뀔 때만 작성중으로(확정 해제), 아니면 no-op(상태 유지).
      nextStatus = 'draft';
      if (!changed && (row.status === 'draft' || !isCreator)) return res.json(toItem(row, req.user));
    }

    const now = nowIso();
    const next = { ...row, ...out };
    const confirm = nextStatus === 'confirmed';
    const r = q.update.run(
      next.group_name,
      next.title,
      next.due_date,
      next.content,
      next.is_dropped,
      nextStatus,
      confirm ? req.user.user_id : null,
      confirm ? now : null,
      req.user.user_id,
      now,
      row.task_id,
      body.version
    );
    if (r.changes !== 1) throw conflict(row.task_id, req.user);
    res.json(toItem(q.activeById.get(row.task_id), req.user));
  });

  // ---- POST /api/tasks/:task_id/to-actual (4단계) ----
  // 처리 순서(계약 C절): 403 FORBIDDEN -> 404 -> 400 INVALID_SOURCE_KIND -> 409 TASK_DROPPED -> 409 DUPLICATE_DERIVED
  // 새 항목: 작성중, created_by = 실행자, 원본 연결. 원본은 바꾸지 않는다. 코멘트·확정 이력·Drop은 복사하지 않는다.
  // (POST /api/tasks/:task_id/carry는 4단계 G1로 제거 — 알 수 없는 /api 경로로 404 NOT_FOUND)
  function deriveToActual(req, res) {
    const action = 'to_actual';
    if (!can(req.user, 'task_to_actual')) {
      throw new ApiError(403, 'FORBIDDEN', '실적을 생성할 권한이 없습니다. (본부 팀원·팀장만 가능)');
    }
    const row = loadActive(req.params.task_id);
    const target = deriveTarget(row, action);
    if (!target) {
      throw new ApiError(400, 'INVALID_SOURCE_KIND', '실적 생성은 차주 계획 항목에서만 할 수 있습니다.');
    }
    if (row.is_dropped === 1) {
      throw new ApiError(409, 'TASK_DROPPED', 'Drop된 업무는 실적을 생성할 수 없습니다.', { current: toItem(row, req.user) });
    }

    // 복사: group_name, title, due_date, content
    const dueDate = row.due_date;

    const duplicate = (existingId) => {
      const existing = existingId != null ? q.activeById.get(existingId) : null;
      return new ApiError(409, 'DUPLICATE_DERIVED', '이미 만들어진 항목이 있습니다.', {
        existing: existing ? toItem(existing, req.user) : null,
      });
    };

    let newId;
    try {
      // 확인과 삽입을 한 트랜잭션(BEGIN IMMEDIATE)으로. 최종 보장은 부분 유니크 인덱스.
      newId = withTransaction(db, () => {
        // 원본 삭제·Drop 확인과 삽입을 같은 트랜잭션에서 다시 확인(다른 연결의 변경 대비)
        const fresh = q.activeById.get(row.task_id);
        if (!fresh) throw notFound();
        if (fresh.is_dropped === 1) {
          throw new ApiError(409, 'TASK_DROPPED', 'Drop된 업무는 실적을 생성할 수 없습니다.', { current: toItem(fresh, req.user) });
        }
        const ex = q.activeDerived.get(row.task_id, action);
        if (ex) throw duplicate(ex.task_id);
        const r = q.insertDerived.run(
          row.team_id,
          target.report_date,
          target.kind,
          row.group_name,
          row.title,
          dueDate,
          row.content,
          req.user.user_id,
          nowIso(),
          row.task_id,
          action
        );
        return Number(r.lastInsertRowid);
      });
    } catch (err) {
      // 다른 연결(프로세스)과의 경쟁에서 유니크 인덱스가 막은 경우도 409로 응답
      if (isDerivedUniqueViolation(err)) {
        const ex = q.activeDerived.get(row.task_id, action);
        throw duplicate(ex ? ex.task_id : null);
      }
      throw err;
    }
    res.status(201).json(toItem(q.activeById.get(newId), req.user));
  }

  app.post('/api/tasks/:task_id/to-actual', requireAuth, deriveToActual);

  // ---- DELETE /api/tasks/:task_id?version=N ----
  app.delete('/api/tasks/:task_id', requireAuth, (req, res) => {
    requireCan(req.user, 'task_delete');
    const row = loadActive(req.params.task_id);
    const raw = req.query.version;
    if (raw === undefined || raw === '') throw validationError({ version: '삭제 기준 version이 필요합니다.' });
    if (typeof raw !== 'string' || !ID_RE.test(raw)) throw validationError({ version: 'version은 양의 정수여야 합니다.' });
    const version = Number(raw);
    if (version !== row.version) throw conflict(row.task_id, req.user);
    const r = q.softDelete.run(req.user.user_id, nowIso(), row.task_id, version);
    if (r.changes !== 1) throw conflict(row.task_id, req.user);
    res.status(204).end();
  });

  return { weeklyItems };
}

module.exports = {
  registerTaskRoutes,
  changedFields,
  deriveTarget,
  carryKeyOf,
  isDerivedUniqueViolation,
  isCarryUniqueViolation,
  SOURCE_ACTION_LABELS,
  codePointLength,
  normalizeNewlines,
  toKstIso,
  checkTitle,
  checkContent,
  checkDueDate,
  checkGroupName,
  checkReportDate,
  checkKind,
  checkAction,
  ACTIONS,
  EDITABLE_FIELDS,
  TITLE_MAX,
  CONTENT_MAX,
};
