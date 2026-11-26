'use strict';
// 3단계: 업무 등록·조회·수정·삭제와 서버 권한·검증. 임시 DB + FAKE_NOW. docs/api_contract_stage3.md
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { startServer, client } = require('./helpers');
const { codePointLength, changedFields, toKstIso, normalizeNewlines } = require('../server/tasks');

const FAKE_NOW = '2026-11-25T10:00:00+09:00'; // 수요일 -> 기본 주차 2026-11-27 보고
const RD = '2026-11-27';
const KST_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;

describe('3단계 순수 함수', () => {
  test('codePointLength: 한글·이모지(서로게이트 쌍) 1자, 줄바꿈 1자', () => {
    assert.equal(codePointLength('가나다'), 3);
    assert.equal(codePointLength('😀'), 1);
    assert.equal('😀'.length, 2);
    assert.equal(codePointLength('a\nb'), 3);
    assert.equal(codePointLength(normalizeNewlines('a\r\nb\rc')), 5);
  });

  test('changedFields: 보낸 필드 중 실제로 바뀐 것만', () => {
    const before = { group_name: '자금', title: 'A', due_date: null, content: '' };
    assert.deepEqual(changedFields(before, {}), []);
    assert.deepEqual(changedFields(before, { title: 'A', content: '' }), []);
    assert.deepEqual(changedFields(before, { title: 'B', due_date: null }), ['title']);
    assert.deepEqual(changedFields(before, { group_name: '회계', due_date: '2026-12-01', content: 'x' }), ['group_name', 'due_date', 'content']);
  });

  test('toKstIso: UTC -> +09:00', () => {
    assert.equal(toKstIso('2026-11-24T06:40:00.123Z'), '2026-11-24T15:40:00+09:00');
    assert.equal(toKstIso('2026-11-24T15:30:00.000Z'), '2026-11-25T00:30:00+09:00');
    assert.equal(toKstIso(null), null);
  });
});

