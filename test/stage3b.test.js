'use strict';
// 3.5단계: 저장 시 원등록자 확정(action = draft | confirm). 임시 DB + FAKE_NOW. docs/api_contract_stage3b.md B·C·D절.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { startServer, client } = require('./helpers');
const { checkAction } = require('../server/tasks');
const { canConfirmTask } = require('../server/permissions');

const FAKE_NOW = '2026-11-25T10:00:00+09:00';
const RD = '2026-11-27';
const KST_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;

describe('3.5단계 순수 함수', () => {
  test('canConfirmTask: 원등록자인 팀원·팀장만, CFO·중지·타인 불가', () => {
    const m = { user_id: 1, role: 'member', is_active: 1 };
    const l = { user_id: 2, role: 'leader', is_active: 1 };
    const c = { user_id: 3, role: 'cfo', is_active: 1 };
    const off = { user_id: 4, role: 'member', is_active: 0 };
    assert.equal(canConfirmTask(m, { created_by: 1 }), true);
    assert.equal(canConfirmTask(l, { created_by: 2 }), true);
    assert.equal(canConfirmTask(l, { created_by: 1 }), false); // 팀장도 예외 없음
    assert.equal(canConfirmTask(m, { created_by: 2 }), false);
    assert.equal(canConfirmTask(c, { created_by: 3 }), false);
    assert.equal(canConfirmTask(off, { created_by: 4 }), false);
    assert.equal(canConfirmTask(m, { created_by: '1' }), false); // 형 변환 없이 user_id 비교
    assert.equal(canConfirmTask(null, { created_by: 1 }), false);
    assert.equal(canConfirmTask(m, null), false);
  });

  test('checkAction: 생략·null은 draft, draft/confirm만 허용', () => {
    assert.deepEqual(checkAction(undefined), { value: 'draft' });
    assert.deepEqual(checkAction(null), { value: 'draft' });
    assert.deepEqual(checkAction('draft'), { value: 'draft' });
    assert.deepEqual(checkAction('confirm'), { value: 'confirm' });
    for (const v of ['', 'CONFIRM', 'save', 'confirmed', 1, true, ['confirm'], {}]) {
      assert.ok(checkAction(v).error, JSON.stringify(v));
    }
  });
});

