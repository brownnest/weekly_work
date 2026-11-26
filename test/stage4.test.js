'use strict';
// 4단계: 실적 생성(to-actual)·이월·Drop·중복 방지. 임시 DB + FAKE_NOW. docs/api_contract_stage4.md.
// 이월은 G절(2026-11-25 변경): POST /api/tasks + carry_from_task_id, 후보 GET /api/tasks/carry-candidates,
// 중복 방지 키 = 계보 키(carry_key) + 대상 주차. POST /api/tasks/:id/carry는 제거(404).
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { startServer, client } = require('./helpers');
const { deriveTarget, carryKeyOf, isDerivedUniqueViolation, isCarryUniqueViolation } = require('../server/tasks');
const { can } = require('../server/permissions');

const FAKE_NOW = '2026-11-25T10:00:00+09:00';
const RD = '2026-11-27';

describe('4단계 순수 함수', () => {
  test('deriveTarget: 실적 생성 plan(R)->actual(R+7), 이월 actual(R)->plan(R)·plan(R)->plan(R+7)', () => {
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2026-11-27' }, 'to_actual'), { kind: 'actual', report_date: '2026-12-04' });
    assert.equal(deriveTarget({ kind: 'actual', report_date: '2026-11-27' }, 'to_actual'), null);
    assert.deepEqual(deriveTarget({ kind: 'actual', report_date: '2026-11-27' }, 'carry'), { kind: 'plan', report_date: '2026-11-27' });
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2026-11-27' }, 'carry'), { kind: 'plan', report_date: '2026-12-04' });
    assert.equal(deriveTarget({ kind: 'plan', report_date: '2026-11-27' }, 'move'), null);
  });

  test('deriveTarget: 연말·월말 넘김(KST 날짜 기준, TZ 무관)', () => {
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2026-12-25' }, 'to_actual'), { kind: 'actual', report_date: '2027-01-01' });
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2026-12-25' }, 'carry'), { kind: 'plan', report_date: '2027-01-01' });
    assert.deepEqual(deriveTarget({ kind: 'actual', report_date: '2027-01-01' }, 'carry'), { kind: 'plan', report_date: '2027-01-01' });
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2027-12-31' }, 'to_actual'), { kind: 'actual', report_date: '2028-01-07' });
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2028-02-25' }, 'carry'), { kind: 'plan', report_date: '2028-03-03' }); // 윤년 2/29 포함
    assert.deepEqual(deriveTarget({ kind: 'plan', report_date: '2027-02-26' }, 'to_actual'), { kind: 'actual', report_date: '2027-03-05' });
  });

  test('carryKeyOf: plan은 자기 id, 실적 생성으로 만든 actual은 원 계획 id, 그 외 actual은 자기 id', () => {
    assert.equal(carryKeyOf({ task_id: 7, kind: 'plan', source_task_id: null, source_action: null }), 7);
    assert.equal(carryKeyOf({ task_id: 8, kind: 'plan', source_task_id: 3, source_action: 'carry' }), 8); // 이월된 계획도 자기 id
    assert.equal(carryKeyOf({ task_id: 9, kind: 'actual', source_task_id: 7, source_action: 'to_actual' }), 7);
    assert.equal(carryKeyOf({ task_id: 10, kind: 'actual', source_task_id: null, source_action: null }), 10);
  });

  test('권한: 실적 생성·이월·Drop은 팀원·팀장만(CFO·중지 불가)', () => {
    for (const a of ['task_to_actual', 'task_carry', 'task_drop']) {
      assert.equal(can({ role: 'member', is_active: 1 }, a), true);
      assert.equal(can({ role: 'leader', is_active: 1 }, a), true);
      assert.equal(can({ role: 'cfo', is_active: 1 }, a), false);
      assert.equal(can({ role: 'member', is_active: 0 }, a), false);
    }
  });

  test('유니크 위반 판별: 실적 생성(source_task_id)·이월(carry_key)', () => {
    assert.equal(isDerivedUniqueViolation(new Error('UNIQUE constraint failed: weekly_tasks.source_task_id')), true);
    assert.equal(isDerivedUniqueViolation(new Error('UNIQUE constraint failed: users.email')), false);
    assert.equal(isDerivedUniqueViolation(null), false);
    assert.equal(isCarryUniqueViolation(new Error('UNIQUE constraint failed: weekly_tasks.carry_key, weekly_tasks.report_date')), true);
    assert.equal(isCarryUniqueViolation(new Error('UNIQUE constraint failed: weekly_tasks.source_task_id')), false);
    assert.equal(isCarryUniqueViolation(undefined), false);
  });
});