describe('3단계 업무 API', () => {
  let srv;
  let accounts;
  const uid = (email) => accounts.find((a) => a.email === email).user_id;
  const login = async (email) => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: uid(email) });
    assert.equal(r.status, 200, email);
    return cl;
  };
  const base = (over = {}) => ({ team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: '12월 자금수지 계획 수립', ...over });
  const create = async (cl, over) => {
    const r = await cl.post('/api/tasks', base(over));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json;
  };

  let fin, finLeader, plan, planLeader, law, cfo;
  before(async () => {
    srv = await startServer({ FAKE_NOW, TZ: 'America/Los_Angeles' });
    accounts = (await client(srv.base).get('/api/dev/accounts')).json;
    fin = await login('fin.member@example.com');
    finLeader = await login('fin.leader@example.com');
    plan = await login('plan.member@example.com');
    planLeader = await login('plan.leader@example.com');
    law = await login('law.member@example.com');
    cfo = await login('cfo@example.com');
  });
  after(async () => {
    await srv.stop();
  });

  test('미로그인은 업무 API 모두 401', async () => {
    const cl = client(srv.base);
    for (const [m, p, b] of [
      ['post', '/api/tasks', base()],
      ['get', '/api/tasks/1'],
      ['patch', '/api/tasks/1', { version: 1, title: 'x' }],
      ['del', '/api/tasks/1?version=1'],
      ['get', '/api/teams/2/weekly'],
    ]) {
      const r = await cl[m](p, b);
      assert.equal(r.status, 401, `${m} ${p}`);
      assert.equal(r.json.error.code, 'UNAUTHENTICATED');
    }
  });

  test('POST: 201 + 계약 응답 객체, 작성중, 등록자는 세션 사용자', async () => {
    const r = await fin.post('/api/tasks', base({ due_date: '2026-12-02', content: '여러 줄\r\n텍스트' }));
    assert.equal(r.status, 201);
    const t = r.json;
    assert.ok(Number.isInteger(t.task_id));
    assert.match(t.created_at, KST_ISO);
    assert.deepEqual({ ...t, task_id: 0, created_at: '' }, {
      task_id: 0,
      team_id: 2,
      team_name: '재무팀',
      report_date: RD,
      kind: 'plan',
      kind_label: '차주 계획',
      group_name: '자금',
      title: '12월 자금수지 계획 수립',
      due_date: '2026-12-02',
      due_date_label: '예정일',
      content: '여러 줄\n텍스트',
      content_length: 8, // '여러 줄'(4) + '\n'(1) + '텍스트'(3). 계약 예시의 9는 오기
      status: 'draft',
      status_label: '작성중',
      confirmed_by: null, // 3.5단계 추가 필드
      confirmed_at: null,
      version: 1,
      created_by: { user_id: uid('fin.member@example.com'), display_name: '김재무', org_label: '재무팀' },
      created_at: '',
      updated_by: null,
      updated_at: null,
      can_edit: true,
      can_delete: true,
      can_confirm: true, // 본인이 원등록자
      // 4단계 필드(docs/api_contract_stage4.md D절)
      is_dropped: false,
      source_action: null,
      source_action_label: null,
      source: null,
      derived: [],
      can_to_actual: true,
      can_drop: false,
      comment_count: 0, // 5단계 추가 필드
    });
    const g = await fin.get(`/api/tasks/${t.task_id}`);
    assert.equal(g.status, 200);
    assert.deepEqual(g.json, t);
  });

  test('actual은 due_date_label 완료일, 실적 주차·예정일 생략 시 null, 업무명 trim', async () => {
    const t = await create(fin, { kind: 'actual', group_name: '회계', title: '  결산 검토  ', due_date: undefined });
    assert.equal(t.kind_label, '주간 실적');
    assert.equal(t.due_date_label, '완료일');
    assert.equal(t.due_date, null);
    assert.equal(t.title, '결산 검토');
    assert.equal(t.content, '');
    assert.equal(t.content_length, 0);
  });

  test('W02: 재무팀은 자금·회계만, 기획팀 그룹(IR·기획)·준법 거부', async () => {
    await create(fin, { group_name: '자금' });
    await create(fin, { group_name: '회계' });
    for (const g of ['IR', '기획', '준법', '자금 ', '']) {
      const r = await fin.post('/api/tasks', base({ group_name: g }));
      assert.equal(r.status, 400, g);
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields.group_name, g);
    }
    const ok = await plan.post('/api/tasks', base({ team_id: 1, group_name: 'IR' }));
    assert.equal(ok.status, 201);
    const bad = await plan.post('/api/tasks', base({ team_id: 1, group_name: '자금' }));
    assert.equal(bad.status, 400);
    assert.match(bad.json.error.fields.group_name, /기획팀의 그룹\(IR, 기획\)/);
  });

  test('W02: 주요 내용 한글 300자 OK, 301자 400(현재 301자 메시지)', async () => {
    const ok = await create(fin, { content: '가'.repeat(300) });
    assert.equal(ok.content_length, 300);
    const r = await fin.post('/api/tasks', base({ content: '가'.repeat(301) }));
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    assert.equal(r.json.error.fields.content, '주요 내용은 300자 이하로 입력해 주세요. (현재 301자)');
  });

  test('W02: 줄바꿈(CRLF->LF 1자)·이모지(1자) 경계', async () => {
    // CRLF 150개 + 글자 150개 = 정규화 후 300자 (UTF-16/바이트로는 더 큼)
    const crlf = '가\r\n'.repeat(150);
    const a = await create(fin, { content: crlf });
    assert.equal(a.content_length, 300);
    assert.equal(a.content, '가\n'.repeat(150));
    assert.equal((await fin.post('/api/tasks', base({ content: crlf + '나' }))).status, 400);
    const e = await create(fin, { content: '😀'.repeat(300) });
    assert.equal(e.content_length, 300);
    const e2 = await fin.post('/api/tasks', base({ content: '😀'.repeat(299) + '\n가' }));
    assert.equal(e2.status, 400);
    assert.match(e2.json.error.fields.content, /현재 301자/);
    // 단독 CR도 LF로
    assert.equal((await create(fin, { content: 'a\rb' })).content, 'a\nb');
  });

  test('NFC 정규화 후 저장·계산, 주요 내용 앞뒤 공백 유지(업무명만 trim)', async () => {
    const nfd = '한'.normalize('NFD');
    assert.equal(nfd.length, 3);
    const t = await create(fin, { title: `  ${'가'.normalize('NFD')}나  `, content: nfd.repeat(300) });
    assert.equal(t.title, '가나');
    assert.equal(t.content, '한'.repeat(300));
    assert.equal(t.content_length, 300);
    const over = await fin.post('/api/tasks', base({ content: nfd.repeat(301) }));
    assert.equal(over.json.error.fields.content, '주요 내용은 300자 이하로 입력해 주세요. (현재 301자)');
    assert.equal((await create(fin, { group_name: '자금'.normalize('NFD') })).group_name, '자금');
    const sp = await create(fin, { content: '  앞뒤 공백\n\n빈 줄  \n' });
    assert.equal(sp.content, '  앞뒤 공백\n\n빈 줄  \n');
    assert.equal(sp.content_length, 15);
  });

  test('업무명: 필수·1~100자·한 줄', async () => {
    assert.equal((await create(fin, { title: '가'.repeat(100) })).title.length, 100);
    for (const [title, re] of [
      [undefined, /입력/],
      ['', /입력/],
      ['   ', /입력/],
      ['가'.repeat(101), /100자 이하.*현재 101자/],
      ['첫줄\n둘째줄', /한 줄로 입력해 주세요/],
      ['첫줄\r\n둘째줄', /한 줄로 입력해 주세요/],
      ['탭\u0000문자', /제어 문자/],
      [123, /문자열/],
    ]) {
      const r = await fin.post('/api/tasks', base({ title }));
      assert.equal(r.status, 400, String(title));
      assert.match(r.json.error.fields.title, re, String(title));
    }
  });

  test('report_date·kind·due_date·team_id 검증, 여러 필드 오류를 한 번에', async () => {
    const r = await fin.post('/api/tasks', {
      team_id: 2, report_date: '2026-11-28', kind: 'weekly', group_name: '자금', title: '', due_date: '2026-02-30', content: 5,
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(Object.keys(r.json.error.fields).sort(), ['content', 'due_date', 'kind', 'report_date', 'title']);
    assert.equal(r.json.error.fields.report_date, '보고일은 금요일이어야 합니다.');
    for (const rd of ['2026/11/27', '20261127', 20261127, '2026-13-01']) {
      assert.ok((await fin.post('/api/tasks', base({ report_date: rd }))).json.error.fields.report_date, String(rd));
    }
    for (const dd of ['2026-12-32', 'tomorrow', 20261201, true]) {
      const x = await fin.post('/api/tasks', base({ due_date: dd }));
      assert.match(x.json.error.fields.due_date, /예정일은 YYYY-MM-DD/, String(dd));
    }
    for (const tid of ['2', 0, -1, 2.5, null]) {
      const x = await fin.post('/api/tasks', base({ team_id: tid }));
      assert.equal(x.status, 400, String(tid));
      assert.ok(x.json.error.fields.team_id, String(tid));
    }
    const nf = await fin.post('/api/tasks', base({ team_id: 9 }));
    assert.equal(nf.status, 404);
    assert.equal(nf.json.error.code, 'TEAM_NOT_FOUND');
  });

  test('형식 오류: JSON 아닌 본문·배열·깨진 JSON은 400 BAD_REQUEST', async () => {
    for (const [text, ct] of [
      ['{"team_id": 2,', 'application/json'],
      ['[1,2]', 'application/json'],
      ['team_id=2&title=x', 'application/x-www-form-urlencoded'],
      ['hello', 'text/plain'],
      ['"str"', 'application/json'],
    ]) {
      const r = await fin.raw('POST', '/api/tasks', text, ct);
      assert.equal(r.status, 400, text);
      assert.equal(r.json.error.code, 'BAD_REQUEST', text);
    }
    const t = await create(fin);
    const p = await fin.raw('PATCH', `/api/tasks/${t.task_id}`, '{bad', 'application/json');
    assert.equal(p.status, 400);
    assert.equal(p.json.error.code, 'BAD_REQUEST');
  });

  test('위조 필드 무시: created_by·updated_by·status·user 정보·version', async () => {
    const r = await plan.post('/api/tasks', base({
      created_by: uid('fin.leader@example.com'), updated_by: 1, status: 'confirmed', version: 7,
      user_id: uid('cfo@example.com'), display_name: '강씨에프오', email: 'cfo@example.com', created_at: '2020-01-01T00:00:00Z',
    }));
    assert.equal(r.status, 201);
    assert.equal(r.json.created_by.user_id, uid('plan.member@example.com'));
    assert.equal(r.json.created_by.org_label, '기획팀');
    assert.equal(r.json.status, 'draft');
    assert.equal(r.json.version, 1);
    assert.equal(r.json.updated_by, null);
    assert.notEqual(r.json.created_at.slice(0, 4), '2020');

    const p = await fin.patch(`/api/tasks/${r.json.task_id}`, {
      version: 1, title: '수정', created_by: uid('fin.member@example.com'), updated_by: uid('cfo@example.com'),
      status: 'confirmed', team_id: 3, report_date: '2026-12-04', kind: 'actual', email: 'x@example.com',
    });
    assert.equal(p.status, 200);
    assert.equal(p.json.created_by.user_id, uid('plan.member@example.com'));
    assert.equal(p.json.updated_by.user_id, uid('fin.member@example.com'));
    assert.equal(p.json.status, 'draft');
    assert.equal(p.json.team_id, 2);
    assert.equal(p.json.report_date, RD);
    assert.equal(p.json.kind, 'plan');
    assert.equal(p.json.title, '수정');
  });

  test('U01: 다른 사용자가 수정해도 created_by 유지, updated_by·updated_at·version 변경', async () => {
    const t = await create(fin, { title: '원본' });
    const p = await planLeader.patch(`/api/tasks/${t.task_id}`, { version: 1, title: '기획팀장 수정', content: '내용' });
    assert.equal(p.status, 200);
    assert.equal(p.json.version, 2);
    assert.deepEqual(p.json.created_by, t.created_by);
    assert.equal(p.json.created_at, t.created_at);
    assert.deepEqual(p.json.updated_by, { user_id: uid('plan.leader@example.com'), display_name: '최기획장', org_label: '기획팀' });
    assert.match(p.json.updated_at, KST_ISO);
    const p2 = await law.patch(`/api/tasks/${t.task_id}`, { version: 2, due_date: '2026-12-03' });
    assert.equal(p2.json.version, 3);
    assert.equal(p2.json.created_by.user_id, uid('fin.member@example.com'));
    assert.equal(p2.json.updated_by.user_id, uid('law.member@example.com'));
    assert.equal(p2.json.title, '기획팀장 수정'); // 보내지 않은 필드는 유지
    // 날짜 비우기(null)
    const p3 = await law.patch(`/api/tasks/${t.task_id}`, { version: 3, due_date: null });
    assert.equal(p3.json.due_date, null);
    // DB에서도 created_by 그대로
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    const row = db.prepare('SELECT created_by, updated_by FROM weekly_tasks WHERE task_id = ?').get(t.task_id);
    db.close();
    assert.equal(row.created_by, uid('fin.member@example.com'));
    assert.equal(row.updated_by, uid('law.member@example.com'));
  });

  test('PATCH: 실제 변경이 없으면 저장하지 않음(version·updated_by 그대로)', async () => {
    const t = await create(fin, { title: '같음', content: 'a\nb' });
    const p = await plan.patch(`/api/tasks/${t.task_id}`, { version: 1, title: '  같음 ', content: 'a\r\nb', group_name: '자금' });
    assert.equal(p.status, 200);
    assert.equal(p.json.version, 1);
    assert.equal(p.json.updated_by, null);
    assert.equal((await plan.patch(`/api/tasks/${t.task_id}`, { version: 1 })).json.version, 1);
  });

  test('PATCH 검증: version 필수·정수, 그룹은 업무 팀 그룹, 400 fields', async () => {
    const t = await create(fin);
    for (const [body, field] of [
      [{ title: 'x' }, 'version'],
      [{ version: '1', title: 'x' }, 'version'],
      [{ version: 0, title: 'x' }, 'version'],
      [{ version: 1, group_name: 'IR' }, 'group_name'],
      [{ version: 1, title: '' }, 'title'],
      [{ version: 1, content: '가'.repeat(301) }, 'content'],
      [{ version: 1, due_date: '2026-1-1' }, 'due_date'],
    ]) {
      const r = await plan.patch(`/api/tasks/${t.task_id}`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields[field], JSON.stringify(body));
    }
    assert.equal((await fin.get(`/api/tasks/${t.task_id}`)).json.version, 1);
  });

  test('409 VERSION_CONFLICT: 최신 항목 포함, 변경 없음', async () => {
    const t = await create(fin, { title: 'v1' });
    assert.equal((await plan.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'v2' })).status, 200);
    const r = await finLeader.patch(`/api/tasks/${t.task_id}`, { version: 1, title: '늦은 수정' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'VERSION_CONFLICT');
    assert.match(r.json.error.message, /다른 사용자가 먼저 수정했습니다/);
    assert.equal(r.json.error.current.task_id, t.task_id);
    assert.equal(r.json.error.current.version, 2);
    assert.equal(r.json.error.current.title, 'v2');
    assert.equal(r.json.error.current.updated_by.user_id, uid('plan.member@example.com'));
    // version 불일치가 입력 검증보다 먼저(409)
    assert.equal((await finLeader.patch(`/api/tasks/${t.task_id}`, { version: 1, title: '' })).status, 409);
    // 미래 version도 409
    assert.equal((await finLeader.patch(`/api/tasks/${t.task_id}`, { version: 5, title: 'x' })).status, 409);
    // DELETE도 version 불일치 409
    const d = await finLeader.del(`/api/tasks/${t.task_id}?version=1`);
    assert.equal(d.status, 409);
    assert.equal(d.json.error.current.version, 2);
    assert.equal((await fin.get(`/api/tasks/${t.task_id}`)).json.title, 'v2');
  });

  test('동시 PATCH(같은 version)는 하나만 성공', async () => {
    for (let round = 0; round < 3; round++) {
      const t = await create(fin, { title: `동시 ${round}` });
      const results = await Promise.all([
        fin.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'A' }),
        plan.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'B' }),
        law.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'C' }),
      ]);
      const codes = results.map((r) => r.status).sort();
      assert.deepEqual(codes, [200, 409, 409]);
      const winner = results.find((r) => r.status === 200).json;
      const now = (await fin.get(`/api/tasks/${t.task_id}`)).json;
      assert.equal(now.version, 2);
      assert.equal(now.title, winner.title);
    }
  });

  test('P01: 기획팀원이 재무팀 직원 업무 수정·삭제 가능', async () => {
    const t1 = await create(fin, { title: '재무 업무1' });
    const t2 = await create(fin, { title: '재무 업무2' });
    const p = await plan.patch(`/api/tasks/${t1.task_id}`, { version: 1, title: '기획팀원이 수정', group_name: '회계' });
    assert.equal(p.status, 200);
    assert.equal(p.json.group_name, '회계');
    assert.equal((await plan.del(`/api/tasks/${t2.task_id}?version=1`)).status, 204);
    // 기획팀원이 재무팀 페이지에 등록(원등록자 소속 ≠ 업무 팀)
    const own = await create(plan, { title: '기획팀원이 재무팀에 등록' });
    assert.equal(own.team_id, 2);
    assert.equal(own.created_by.org_label, '기획팀');
  });

  test('P01: CFO는 조회 가능, POST·PATCH·DELETE 403 FORBIDDEN, can_edit/can_delete false', async () => {
    const t = await create(fin, { title: 'CFO 확인용' });
    const g = await cfo.get(`/api/tasks/${t.task_id}`);
    assert.equal(g.status, 200);
    assert.equal(g.json.can_edit, false);
    assert.equal(g.json.can_delete, false);
    const w = await cfo.get(`/api/teams/2/weekly?report_date=${RD}`);
    assert.equal(w.json.can_edit, false);
    assert.ok(w.json.plan.items.every((i) => i.can_edit === false && i.can_delete === false));
    for (const r of [
      await cfo.post('/api/tasks', base()),
      await cfo.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'CFO 수정' }),
      await cfo.del(`/api/tasks/${t.task_id}?version=1`),
      await cfo.patch(`/api/tasks/${t.task_id}`, { version: 99, title: 'CFO 수정' }), // 틀린 version도 409 아닌 403
      await cfo.patch(`/api/tasks/${t.task_id}`, { title: 'version 없음' }),
      await cfo.del(`/api/tasks/${t.task_id}?version=99`),
      await cfo.del(`/api/tasks/${t.task_id}`),
      await cfo.patch('/api/tasks/999999', { version: 1, title: 'x' }),
    ]) {
      assert.equal(r.status, 403);
      assert.equal(r.json.error.code, 'FORBIDDEN');
    }
    const after = (await fin.get(`/api/tasks/${t.task_id}`)).json;
    assert.equal(after.title, 'CFO 확인용');
    assert.equal(after.version, 1);
  });

  test('삭제: 204, 목록·GET 404, deleted_by/at 기록, 재삭제·재수정 404', async () => {
    const t = await create(fin, { title: '삭제 대상', kind: 'actual', group_name: '회계' });
    const listed = (await fin.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
    assert.ok(listed.actual.items.some((i) => i.task_id === t.task_id));
    const d = await law.del(`/api/tasks/${t.task_id}?version=1`);
    assert.equal(d.status, 204);
    const list2 = (await fin.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
    assert.ok(!list2.actual.items.some((i) => i.task_id === t.task_id));
    assert.ok(!list2.plan.items.some((i) => i.task_id === t.task_id));
    const g = await fin.get(`/api/tasks/${t.task_id}`);
    assert.equal(g.status, 404);
    assert.equal(g.json.error.code, 'TASK_NOT_FOUND');
    const again = await law.del(`/api/tasks/${t.task_id}?version=1`);
    assert.equal(again.status, 404);
    assert.equal(again.json.error.code, 'TASK_NOT_FOUND');
    assert.equal((await law.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'x' })).status, 404);
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    const row = db.prepare('SELECT * FROM weekly_tasks WHERE task_id = ?').get(t.task_id);
    db.close();
    assert.equal(row.deleted_by, uid('law.member@example.com'));
    assert.match(row.deleted_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(row.created_by, uid('fin.member@example.com'));
    assert.equal(row.title, '삭제 대상'); // 행은 남는다(소프트 삭제)
  });

  test('DELETE: version 누락·형식 오류 400, 없는 id 404', async () => {
    const t = await create(fin);
    for (const qs of ['', '?version=', '?version=abc', '?version=0', '?version=1&version=1']) {
      const r = await fin.del(`/api/tasks/${t.task_id}${qs}`);
      assert.equal(r.status, 400, qs);
      assert.equal(r.json.error.code, 'VALIDATION_ERROR', qs);
      assert.ok(r.json.error.fields.version, qs);
    }
    for (const id of ['999999', 'abc', '0', '-1', '01']) {
      assert.equal((await fin.del(`/api/tasks/${id}?version=1`)).status, 404, id);
      assert.equal((await fin.get(`/api/tasks/${id}`)).json.error.code, 'TASK_NOT_FOUND', id);
      assert.equal((await fin.patch(`/api/tasks/${id}`, { version: 1, title: 'x' })).status, 404, id);
    }
  });

  test('팀 주간 목록: 팀·주차·구분별, created_at 오름차순, 다른 팀·주차 제외', async () => {
    const rd2 = '2026-12-04';
    const a = await create(law, { team_id: 3, group_name: '준법', report_date: rd2, title: '첫째' });
    const b = await create(plan, { team_id: 3, group_name: '준법', report_date: rd2, title: '둘째', kind: 'actual' });
    const c = await create(law, { team_id: 3, group_name: '준법', report_date: rd2, title: '셋째' });
    await create(fin, { report_date: rd2, title: '재무팀 것' });
    await create(law, { team_id: 3, group_name: '준법', report_date: '2026-12-11', title: '다음 주' });
    const w = (await planLeader.get(`/api/teams/3/weekly?report_date=${rd2}`)).json;
    assert.deepEqual(w.plan.items.map((i) => i.task_id), [a.task_id, c.task_id]);
    assert.deepEqual(w.actual.items.map((i) => i.task_id), [b.task_id]);
    assert.equal(w.plan.start, '2026-12-07');
    assert.deepEqual(w.plan.items[0], (await planLeader.get(`/api/tasks/${a.task_id}`)).json);
    // 기본 주차(FAKE_NOW 기준 2026-11-27)
    const def = (await fin.get('/api/teams/2/weekly')).json;
    assert.equal(def.week.report_date, RD);
    assert.ok(def.plan.items.length > 0);
    assert.ok(def.plan.items.every((i) => i.team_id === 2 && i.report_date === RD && i.kind === 'plan'));
  });

  test('동명이인: created_by.user_id로 구분', async () => {
    const h1 = await login('gildong.fin@example.com');
    const h2 = await login('gildong.plan@example.com');
    const t1 = await create(h1, { title: '홍길동(재무) 업무' });
    const t2 = await create(h2, { title: '홍길동(기획) 업무' });
    assert.equal(t1.created_by.display_name, '홍길동');
    assert.equal(t2.created_by.display_name, '홍길동');
    assert.notEqual(t1.created_by.user_id, t2.created_by.user_id);
    assert.equal(t1.created_by.user_id, uid('gildong.fin@example.com'));
    assert.equal(t2.created_by.user_id, uid('gildong.plan@example.com'));
    assert.equal(t1.created_by.org_label, '재무팀');
    assert.equal(t2.created_by.org_label, '기획팀');
    // 한 홍길동이 다른 홍길동 업무 수정 -> 등록자·수정자 user_id가 다름
    const p = await h2.patch(`/api/tasks/${t1.task_id}`, { version: 1, title: '수정' });
    assert.equal(p.json.created_by.user_id, uid('gildong.fin@example.com'));
    assert.equal(p.json.updated_by.user_id, uid('gildong.plan@example.com'));
  });

  test('중지 계정: 로그인 403, 로그인 중 중지되면 업무 API 403, 과거 기록은 그대로 표시', async () => {
    const stopped = client(srv.base);
    const lr = await stopped.post('/api/dev/login', { user_id: uid('stopped.member@example.com') });
    assert.equal(lr.status, 403);
    assert.equal(lr.json.error.code, 'ACCOUNT_INACTIVE');

    const o = await login('fin.member2@example.com');
    const t = await create(o, { title: '오재무 업무' });
    const db = new DatabaseSync(srv.dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.prepare('UPDATE users SET is_active = 0 WHERE user_id = ?').run(uid('fin.member2@example.com'));
    db.close();
    // 중지 확인 시 첫 요청은 403 ACCOUNT_INACTIVE이고 세션이 폐기된다(1단계 규칙). 이후 요청은 401.
    const first = await o.patch(`/api/tasks/${t.task_id}`, { version: 1, title: 'x' });
    assert.equal(first.status, 403);
    assert.equal(first.json.error.code, 'ACCOUNT_INACTIVE');
    for (const r of [await o.post('/api/tasks', base()), await o.del(`/api/tasks/${t.task_id}?version=1`)]) {
      assert.ok([401, 403].includes(r.status), String(r.status));
    }
    const relog = await client(srv.base).post('/api/dev/login', { user_id: uid('fin.member2@example.com') });
    assert.equal(relog.status, 403);
    assert.equal((await fin.get(`/api/tasks/${t.task_id}`)).json.version, 1);
    const g = await fin.get(`/api/tasks/${t.task_id}`);
    assert.equal(g.status, 200);
    assert.equal(g.json.title, '오재무 업무');
    assert.deepEqual(g.json.created_by, { user_id: uid('fin.member2@example.com'), display_name: '오재무', org_label: '재무팀' });
  });
});
