'use strict';
// 5단계: 업무별 코멘트. docs/api_contract_stage5.md A~C절, F절(조회 정책 변경 2026-11-25).
// - 조회: 업무를 열람할 수 있는 활성 로그인 사용자는 삭제되지 않은 코멘트 전체를 본다(역할별 필터 없음).
//   판정은 permissions.js의 canViewComment()(행)·commentVisibilitySql()(목록·개수) 한 곳에서 나온다.
// - 작성자(created_by)는 세션 user_id로만 기록한다. 요청 본문의 created_by·이름·이메일 등은 무시한다.
// - 코멘트 변경은 업무(weekly_tasks)의 status·version·updated_by/at을 바꾸지 않는다(C5-05). 이 모듈은 weekly_tasks를 읽기만 한다.
// - 시각은 주입된 now()(dev FAKE_NOW 반영)로 기록한다. 저장은 UTC ISO, 응답은 KST(+09:00)와 KST 날짜(created_date).
const { canViewComment, commentVisibilitySql, commentViewScope, canWriteComment, canEditComment } = require('./permissions');
const { ApiError } = require('./errors');
const { withTransaction } = require('./db');
const { toKstIso, codePointLength, normalizeNewlines } = require('./tasks');

const COMMENT_MAX = 1000;
const ID_RE = /^[1-9][0-9]{0,15}$/;
// 제어 문자: 줄바꿈(\n)·탭(\t)만 허용. CR은 정규화로 LF가 된 뒤 검사한다.
const COMMENT_BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F]/;

/**
 * 코멘트 본문 검증(C5-04, 순수 함수). 반환: { value } | { error }
 * NFC 정규화 -> CRLF·CR -> LF -> 앞뒤 공백 제거 -> 제어 문자 검사 -> 1~1000 코드 포인트.
 */
function checkCommentBody(v) {
  if (v === undefined || v === null) return { error: '코멘트 내용을 입력해 주세요.' };
  if (typeof v !== 'string') return { error: '코멘트 내용은 문자열이어야 합니다.' };
  const b = normalizeNewlines(v.normalize('NFC')).trim();
  if (b === '') return { error: '코멘트 내용을 입력해 주세요.' };
  if (COMMENT_BAD_CHARS.test(b)) return { error: '코멘트에 사용할 수 없는 제어 문자가 있습니다.' };
  const n = codePointLength(b);
  if (n > COMMENT_MAX) return { error: `코멘트는 ${COMMENT_MAX}자 이하로 입력해 주세요. (현재 ${n}자)` };
  return { value: b };
}

// 코멘트 + 작성자(현재 소속) + 업무 원등록자. 삭제된 업무의 코멘트는 JOIN 조건으로 제외.
const SELECT_COMMENT = `
  SELECT c.*,
         au.display_name AS a_name, au.role AS a_role, au.team_id AS a_team_id, atm.team_name AS a_team_name,
         t.created_by AS t_created_by
    FROM task_comments c
    JOIN weekly_tasks t ON t.task_id = c.task_id AND t.deleted_at IS NULL
    JOIN users au ON au.user_id = c.created_by
    LEFT JOIN teams atm ON atm.team_id = au.team_id`;

/**
 * 볼 수 있는 코멘트 개수(업무 응답의 comment_count) = 삭제되지 않은 코멘트 전체 건수(F절). tasks.js가 쓴다.
 * 조회 가능 여부 조각(1 = 1 / 1 = 0)별로 문장을 캐시한다.
 */
function createCommentCounter(db) {
  const cache = new Map();
  return function visibleCount(taskId, user) {
    const vis = commentVisibilitySql(user);
    let stmt = cache.get(vis.sql);
    if (!stmt) {
      stmt = db.prepare(
        `SELECT COUNT(*) AS n
           FROM task_comments c
           JOIN weekly_tasks t ON t.task_id = c.task_id AND t.deleted_at IS NULL
          WHERE c.task_id = ? AND c.deleted_at IS NULL AND ${vis.sql}`
      );
      cache.set(vis.sql, stmt);
    }
    return Number(stmt.get(taskId, ...vis.params).n);
  };
}

/**
 * 라우트 등록.
 * @param {import('express').Express} app
 * @param {object} deps { db, requireAuth, orgLabel, now }
 */
