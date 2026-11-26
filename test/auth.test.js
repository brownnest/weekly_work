'use strict';
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { startServer, client } = require('./helpers');

const EXPECTED_CAPS = {
  member: {
    task_view: true, task_edit_all_teams: true, task_confirm_own: true, comment_write: true, comment_edit_own: true,
    comment_view_scope: 'all', calendar_view: true, team_calendar_edit: true, cfo_calendar_edit: false,
  },
  leader: {
    task_view: true, task_edit_all_teams: true, task_confirm_own: true, comment_write: true, comment_edit_own: true,
    comment_view_scope: 'all', calendar_view: true, team_calendar_edit: true, cfo_calendar_edit: false,
  },
  cfo: {
    task_view: true, task_edit_all_teams: false, task_confirm_own: false, comment_write: true, comment_edit_own: true,
    comment_view_scope: 'all', calendar_view: true, team_calendar_edit: false, cfo_calendar_edit: true,
  },
};

describe('AUTH_MODE=dev 서버', () => {
  let srv;
  let accounts;
  const byEmail = (e) => accounts.find((a) => a.email === e);

  before(async () => {
    srv = await startServer();
    const r = await client(srv.base).get('/api/dev/accounts');
    assert.equal(r.status, 200);
    accounts = r.json;
  });
  after(async () => {
    await srv.stop();
  });

  test('health', async () => {
    const r = await client(srv.base).get('/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, auth_mode: 'dev' });
  });

  test('가상 계정 11명 자동 시드, 중지 계정 포함, 타 부서 계정 없음', () => {
    assert.equal(accounts.length, 11);
    assert.equal(byEmail('stopped.member@example.com').is_active, false);
    assert.equal(accounts.filter((a) => a.is_active).length, 10);
    assert.deepEqual([...new Set(accounts.map((a) => a.role))].sort(), ['cfo', 'leader', 'member']);
    assert.equal(byEmail('sales.staff@example.com'), undefined);
  });

  const cases = [
    { email: 'fin.member@example.com', name: '김재무', role: 'member', label: '본부 팀원', team: { team_id: 2, team_name: '재무팀' }, org: '재무팀' },
    { email: 'plan.leader@example.com', name: '최기획장', role: 'leader', label: '본부 팀장', team: { team_id: 1, team_name: '기획팀' }, org: '기획팀' },
    { email: 'cfo@example.com', name: '강씨에프오', role: 'cfo', label: 'CFO', team: null, org: 'CFO' },
  ];
  for (const c of cases) {
    test(`세 역할 식별: ${c.role}`, async () => {
      const cl = client(srv.base);
      const acc = byEmail(c.email);
      const login = await cl.post('/api/dev/login', { user_id: acc.user_id });
      assert.equal(login.status, 200);
      const sc = login.setCookies.find((s) => s.startsWith('ww_session='));
      assert.ok(sc, 'ww_session 쿠키');
      assert.match(sc, /HttpOnly/i);
      assert.match(sc, /SameSite=Lax/i);
      const me = await cl.get('/api/me');
      assert.equal(me.status, 200);
      assert.deepEqual(me.json, {
        user_id: acc.user_id,
        email: c.email,
        display_name: c.name,
        team: c.team,
        org_label: c.org,
        role: c.role,
        role_label: c.label,
        is_active: true,
        capabilities: EXPECTED_CAPS[c.role],
      });
      assert.deepEqual(login.json, me.json);
    });
  }

  test('미로그인 /api/me, /api/teams 401', async () => {
    const cl = client(srv.base);
    for (const p of ['/api/me', '/api/teams']) {
      const r = await cl.get(p);
      assert.equal(r.status, 401);
      assert.equal(r.json.error.code, 'UNAUTHENTICATED');
      assert.equal(typeof r.json.error.message, 'string');
    }
    const forged = await cl.get('/api/me', { cookie: 'ww_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
    assert.equal(forged.status, 401);
  });

  test('중지 계정 로그인 403 ACCOUNT_INACTIVE, 세션 미발급', async () => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: byEmail('stopped.member@example.com').user_id });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'ACCOUNT_INACTIVE');
    assert.equal(cl.cookie, null);
    assert.equal((await cl.get('/api/me')).status, 401);
  });

  test('로그인 후 DB에서 비활성화하면 다음 요청 403, 세션 삭제', async () => {
    const cl = client(srv.base);
    const acc = byEmail('fin.member2@example.com');
    assert.equal((await cl.post('/api/dev/login', { user_id: acc.user_id })).status, 200);
    const savedCookie = cl.cookie;
    assert.equal((await cl.get('/api/me')).status, 200);

    const db = new DatabaseSync(srv.dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.prepare('UPDATE users SET is_active = 0 WHERE user_id = ?').run(acc.user_id);
    const r = await cl.get('/api/me');
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'ACCOUNT_INACTIVE');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(acc.user_id).n, 0);

    // 다시 활성화해도 이전 세션은 폐기됐으므로 401
    db.prepare('UPDATE users SET is_active = 1 WHERE user_id = ?').run(acc.user_id);
    const again = await cl.get('/api/me', { cookie: savedCookie });
    assert.equal(again.status, 401);
    const ev = db
      .prepare('SELECT event FROM auth_events WHERE user_id = ? ORDER BY event_id')
      .all(acc.user_id)
      .map((e) => e.event);
    assert.deepEqual(ev, ['login_success', 'access_denied_inactive']);
    db.close();
  });

  test('본문·헤더에 다른 사용자 정보를 넣어도 신원은 세션 기준', async () => {
    const cl = client(srv.base);
    const me = byEmail('law.member@example.com');
    const cfo = byEmail('cfo@example.com');
    const login = await cl.post('/api/dev/login', {
      user_id: me.user_id,
      email: cfo.email,
      display_name: cfo.display_name,
      role: 'cfo',
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user_id, me.user_id);
    assert.equal(login.json.role, 'member');
    const r = await cl.get('/api/me', {
      'x-user-id': String(cfo.user_id),
      'x-user-email': cfo.email,
      'x-role': 'cfo',
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.user_id, me.user_id);
    assert.equal(r.json.email, 'law.member@example.com');
    assert.equal(r.json.role, 'member');
  });

  test('동명이인은 서로 다른 user_id로 구분', async () => {
    const same = accounts.filter((a) => a.display_name === '홍길동');
    assert.equal(same.length, 2);
    assert.notEqual(same[0].user_id, same[1].user_id);
    const results = [];
    for (const a of same) {
      const cl = client(srv.base);
      assert.equal((await cl.post('/api/dev/login', { user_id: a.user_id })).status, 200);
      results.push((await cl.get('/api/me')).json);
    }
    assert.notEqual(results[0].user_id, results[1].user_id);
    assert.deepEqual(results.map((m) => m.org_label).sort(), ['기획팀', '재무팀'].sort());
  });

  test('없는 user 404, 형식 오류 400', async () => {
    const cl = client(srv.base);
    const nf = await cl.post('/api/dev/login', { user_id: 999999 });
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'USER_NOT_FOUND');
    for (const body of [{}, { user_id: 'abc' }, { user_id: -1 }, { user_id: 1.5 }, { email: 'cfo@example.com' }, []]) {
      const r = await cl.post('/api/dev/login', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'BAD_REQUEST');
    }
    const bad = await fetch(srv.base + '/api/dev/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'BAD_REQUEST');
  });

  test('로그아웃 후 401', async () => {
    const cl = client(srv.base);
    await cl.post('/api/dev/login', { user_id: byEmail('fin.leader@example.com').user_id });
    const saved = cl.cookie;
    const out = await cl.post('/api/logout');
    assert.equal(out.status, 204);
    assert.equal((await cl.get('/api/me', { cookie: saved })).status, 401);
  });

  test('/api/teams 3개 팀과 업무 그룹', async () => {
    const cl = client(srv.base);
    await cl.post('/api/dev/login', { user_id: byEmail('cfo@example.com').user_id });
    const r = await cl.get('/api/teams');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, [
      { team_id: 1, team_name: '기획팀', groups: ['IR', '기획'], default_group: null },
      { team_id: 2, team_name: '재무팀', groups: ['자금', '회계'], default_group: null },
      { team_id: 3, team_name: '준법팀', groups: ['준법'], default_group: '준법' },
    ]);
  });

  test('알 수 없는 /api 경로 404 JSON', async () => {
    const r = await client(srv.base).get('/api/nope');
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'NOT_FOUND');
  });
});

describe('AUTH_MODE가 dev가 아닌 서버', () => {
  let srv;
  before(async () => {
    srv = await startServer({ AUTH_MODE: 'prod' });
  });
  after(async () => {
    await srv.stop();
  });

  test('/api/dev/* 404, health는 auth_mode 표시', async () => {
    const cl = client(srv.base);
    const acc = await cl.get('/api/dev/accounts');
    assert.equal(acc.status, 404);
    assert.equal(acc.json.error.code, 'NOT_FOUND');
    const login = await cl.post('/api/dev/login', { user_id: 1 });
    assert.equal(login.status, 404);
    assert.equal(cl.cookie, null);
    const h = await cl.get('/api/health');
    assert.deepEqual(h.json, { ok: true, auth_mode: 'prod' });
    assert.equal((await cl.get('/api/me')).status, 401);
  });
});
