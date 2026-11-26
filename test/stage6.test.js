'use strict';
// 6단계: 월간 일정과 반복 회차 API. docs/api_contract_stage6.md A~C·F절.
// 임시 DB + 가상 계정(data/virtual_employees.md)만. 자식 프로세스 환경은 childEnv()(startServer 내부 포함)로만 만든다.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, tmpDir, rmDir, childEnv, startServer, client } = require('./helpers');
const { openDb, SCHEMA_VERSION } = require('../server/db');
const { canEditCalendar } = require('../server/permissions');
const { makeV5Db } = require('./fixtures/schema_v5');
const { makeV6Db } = require('./fixtures/schema_v6');
const { makeV7Db } = require('./fixtures/schema_v7');

const FAKE_NOW = '2026-11-26T10:00:00+09:00';
const KST_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;

async function setup(srv) {
  const accounts = (await client(srv.base).get('/api/dev/accounts')).json;
  const uid = (email) => accounts.find((a) => a.email === email).user_id;
  const login = async (email) => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: uid(email) });
    assert.equal(r.status, 200, email);
    return cl;
  };
  return { uid, login };
}

const timed = (over = {}) => ({
  title: '주간 자금 회의',
  all_day: false,
  start_date: '2026-11-27',
  start_time: '10:00',
  end_date: '2026-11-27',
  end_time: '11:00',
  ...over,
});

async function mk(cl, cal, body) {
  const r = await cl.post(`/api/calendars/${cal}/events`, body);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}