function registerCommentRoutes(app, { db, requireAuth, orgLabel, now = () => new Date() }) {
  const listCache = new Map();
  const q = {
    activeTask: db.prepare('SELECT task_id, created_by FROM weekly_tasks WHERE task_id = ? AND deleted_at IS NULL'),
    activeById: db.prepare(`${SELECT_COMMENT} WHERE c.comment_id = ? AND c.deleted_at IS NULL`),
    insert: db.prepare(
      'INSERT INTO task_comments(task_id, body, version, created_by, created_at) VALUES (?, ?, 1, ?, ?)'
    ),
    // 조건부 갱신: 같은 version 동시 요청 중 하나만 성공. 업무가 그 사이 삭제됐으면 반영하지 않는다.
    update: db.prepare(
      `UPDATE task_comments SET body = ?, updated_at = ?, version = version + 1
        WHERE comment_id = ? AND version = ? AND deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM weekly_tasks t WHERE t.task_id = task_comments.task_id AND t.deleted_at IS NULL)`
    ),
    softDelete: db.prepare(
      `UPDATE task_comments SET deleted_by = ?, deleted_at = ?, version = version + 1
        WHERE comment_id = ? AND version = ? AND deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM weekly_tasks t WHERE t.task_id = task_comments.task_id AND t.deleted_at IS NULL)`
    ),
  };

  const nowIso = () => now().toISOString();

  function listVisible(taskId, user) {
    const vis = commentVisibilitySql(user);
    let stmt = listCache.get(vis.sql);
    if (!stmt) {
      stmt = db.prepare(
        `${SELECT_COMMENT} WHERE c.task_id = ? AND c.deleted_at IS NULL AND ${vis.sql}
          ORDER BY c.created_at, c.comment_id`
      );
      listCache.set(vis.sql, stmt);
    }
    return stmt.all(taskId, ...vis.params);
  }

  function toComment(row, user) {
    const kst = toKstIso(row.created_at);
    const editable = canEditComment(user, row);
    return {
      comment_id: row.comment_id,
      task_id: row.task_id,
      body: row.body,
      version: row.version,
      created_by: {
        user_id: row.created_by,
        display_name: row.a_name,
        org_label: orgLabel({ role: row.a_role, team_id: row.a_team_id, team_name: row.a_team_name }),
      },
      created_at: kst,
      created_date: kst ? kst.slice(0, 10) : null,
      updated_at: toKstIso(row.updated_at),
      can_edit: editable,
      can_delete: editable,
    };
  }

  const taskNotFound = () => new ApiError(404, 'TASK_NOT_FOUND', '업무를 찾을 수 없습니다.');
  const commentNotFound = () => new ApiError(404, 'COMMENT_NOT_FOUND', '코멘트를 찾을 수 없습니다.');
  const validationError = (fields) => new ApiError(400, 'VALIDATION_ERROR', '입력값을 확인해 주세요.', { fields });

  function loadActiveTask(rawId) {
    if (!ID_RE.test(rawId)) throw taskNotFound();
    const t = q.activeTask.get(Number(rawId));
    if (!t) throw taskNotFound();
    return t;
  }

  /** 볼 수 있는 코멘트 행. 없음·삭제됨·형식 오류·업무 삭제는 404. (F절: 활성 로그인 사용자는 모두 조회 가능 → 남의 코멘트는 다음 단계에서 403) */
  function loadVisible(rawId, user) {
    if (!ID_RE.test(rawId)) throw commentNotFound();
    const row = q.activeById.get(Number(rawId));
    if (!row) throw commentNotFound();
    if (!canViewComment(user, row, { created_by: row.t_created_by })) throw commentNotFound();
    return row;
  }

  /** 404 -> 403 COMMENT_FORBIDDEN (볼 수는 있으나 작성자 아님) */
  function loadEditable(rawId, user) {
    const row = loadVisible(rawId, user);
    if (!canEditComment(user, row)) {
      throw new ApiError(403, 'COMMENT_FORBIDDEN', '본인이 작성한 코멘트만 수정·삭제할 수 있습니다.');
    }
    return row;
  }

  function conflict(commentId, user) {
    const latest = q.activeById.get(commentId);
    if (!latest || !canViewComment(user, latest, { created_by: latest.t_created_by })) {
      return commentNotFound(); // 그 사이 삭제됨(코멘트 또는 업무)
    }
    return new ApiError(409, 'VERSION_CONFLICT', '코멘트가 다른 곳에서 먼저 수정되었습니다. 최신 내용을 불러온 뒤 다시 수정해 주세요.', {
      current: toComment(latest, user),
    });
  }

  // ---- GET /api/tasks/:task_id/comments ----
  app.get('/api/tasks/:task_id/comments', requireAuth, (req, res) => {
    const task = loadActiveTask(req.params.task_id);
    const comments = listVisible(task.task_id, req.user).map((r) => toComment(r, req.user));
    res.json({ task_id: task.task_id, comments, visible_count: comments.length, scope: commentViewScope(req.user) });
  });

  // ---- POST /api/tasks/:task_id/comments ----
  // 순서: (403 FORBIDDEN: 쓰기 권한 없음 — 현재 권한표상 활성 계정은 모두 가능) -> 404 TASK_NOT_FOUND -> 400
  app.post('/api/tasks/:task_id/comments', requireAuth, (req, res) => {
    if (!canWriteComment(req.user)) throw new ApiError(403, 'FORBIDDEN', '코멘트를 작성할 권한이 없습니다.');
    const task = loadActiveTask(req.params.task_id);
    const body = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'BAD_REQUEST', '요청 본문은 JSON 객체여야 합니다(Content-Type: application/json).');
    }
    const r = checkCommentBody(body.body);
    if (r.error) throw validationError({ body: r.error });
    const id = withTransaction(db, () => {
      if (!q.activeTask.get(task.task_id)) throw taskNotFound(); // 다른 연결의 업무 삭제 대비 재확인
      return Number(q.insert.run(task.task_id, r.value, req.user.user_id, nowIso()).lastInsertRowid);
    });
    res.status(201).json(toComment(q.activeById.get(id), req.user));
  });

  // ---- PATCH /api/comments/:comment_id ----
  // 순서: 404 COMMENT_NOT_FOUND -> 403 COMMENT_FORBIDDEN -> 400(본문 형식·version) -> 409 VERSION_CONFLICT -> 400 입력
  // 값이 같으면(정규화 후) 저장하지 않는다(version·updated_at 유지, 200).
  app.patch('/api/comments/:comment_id', requireAuth, (req, res) => {
    const row = loadEditable(req.params.comment_id, req.user);
    const body = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'BAD_REQUEST', '요청 본문은 JSON 객체여야 합니다(Content-Type: application/json).');
    }
    if (body.version === undefined || body.version === null) throw validationError({ version: '수정 기준 version이 필요합니다.' });
    if (!(typeof body.version === 'number' && Number.isSafeInteger(body.version) && body.version > 0)) {
      throw validationError({ version: 'version은 양의 정수여야 합니다.' });
    }
    if (body.version !== row.version) throw conflict(row.comment_id, req.user);
    const r = checkCommentBody(body.body);
    if (r.error) throw validationError({ body: r.error });
    if (r.value === row.body) return res.json(toComment(row, req.user));
    const u = q.update.run(r.value, nowIso(), row.comment_id, body.version);
    if (u.changes !== 1) throw conflict(row.comment_id, req.user);
    res.json(toComment(q.activeById.get(row.comment_id), req.user));
  });

  // ---- DELETE /api/comments/:comment_id?version=N ----
  // 순서: 404 -> 403 COMMENT_FORBIDDEN -> 400 version -> 409. 소프트 삭제(deleted_by/at).
  app.delete('/api/comments/:comment_id', requireAuth, (req, res) => {
    const row = loadEditable(req.params.comment_id, req.user);
    const raw = req.query.version;
    if (raw === undefined || raw === '') throw validationError({ version: '삭제 기준 version이 필요합니다.' });
    if (typeof raw !== 'string' || !ID_RE.test(raw)) throw validationError({ version: 'version은 양의 정수여야 합니다.' });
    const version = Number(raw);
    if (version !== row.version) throw conflict(row.comment_id, req.user);
    const d = q.softDelete.run(req.user.user_id, nowIso(), row.comment_id, version);
    if (d.changes !== 1) throw conflict(row.comment_id, req.user);
    res.status(204).end();
  });
}

module.exports = { registerCommentRoutes, createCommentCounter, checkCommentBody, COMMENT_MAX };