describe('3.5단계 원등록자 확정 API', () => {
  let srv;
  let accounts;
  const uid = (email) => accounts.find((a) => a.email === email).user_id;
  const login = async (email) => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: uid(email) });
    assert.equal(r.status, 200, email);
    return cl;
  };
  const base = (over = {}) => ({ team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: '확정 테스트 업무', ...over });
  const create = async (cl, over) => {
    const r = await cl.post('/api/tasks', base(over));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json;
  };
  const dbRow = (id) => {
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    try {
      return { ...db.prepare('SELECT * FROM weekly_tasks WHERE task_id = ?').get(id) };
    } finally {
      db.close();
    }
  };

  let fin, finLeader, plan, cfo;
  before(async () => {
    srv = await startServer({ FAKE_NOW, TZ: 'America/Los_Angeles' });
    accounts = (await client(srv.base).get('/api/dev/accounts')).json;
    fin = await login('fin.member@example.com');
    finLeader = await login('fin.leader@example.com');
    plan = await login('plan.member@example.com');
    cfo = await login('cfo@example.com');
  });
  after(async () => {
    await srv.stop();
  });

  test('원등록자 confirm: 필드 반영 + 확정·확정자·확정 시각, version +1, 응답 필드', async () => {
    const t = await create(fin, { title: '원본' });
    assert.equal(t.status, 'draft');
    assert.equal(t.confirmed_by, null);
    assert.equal(t.confirmed_at, null);
    assert.equal(t.can_confirm, true);
    const p = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm', title: '확정본', content: '내용' });
    assert.equal(p.status, 200, JSON.stringify(p.json));
    assert.equal(p.json.status, 'confirmed');
    assert.equal(p.json.status_label, '확정');
    assert.equal(p.json.title, '확정본');
    assert.equal(p.json.content, '내용');
    assert.equal(p.json.version, 2);
    assert.deepEqual(p.json.confirmed_by, { user_id: uid('fin.member@example.com'), display_name: '김재무', org_label: '재무팀' });
    assert.match(p.json.confirmed_at, KST_ISO);
    assert.equal(p.json.confirmed_at, p.json.updated_at); // 같은 시각에 한 번에 기록
    assert.equal(p.json.updated_by.user_id, uid('fin.member@example.com'));
    assert.equal(p.json.can_confirm, true);
    const row = dbRow(t.task_id);
    assert.equal(row.status, 'confirmed');
    assert.equal(row.confirmed_by, uid('fin.member@example.com'));
    assert.equal(row.title, '확정본');
  });

  test('원등록자 confirm: 필드 변경 없어도 확정, 이미 확정 + 변경 없음은 no-op', async () => {
    const t = await create(fin);
    const p = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    assert.equal(p.status, 200);
    assert.equal(p.json.status, 'confirmed');
    assert.equal(p.json.version, 2);
    const same = await fin.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'confirm', title: t.title });
    assert.equal(same.status, 200);
    assert.equal(same.json.version, 2);
    assert.equal(same.json.confirmed_at, p.json.confirmed_at);
    // 확정 상태에서 필드를 바꿔 다시 저장하면 확정 유지, version +1
    const again = await fin.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'confirm', title: '수정 후 재확정' });
    assert.equal(again.json.status, 'confirmed');
    assert.equal(again.json.version, 3);
  });

  test('원등록자 draft: 필드 변경 없어도 확정 -> 작성중, 이미 작성중 + 변경 없음은 no-op, action 생략 = draft', async () => {
    const t = await create(fin);
    const c = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    assert.equal(c.json.version, 2);
    const d = await fin.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'draft' });
    assert.equal(d.status, 200);
    assert.equal(d.json.status, 'draft');
    assert.equal(d.json.status_label, '작성중');
    assert.equal(d.json.confirmed_by, null);
    assert.equal(d.json.confirmed_at, null);
    assert.equal(d.json.version, 3);
    const row = dbRow(t.task_id);
    assert.equal(row.confirmed_by, null);
    assert.equal(row.confirmed_at, null);
    const noop = await fin.patch(`/api/tasks/${t.task_id}`, { version: 3, action: 'draft' });
    assert.equal(noop.json.version, 3);
    // action 생략도 draft: 확정본을 action 없이 PATCH하면 작성중으로
    await fin.patch(`/api/tasks/${t.task_id}`, { version: 3, action: 'confirm' });
    const omit = await fin.patch(`/api/tasks/${t.task_id}`, { version: 4 });
    assert.equal(omit.json.status, 'draft');
    assert.equal(omit.json.version, 5);
    const nullAct = await fin.patch(`/api/tasks/${t.task_id}`, { version: 5, action: null });
    assert.equal(nullAct.json.version, 5); // null도 draft, 이미 작성중 + 변경 없음 = no-op
  });

  test('동료 draft: 필드가 실제로 바뀌면 확정 해제(작성중), created_by 불변', async () => {
    const t = await create(fin, { title: '확정 대상' });
    await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    const p = await plan.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'draft', title: '동료 수정' });
    assert.equal(p.status, 200);
    assert.equal(p.json.status, 'draft');
    assert.equal(p.json.confirmed_by, null);
    assert.equal(p.json.confirmed_at, null);
    assert.equal(p.json.version, 3);
    assert.equal(p.json.created_by.user_id, uid('fin.member@example.com'));
    assert.equal(p.json.updated_by.user_id, uid('plan.member@example.com'));
    assert.equal(p.json.can_confirm, false);
    const row = dbRow(t.task_id);
    assert.equal(row.created_by, uid('fin.member@example.com'));
    assert.equal(row.status, 'draft');
    assert.equal(row.confirmed_by, null);
    // 같은 팀 팀장도 원등록자가 아니면 동료와 같음(action 생략)
    await fin.patch(`/api/tasks/${t.task_id}`, { version: 3, action: 'confirm' });
    const l = await finLeader.patch(`/api/tasks/${t.task_id}`, { version: 4, content: '팀장 보완' });
    assert.equal(l.json.status, 'draft');
    assert.equal(l.json.created_by.user_id, uid('fin.member@example.com'));
  });

  test('동료 draft: 바뀐 게 없으면 no-op(확정 유지, version·updated_by 그대로)', async () => {
    const t = await create(fin, { title: '유지', content: 'a\nb' });
    const c = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    for (const body of [
      { version: 2 },
      { version: 2, action: 'draft' },
      { version: 2, action: 'draft', title: '  유지 ', content: 'a\r\nb', group_name: '자금' },
    ]) {
      const p = await plan.patch(`/api/tasks/${t.task_id}`, body);
      assert.equal(p.status, 200, JSON.stringify(body));
      assert.equal(p.json.status, 'confirmed', JSON.stringify(body));
      assert.equal(p.json.version, 2);
      assert.deepEqual(p.json.confirmed_by, c.json.confirmed_by);
      assert.equal(p.json.confirmed_at, c.json.confirmed_at);
      assert.deepEqual(p.json.updated_by, c.json.updated_by);
    }
  });

  test('동료 confirm: 403 CONFIRM_FORBIDDEN, 아무것도 반영 안 함(DB 불변) — 팀원·같은 팀 팀장 모두', async () => {
    const t = await create(fin, { title: '동료 확정 시도' });
    const before = dbRow(t.task_id);
    for (const cl of [plan, finLeader]) {
      const r = await cl.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm', title: '몰래 바꿈' });
      assert.equal(r.status, 403);
      assert.equal(r.json.error.code, 'CONFIRM_FORBIDDEN');
      assert.equal(r.json.error.message, '원등록자만 확정할 수 있습니다.');
      // 필드 변경 없는 confirm도 거부
      const r2 = await cl.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
      assert.equal(r2.status, 403);
      assert.equal(r2.json.error.code, 'CONFIRM_FORBIDDEN');
    }
    assert.deepEqual(dbRow(t.task_id), before);
    // 이미 확정된 업무에 동료가 confirm해도 거부, 확정자 그대로
    await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    const confirmed = dbRow(t.task_id);
    const r3 = await plan.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'confirm', title: 'x' });
    assert.equal(r3.status, 403);
    assert.deepEqual(dbRow(t.task_id), confirmed);
  });

  test('CFO: 어떤 action이든 403 FORBIDDEN이 우선, can_confirm false', async () => {
    const t = await create(fin);
    const before = dbRow(t.task_id);
    for (const body of [
      { version: 1, action: 'confirm' },
      { version: 1, action: 'draft', title: 'x' },
      { version: 99, action: 'confirm' },
      { action: 'confirm' },
      { version: 1, action: 'bogus' },
    ]) {
      const r = await cfo.patch(`/api/tasks/${t.task_id}`, body);
      assert.equal(r.status, 403, JSON.stringify(body));
      assert.equal(r.json.error.code, 'FORBIDDEN', JSON.stringify(body));
    }
    const pr = await cfo.post('/api/tasks', base({ action: 'confirm' }));
    assert.equal(pr.status, 403);
    assert.equal(pr.json.error.code, 'FORBIDDEN');
    assert.equal((await cfo.patch('/api/tasks/999999', { version: 1, action: 'confirm' })).json.error.code, 'FORBIDDEN');
    assert.deepEqual(dbRow(t.task_id), before);
    assert.equal((await cfo.get(`/api/tasks/${t.task_id}`)).json.can_confirm, false);
  });

  test('처리 순서: 404 -> version·action 400 -> CONFIRM_FORBIDDEN 403 -> 409 -> 입력 검증 400', async () => {
    // 404가 400·403보다 먼저
    for (const body of [{ action: 'confirm' }, { version: 1, action: 'bogus' }, { version: 1, action: 'confirm' }]) {
      const r = await plan.patch('/api/tasks/999999', body);
      assert.equal(r.status, 404, JSON.stringify(body));
      assert.equal(r.json.error.code, 'TASK_NOT_FOUND');
    }
    const t = await create(fin, { title: 'v1' });
    // version 누락은 CONFIRM_FORBIDDEN보다 먼저(400)
    const noVer = await plan.patch(`/api/tasks/${t.task_id}`, { action: 'confirm' });
    assert.equal(noVer.status, 400);
    assert.ok(noVer.json.error.fields.version);
    // version 누락 + action 오류는 함께 보고
    const both = await plan.patch(`/api/tasks/${t.task_id}`, { action: 'x' });
    assert.deepEqual(Object.keys(both.json.error.fields).sort(), ['action', 'version']);
    // 동료가 다른 사람 수정으로 version이 낡아도 confirm은 403(409보다 먼저)
    await finLeader.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'v2' });
    const stale = await plan.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm', title: '' });
    assert.equal(stale.status, 403);
    assert.equal(stale.json.error.code, 'CONFIRM_FORBIDDEN');
    // 원등록자의 낡은 version confirm은 409(입력 오류보다 먼저), 변경 없음
    const c409 = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm', title: '' });
    assert.equal(c409.status, 409);
    assert.equal(c409.json.error.code, 'VERSION_CONFLICT');
    assert.equal(c409.json.error.current.version, 2);
    assert.equal(c409.json.error.current.status, 'draft');
    assert.equal(c409.json.error.current.can_confirm, true);
    // 최신 version + 입력 오류는 400, 확정되지 않음
    const v400 = await fin.patch(`/api/tasks/${t.task_id}`, { version: 2, action: 'confirm', title: '' });
    assert.equal(v400.status, 400);
    assert.ok(v400.json.error.fields.title);
    const row = dbRow(t.task_id);
    assert.equal(row.status, 'draft');
    assert.equal(row.version, 2);
  });

  test('action 잘못된 값은 400 VALIDATION_ERROR fields.action (PATCH·POST)', async () => {
    const t = await create(fin);
    for (const action of ['', 'save', 'CONFIRM', 'confirmed', 1, true, ['confirm'], {}]) {
      const r = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action, title: 'x' });
      assert.equal(r.status, 400, JSON.stringify(action));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields.action, JSON.stringify(action));
      const p = await fin.post('/api/tasks', base({ action }));
      assert.equal(p.status, 400, JSON.stringify(action));
      assert.ok(p.json.error.fields.action, JSON.stringify(action));
    }
    // 동료의 잘못된 action도 CONFIRM_FORBIDDEN이 아닌 400
    const peer = await plan.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'bogus' });
    assert.equal(peer.status, 400);
    assert.ok(peer.json.error.fields.action);
    assert.equal(dbRow(t.task_id).version, 1);
  });

  test('POST action: 생략·draft는 작성중, confirm은 확정 상태로 생성(확정자 = 등록자), 위조 status 무시', async () => {
    const d1 = await create(fin);
    const d2 = await create(fin, { action: 'draft', status: 'confirmed', confirmed_by: uid('fin.leader@example.com') });
    for (const t of [d1, d2]) {
      assert.equal(t.status, 'draft');
      assert.equal(t.confirmed_by, null);
      assert.equal(t.confirmed_at, null);
    }
    const c = await create(finLeader, { action: 'confirm', confirmed_by: uid('fin.member@example.com'), confirmed_at: '2020-01-01T00:00:00Z' });
    assert.equal(c.status, 'confirmed');
    assert.equal(c.status_label, '확정');
    assert.equal(c.version, 1);
    assert.deepEqual(c.confirmed_by, { user_id: uid('fin.leader@example.com'), display_name: '이재무장', org_label: '재무팀' });
    assert.equal(c.confirmed_at, c.created_at);
    assert.equal(c.can_confirm, true);
    assert.equal((await fin.get(`/api/tasks/${c.task_id}`)).json.can_confirm, false);
    // POST confirm에서 입력 오류면 아무것도 만들지 않음
    const bad = await fin.post('/api/tasks', base({ action: 'confirm', title: '' }));
    assert.equal(bad.status, 400);
  });

  test('새로고침 후 조회(단건·팀 주간 목록)에 상태 유지', async () => {
    const t = await create(fin, { title: '새로고침 확인', kind: 'actual', group_name: '회계' });
    const c = await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    // 새 세션(다시 로그인)으로 조회
    const fresh = await login('fin.member@example.com');
    const g = await fresh.get(`/api/tasks/${t.task_id}`);
    assert.equal(g.status, 200);
    assert.deepEqual(g.json, c.json);
    const w = (await plan.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
    const item = w.actual.items.find((i) => i.task_id === t.task_id);
    assert.equal(item.status, 'confirmed');
    assert.equal(item.status_label, '확정');
    assert.deepEqual(item.confirmed_by, c.json.confirmed_by);
    assert.equal(item.confirmed_at, c.json.confirmed_at);
    assert.equal(item.can_confirm, false); // plan 기준
    assert.deepEqual(item, (await plan.get(`/api/tasks/${t.task_id}`)).json);
    // 원등록자 기준 목록에서는 can_confirm true
    const w2 = (await fin.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
    assert.equal(w2.actual.items.find((i) => i.task_id === t.task_id).can_confirm, true);
  });

  test('동명이인 홍길동: 확정 권한은 이름이 아니라 user_id로 구분', async () => {
    const h1 = await login('gildong.fin@example.com');
    const h2 = await login('gildong.plan@example.com');
    const t = await create(h1, { title: '홍길동(재무) 업무' });
    assert.equal(t.can_confirm, true);
    assert.equal((await h2.get(`/api/tasks/${t.task_id}`)).json.can_confirm, false);
    const r = await h2.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'CONFIRM_FORBIDDEN');
    // 본문에 다른 홍길동의 이름·user_id를 넣어도 신원은 세션 기준
    const forged = await h2.patch(`/api/tasks/${t.task_id}`, {
      version: 1, action: 'confirm', user_id: uid('gildong.fin@example.com'), display_name: '홍길동', created_by: uid('gildong.fin@example.com'),
    });
    assert.equal(forged.status, 403);
    const ok = await h1.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.confirmed_by.user_id, uid('gildong.fin@example.com'));
    assert.equal(ok.json.confirmed_by.display_name, '홍길동');
    assert.equal(ok.json.confirmed_by.org_label, '재무팀');
    // 다른 홍길동이 내용을 바꾸면 확정 해제
    const p = await h2.patch(`/api/tasks/${t.task_id}`, { version: 2, title: '다른 홍길동 수정' });
    assert.equal(p.json.status, 'draft');
    assert.equal(p.json.created_by.user_id, uid('gildong.fin@example.com'));
    assert.equal(p.json.updated_by.user_id, uid('gildong.plan@example.com'));
  });

  test('동시 confirm·동료 수정(같은 version)은 하나만 성공, 상태 일관', async () => {
    for (let round = 0; round < 3; round++) {
      const t = await create(fin, { title: `동시 ${round}` });
      const results = await Promise.all([
        fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm', title: 'A' }),
        plan.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'B' }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      const winner = results.find((r) => r.status === 200).json;
      const row = dbRow(t.task_id);
      assert.equal(row.version, 2);
      assert.equal(row.title, winner.title);
      assert.equal(row.status, winner.title === 'A' ? 'confirmed' : 'draft');
    }
  });

  test('확정 업무 삭제는 3단계 규칙 그대로(동료도 가능, 소프트 삭제)', async () => {
    const t = await create(fin);
    await fin.patch(`/api/tasks/${t.task_id}`, { version: 1, action: 'confirm' });
    assert.equal((await plan.del(`/api/tasks/${t.task_id}?version=2`)).status, 204);
    const row = dbRow(t.task_id);
    assert.equal(row.deleted_by, uid('plan.member@example.com'));
    assert.equal(row.status, 'confirmed');
  });
});