async function month(cl, cal, m) {
  const r = await cl.get(`/api/calendars/${cal}/events?month=${m}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const occs = (list, id) => list.events.filter((e) => e.event_id === id).map((e) => e.occurrence_date);

describe('6단계 권한 단일 지점', () => {
  test('canEditCalendar: 팀 캘린더 = 팀원·팀장(전 팀), CFO 캘린더 = CFO, 중지·형식 오류 false', () => {
    const u = (role, team_id = 2, is_active = 1) => ({ role, team_id, is_active });
    for (const r of ['member', 'leader']) {
      for (const c of ['team-1', 'team-2', 'team-3']) assert.equal(canEditCalendar(u(r), c), true);
      assert.equal(canEditCalendar(u(r), 'cfo'), false);
    }
    assert.equal(canEditCalendar(u('cfo', null), 'cfo'), true);
    assert.equal(canEditCalendar(u('cfo', null), 'team-2'), false);
    assert.equal(canEditCalendar(u('member', 2, 0), 'team-2'), false);
    assert.equal(canEditCalendar(u('member'), 'team-02'), false);
    assert.equal(canEditCalendar(u('member'), 'other'), false);
    assert.equal(canEditCalendar(null, 'team-2'), false);
  });
});

describe('6단계 일정 API', () => {
  let srv;
  let h;
  let fin;
  let lead;
  let plan;
  let cfo;
  before(async () => {
    srv = await startServer({ FAKE_NOW });
    h = await setup(srv);
    fin = await h.login('fin.member@example.com');
    lead = await h.login('fin.leader@example.com');
    plan = await h.login('plan.member@example.com');
    cfo = await h.login('cfo@example.com');
  });
  after(async () => srv && srv.stop());

  test('미로그인 401, 중지 계정 403(목록·등록·상세·수정·삭제)', async () => {
    const e = await mk(fin, 'team-2', timed());
    const anon = client(srv.base);
    for (const [m, p, b] of [
      ['get', '/api/calendars/team-2/events?month=2026-11'],
      ['post', '/api/calendars/team-2/events', timed()],
      ['get', `/api/events/${e.event_id}`],
      ['patch', `/api/events/${e.event_id}`, { version: 1, title: 'x' }],
      ['del', `/api/events/${e.event_id}?version=1`],
    ]) {
      const r = await anon[m](p, b);
      assert.equal(r.status, 401, `${m} ${p}`);
    }
    // 중지 계정: 로그인 거부, 세션이 있어도(로그인 후 중지) 403
    const stopped = client(srv.base);
    const r = await stopped.post('/api/dev/login', { user_id: h.uid('stopped.member@example.com') });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'ACCOUNT_INACTIVE');
    const victim = await h.login('fin.member2@example.com');
    const db = new DatabaseSync(srv.dbPath);
    db.prepare('UPDATE users SET is_active = 0 WHERE user_id = ?').run(h.uid('fin.member2@example.com'));
    db.close();
    const r2 = await victim.post('/api/calendars/team-2/events', timed());
    assert.equal(r2.status, 403);
    assert.equal(r2.json.error.code, 'ACCOUNT_INACTIVE');
  });

  test('권한 매트릭스: 팀원·팀장·CFO × 팀/CFO 캘린더 × 등록·수정·삭제, 조회는 모두', async () => {
    const actors = { fin, lead, plan, cfo };
    const expectEdit = { fin: { team: true, cfo: false }, lead: { team: true, cfo: false }, plan: { team: true, cfo: false }, cfo: { team: false, cfo: true } };
    const owners = { team: fin, cfo }; // 기존 일정 등록자(다른 사람 일정도 수정 가능 여부 확인용)
    for (const [name, cl] of Object.entries(actors)) {
      for (const kind of ['team', 'cfo']) {
        const cal = kind === 'team' ? 'team-3' : 'cfo'; // 팀 캘린더는 본인 팀이 아닌 준법팀으로(전 팀 권한)
        const allowed = expectEdit[name][kind];
        const label = `${name} ${cal}`;
        // 조회
        const list = await month(cl, cal, '2026-11');
        assert.equal(list.can_edit, allowed, label);
        // 등록
        const c = await cl.post(`/api/calendars/${cal}/events`, timed({ title: `${label} 등록` }));
        assert.equal(c.status, allowed ? 201 : 403, label);
        if (!allowed) assert.equal(c.json.error.code, 'FORBIDDEN');
        // 다른 사람이 등록한 일정 수정·삭제
        const other = await mk(owners[kind], cal, timed({ title: `${label} 대상` }));
        const d = await cl.get(`/api/events/${other.event_id}`);
        assert.equal(d.status, 200);
        assert.equal(d.json.can_edit, allowed, label);
        assert.equal(d.json.can_delete, allowed, label);
        const p = await cl.patch(`/api/events/${other.event_id}`, { version: 1, title: `${label} 수정` });
        assert.equal(p.status, allowed ? 200 : 403, label);
        const del = await cl.del(`/api/events/${other.event_id}?version=${allowed ? 2 : 1}`);
        assert.equal(del.status, allowed ? 204 : 403, label);
      }
    }
    // /api/calendars can_edit도 같은 판정
    assert.deepEqual((await cfo.get('/api/calendars')).json.calendars.map((c) => c.can_edit), [true, false, false, false]);
    assert.deepEqual((await plan.get('/api/calendars')).json.calendars.map((c) => c.can_edit), [false, true, true, true]);
  });

  test('처리 순서: 404 캘린더/일정 → 403 → 400 version → 404 회차 → 409 → 400 입력', async () => {
    assert.equal((await fin.post('/api/calendars/team-9/events', {})).json.error.code, 'CALENDAR_NOT_FOUND');
    assert.equal((await cfo.post('/api/calendars/team-2/events', {})).status, 403); // 본문 오류보다 403 먼저
    for (const id of ['999999', 'abc', '0', '01']) {
      const r = await fin.get(`/api/events/${id}`);
      assert.equal(r.status, 404, id);
      assert.equal(r.json.error.code, 'EVENT_NOT_FOUND');
    }
    const e = await mk(cfo, 'cfo', timed({ recurrence: { freq: 'weekly', end_type: 'never' } }));
    assert.equal((await fin.patch(`/api/events/${e.event_id}`, { title: '' })).status, 403); // version보다 403 먼저
    let r = await cfo.patch(`/api/events/${e.event_id}`, { title: '' });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.version);
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: '1', title: 'x' });
    assert.ok(r.json.error.fields.version);
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 99, scope: 'occurrence', title: '' });
    assert.ok(r.json.error.fields.occurrence_date);
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 99, scope: 'all', title: '' });
    assert.ok(r.json.error.fields.scope);
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 99, scope: 'occurrence', occurrence_date: '2026-11-28', title: '' });
    assert.equal(r.json.error.code, 'OCCURRENCE_NOT_FOUND'); // 회차 아님(토요일)
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 99, scope: 'occurrence', occurrence_date: '2026-12-04', title: '' });
    assert.equal(r.status, 409); // 409가 입력 400보다 먼저
    assert.equal(r.json.error.code, 'VERSION_CONFLICT');
    assert.equal(r.json.error.current.event_id, e.event_id);
    assert.equal(r.json.error.current.occurrence.occurrence_date, '2026-12-04');
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 1, title: '' });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.title);
    // 반복 없는 일정에 occurrence
    const one = await mk(cfo, 'cfo', timed());
    r = await cfo.patch(`/api/events/${one.event_id}`, { version: 1, scope: 'occurrence', occurrence_date: '2026-11-27' });
    assert.ok(r.json.error.fields.scope);
    r = await cfo.del(`/api/events/${one.event_id}?version=1&scope=occurrence&date=2026-11-27`);
    assert.ok(r.json.error.fields.scope);
    // DELETE 순서
    assert.equal((await cfo.del(`/api/events/${e.event_id}`)).json.error.fields.version ? 1 : 0, 1);
    assert.equal((await cfo.del(`/api/events/${e.event_id}?version=1&scope=occurrence`)).json.error.fields.date ? 1 : 0, 1);
    assert.equal((await cfo.del(`/api/events/${e.event_id}?version=9&scope=occurrence&date=2026-11-28`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
    assert.equal((await cfo.del(`/api/events/${e.event_id}?version=9`)).status, 409);
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2026-11-28`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=bad`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
  });

  test('F14(D6-01): occurrence_date·date 누락·비문자열·형식 오류·없는 날짜는 400, 형식이 맞는 비회차·cancelled는 404', async () => {
    const e = await mk(cfo, 'cfo', timed({ start_date: '2026-01-02', end_date: '2026-01-02', recurrence: { freq: 'weekly', end_type: 'never' } }));
    // PATCH: version 불일치(99)여도 400이 404·409보다 먼저
    for (const bad of [undefined, null, '', 20260109, ['2026-01-09'], { d: 1 }, '2026-1-09', '2026/01/09', 'bad', '2026-02-30', '2026-13-01', '2026-01-09T00:00']) {
      const body = { version: 99, scope: 'occurrence', title: 'x' };
      if (bad !== undefined) body.occurrence_date = bad;
      const r = await cfo.patch(`/api/events/${e.event_id}`, body);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR', JSON.stringify(bad));
      assert.ok(r.json.error.fields.occurrence_date, JSON.stringify(bad));
    }
    let r = await cfo.patch(`/api/events/${e.event_id}`, { version: 99, scope: 'occurrence', occurrence_date: '2026-01-10', title: 'x' });
    assert.equal(r.json.error.code, 'OCCURRENCE_NOT_FOUND'); // 형식은 맞지만 회차 아님
    // DELETE
    for (const q of ['', '&date=', '&date=bad', '&date=2026-02-30', '&date=2026-1-09', '&date=2026-01-09&date=2026-01-16', '&date[x]=1']) {
      const x = await cfo.del(`/api/events/${e.event_id}?version=99&scope=occurrence${q}`);
      assert.equal(x.status, 400, q);
      assert.equal(x.json.error.code, 'VALIDATION_ERROR', q);
      assert.ok(x.json.error.fields.date, q);
    }
    r = await cfo.del(`/api/events/${e.event_id}?version=99&scope=occurrence&date=2026-01-10`);
    assert.equal(r.json.error.code, 'OCCURRENCE_NOT_FOUND');
    // cancelled 회차: 형식은 맞으므로 404
    assert.equal((await cfo.del(`/api/events/${e.event_id}?version=1&scope=occurrence&date=2026-01-09`)).status, 204);
    r = await cfo.del(`/api/events/${e.event_id}?version=2&scope=occurrence&date=2026-01-09`);
    assert.equal(r.json.error.code, 'OCCURRENCE_NOT_FOUND');
    r = await cfo.patch(`/api/events/${e.event_id}`, { version: 2, scope: 'occurrence', occurrence_date: '2026-01-09', title: 'x' });
    assert.equal(r.json.error.code, 'OCCURRENCE_NOT_FOUND');
    // version 누락 400이 날짜 400보다 먼저(F8)
    r = await cfo.patch(`/api/events/${e.event_id}`, { scope: 'occurrence', occurrence_date: 'bad' });
    assert.ok(r.json.error.fields.version);
    assert.equal(r.json.error.fields.occurrence_date, undefined);
    r = await cfo.del(`/api/events/${e.event_id}?scope=occurrence&date=bad`);
    assert.ok(r.json.error.fields.version);
    // GET ?date= 형식 오류는 404 유지
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2026-02-30`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
  });

  test('등록 응답·검증 경계·등록자 불변·본문 신원 무시', async () => {
    const r = await fin.post('/api/calendars/team-2/events', {
      ...timed({ title: '  예산 회의  ', location: ' 본관 3층 ', description: '첫 줄\r\n둘째 줄', attendees: [' 홍길동 ', '김철수', '홍길동', ''] }),
      created_by: h.uid('cfo@example.com'),
      updated_by: 1,
      display_name: '가짜',
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const d = r.json;
    assert.equal(d.title, '예산 회의');
    assert.equal(d.location, '본관 3층');
    assert.equal(d.description, '첫 줄\n둘째 줄');
    assert.deepEqual(d.attendees, ['홍길동', '김철수']);
    assert.equal(d.calendar_name, '재무팀');
    assert.deepEqual(d.created_by, { user_id: h.uid('fin.member@example.com'), display_name: '김재무', org_label: '재무팀' });
    assert.match(d.created_at, KST_ISO);
    assert.equal(d.created_at, '2026-11-26T10:00:00+09:00'); // 앱 시계(FAKE_NOW)
    assert.equal(d.updated_by, null);
    assert.equal(d.version, 1);
    assert.deepEqual(d.recurrence, { freq: 'none', end_type: 'never', until: null, count: null, label: '반복 없음' });
    assert.equal(d.is_recurring, false);
    assert.equal(d.occurrence, null);

    const bad = async (body, field) => {
      const x = await fin.post('/api/calendars/team-2/events', body);
      assert.equal(x.status, 400, `${field} ${JSON.stringify(body)}`);
      assert.equal(x.json.error.code, 'VALIDATION_ERROR');
      assert.ok(x.json.error.fields[field], `${field}: ${JSON.stringify(x.json.error.fields)}`);
    };
    await bad(timed({ title: undefined }), 'title');
    await bad(timed({ title: 'x'.repeat(101) }), 'title');
    await bad(timed({ end_time: '10:00' }), 'end');
    await bad(timed({ start_time: '25:00' }), 'start_time');
    await bad(timed({ start_date: '2026-02-29' }), 'start_date');
    await bad(timed({ all_day: undefined }), 'all_day');
    await bad(timed({ end_date: '2026-12-28', end_time: '10:01' }), 'end');
    await bad(timed({ attendees: Array.from({ length: 31 }, (_, i) => `p${i}`) }), 'attendees');
    await bad(timed({ description: 'x'.repeat(1001) }), 'description');
    await bad(timed({ location: 'a\nb' }), 'location');
    await bad(timed({ recurrence: { freq: 'daily', end_type: 'never' }, end_date: '2026-11-28', end_time: '10:01' }), 'recurrence');
    await bad(timed({ recurrence: { freq: 'weekly', end_type: 'until', until: '2031-11-28' } }), 'recurrence');
    await bad(timed({ recurrence: { freq: 'weekly', end_type: 'count', count: 501 } }), 'recurrence');
    const ok = await fin.post('/api/calendars/team-2/events', timed({ start_time: '23:00', end_date: '2026-11-28', end_time: '01:00', recurrence: { freq: 'daily', end_type: 'count', count: 2 } }));
    assert.equal(ok.status, 201);
    const raw = await fin.raw('POST', '/api/calendars/team-2/events', '[1]');
    assert.equal(raw.status, 400);
    assert.equal(raw.json.error.code, 'BAD_REQUEST');

    // 등록자 불변(U01) + 수정자 갱신 + 본문 created_by·calendar_id 무시
    const p = await lead.patch(`/api/events/${d.event_id}`, { version: 1, title: '예산 회의(변경)', created_by: h.uid('cfo@example.com'), calendar_id: 'cfo' });
    assert.equal(p.status, 200, JSON.stringify(p.json));
    assert.equal(p.json.created_by.user_id, h.uid('fin.member@example.com'));
    assert.equal(p.json.updated_by.user_id, h.uid('fin.leader@example.com'));
    assert.match(p.json.updated_at, KST_ISO);
    assert.equal(p.json.calendar_id, 'team-2');
    assert.equal(p.json.version, 2);
    const db = new DatabaseSync(srv.dbPath);
    assert.throws(() => db.prepare('UPDATE calendar_events SET created_by = ? WHERE event_id = ?').run(h.uid('cfo@example.com'), d.event_id), /immutable/);
    assert.throws(() => db.prepare("UPDATE calendar_events SET calendar_id = 'cfo' WHERE event_id = ?").run(d.event_id), /immutable/);
    db.close();
  });

  test('409·no-op: 값이 같은 PATCH는 version 유지, 다른 version은 409 + current', async () => {
    const e = await mk(fin, 'team-1', timed({ attendees: ['가', '나'] }));
    let r = await lead.patch(`/api/events/${e.event_id}`, { version: 1, title: ' 주간 자금 회의 ', attendees: ['가', '나', '가'], start_time: '10:00' });
    assert.equal(r.status, 200);
    assert.equal(r.json.version, 1);
    assert.equal(r.json.updated_by, null);
    r = await lead.patch(`/api/events/${e.event_id}`, { version: 1, attendees: ['나', '가'] }); // 순서 변경 = 변경
    assert.equal(r.json.version, 2);
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 1, title: '늦은 수정' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.current.version, 2);
    assert.deepEqual(r.json.error.current.attendees, ['나', '가']);
    r = await fin.del(`/api/events/${e.event_id}?version=1`);
    assert.equal(r.status, 409);
  });

  test('월 조회: 겹침·정렬·월 넘는 일정·익일 00:00 종료(F5)·이전 달 시작 회차', async () => {
    const cal = 'team-3';
    const a = await mk(fin, cal, timed({ title: 'B 시간', start_date: '2027-03-10', end_date: '2027-03-10', start_time: '09:00', end_time: '10:00' }));
    const b = await mk(fin, cal, { title: 'A 종일', all_day: true, start_date: '2027-03-10', end_date: '2027-03-10' });
    const c = await mk(fin, cal, timed({ title: 'C 이른 시간', start_date: '2027-03-10', end_date: '2027-03-10', start_time: '08:00', end_time: '08:30' }));
    const span = await mk(fin, cal, { title: '월 넘김', all_day: true, start_date: '2027-02-26', end_date: '2027-03-02' });
    const midnight = await mk(fin, cal, timed({ title: '자정 종료', start_date: '2027-03-31', start_time: '22:00', end_date: '2027-04-01', end_time: '00:00' }));
    const weekly = await mk(fin, cal, { title: '주간 이틀', all_day: true, start_date: '2027-02-28', end_date: '2027-03-01', recurrence: { freq: 'weekly', end_type: 'never' } });
    const mar = await month(fin, cal, '2027-03');
    assert.deepEqual(mar.range, { start: '2027-03-01', end: '2027-03-31' });
    const ten = mar.events.filter((e) => e.start_date === '2027-03-10').map((e) => e.event_id);
    assert.deepEqual(ten.slice(0, 3), [b.event_id, c.event_id, a.event_id]); // 종일 먼저 → 시각
    assert.deepEqual(occs(mar, span.event_id), ['2027-02-26']);
    assert.ok(occs(mar, midnight.event_id).length === 1);
    assert.deepEqual(occs(await month(fin, cal, '2027-04'), midnight.event_id), []); // 다음 달에 안 나옴
    assert.deepEqual(occs(await month(fin, cal, '2027-02'), span.event_id), ['2027-02-26']);
    // 2/28(일)~3/1 회차는 2월에 시작해 3월에 걸치므로 3월 조회에 포함, 3/28 회차는 3/29까지(3월 안)
    assert.deepEqual(occs(mar, weekly.event_id), ['2027-02-28', '2027-03-07', '2027-03-14', '2027-03-21', '2027-03-28']);
    assert.deepEqual(occs(await month(fin, cal, '2027-04'), weekly.event_id).slice(0, 1), ['2027-04-04']);
  });

  test('매월 31일 반복: 31일 없는 달 건너뜀, count는 건너뛴 달 미산입, label', async () => {
    const e = await mk(fin, 'team-2', { title: '월말 마감', all_day: true, start_date: '2027-01-31', end_date: '2027-01-31', recurrence: { freq: 'monthly', end_type: 'count', count: 4 } });
    assert.equal(e.recurrence.label, '매월 31일 · 4회 (해당 날짜가 없는 달은 건너뜀)');
    const got = [];
    for (const m of ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09']) {
      got.push(...occs(await month(fin, 'team-2', m), e.event_id));
    }
    assert.deepEqual(got, ['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']);
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2027-02-28`)).status, 404);
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2027-08-31`)).status, 404); // count 초과
    // 개별 삭제한 회차도 count에 포함: 3/31 삭제 후에도 마지막 회차는 7/31, 8/31은 생기지 않음
    assert.equal((await fin.del(`/api/events/${e.event_id}?version=1&scope=occurrence&date=2027-03-31`)).status, 204);
    assert.deepEqual(occs(await month(fin, 'team-2', '2027-03'), e.event_id), []);
    assert.deepEqual(occs(await month(fin, 'team-2', '2027-07'), e.event_id), ['2027-07-31']);
    assert.deepEqual(occs(await month(fin, 'team-2', '2027-08'), e.event_id), []);
  });

  test('월을 넘는 반복 회차는 겹치는 두 달 모두에 같은 occurrence_date로', async () => {
    const e = await mk(fin, 'team-1', timed({ title: '월말 워크숍', start_date: '2027-05-30', end_date: '2027-06-02', start_time: '09:00', end_time: '18:00', recurrence: { freq: 'monthly', end_type: 'never' } }));
    assert.deepEqual(occs(await month(fin, 'team-1', '2027-05'), e.event_id), ['2027-05-30']);
    const jun = await month(fin, 'team-1', '2027-06');
    assert.deepEqual(occs(jun, e.event_id), ['2027-05-30', '2027-06-30']);
    const first = jun.events.find((x) => x.event_id === e.event_id);
    assert.equal(first.end_date, '2027-06-02'); // 회차 길이 유지
    assert.equal(first.is_recurring, true);
    assert.equal(first.is_exception, false);
    assert.equal(first.created_by.display_name, '김재무');
  });

  test('매주: 회차 하나 수정 + 다른 회차 삭제 → 나머지 유지, 다른 달로 옮겨도 유지, 전체 제목 수정 후 예외 보존', async () => {
    const cal = 'team-2';
    const e = await mk(fin, cal, timed({ title: '주간 회의', start_date: '2027-09-03', end_date: '2027-09-03', recurrence: { freq: 'weekly', end_type: 'until', until: '2027-10-29' } }));
    assert.equal(e.recurrence.label, '매주 금요일 · 2027-10-29까지');
    // 9/10 회차 제목·시간 수정(팀장)
    let r = await lead.patch(`/api/events/${e.event_id}`, { version: 1, scope: 'occurrence', occurrence_date: '2027-09-10', title: '주간 회의(외부)', start_time: '14:00', end_time: '15:00' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.version, 2);
    assert.equal(r.json.title, '주간 회의'); // 시리즈 값 그대로
    assert.equal(r.json.updated_by.user_id, h.uid('fin.leader@example.com'));
    assert.equal(r.json.created_by.user_id, h.uid('fin.member@example.com'));
    const o = r.json.occurrence;
    assert.deepEqual([o.occurrence_date, o.is_exception, o.title, o.start_time, o.end_time], ['2027-09-10', true, '주간 회의(외부)', '14:00', '15:00']);
    assert.deepEqual(o.overridden, ['title', 'time']);
    assert.equal(o.updated_by.user_id, h.uid('fin.leader@example.com'));
    assert.match(o.updated_at, KST_ISO);
    // 9/17 회차 삭제
    r = await fin.del(`/api/events/${e.event_id}?version=2&scope=occurrence&date=2027-09-17`);
    assert.equal(r.status, 204);
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2027-09-17`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
    assert.equal((await fin.del(`/api/events/${e.event_id}?version=3&scope=occurrence&date=2027-09-17`)).json.error.code, 'OCCURRENCE_NOT_FOUND');
    let sep = await month(fin, cal, '2027-09');
    assert.deepEqual(occs(sep, e.event_id), ['2027-09-03', '2027-09-10', '2027-09-24']);
    const ex = sep.events.find((x) => x.event_id === e.event_id && x.occurrence_date === '2027-09-10');
    assert.equal(ex.is_exception, true);
    assert.equal(ex.title, '주간 회의(외부)');
    assert.equal(ex.start_time, '14:00');
    // 9/24 회차를 10월로 옮김 → 9월에서 빠지고 10월에 표시
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 3, scope: 'occurrence', occurrence_date: '2027-09-24', start_date: '2027-10-02', end_date: '2027-10-02' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.occurrence.occurrence_date, '2027-09-24');
    assert.equal(r.json.occurrence.start_date, '2027-10-02');
    assert.deepEqual(occs(await month(fin, cal, '2027-09'), e.event_id), ['2027-09-03', '2027-09-10']);
    const oct = await month(fin, cal, '2027-10');
    assert.deepEqual(occs(oct, e.event_id), ['2027-10-01', '2027-09-24', '2027-10-08', '2027-10-15', '2027-10-22', '2027-10-29']);
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2027-09-24`)).json.occurrence.start_date, '2027-10-02');
    // 전체 제목·장소 수정 → 예외 보존, 덮어쓰지 않은 필드는 함께 바뀜
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 4, title: '주간 회의 v2', location: '본관' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.version, 5);
    sep = await month(fin, cal, '2027-09');
    const byDate = Object.fromEntries(sep.events.filter((x) => x.event_id === e.event_id).map((x) => [x.occurrence_date, x]));
    assert.deepEqual(Object.keys(byDate), ['2027-09-03', '2027-09-10']);
    assert.equal(byDate['2027-09-03'].title, '주간 회의 v2');
    assert.equal(byDate['2027-09-10'].title, '주간 회의(외부)'); // 덮어쓴 제목 유지
    assert.equal(byDate['2027-09-10'].location, '본관'); // 덮어쓰지 않은 장소는 시리즈 값
    // 시간만 전체 수정 → 시간을 덮어쓴 회차는 유지
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 5, start_time: '11:00', end_time: '12:00' });
    assert.equal(r.status, 200);
    const sep2 = await month(fin, cal, '2027-09');
    assert.equal(sep2.events.find((x) => x.event_id === e.event_id && x.occurrence_date === '2027-09-03').start_time, '11:00');
    assert.equal(sep2.events.find((x) => x.event_id === e.event_id && x.occurrence_date === '2027-09-10').start_time, '14:00');
    // 회차 값을 시리즈와 같게 되돌리면 예외 소프트 삭제(F6)
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 6, scope: 'occurrence', occurrence_date: '2027-09-10', title: '주간 회의 v2', start_time: '11:00', end_time: '12:00' });
    assert.equal(r.status, 200);
    assert.equal(r.json.occurrence.is_exception, false);
    assert.deepEqual(r.json.occurrence.overridden, []);
    // 회차 no-op
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 7, scope: 'occurrence', occurrence_date: '2027-09-03', title: '주간 회의 v2' });
    assert.equal(r.json.version, 7);
    // 회차 수정에 반복 설정 → 400, 반복 간격 상한(F2)
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 7, scope: 'occurrence', occurrence_date: '2027-09-03', recurrence: { freq: 'daily' } });
    assert.ok(r.json.error.fields.recurrence);
    r = await fin.patch(`/api/events/${e.event_id}`, { version: 7, scope: 'occurrence', occurrence_date: '2027-09-03', end_date: '2027-09-10', end_time: '12:01' });
    assert.equal(r.status, 400);
    assert.ok(r.json.error.fields.end);
  });

  test('규칙 변경: 사라질 예외는 확인 없으면 409 EXCEPTIONS_WILL_BE_REMOVED, 확인 시 소프트 삭제, 되돌려도 미부활', async () => {
    const cal = 'team-1';
    const e = await mk(plan, cal, { title: '매일 점검', all_day: true, start_date: '2027-11-01', end_date: '2027-11-01', recurrence: { freq: 'daily', end_type: 'count', count: 10 } });
    let r = await plan.patch(`/api/events/${e.event_id}`, { version: 1, scope: 'occurrence', occurrence_date: '2027-11-09', title: '9일 점검(변경)' });
    assert.equal(r.status, 200);
    r = await plan.del(`/api/events/${e.event_id}?version=2&scope=occurrence&date=2027-11-10`);
    assert.equal(r.status, 204);
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 3, scope: 'occurrence', occurrence_date: '2027-11-02', title: '2일 점검(변경)' });
    assert.equal(r.json.version, 4);
    // 5회로 줄이면 9일(수정)·10일(삭제) 예외가 사라짐 → 409
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 4, recurrence: { freq: 'daily', end_type: 'count', count: 5 } });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'EXCEPTIONS_WILL_BE_REMOVED');
    assert.equal(r.json.error.removed_count, 2);
    assert.deepEqual(r.json.error.removed, [{ occurrence_date: '2027-11-09', kind: 'modified' }, { occurrence_date: '2027-11-10', kind: 'cancelled' }]);
    assert.equal((await plan.get(`/api/events/${e.event_id}`)).json.version, 4); // 저장 안 됨
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 4, recurrence: { freq: 'daily', end_type: 'count', count: 5 }, confirm_remove_exceptions: true });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.version, 5);
    // 되돌려도 부활하지 않음(9일은 시리즈 값, 10일은 다시 보임), 2일 예외는 유지
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 5, recurrence: { freq: 'daily', end_type: 'count', count: 10 } });
    assert.equal(r.status, 200, JSON.stringify(r.json)); // 사라질 예외 없음 → 플래그 없이 저장
    const nov = await month(plan, cal, '2027-11');
    const list = nov.events.filter((x) => x.event_id === e.event_id);
    assert.equal(list.length, 10);
    assert.equal(list.find((x) => x.occurrence_date === '2027-11-09').title, '매일 점검');
    assert.equal(list.find((x) => x.occurrence_date === '2027-11-09').is_exception, false);
    assert.equal(list.find((x) => x.occurrence_date === '2027-11-02').title, '2일 점검(변경)');
    // 반복 없음 전환(F3): 남은 예외가 있으면 409, 확인 시 모든 예외 삭제
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 6, recurrence: { freq: 'none' } });
    assert.equal(r.json.error.code, 'EXCEPTIONS_WILL_BE_REMOVED');
    assert.deepEqual(r.json.error.removed, [{ occurrence_date: '2027-11-02', kind: 'modified' }]);
    r = await plan.patch(`/api/events/${e.event_id}`, { version: 6, recurrence: { freq: 'none' }, confirm_remove_exceptions: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.is_recurring, false);
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    const rows = db.prepare('SELECT occurrence_date, deleted_by, deleted_at FROM calendar_event_exceptions WHERE event_id = ? ORDER BY exception_id').all(e.event_id);
    db.close();
    assert.equal(rows.length, 3);
    for (const x of rows) {
      assert.equal(x.deleted_by, h.uid('plan.member@example.com'));
      assert.equal(x.deleted_at, '2026-11-26T01:00:00.000Z'); // 앱 시계
    }
    assert.deepEqual(occs(await month(plan, cal, '2027-11'), e.event_id), ['2027-11-01']);
  });

  test('시작일 변경도 규칙 변경: 요일이 바뀌면 기존 회차 예외 제거 대상', async () => {
    const e = await mk(fin, 'team-3', timed({ start_date: '2027-12-03', end_date: '2027-12-03', recurrence: { freq: 'weekly', end_type: 'never' } }));
    await fin.del(`/api/events/${e.event_id}?version=1&scope=occurrence&date=2027-12-10`);
    const r = await fin.patch(`/api/events/${e.event_id}`, { version: 2, start_date: '2027-12-02', end_date: '2027-12-02' });
    assert.equal(r.json.error.code, 'EXCEPTIONS_WILL_BE_REMOVED');
    // 시간만 바꾸면 예외 유지(플래그 불필요)
    const t = await fin.patch(`/api/events/${e.event_id}`, { version: 2, start_time: '15:00', end_time: '16:00' });
    assert.equal(t.status, 200);
    assert.deepEqual(occs(await month(fin, 'team-3', '2027-12'), e.event_id), ['2027-12-03', '2027-12-17', '2027-12-24', '2027-12-31']);
  });

  test('전체 삭제: 모든 회차·예외가 목록·상세에서 제외, 삭제 기록', async () => {
    const e = await mk(cfo, 'cfo', timed({ start_date: '2028-01-07', end_date: '2028-01-07', recurrence: { freq: 'weekly', end_type: 'count', count: 5 } }));
    await cfo.patch(`/api/events/${e.event_id}`, { version: 1, scope: 'occurrence', occurrence_date: '2028-01-14', title: '변경' });
    assert.equal(occs(await month(fin, 'cfo', '2028-01'), e.event_id).length, 4);
    assert.equal((await cfo.del(`/api/events/${e.event_id}?version=2&scope=series`)).status, 204);
    assert.deepEqual(occs(await month(fin, 'cfo', '2028-01'), e.event_id), []);
    assert.equal((await fin.get(`/api/events/${e.event_id}`)).json.error.code, 'EVENT_NOT_FOUND');
    assert.equal((await cfo.patch(`/api/events/${e.event_id}`, { version: 3, title: 'x' })).status, 404);
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    const row = db.prepare('SELECT deleted_by, deleted_at, version FROM calendar_events WHERE event_id = ?').get(e.event_id);
    db.close();
    assert.equal(row.deleted_by, h.uid('cfo@example.com'));
    assert.equal(row.version, 3);
  });

  test('반복 없는 일정 상세 date = start_date만, 주차 무관 월 기본값', async () => {
    const e = await mk(fin, 'team-2', timed({ start_date: '2026-11-30', end_date: '2026-11-30' }));
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2026-11-30`)).json.occurrence.occurrence_date, '2026-11-30');
    assert.equal((await fin.get(`/api/events/${e.event_id}?date=2026-12-01`)).status, 404);
    const def = await fin.get('/api/calendars/team-2/events');
    assert.equal(def.json.month, '2026-11');
    assert.ok(occs(def.json, e.event_id).length === 1);
  });
});

describe('schema 7 -> 8 마이그레이션(데이터 보존)', () => {
  const dir = tmpDir();
  after(() => rmDir(dir));
  const USERS = [
    { email: 'fin.member@example.com', display_name: '김재무', team_id: 2, role: 'member' },
    { email: 'fin.leader@example.com', display_name: '이재무장', team_id: 2, role: 'leader' },
    { email: 'plan.member@example.com', display_name: '박기획', team_id: 1, role: 'member' },
    { email: 'cfo@example.com', display_name: '강씨에프오', team_id: null, role: 'cfo' },
  ];
  function snap(p) {
    const db = new DatabaseSync(p, { readOnly: true });
    try {
      const objs = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => `${r.type}:${r.name}`);
      return {
        version: db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value,
        tasks: db.prepare('SELECT * FROM weekly_tasks ORDER BY task_id').all().map((r) => ({ ...r })),
        comments: objs.includes('table:task_comments') ? db.prepare('SELECT * FROM task_comments ORDER BY comment_id').all().map((r) => ({ ...r })) : null,
        users: db.prepare('SELECT * FROM users ORDER BY user_id').all().map((r) => ({ ...r })),
        objects: objs,
      };
    } finally {
      db.close();
    }
  }
  const quiet = (fn) => {
    const l = console.log;
    const w = console.warn;
    const logs = [];
    console.log = (m) => logs.push(String(m));
    console.warn = (m) => logs.push(String(m));
    try {
      return { result: fn(), logs };
    } finally {
      console.log = l;
      console.warn = w;
    }
  };
  const NEW_OBJECTS = [
    'table:calendar_events',
    'table:calendar_event_exceptions',
    'index:idx_calendar_events_calendar',
    'index:ux_calendar_event_exceptions_active',
    'trigger:trg_calendar_events_creator_immutable',
    'trigger:trg_calendar_event_exceptions_immutable',
  ];

  test('openDb: v7 -> 8, 업무·코멘트·사용자 보존, 일정 테이블 추가(새 DB와 같은 열), 멱등', () => {
    const p = path.join(dir, 'v7a.db');
    makeV7Db(p, USERS);
    const b = snap(p);
    assert.equal(b.version, '7');
    assert.equal(b.comments.length, 2);
    const { result: db, logs } = quiet(() => openDb(p));
    db.close();
    assert.ok(logs.some((m) => /\[migrate\] DB 스키마 7 -> 8 완료/.test(m)), logs.join('\n'));
    assert.ok(!logs.some((m) => /6 -> 7/.test(m)));
    const a = snap(p);
    assert.equal(a.version, SCHEMA_VERSION);
    assert.equal(SCHEMA_VERSION, '8');
    assert.deepEqual(a.tasks, b.tasks);
    assert.deepEqual(a.comments, b.comments);
    assert.deepEqual(a.users, b.users);
    for (const o of b.objects) assert.ok(a.objects.includes(o), o);
    for (const o of NEW_OBJECTS) assert.ok(a.objects.includes(o), o);
    const fresh = openDb(':memory:');
    const cols = (d, t) => d.prepare(`PRAGMA table_info(${t})`).all().map((c) => `${c.name}:${c.type}:${c.notnull}`);
    const m = new DatabaseSync(p, { readOnly: true });
    for (const t of ['calendar_events', 'calendar_event_exceptions']) assert.deepEqual(cols(m, t), cols(fresh, t));
    m.close();
    fresh.close();
    const { result: again } = quiet(() => openDb(p));
    again.close();
    assert.deepEqual(snap(p), a);
  });

  test('실패 시 원상태: 버전 7·일정 테이블 없음', () => {
    const p = path.join(dir, 'v7fail.db');
    makeV7Db(p, USERS);
    const b = snap(p);
    quiet(() => assert.throws(() => openDb(p, { beforeCommit: () => { throw new Error('강제 실패'); } }), /강제 실패/));
    assert.deepEqual(snap(p), b);
  });

  test('v5·v6에서 8까지 한 번에(단계 로그), 기존 행 보존', () => {
    for (const [name, make, expectLogs] of [
      ['v5', makeV5Db, ['5 -> 6', '6 -> 7', '7 -> 8']],
      ['v6', makeV6Db, ['6 -> 7', '7 -> 8']],
    ]) {
      const p = path.join(dir, `${name}to8.db`);
      make(p, USERS);
      const b = snap(p);
      const { result: db, logs } = quiet(() => openDb(p));
      db.close();
      for (const l of expectLogs) assert.ok(logs.some((m) => m.includes(`DB 스키마 ${l} 완료`)), `${name} ${l}`);
      const a = snap(p);
      assert.equal(a.version, '8');
      assert.equal(a.tasks.length, b.tasks.length);
      for (const o of NEW_OBJECTS) assert.ok(a.objects.includes(o), `${name} ${o}`);
      assert.ok(a.objects.includes('table:task_comments'));
    }
  });

  test('npm run db:migrate: v7 -> 8 완료, 다시 실행하면 이미 최신', () => {
    const p = path.join(dir, 'v7script.db');
    makeV7Db(p, USERS);
    const b = snap(p);
    const run = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-migrate.js')], { env: childEnv({ DB_PATH: p }), encoding: 'utf8' });
    let r = run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /schema_version 7 -> 8 완료/);
    assert.deepEqual(snap(p).comments, b.comments);
    r = run();
    assert.match(r.stdout, /이미 최신\(schema_version 8\)/);
  });

  test('v7 DB로 서버 기동: 자동 마이그레이션 후 기존 업무·코멘트 조회, 일정 등록', async () => {
    const d = tmpDir();
    const p = path.join(d, 'v7srv.db');
    const ids = makeV7Db(p, USERS);
    const srv = await startServer({ DB_PATH: p, FAKE_NOW });
    try {
      assert.match(srv.output(), /\[migrate\] DB 스키마 7 -> 8 완료/);
      const h = await setup(srv);
      const fin = await h.login('fin.member@example.com');
      const t = await fin.get(`/api/tasks/${ids.P}`);
      assert.equal(t.status, 200);
      assert.equal(t.json.comment_count, 1);
      const c = await fin.get(`/api/tasks/${ids.P}/comments`);
      assert.deepEqual(c.json.comments.map((x) => x.comment_id), [ids.comments.c1]);
      const e = await mk(fin, 'team-2', timed());
      assert.equal(e.version, 1);
    } finally {
      await srv.stop();
      rmDir(d);
    }
  });
});
