'use strict';
// 2단계 API: 주차·캘린더·팀 주간·업무 상세 경로. 임시 DB + FAKE_NOW + OS 시간대를 KST가 아닌 값으로 고정.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, tmpDir, childEnv, rmDir, startServer, client } = require('./helpers');

// 2026-11-29(일) 23:30 KST. OS 시간대(TZ)가 무엇이든 KST로 계산해야 한다.
const FAKE_NOW = '2026-11-29T23:30:00+09:00';

describe('2단계 API (FAKE_NOW=2026-11-29 일요일 KST, TZ=America/Los_Angeles)', () => {
  let srv;
  let accounts;
  const login = async (email) => {
    const cl = client(srv.base);
    const acc = accounts.find((a) => a.email === email);
    const r = await cl.post('/api/dev/login', { user_id: acc.user_id });
    assert.equal(r.status, 200);
    return cl;
  };

  before(async () => {
    srv = await startServer({ FAKE_NOW, TZ: 'America/Los_Angeles' });
    accounts = (await client(srv.base).get('/api/dev/accounts')).json;
  });
  after(async () => {
    await srv.stop();
  });

  test('미로그인은 모든 2단계 API 401', async () => {
    const cl = client(srv.base);
    for (const p of [
      '/api/weeks/current',
      '/api/weeks?report_date=2026-11-27',
      '/api/calendars',
      '/api/calendars/team-2/events?month=2026-11',
      '/api/teams/2/weekly',
      '/api/tasks/1',
    ]) {
      const r = await cl.get(p);
      assert.equal(r.status, 401, p);
      assert.equal(r.json.error.code, 'UNAUTHENTICATED', p);
    }
  });

  test('로그인 후 중지된 계정은 2단계 API 403 ACCOUNT_INACTIVE', async () => {
    const cl = await login('gildong.plan@example.com');
    assert.equal((await cl.get('/api/weeks/current')).status, 200);
    const uid = accounts.find((a) => a.email === 'gildong.plan@example.com').user_id;
    const db = new DatabaseSync(srv.dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.prepare('UPDATE users SET is_active = 0 WHERE user_id = ?').run(uid);
    db.close();
    const r = await cl.get('/api/calendars');
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'ACCOUNT_INACTIVE');
  });

  test('FAKE_NOW로 /api/weeks/current: 일요일은 직전 금요일 보고', async () => {
    const cl = await login('fin.member@example.com');
    const r = await cl.get('/api/weeks/current');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      report_date: '2026-11-27',
      report_label: '2026년 11월 27일(금) 보고',
      today_kst: '2026-11-29',
      is_current: true,
      actual: { start: '2026-11-23', end: '2026-11-27', label: '11/23(월) ~ 11/27(금)' },
      plan: { start: '2026-11-30', end: '2026-12-04', label: '11/30(월) ~ 12/04(금)' },
      prev_report_date: '2026-11-20',
      next_report_date: '2026-12-04',
    });
  });

  test('/api/weeks?report_date=: 지정 주차, prev/next, is_current', async () => {
    const cl = await login('fin.member@example.com');
    const next = await cl.get('/api/weeks?report_date=2026-12-04');
    assert.equal(next.status, 200);
    assert.equal(next.json.is_current, false);
    assert.equal(next.json.today_kst, '2026-11-29');
    assert.equal(next.json.prev_report_date, '2026-11-27');
    assert.deepEqual(next.json.actual, { start: '2026-11-30', end: '2026-12-04', label: '11/30(월) ~ 12/04(금)' });
    const ye = await cl.get('/api/weeks?report_date=2027-01-01');
    assert.equal(ye.json.actual.label, '2026/12/28(월) ~ 2027/01/01(금)');
  });

  test('/api/weeks: 금요일 아니면 400 INVALID_REPORT_DATE, 형식 오류·없는 날짜·누락·중복은 400 BAD_REQUEST', async () => {
    const cl = await login('fin.member@example.com');
    for (const d of ['2026-11-26', '2026-11-28', '2026-11-30']) {
      const r = await cl.get(`/api/weeks?report_date=${d}`);
      assert.equal(r.status, 400, d);
      assert.equal(r.json.error.code, 'INVALID_REPORT_DATE', d);
      assert.equal(typeof r.json.error.message, 'string');
    }
    for (const q of ['?report_date=2026-02-30', '?report_date=2026/11/27', '?report_date=abc', '?report_date=', '', '?report_date=2026-11-27&report_date=2026-12-04']) {
      const r = await cl.get(`/api/weeks${q}`);
      assert.equal(r.status, 400, q);
      assert.equal(r.json.error.code, 'BAD_REQUEST', q);
    }
  });

  test('/api/calendars: 순서 CFO→기획→재무→준법, 기본 team-2, 팀원·팀장 can_edit', async () => {
    for (const email of ['fin.member@example.com', 'plan.leader@example.com']) {
      const r = await (await login(email)).get('/api/calendars');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, {
        default_calendar_id: 'team-2',
        today_kst: '2026-11-29',
        calendars: [
          { calendar_id: 'cfo', name: 'CFO', kind: 'cfo', team_id: null, can_edit: false },
          { calendar_id: 'team-1', name: '기획팀', kind: 'team', team_id: 1, can_edit: true },
          { calendar_id: 'team-2', name: '재무팀', kind: 'team', team_id: 2, can_edit: true },
          { calendar_id: 'team-3', name: '준법팀', kind: 'team', team_id: 3, can_edit: true },
        ],
      });
    }
  });

  test('/api/calendars: CFO는 CFO 캘린더만 can_edit', async () => {
    const r = await (await login('cfo@example.com')).get('/api/calendars');
    assert.deepEqual(
      r.json.calendars.map((c) => [c.calendar_id, c.can_edit]),
      [['cfo', true], ['team-1', false], ['team-2', false], ['team-3', false]]
    );
  });

  test('/api/calendars/:id/events: 월 범위와 빈 목록, 월 생략 시 현재 KST 월', async () => {
    const cl = await login('fin.member@example.com');
    const r = await cl.get('/api/calendars/team-2/events?month=2026-11');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { calendar_id: 'team-2', month: '2026-11', range: { start: '2026-11-01', end: '2026-11-30' }, can_edit: true, events: [] });
    const feb = await cl.get('/api/calendars/cfo/events?month=2028-02');
    assert.deepEqual(feb.json.range, { start: '2028-02-01', end: '2028-02-29' });
    const def = await cl.get('/api/calendars/team-1/events');
    assert.equal(def.status, 200);
    assert.equal(def.json.month, '2026-11');
  });

  test('/api/calendars/:id/events: 월 형식 오류 400, 없는 캘린더 404', async () => {
    const cl = await login('fin.member@example.com');
    for (const m of ['2026-13', '2026-1', '202611', '2026-11-01']) {
      const r = await cl.get(`/api/calendars/team-2/events?month=${m}`);
      assert.equal(r.status, 400, m);
      assert.equal(r.json.error.code, 'BAD_REQUEST', m);
    }
    for (const id of ['team-4', 'team-0', 'other', 'TEAM-2', 'team-02']) {
      const r = await cl.get(`/api/calendars/${id}/events?month=2026-11`);
      assert.equal(r.status, 404, id);
      assert.equal(r.json.error.code, 'CALENDAR_NOT_FOUND', id);
    }
  });

  test('/api/teams/:id/weekly: 기본 주차, 빈 목록, 팀 정보', async () => {
    const r = await (await login('fin.member@example.com')).get('/api/teams/2/weekly');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.team, { team_id: 2, team_name: '재무팀', groups: ['자금', '회계'], default_group: null });
    assert.equal(r.json.week.report_date, '2026-11-27');
    assert.equal(r.json.can_edit, true);
    assert.deepEqual(r.json.actual, { start: '2026-11-23', end: '2026-11-27', items: [] });
    assert.deepEqual(r.json.plan, { start: '2026-11-30', end: '2026-12-04', items: [] });
  });

  test('/api/teams/:id/weekly: report_date 지정, CFO can_edit=false, 오류', async () => {
    const cfo = await login('cfo@example.com');
    const r = await cfo.get('/api/teams/3/weekly?report_date=2027-01-01');
    assert.equal(r.status, 200);
    assert.equal(r.json.can_edit, false);
    assert.equal(r.json.team.default_group, '준법');
    assert.deepEqual(r.json.actual, { start: '2026-12-28', end: '2027-01-01', items: [] });
    assert.equal((await cfo.get('/api/teams/1/weekly?report_date=2026-11-28')).json.error.code, 'INVALID_REPORT_DATE');
    assert.equal((await cfo.get('/api/teams/1/weekly?report_date=2026-02-30')).json.error.code, 'BAD_REQUEST');
    for (const id of ['4', '0', 'abc', '-1', '01']) {
      const nf = await cfo.get(`/api/teams/${id}/weekly`);
      assert.equal(nf.status, 404, id);
      assert.equal(nf.json.error.code, 'TEAM_NOT_FOUND', id);
    }
  });

  test('/api/tasks/:id: 업무가 없는 DB에서는 404 TASK_NOT_FOUND(양의 정수 아님 포함)', async () => {
    const cl = await login('law.member@example.com');
    for (const id of ['1', '999999', 'abc', '0', '-3']) {
      const r = await cl.get(`/api/tasks/${id}`);
      assert.equal(r.status, 404, id);
      assert.equal(r.json.error.code, 'TASK_NOT_FOUND', id);
    }
  });
});

describe('FAKE_NOW 기동 조건', () => {
  test('형식이 틀리면 기동하지 않음(시간대 없는 시각 포함)', () => {
    for (const v of ['not-a-date', '2026-11-28T10:00:00']) {
      const dir = tmpDir();
      const r = spawnSync(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
        env: childEnv({ PORT: '0', HOST: '127.0.0.1', DB_PATH: path.join(dir, 'app.db'), AUTH_MODE: 'dev', FAKE_NOW: v }),
        encoding: 'utf8',
        timeout: 10000,
      });
      rmDir(dir);
      assert.equal(r.status, 1, v);
      assert.match(r.stderr, /FAKE_NOW 형식이 올바르지 않습니다/);
    }
  });

  test('AUTH_MODE가 dev가 아니면 FAKE_NOW 무시(경고)', async () => {
    const srv = await startServer({ AUTH_MODE: 'prod', FAKE_NOW: '2020-01-01T00:00:00Z' });
    try {
      assert.match(srv.output(), /FAKE_NOW는 AUTH_MODE=dev에서만 적용됩니다/);
    } finally {
      await srv.stop();
    }
  });
});
