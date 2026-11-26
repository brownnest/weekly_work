'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { capabilitiesFor, can, canEditCalendar, roleLabel } = require('./permissions');
const { nowIso } = require('./db');
const weeks = require('./weeks');
const { ApiError } = require('./errors');
const { registerTaskRoutes } = require('./tasks');
const { registerCommentRoutes, createCommentCounter } = require('./comments');
const { registerEventRoutes } = require('./events');

const SESSION_COOKIE = 'ww_session';
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MESSAGES = Object.freeze({
  UNAUTHENTICATED: '로그인이 필요합니다.',
  ACCOUNT_INACTIVE: '사용이 중지된 계정입니다. 관리자에게 문의하세요.',
  USER_NOT_FOUND: '해당 사용자를 찾을 수 없습니다.',
  BAD_REQUEST: '요청 형식이 올바르지 않습니다.',
  NOT_FOUND: '요청한 API를 찾을 수 없습니다.',
  INVALID_REPORT_DATE: '보고일은 금요일이어야 합니다.',
  TEAM_NOT_FOUND: '해당 팀을 찾을 수 없습니다.',
  CALENDAR_NOT_FOUND: '해당 캘린더를 찾을 수 없습니다.',
  TASK_NOT_FOUND: '업무를 찾을 수 없습니다.',
  INTERNAL_ERROR: '서버 오류가 발생했습니다.',
});

function sendError(res, status, code, message) {
  res.status(status).json({ error: { code, message: message || MESSAGES[code] || code } });
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!(k in out)) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Express 앱 생성.
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {string} [opts.authMode='dev']
 * @param {number} [opts.sessionTtlHours=12]
 * @param {boolean} [opts.cookieSecure=false]
 * @param {() => Date} [opts.now] 현재 시각(주차 계산 기준). 테스트용 FAKE_NOW는 index.js에서 주입한다.
 */