describe('4단계 실적 생성·이월·Drop API', () => {
  let srv;
  let accounts;
  const uid = (email) => accounts.find((a) => a.email === email).user_id;
  const login = async (email) => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: uid(email) });
    assert.equal(r.status, 200, email);
    return cl;
  };
  const base = (over = {}) => ({
    team_id: 2, report_date: RD, kind: 'plan', group_name: '회계', title: '이월 테스트 업무', due_date: '2026-12-02', content: '원본 내용\n둘째 줄', ...over,
  });
  const create = async (cl, over) => {
    const r = await cl.post('/api/tasks', base(over));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json;
  };
  /** 이월 생성 요청(POST /api/tasks + carry_from_task_id). 기본값은 원본 값으로 미리 채운 폼과 같다. */
  const carryReq = (cl, src, over = {}) =>
    cl.post('/api/tasks', {
      team_id: src.team_id,
      report_date: deriveTarget(src, 'carry').report_date,
      kind: 'plan',
      group_name: src.group_name,
      title: src.title,
      due_date: src.due_date,
      content: src.content,
      carry_from_task_id: src.task_id,
      ...over,
    });
  const carry = async (cl, src, over) => {
    const r = await carryReq(cl, src, over);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json;
  };
  const withDb = (fn) => {
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const dbRow = (id) => withDb((db) => ({ ...db.prepare('SELECT * FROM weekly_tasks WHERE task_id = ?').get(id) }));
  const activeDerivedCount = (srcId, action) =>
    withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM weekly_tasks WHERE source_task_id = ? AND source_action = ? AND deleted_at IS NULL').get(srcId, action).n);
  const activeCarryByKey = (key, rd) =>
    withDb((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM weekly_tasks WHERE carry_key = ? AND report_date = ? AND source_action = 'carry' AND deleted_at IS NULL").get(key, rd).n
    );
  const candidates = async (cl, teamId, rd) => {
    const r = await cl.get(`/api/tasks/carry-candidates?team_id=${teamId}&report_date=${rd}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };

  let fin, fin2, finLeader, plan, cfo;
  before(async () => {
    srv = await startServer({ FAKE_NOW, TZ: 'America/Los_Angeles' });
    accounts = (await client(srv.base).get('/api/dev/accounts')).json;
    fin = await login('fin.member@example.com');
    fin2 = await login('fin.member@example.com'); // 같은 사용자의 두 번째 세션(중복 클릭·다른 탭)
    finLeader = await login('fin.leader@example.com');
    plan = await login('plan.member@example.com');
    cfo = await login('cfo@example.com');
  });
  after(async () => {
    await srv.stop();
  });

  // ---------------- 실적 생성(to-actual): 기존 방식 유지 ----------------

  test('실적 생성: plan(11/27) -> actual(12/04), 복사 필드, 작성중, created_by = 실행자(동료), 원본 불변, can_carry 없음', async () => {
    const src = await create(fin);
    await fin.patch(`/api/tasks/${src.task_id}`, { version: 1, action: 'confirm' });
    const before = dbRow(src.task_id);
    const r = await plan.post(`/api/tasks/${src.task_id}/to-actual`, { title: '본문 무시', report_date: '2030-01-04', created_by: uid('fin.member@example.com') });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const n = r.json;
    assert.equal(n.team_id, 2);
    assert.equal(n.kind, 'actual');
    assert.equal(n.report_date, '2026-12-04');
    assert.equal(n.group_name, '회계');
    assert.equal(n.title, '이월 테스트 업무');
    assert.equal(n.due_date, '2026-12-02');
    assert.equal(n.content, '원본 내용\n둘째 줄');
    assert.equal(n.status, 'draft');
    assert.equal(n.confirmed_by, null);
    assert.equal(n.version, 1);
    assert.equal(n.created_by.user_id, uid('plan.member@example.com'));
    assert.equal(n.is_dropped, false);
    assert.equal(n.source_action, 'to_actual');
    assert.equal(n.source_action_label, '실적 생성');
    assert.deepEqual(n.source, { task_id: src.task_id, team_id: 2, report_date: RD, kind: 'plan', kind_label: '차주 계획', title: '이월 테스트 업무', deleted: false });
    assert.deepEqual(n.derived, []);
    assert.equal(n.can_to_actual, false); // actual
    assert.equal(n.can_drop, false);
    assert.equal(Object.prototype.hasOwnProperty.call(n, 'can_carry'), false); // G5 제거
    assert.deepEqual(dbRow(src.task_id), before); // 원본 불변
    const s = (await fin.get(`/api/tasks/${src.task_id}`)).json;
    assert.equal(s.status, 'confirmed');
    assert.equal(s.version, 2);
    assert.deepEqual(s.derived, [{ task_id: n.task_id, action: 'to_actual', action_label: '실적 생성', report_date: '2026-12-04', kind: 'actual' }]);
    assert.equal(s.can_to_actual, false);
    assert.equal((await plan.get(`/api/tasks/${n.task_id}`)).json.can_confirm, true);
    assert.equal((await fin.get(`/api/tasks/${n.task_id}`)).json.can_confirm, false);
  });

  test('실적 생성: CFO 403, 없음 404, actual 원본 400 INVALID_SOURCE_KIND, 중복 409, 동시 5건 -> 1건', async () => {
    const p = await create(fin, { title: '실적 생성 검사' });
    const c = await cfo.post(`/api/tasks/${p.task_id}/to-actual`);
    assert.equal(c.status, 403);
    assert.equal(c.json.error.code, 'FORBIDDEN');
    assert.equal((await cfo.get(`/api/tasks/${p.task_id}`)).json.can_to_actual, false);
    for (const id of ['999999', 'abc', '0']) {
      const r = await fin.post(`/api/tasks/${id}/to-actual`);
      assert.equal(r.status, 404, id);
      assert.equal(r.json.error.code, 'TASK_NOT_FOUND');
    }
    const a = await create(fin, { kind: 'actual', title: '실적 원본' });
    const ia = await fin.post(`/api/tasks/${a.task_id}/to-actual`);
    assert.equal(ia.status, 400);
    assert.equal(ia.json.error.code, 'INVALID_SOURCE_KIND');

    const clients = [fin, finLeader, plan, fin2, finLeader];
    const ta = await Promise.all(clients.map((cl) => cl.post(`/api/tasks/${p.task_id}/to-actual`)));
    assert.deepEqual(ta.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
    const created = ta.find((r) => r.status === 201).json;
    for (const r of ta.filter((x) => x.status === 409)) {
      assert.equal(r.json.error.code, 'DUPLICATE_DERIVED');
      assert.equal(r.json.error.existing.task_id, created.task_id);
    }
    assert.equal(activeDerivedCount(p.task_id, 'to_actual'), 1);
    assert.equal(dbRow(p.task_id).version, 1);
  });

  test('연말 넘김: 12/25 계획 -> 2027-01-01 실적, 같은 계보 이월은 2027-01-01 계획 1건', async () => {
    const p = await create(fin, { report_date: '2026-12-25', title: '연말 계획' });
    const ta = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json;
    assert.equal(ta.report_date, '2027-01-01');
    assert.equal(ta.kind, 'actual');
    const ca = await carry(fin, p);
    assert.equal(ca.report_date, '2027-01-01');
    assert.equal(ca.kind, 'plan');
    // 실적 경로로 같은 주 이월은 409(계보 키 동일)
    const cc = await carryReq(fin, ta);
    assert.equal(cc.status, 409);
    assert.equal(cc.json.error.existing.task_id, ca.task_id);
    const w = (await fin.get('/api/teams/2/weekly?report_date=2027-01-01')).json;
    const item = w.plan.items.find((i) => i.task_id === ca.task_id);
    assert.deepEqual(item, (await fin.get(`/api/tasks/${ca.task_id}`)).json);
  });

  // ---------------- 이월: 엔드포인트 제거 ----------------

  test('POST /api/tasks/:id/carry는 제거됨(404), 아무것도 만들지 않음', async () => {
    const p = await create(fin, { title: '제거된 엔드포인트' });
    for (const cl of [fin, cfo]) {
      const r = await cl.post(`/api/tasks/${p.task_id}/carry`, {});
      assert.equal(r.status, 404);
      assert.equal(r.json.error.code, 'NOT_FOUND');
    }
    assert.equal(activeDerivedCount(p.task_id, 'carry'), 0);
  });

  // ---------------- 이월 후보 조회(G2) ----------------

  test('후보 조회: 본인 최초 등록·같은 팀·actual(R)·plan(R-7)만, 삭제·Drop 제외, plan 먼저 created_at 순', async () => {
    // 준법팀(3)·2027년 주차로 다른 테스트와 분리. R = 2027-03-12, R-7 = 2027-03-05
    const R = '2027-03-12';
    const mk = (cl, over) => create(cl, { team_id: 3, group_name: '준법', due_date: null, ...over });
    const a1 = await mk(fin, { kind: 'actual', report_date: R, title: '실적 R-1' });
    const p1 = await mk(fin, { kind: 'plan', report_date: '2027-03-05', title: '계획 R-7 첫째' });
    const a2 = await mk(fin, { kind: 'actual', report_date: R, title: '실적 R-2' });
    const p2 = await mk(fin, { kind: 'plan', report_date: '2027-03-05', title: '계획 R-7 둘째' });
    // 제외 대상
    await mk(fin, { kind: 'plan', report_date: R, title: '계획 R(주차 다름)' });
    await mk(fin, { kind: 'actual', report_date: '2027-03-05', title: '실적 R-7(주차 다름)' });
    await mk(fin, { kind: 'plan', report_date: '2027-02-26', title: '계획 R-14(주차 다름)' });
    await mk(fin, { kind: 'actual', report_date: '2027-03-19', title: '실적 R+7(주차 다름)' });
    await mk(finLeader, { kind: 'plan', report_date: '2027-03-05', title: '팀장 계획(타인)' });
    await mk(fin2, { kind: 'actual', report_date: R, title: '같은 사용자 다른 세션' }).then((x) => assert.ok(x.task_id)); // 본인 = 후보
    await create(fin, { team_id: 1, group_name: 'IR', kind: 'plan', report_date: '2027-03-05', title: '기획팀 계획(다른 팀)' });
    const gone = await mk(fin, { kind: 'plan', report_date: '2027-03-05', title: '삭제된 계획' });
    assert.equal((await fin.del(`/api/tasks/${gone.task_id}?version=1`)).status, 204);
    // Drop된 이월 계획(plan R-7): 실적(R-14) -> 이월 계획(R-7) -> Drop
    const old = await mk(fin, { kind: 'actual', report_date: '2027-02-26', title: '오래된 실적' });
    const oldPlan = await mk(fin, { kind: 'plan', report_date: '2027-02-26', title: '오래된 계획' });
    const dropped = await carry(fin, oldPlan, { title: 'Drop될 이월 계획' }); // plan(2027-03-05)
    assert.equal((await fin.patch(`/api/tasks/${dropped.task_id}`, { version: 1, is_dropped: true })).status, 200);
    const keptCarry = await carry(fin, old, { title: '이월된 계획(후보)', report_date: '2027-02-26' }); // plan(2027-02-26) -> 후보 아님(R-14)
    assert.equal(keptCarry.report_date, '2027-02-26');
    // 동료가 수정한 본인 항목도 후보(최초 등록자 기준), 확정 여부 무관
    assert.equal((await finLeader.patch(`/api/tasks/${p2.task_id}`, { version: 1, content: '동료 수정' })).status, 200);
    assert.equal((await fin.patch(`/api/tasks/${a1.task_id}`, { version: 1, action: 'confirm' })).status, 200);

    const res = await candidates(fin, 3, R);
    assert.equal(res.team_id, 3);
    assert.equal(res.report_date, R);
    const titles = res.items.map((i) => i.title);
    assert.deepEqual(titles, ['계획 R-7 첫째', '계획 R-7 둘째', '실적 R-1', '실적 R-2', '같은 사용자 다른 세션']);
    const i0 = res.items[0];
    assert.deepEqual(i0, {
      task_id: p1.task_id, kind: 'plan', kind_label: '차주 계획', group_name: '준법', title: '계획 R-7 첫째',
      content: p1.content, report_date: '2027-03-05', status: 'draft', existing_carry: null,
    });
    assert.equal(res.items.find((i) => i.task_id === p2.task_id).content, '동료 수정');
    assert.equal(res.items.find((i) => i.task_id === a1.task_id).status, 'confirmed');
    assert.equal(res.items.find((i) => i.task_id === a2.task_id).kind_label, '주간 실적');

    // 다른 사용자는 자기 항목만
    const lead = await candidates(finLeader, 3, R);
    assert.deepEqual(lead.items.map((i) => i.title), ['팀장 계획(타인)']);
    // 다른 팀 조회: 기획팀 R에는 fin의 기획팀 계획(R-7)만
    assert.deepEqual((await candidates(fin, 1, R)).items.map((i) => i.title), ['기획팀 계획(다른 팀)']);
    // 다른 주차: R-7 = 2027-03-05 기준이면 실적(03-05)·계획(02-26)
    const prev = (await candidates(fin, 3, '2027-03-05')).items.map((i) => i.title);
    assert.deepEqual(prev, ['계획 R-14(주차 다름)', '오래된 계획', '이월된 계획(후보)', '실적 R-7(주차 다름)']);
  });

  test('후보 조회: existing_carry(같은 계보) 표시, 이월 삭제 후 null로 복귀', async () => {
    const R = '2027-04-09';
    const p = await create(fin, { team_id: 3, group_name: '준법', report_date: '2027-04-02', title: '계보 계획' });
    const a = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json; // actual(04-09), 본인 생성
    let res = await candidates(fin, 3, R);
    assert.deepEqual(res.items.map((i) => [i.task_id, i.existing_carry]), [[p.task_id, null], [a.task_id, null]]);
    const c = await carry(fin, a, { title: '실적 경로 이월' });
    res = await candidates(fin, 3, R);
    const ex = { task_id: c.task_id, report_date: R, title: '실적 경로 이월' };
    assert.deepEqual(res.items.map((i) => i.existing_carry), [ex, ex]); // 계획 P·실적 A 모두 이미 이월됨
    assert.equal((await fin.del(`/api/tasks/${c.task_id}?version=1`)).status, 204);
    res = await candidates(fin, 3, R);
    assert.deepEqual(res.items.map((i) => i.existing_carry), [null, null]);
  });

  test('후보 조회: CFO 403, 형식 오류 400, 없는 팀 404, 금요일 아님 400 INVALID_REPORT_DATE, 경로 충돌 없음', async () => {
    const f = await cfo.get('/api/tasks/carry-candidates?team_id=2&report_date=2026-11-27');
    assert.equal(f.status, 403);
    assert.equal(f.json.error.code, 'FORBIDDEN');
    assert.equal((await cfo.get('/api/tasks/carry-candidates')).status, 403); // 권한이 먼저
    for (const qs of ['', '?report_date=2026-11-27', '?team_id=abc&report_date=2026-11-27', '?team_id=0&report_date=2026-11-27', '?team_id=2&team_id=3&report_date=2026-11-27']) {
      const r = await fin.get(`/api/tasks/carry-candidates${qs}`);
      assert.equal(r.status, 400, qs);
      assert.equal(r.json.error.code, 'BAD_REQUEST', qs);
    }
    const nf = await fin.get('/api/tasks/carry-candidates?team_id=99&report_date=2026-11-27');
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'TEAM_NOT_FOUND');
    for (const rd of ['', '2026-13-01', '20261127', 'x']) {
      const r = await fin.get(`/api/tasks/carry-candidates?team_id=2&report_date=${rd}`);
      assert.equal(r.status, 400, rd);
      assert.equal(r.json.error.code, 'BAD_REQUEST', rd);
    }
    const th = await fin.get('/api/tasks/carry-candidates?team_id=2&report_date=2026-11-26');
    assert.equal(th.status, 400);
    assert.equal(th.json.error.code, 'INVALID_REPORT_DATE');
    // 비로그인 401
    assert.equal((await client(srv.base).get('/api/tasks/carry-candidates?team_id=2&report_date=2026-11-27')).status, 401);
  });

  // ---------------- 이월 생성(G3) ----------------

  test('이월 생성: actual(R)->plan(R)·plan(R)->plan(R+7), 원본 연결, 필드는 요청 본문 값, 저장(confirm)도 가능, 원본 불변', async () => {
    const a = await create(fin, { kind: 'actual', title: '실적 원본 이월', content: '실적 내용' });
    const before = dbRow(a.task_id);
    const c1 = await carryReq(fin, a, { group_name: '자금', title: '  고친 업무명  ', content: '새 계획 내용', due_date: '2026-12-03', created_by: uid('plan.member@example.com'), source_action: 'to_actual' });
    assert.equal(c1.status, 201, JSON.stringify(c1.json));
    const n = c1.json;
    assert.equal(n.team_id, 2);
    assert.equal(n.kind, 'plan');
    assert.equal(n.report_date, RD);
    assert.equal(n.group_name, '자금');
    assert.equal(n.title, '고친 업무명');
    assert.equal(n.content, '새 계획 내용');
    assert.equal(n.due_date, '2026-12-03');
    assert.equal(n.status, 'draft');
    assert.equal(n.version, 1);
    assert.equal(n.created_by.user_id, uid('fin.member@example.com'));
    assert.equal(n.source_action, 'carry');
    assert.equal(n.source_action_label, '이월');
    assert.deepEqual(n.source, { task_id: a.task_id, team_id: 2, report_date: RD, kind: 'actual', kind_label: '주간 실적', title: '실적 원본 이월', deleted: false });
    assert.equal(n.can_drop, true);
    assert.equal(n.is_dropped, false);
    assert.equal(Object.prototype.hasOwnProperty.call(n, 'can_carry'), false);
    assert.equal(dbRow(n.task_id).carry_key, a.task_id);
    assert.deepEqual(dbRow(a.task_id), before);
    assert.deepEqual((await fin.get(`/api/tasks/${a.task_id}`)).json.derived, [
      { task_id: n.task_id, action: 'carry', action_label: '이월', report_date: RD, kind: 'plan' },
    ]);

    // 계획 원본 -> R+7, 저장(confirm)이면 확정 + 확정자 본인, 예정일 생략 시 null(원본 값을 강제 복사하지 않음)
    const p = await create(fin, { title: '계획 원본 이월' });
    const c2 = await carryReq(fin, p, { due_date: undefined, content: undefined, action: 'confirm' });
    assert.equal(c2.status, 201, JSON.stringify(c2.json));
    assert.equal(c2.json.report_date, '2026-12-04');
    assert.equal(c2.json.due_date, null);
    assert.equal(c2.json.content, '');
    assert.equal(c2.json.status, 'confirmed');
    assert.equal(c2.json.confirmed_by.user_id, uid('fin.member@example.com'));
    assert.equal(dbRow(c2.json.task_id).carry_key, p.task_id);
    // 이월된 계획에서 다시 이월(R+14): 계보 키는 이월된 계획 자신
    const c3 = await carry(fin, c2.json);
    assert.equal(c3.report_date, '2026-12-11');
    assert.equal(dbRow(c3.task_id).carry_key, c2.json.task_id);
  });

  test('이월 생성 오류: 403 FORBIDDEN -> 400 형식 -> 400 kind -> 404 -> 403 CARRY_NOT_OWNER -> 400 팀 -> 400 주차 -> 409 Drop', async () => {
    const mine = await create(fin, { title: '내 계획' }); // plan(11/27) -> 대상 12/04
    const countCarry = () => withDb((db) => db.prepare("SELECT COUNT(*) AS n FROM weekly_tasks WHERE source_action = 'carry'").get().n);
    const n0 = countCarry();

    // CFO 403 (원본 검사 전)
    const c = await carryReq(cfo, mine, { carry_from_task_id: 999999 });
    assert.equal(c.status, 403);
    assert.equal(c.json.error.code, 'FORBIDDEN');
    // carry_from_task_id 형식 400
    for (const v of ['abc', String(mine.task_id), 0, -1, 1.5, true, {}, []]) {
      const r = await carryReq(fin, mine, { carry_from_task_id: v });
      assert.equal(r.status, 400, JSON.stringify(v));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields.carry_from_task_id, JSON.stringify(v));
    }
    // kind=actual + carry_from 400 (원본이 없어도 형식 단계에서)
    for (const id of [mine.task_id, 999999]) {
      const r = await carryReq(fin, mine, { kind: 'actual', carry_from_task_id: id });
      assert.equal(r.status, 400);
      assert.ok(r.json.error.fields.carry_from_task_id);
    }
    // 다른 필드 오류와 함께 보고
    const both = await carryReq(fin, mine, { title: '', carry_from_task_id: 'x' });
    assert.ok(both.json.error.fields.title && both.json.error.fields.carry_from_task_id);
    // 없음·삭제 404
    const nf = await carryReq(fin, mine, { carry_from_task_id: 999999 });
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'CARRY_SOURCE_NOT_FOUND');
    const gone = await create(fin, { title: '삭제된 원본' });
    await fin.del(`/api/tasks/${gone.task_id}?version=1`);
    assert.equal((await carryReq(fin, gone)).json.error.code, 'CARRY_SOURCE_NOT_FOUND');
    // 타인 원본 403 (팀장·동료 모두), 팀·주차가 틀려도 403이 먼저
    const others = await create(finLeader, { title: '팀장 계획' });
    for (const cl of [fin, plan]) {
      const r = await carryReq(cl, others);
      assert.equal(r.status, 403);
      assert.equal(r.json.error.code, 'CARRY_NOT_OWNER');
    }
    const fo = await carryReq(fin, others, { team_id: 1, group_name: 'IR', report_date: '2027-01-01' });
    assert.equal(fo.json.error.code, 'CARRY_NOT_OWNER');
    // 팀장도 동료의 업무는 이월 불가
    assert.equal((await carryReq(finLeader, mine)).json.error.code, 'CARRY_NOT_OWNER');
    // 팀 불일치 400 (주차까지 틀려도 팀이 먼저)
    const tm = await carryReq(fin, mine, { team_id: 1, group_name: 'IR' });
    assert.equal(tm.status, 400);
    assert.equal(tm.json.error.code, 'CARRY_TEAM_MISMATCH');
    assert.equal((await carryReq(fin, mine, { team_id: 1, group_name: 'IR', report_date: '2027-01-01' })).json.error.code, 'CARRY_TEAM_MISMATCH');
    // 주차 불일치 400: plan(11/27)은 12/04만, actual(11/27)은 11/27만
    for (const rd of ['2026-11-27', '2026-12-11', '2026-11-20']) {
      const r = await carryReq(fin, mine, { report_date: rd });
      assert.equal(r.status, 400, rd);
      assert.equal(r.json.error.code, 'CARRY_WEEK_MISMATCH');
    }
    const act = await create(fin, { kind: 'actual', title: '내 실적' });
    assert.equal((await carryReq(fin, act, { report_date: '2026-12-04' })).json.error.code, 'CARRY_WEEK_MISMATCH');
    // Drop 409 (주차가 틀리면 주차가 먼저)
    const dsrc = await create(fin, { kind: 'actual', title: 'Drop 원본' });
    const dc = await carry(fin, dsrc); // plan(11/27), 원등록자 fin
    await fin.patch(`/api/tasks/${dc.task_id}`, { version: 1, is_dropped: true });
    const dr = await carryReq(fin, { ...dc, is_dropped: true });
    assert.equal(dr.status, 409);
    assert.equal(dr.json.error.code, 'TASK_DROPPED');
    assert.equal(dr.json.error.current.task_id, dc.task_id);
    assert.equal((await carryReq(fin, dc, { report_date: '2026-11-27' })).json.error.code, 'CARRY_WEEK_MISMATCH');
    // 오류 요청은 아무것도 만들지 않음 (dc 1건만 늘어남)
    assert.equal(countCarry(), n0 + 1);
  });

  test('교차 중복: 계획 P와 P에서 만든 실적 A 중 어느 쪽에서 이월해도 같은 주 1건(409 DUPLICATE_DERIVED + existing)', async () => {
    // 1) 계획 경로 먼저 -> 실적 경로 409
    const p = await create(fin, { title: '교차 1' });
    const a = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json; // actual(12/04), fin 생성
    const viaPlan = await carry(fin, p); // plan(12/04)
    const dup = await carryReq(fin, a, { title: '다른 제목이어도' });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'DUPLICATE_DERIVED');
    assert.deepEqual(dup.json.error.existing, (await fin.get(`/api/tasks/${viaPlan.task_id}`)).json);
    assert.equal((await carryReq(fin, p)).status, 409); // 같은 경로 재시도도 409

    // 2) 실적 경로 먼저 -> 계획 경로 409, 실적 생성자가 동료여도 같은 계보
    const p2 = await create(finLeader, { title: '교차 2' });
    const a2 = (await fin.post(`/api/tasks/${p2.task_id}/to-actual`)).json; // A2 원등록자 fin
    const viaActual = await carry(fin, a2);
    assert.equal(dbRow(viaActual.task_id).carry_key, p2.task_id);
    const dup2 = await carryReq(finLeader, p2);
    assert.equal(dup2.status, 409);
    assert.equal(dup2.json.error.code, 'DUPLICATE_DERIVED');
    assert.equal(dup2.json.error.existing.task_id, viaActual.task_id);
    assert.equal(activeCarryByKey(p2.task_id, '2026-12-04'), 1);

    // 3) 이월 계획 삭제 후 다른 경로로 다시 가능
    assert.equal((await fin.del(`/api/tasks/${viaActual.task_id}?version=1`)).status, 204);
    const again = await carryReq(finLeader, p2);
    assert.equal(again.status, 201);
    assert.equal(activeCarryByKey(p2.task_id, '2026-12-04'), 1);
  });

  test('동시 요청: 같은 계보 이월 5건(계획·실적 경로 섞음) -> 201 하나, 나머지 409, DB 활성 1건', async () => {
    for (let round = 0; round < 3; round++) {
      const p = await create(fin, { title: `동시 ${round}` });
      const a = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json;
      const reqs = [
        carryReq(fin, p),
        carryReq(fin2, a),
        carryReq(fin, a, { title: '동시 실적 경로' }),
        carryReq(fin2, p, { action: 'confirm' }),
        carryReq(fin, p),
      ];
      const res = await Promise.all(reqs);
      assert.deepEqual(res.map((r) => r.status).sort(), [201, 409, 409, 409, 409], JSON.stringify(res.map((r) => r.json)));
      const created = res.find((r) => r.status === 201).json;
      for (const r of res.filter((x) => x.status === 409)) {
        assert.equal(r.json.error.code, 'DUPLICATE_DERIVED');
        assert.equal(r.json.error.existing.task_id, created.task_id);
      }
      assert.equal(activeCarryByKey(p.task_id, '2026-12-04'), 1);
      assert.equal(dbRow(p.task_id).version, 1);
    }
  });

  test('직접 입력(carry_from 없음)은 같은 제목·같은 주라도 제한 없음, carry_from null은 직접 입력', async () => {
    const p = await create(fin, { title: '직접 입력 비교' });
    const c = await carry(fin, p); // plan(12/04)
    for (let i = 0; i < 3; i++) {
      const r = await fin.post('/api/tasks', base({ report_date: '2026-12-04', title: '직접 입력 비교', carry_from_task_id: i === 0 ? null : undefined }));
      assert.equal(r.status, 201);
      assert.equal(r.json.source_action, null);
      assert.equal(r.json.source, null);
      assert.equal(dbRow(r.json.task_id).carry_key, null);
    }
    assert.equal(activeCarryByKey(p.task_id, '2026-12-04'), 1);
    assert.equal((await fin.get(`/api/tasks/${c.task_id}`)).status, 200);
  });

  test('DB 부분 유니크 인덱스: 같은 계보·주차 활성 이월 직접 삽입 거부, carry_key NULL(과거 중복)은 허용', () => {
    const db = new DatabaseSync(srv.dbPath);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const row = db.prepare("SELECT * FROM weekly_tasks WHERE source_action = 'carry' AND deleted_at IS NULL AND carry_key IS NOT NULL LIMIT 1").get();
      const ins = db.prepare(`INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, created_by, created_at, source_task_id, source_action, carry_key)
                      VALUES (?, ?, 'plan', ?, 't', ?, 'x', ?, 'carry', ?)`);
      assert.throws(() => ins.run(row.team_id, row.report_date, row.group_name, row.created_by, row.source_task_id, row.carry_key), (e) => isCarryUniqueViolation(e));
      // carry가 아닌 항목에는 carry_key 불가(CHECK)
      assert.throws(() =>
        db.prepare(`INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, created_by, created_at, carry_key)
                    VALUES (?, ?, 'plan', ?, 't', ?, 'x', ?)`).run(row.team_id, row.report_date, row.group_name, row.created_by, row.carry_key)
      );
      db.exec('BEGIN');
      ins.run(row.team_id, row.report_date, row.group_name, row.created_by, row.source_task_id, null);
      ins.run(row.team_id, row.report_date, row.group_name, row.created_by, row.source_task_id, null);
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  });

  test('원본 삭제 후 파생 항목은 남고 source = { task_id, deleted: true }', async () => {
    const p = await create(fin, { title: '원본 삭제' });
    const d = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json;
    const c = await carry(fin, p);
    assert.equal((await fin.del(`/api/tasks/${p.task_id}?version=1`)).status, 204);
    for (const id of [d.task_id, c.task_id]) {
      const g = await plan.get(`/api/tasks/${id}`);
      assert.equal(g.status, 200);
      assert.deepEqual(g.json.source, { task_id: p.task_id, deleted: true });
    }
  });

  // ---------------- Drop (D4-06 유지) ----------------

  test('is_dropped: 비이월 항목 true는 400(false는 no-op), 형식 오류 400, CFO 403', async () => {
    const p = await create(fin, { title: '일반 항목' });
    const ta = (await fin.post(`/api/tasks/${p.task_id}/to-actual`)).json; // to_actual 파생도 Drop 불가
    for (const id of [p.task_id, ta.task_id]) {
      const r = await fin.patch(`/api/tasks/${id}`, { version: 1, is_dropped: true });
      assert.equal(r.status, 400);
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields.is_dropped);
      const f = await fin.patch(`/api/tasks/${id}`, { version: 1, is_dropped: false });
      assert.equal(f.status, 200);
      assert.equal(f.json.version, 1);
      assert.equal(f.json.can_drop, false);
    }
    const c = await carry(fin, p);
    for (const v of ['true', 1, null, 0]) {
      const r = await fin.patch(`/api/tasks/${c.task_id}`, { version: 1, is_dropped: v });
      assert.equal(r.status, 400, JSON.stringify(v));
      assert.ok(r.json.error.fields.is_dropped);
    }
    const cr = await cfo.patch(`/api/tasks/${c.task_id}`, { version: 1, is_dropped: true });
    assert.equal(cr.status, 403);
    assert.equal(dbRow(c.task_id).is_dropped, 0);
  });

  test('is_dropped: 동료 Drop -> 작성중, 원등록자 Drop+저장 -> Drop+확정, Drop 항목 실적 생성·이월 409, 해제 후 이월 가능', async () => {
    const src = await create(fin, { kind: 'actual', title: 'Drop 대상' });
    const c = await carry(fin, src); // plan(11/27), 원등록자 fin
    const conf = await fin.patch(`/api/tasks/${c.task_id}`, { version: 1, action: 'confirm' });
    assert.equal(conf.json.status, 'confirmed');
    const peer = await plan.patch(`/api/tasks/${c.task_id}`, { version: 2, is_dropped: true });
    assert.equal(peer.status, 200, JSON.stringify(peer.json));
    assert.equal(peer.json.is_dropped, true);
    assert.equal(peer.json.status, 'draft');
    assert.equal(peer.json.version, 3);
    assert.equal(peer.json.can_to_actual, false);
    assert.equal(peer.json.can_drop, true);
    assert.equal((await plan.patch(`/api/tasks/${c.task_id}`, { version: 3, is_dropped: true })).json.version, 3); // no-op
    assert.equal((await plan.patch(`/api/tasks/${c.task_id}`, { version: 3, is_dropped: false, action: 'confirm' })).json.error.code, 'CONFIRM_FORBIDDEN');
    const own = await fin.patch(`/api/tasks/${c.task_id}`, { version: 3, is_dropped: true, action: 'confirm' });
    assert.equal(own.status, 200);
    assert.equal(own.json.is_dropped, true);
    assert.equal(own.json.status, 'confirmed');
    const w = (await plan.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
    const item = w.plan.items.find((i) => i.task_id === c.task_id);
    assert.equal(item.is_dropped, true);
    assert.equal(item.status, 'confirmed');
    // Drop 항목: 실적 생성 409, 이월 409 (후보 목록에서도 제외)
    const ta = await finLeader.post(`/api/tasks/${c.task_id}/to-actual`);
    assert.equal(ta.status, 409);
    assert.equal(ta.json.error.code, 'TASK_DROPPED');
    assert.equal(ta.json.error.current.is_dropped, true);
    const ca = await carryReq(fin, c);
    assert.equal(ca.status, 409);
    assert.equal(ca.json.error.code, 'TASK_DROPPED');
    assert.ok(!(await candidates(fin, 2, '2026-12-04')).items.some((i) => i.task_id === c.task_id));
    assert.equal(activeDerivedCount(c.task_id, 'carry'), 0);
    // 동료가 해제 -> 작성중, 원등록자가 다시 이월 가능
    const undo = await plan.patch(`/api/tasks/${c.task_id}`, { version: 4, is_dropped: false });
    assert.equal(undo.json.is_dropped, false);
    assert.equal(undo.json.status, 'draft');
    assert.ok((await candidates(fin, 2, '2026-12-04')).items.some((i) => i.task_id === c.task_id));
    assert.equal((await carryReq(fin, c)).status, 201);
  });

  test('Drop 전에 만든 파생 항목은 Drop 후에도 유지', async () => {
    const src = await create(fin, { title: '유지 확인' });
    const c = await carry(fin, src); // plan(12/04)
    const next = await carry(fin, c); // plan(12/11)
    await fin.patch(`/api/tasks/${c.task_id}`, { version: 1, is_dropped: true });
    const g = (await fin.get(`/api/tasks/${c.task_id}`)).json;
    assert.deepEqual(g.derived.map((d) => d.task_id), [next.task_id]);
    assert.equal((await fin.get(`/api/tasks/${next.task_id}`)).status, 200);
  });

  test('동시 확정(원등록자)과 동료 수정(같은 version): 하나만 성공, 409 쪽 변경은 반영 안 됨', async () => {
    for (let round = 0; round < 4; round++) {
      const src = await create(fin, { title: `동시 확정 ${round}` });
      const c = await carry(fin, src);
      const results = await Promise.all([
        fin.patch(`/api/tasks/${c.task_id}`, { version: 1, action: 'confirm', content: 'A' }),
        plan.patch(`/api/tasks/${c.task_id}`, { version: 1, is_dropped: true, content: 'B' }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      const loserIdx = results.findIndex((r) => r.status === 409);
      const loserClient = loserIdx === 0 ? fin : plan;
      const loser = results[loserIdx].json.error;
      assert.equal(loser.code, 'VERSION_CONFLICT');
      assert.equal(loser.current.version, 2);
      const row = dbRow(c.task_id);
      assert.equal(row.version, 2);
      if (row.content === 'A') {
        assert.equal(row.status, 'confirmed');
        assert.equal(row.is_dropped, 0);
      } else {
        assert.equal(row.content, 'B');
        assert.equal(row.status, 'draft');
        assert.equal(row.confirmed_by, null);
        assert.equal(row.is_dropped, 1);
      }
      assert.deepEqual(loser.current, (await loserClient.get(`/api/tasks/${c.task_id}`)).json);
    }
  });

  test('응답 형식: 원본 없는 항목은 source_action·source null, derived [], can_carry 없음, 409 current도 같은 필드', async () => {
    const t = await create(fin, { title: '형식' });
    assert.equal(t.is_dropped, false);
    assert.equal(t.source_action, null);
    assert.equal(t.source_action_label, null);
    assert.equal(t.source, null);
    assert.deepEqual(t.derived, []);
    assert.equal(t.can_to_actual, true);
    assert.equal(t.can_drop, false);
    assert.equal('can_carry' in t, false);
    assert.equal('carry_key' in t, false);
    await plan.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'v2' });
    const cf = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'v3' });
    assert.equal(cf.status, 409);
    assert.deepEqual(Object.keys(cf.json.error.current).sort(), Object.keys(t).sort());
  });
});