function createApp({ db, authMode = 'dev', sessionTtlHours = 12, cookieSecure = false, now = () => new Date() }) {
  const app = express();
  app.disable('x-powered-by');

  const q = {
    userById: db.prepare(
      `SELECT u.*, t.team_name FROM users u LEFT JOIN teams t ON t.team_id = u.team_id WHERE u.user_id = ?`
    ),
    allUsers: db.prepare(
      `SELECT u.*, t.team_name FROM users u LEFT JOIN teams t ON t.team_id = u.team_id ORDER BY u.user_id`
    ),
    sessionByHash: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    insertSession: db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    deleteExpired: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    authEvent: db.prepare('INSERT INTO auth_events(user_id, event, at) VALUES (?, ?, ?)'),
    teams: db.prepare('SELECT team_id, team_name FROM teams ORDER BY team_id'),
    groups: db.prepare('SELECT team_id, group_name, is_default FROM team_groups ORDER BY team_id, sort, group_name'),
  };

  const logEvent = (userId, event) => q.authEvent.run(userId ?? null, event, nowIso());

  function orgLabel(u) {
    if (u.role === 'cfo') return 'CFO';
    return u.team_id != null ? u.team_name : '';
  }

  function toMe(u) {
    return {
      user_id: u.user_id,
      email: u.email,
      display_name: u.display_name,
      team: u.team_id != null && u.role !== 'cfo' ? { team_id: u.team_id, team_name: u.team_name } : null,
      org_label: orgLabel(u),
      role: u.role,
      role_label: roleLabel(u.role),
      is_active: u.is_active === 1,
      capabilities: capabilitiesFor(u),
    };
  }

  function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: cookieSecure });
  }

  function readSessionToken(req) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    return token && /^[A-Za-z0-9_-]{20,200}$/.test(token) ? token : null;
  }

  // 보호 API 공통 검사: 세션 -> users를 매 요청 다시 조회. 요청 본문·헤더의 신원 정보는 사용하지 않는다.
  function requireAuth(req, res, next) {
    const token = readSessionToken(req);
    if (!token) return sendError(res, 401, 'UNAUTHENTICATED');
    const hash = hashToken(token);
    const session = q.sessionByHash.get(hash);
    if (!session || session.expires_at <= nowIso()) {
      if (session) q.deleteSession.run(hash);
      clearSessionCookie(res);
      return sendError(res, 401, 'UNAUTHENTICATED');
    }
    const user = q.userById.get(session.user_id);
    if (!user) {
      q.deleteSession.run(hash);
      clearSessionCookie(res);
      return sendError(res, 401, 'UNAUTHENTICATED');
    }
    if (user.is_active !== 1) {
      q.deleteUserSessions.run(user.user_id);
      logEvent(user.user_id, 'access_denied_inactive');
      clearSessionCookie(res);
      return sendError(res, 403, 'ACCOUNT_INACTIVE');
    }
    req.user = user;
    next();
  }

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '100kb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, auth_mode: authMode });
  });

  // ---- 로컬 전용 가상 계정 전환 로그인 (AUTH_MODE=dev) ----
  if (authMode === 'dev') {
    app.get('/api/dev/accounts', (req, res) => {
      res.json(
        q.allUsers.all().map((u) => ({
          user_id: u.user_id,
          display_name: u.display_name,
          email: u.email,
          org_label: orgLabel(u),
          role: u.role,
          role_label: roleLabel(u.role),
          is_active: u.is_active === 1,
        }))
      );
    });

    app.post('/api/dev/login', (req, res) => {
      const body = req.body;
      const raw = body && typeof body === 'object' && !Array.isArray(body) ? body.user_id : undefined;
      let userId = null;
      if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) userId = raw;
      else if (typeof raw === 'string' && /^[1-9][0-9]{0,15}$/.test(raw)) userId = Number(raw);
      if (userId == null) return sendError(res, 400, 'BAD_REQUEST', 'user_id(양의 정수)가 필요합니다.');

      const user = q.userById.get(userId);
      if (!user) {
        logEvent(null, 'login_denied_not_found');
        return sendError(res, 404, 'USER_NOT_FOUND');
      }
      // 기존 세션은 폐기(세션 고정 방지)
      const old = readSessionToken(req);
      if (old) q.deleteSession.run(hashToken(old));

      if (user.is_active !== 1) {
        logEvent(user.user_id, 'login_denied_inactive');
        clearSessionCookie(res);
        return sendError(res, 403, 'ACCOUNT_INACTIVE');
      }

      const token = crypto.randomBytes(32).toString('base64url');
      const now = new Date();
      const expires = new Date(now.getTime() + sessionTtlHours * 3600 * 1000);
      q.deleteExpired.run(now.toISOString());
      q.insertSession.run(hashToken(token), user.user_id, now.toISOString(), expires.toISOString());
      logEvent(user.user_id, 'login_success');
      res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: cookieSecure,
        path: '/',
        maxAge: sessionTtlHours * 3600 * 1000,
      });
      res.json(toMe(user));
    });
  }

  app.post('/api/logout', (req, res) => {
    const token = readSessionToken(req);
    if (token) q.deleteSession.run(hashToken(token));
    clearSessionCookie(res);
    res.status(204).end();
  });

  app.get('/api/me', requireAuth, (req, res) => {
    res.json(toMe(req.user));
  });

  function teamList() {
    const groups = q.groups.all();
    return q.teams.all().map((t) => {
      const mine = groups.filter((g) => g.team_id === t.team_id);
      const def = mine.find((g) => g.is_default === 1);
      return {
        team_id: t.team_id,
        team_name: t.team_name,
        groups: mine.map((g) => g.group_name),
        default_group: def ? def.group_name : null,
      };
    });
  }

  app.get('/api/teams', requireAuth, (req, res) => {
    res.json(teamList());
  });

  // ---- 2단계: 주차·캘린더·팀 주간 화면 ----

  /** 쿼리 값 하나(문자열)만 허용. 없으면 undefined, 배열·객체면 BAD_REQUEST. */
  function queryString(req, name) {
    const v = req.query[name];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw new ApiError(400, 'BAD_REQUEST', `${name} 값이 올바르지 않습니다.`);
    return v;
  }

  /** report_date 해석. 생략이면 기본 주차(allowDefault일 때). */
  function resolveWeek(req, allowDefault) {
    const rd = queryString(req, 'report_date');
    if (rd === undefined || rd === '') {
      if (allowDefault) return weeks.currentWeek(now());
      throw new ApiError(400, 'BAD_REQUEST', 'report_date(YYYY-MM-DD)가 필요합니다.');
    }
    const r = weeks.weekForReportDate(rd, now());
    if (r.error === 'BAD_REQUEST') throw new ApiError(400, 'BAD_REQUEST', 'report_date는 YYYY-MM-DD 형식의 날짜여야 합니다.');
    if (r.error) throw new ApiError(400, r.error, MESSAGES[r.error]);
    return r.week;
  }

  /** 드롭다운 순서: CFO -> 팀(team_id 순: 기획·재무·준법). can_edit는 permissions.canEditCalendar 한 곳(6단계 C6-02). */
  function calendarList(user) {
    return [
      { calendar_id: 'cfo', name: 'CFO', kind: 'cfo', team_id: null },
      ...q.teams.all().map((t) => ({ calendar_id: `team-${t.team_id}`, name: t.team_name, kind: 'team', team_id: t.team_id })),
    ].map((c) => ({ ...c, can_edit: canEditCalendar(user, c.calendar_id) }));
  }
  const DEFAULT_CALENDAR_ID = 'team-2'; // 재무팀(PRD 2단계)

  app.get('/api/weeks/current', requireAuth, (req, res) => {
    res.json(weeks.currentWeek(now()));
  });

  app.get('/api/weeks', requireAuth, (req, res) => {
    res.json(resolveWeek(req, false));
  });

  app.get('/api/calendars', requireAuth, (req, res) => {
    res.json({
      default_calendar_id: DEFAULT_CALENDAR_ID,
      today_kst: weeks.todayKst(now()),
      calendars: calendarList(req.user),
    });
  });

  // ---- 6단계: 월간 일정과 반복 회차 (server/events.js) ----
  registerEventRoutes(app, { db, requireAuth, orgLabel, now, calendarList, queryString });

  // ---- 3단계: 업무 저장·수정·삭제 (server/tasks.js) ----
  const tasks = registerTaskRoutes(app, { db, requireAuth, teamList, orgLabel, commentCount: createCommentCounter(db) });

  // ---- 5단계: 업무별 코멘트 (server/comments.js) ----
  registerCommentRoutes(app, { db, requireAuth, orgLabel, now });

  app.get('/api/teams/:team_id/weekly', requireAuth, (req, res) => {
    const raw = req.params.team_id;
    const team = /^[1-9][0-9]{0,9}$/.test(raw) ? teamList().find((t) => t.team_id === Number(raw)) : undefined;
    if (!team) throw new ApiError(404, 'TEAM_NOT_FOUND', MESSAGES.TEAM_NOT_FOUND);
    const week = resolveWeek(req, true);
    const items = tasks.weeklyItems(team.team_id, week.report_date, req.user);
    res.json({
      team,
      week,
      can_edit: can(req.user, 'task_edit'),
      actual: { start: week.actual.start, end: week.actual.end, items: items.actual },
      plan: { start: week.plan.start, end: week.plan.end, items: items.plan },
    });
  });

  // 알 수 없는 /api 경로
  app.use('/api', (req, res) => sendError(res, 404, 'NOT_FOUND'));

  // 화면(정적 파일) — public/은 frontend 소유, 서버는 제공만 한다.
  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  // 오류 처리
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.extra || {}) } });
    }
    if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
      return sendError(res, 400, 'BAD_REQUEST', '요청 본문(JSON)을 해석할 수 없습니다.');
    }
    if (err && err.status === 413) return sendError(res, 413, 'PAYLOAD_TOO_LARGE', '요청 본문이 너무 큽니다.');
    console.error('[error]', err && err.stack ? err.stack : err);
    sendError(res, 500, 'INTERNAL_ERROR');
  });

  return app;
}

module.exports = { createApp, ApiError, SESSION_COOKIE };
