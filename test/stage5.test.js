'use strict';
// 5단계: 업무별 코멘트. docs/api_contract_stage5.md A~F절(F절 조회 정책 변경: 모든 로그인 임직원이 코멘트 전체 조회), docs/stage5_spec.md.
// 임시 DB + 가상 계정(data/virtual_employees.md)만. 자식 프로세스 환경은 childEnv()(startServer 내부 포함)로만 만든다.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, tmpDir, rmDir, childEnv, startServer, client } = require('./helpers');
const { openDb, SCHEMA_VERSION, DEFAULT_SEED_FILE } = require('../server/db');
const { canViewComment, commentVisibilitySql, commentViewScope, canEditComment } = require('../server/permissions');
const { checkCommentBody } = require('../server/comments');
const { makeV5Db } = require('./fixtures/schema_v5');
const { makeV6Db } = require('./fixtures/schema_v6');

const FAKE_NOW = '2026-11-25T10:00:00+09:00';
const RD = '2026-11-27';
const KST_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;

/** 서버 하나에 대한 로그인 도우미 */
async function setup(srv) {
  const accounts = (await client(srv.base).get('/api/dev/accounts')).json;
  const uid = (email) => accounts.find((a) => a.email === email).user_id;
  const login = async (email) => {
    const cl = client(srv.base);
    const r = await cl.post('/api/dev/login', { user_id: uid(email) });
    assert.equal(r.status, 200, email);
    return cl;
  };
  return { accounts, uid, login };
}

const taskBody = (over = {}) => ({ team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: '코멘트 대상 업무', ...over });

async function mkTask(cl, over) {
  const r = await cl.post('/api/tasks', taskBody(over));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}
async function mkComment(cl, taskId, body) {
  const r = await cl.post(`/api/tasks/${taskId}/comments`, { body });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}
async function visibleIds(cl, taskId) {
  const r = await cl.get(`/api/tasks/${taskId}/comments`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.visible_count, r.json.comments.length);
  return r.json.comments.map((c) => c.comment_id);
}

/** 가상 명단 사본(한 줄 바꿈)을 scripts/seed.js로 반영한다. */
function reseed(dbPath, dir, transform) {
  const text = transform(fs.readFileSync(DEFAULT_SEED_FILE, 'utf8'));
  const file = path.join(dir, `roster-${Date.now()}-${Math.random().toString(36).slice(2)}.md`);
  fs.writeFileSync(file, text);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'seed.js'), file], {
    env: childEnv({ DB_PATH: dbPath }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r;
}

describe('5단계 순수 함수', () => {
  test('checkCommentBody: NFC·CRLF->LF·trim 후 1~1000 코드 포인트, 줄바꿈·탭 외 제어 문자 거부', () => {
    assert.ok(checkCommentBody('').error);
    assert.ok(checkCommentBody(' \r\n\t ').error);
    assert.ok(checkCommentBody(undefined).error);
    assert.ok(checkCommentBody(null).error);
    assert.ok(checkCommentBody(12).error);
    assert.ok(checkCommentBody(['a']).error);
    assert.deepEqual(checkCommentBody('a'), { value: 'a' });
    assert.deepEqual(checkCommentBody('  앞뒤 공백  '), { value: '앞뒤 공백' });
    assert.deepEqual(checkCommentBody('첫 줄\r\n둘째\r셋째'), { value: '첫 줄\n둘째\n셋째' });
    assert.deepEqual(checkCommentBody('탭\t포함'), { value: '탭\t포함' });
    assert.deepEqual(checkCommentBody('한'), { value: '한' }); // NFD -> NFC
    assert.ok(checkCommentBody('벨\u0007').error);
    assert.ok(checkCommentBody('a\u007Fb').error);
    assert.ok(checkCommentBody('a\u000Bb').error);
    assert.deepEqual(checkCommentBody('가'.repeat(1000)), { value: '가'.repeat(1000) });
    assert.match(checkCommentBody('가'.repeat(1001)).error, /1000자 이하.*1001자/);
    assert.deepEqual(checkCommentBody('😀'.repeat(1000)), { value: '😀'.repeat(1000) }); // 서로게이트 쌍 = 1자
    assert.ok(checkCommentBody('😀'.repeat(1001)).error);
    assert.deepEqual(checkCommentBody(`  ${'가'.repeat(1000)}  \r\n`), { value: '가'.repeat(1000) }); // 길이는 정규화 후
    // NFD 1000음절(코드 포인트 2000~3000)도 NFC 후 1000자면 통과
    assert.equal(checkCommentBody('한'.repeat(1000)).value, '한'.repeat(1000));
  });

  test('권한(F절): 모든 활성 역할 조회 범위 all·작성자만 수정, 중지 계정·미로그인 none', () => {
    for (const role of ['member', 'leader', 'cfo']) {
      assert.equal(commentViewScope({ role, is_active: 1 }), 'all', role);
      assert.deepEqual(commentVisibilitySql({ role, is_active: 1, user_id: 1, team_id: 2 }), { sql: '(1 = 1)', params: [] }, role);
      assert.equal(canViewComment({ role, is_active: 1, user_id: 1, team_id: 2 }, { created_by: 5 }, { created_by: 6 }), true, role);
    }
    assert.equal(commentViewScope({ role: 'cfo', is_active: 0 }), 'none');
    assert.equal(commentViewScope(null), 'none');
    assert.equal(commentViewScope({ role: 'other', is_active: 1 }), 'none');
    assert.deepEqual(commentVisibilitySql({ role: 'member', is_active: 0, user_id: 1 }), { sql: '(1 = 0)', params: [] });
    assert.deepEqual(commentVisibilitySql(null), { sql: '(1 = 0)', params: [] });
    assert.equal(canViewComment({ role: 'member', is_active: 0, user_id: 1 }, { created_by: 1 }, { created_by: 1 }), false);
    assert.equal(canViewComment(null, { created_by: 1 }, { created_by: 1 }), false);
    const cfo = { user_id: 9, role: 'cfo', is_active: 1, team_id: null };
    assert.equal(canEditComment(cfo, { created_by: 1 }), false);
    assert.equal(canEditComment(cfo, { created_by: 9 }), true);
    assert.equal(canEditComment({ ...cfo, is_active: 0 }, { created_by: 9 }), false);
  });

  test('canViewComment(JS)와 commentVisibilitySql(SQL)이 모든 사용자·코멘트 조합에서 같은 결과(판정 기준 한 곳)', () => {
    const db = openDb(':memory:');
    try {
      const insU = db.prepare(
        "INSERT INTO users(email, display_name, team_id, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'x', 'x')"
      );
      const users = [
        ['m1@example.com', 1, 'member', 1], ['m2@example.com', 1, 'member', 1], ['m3@example.com', 2, 'member', 1],
        ['l1@example.com', 1, 'leader', 1], ['l2@example.com', 2, 'leader', 1], ['l3@example.com', 3, 'leader', 1],
        ['cfo@example.com', null, 'cfo', 1], ['off@example.com', 2, 'member', 0],
      ].map(([email, team, role, act]) => Number(insU.run(email, email, team, role, act).lastInsertRowid));
      const insT = db.prepare(
        `INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, created_by, created_at)
         VALUES (?, '2026-11-27', 'plan', ?, 't', ?, 'x')`
      );
      const groupOf = { 1: 'IR', 2: '자금', 3: '준법' };
      const tasks = [];
      for (const page of [1, 2, 3]) for (const creator of users.slice(0, 6)) tasks.push(Number(insT.run(page, groupOf[page], creator).lastInsertRowid));
      const insC = db.prepare("INSERT INTO task_comments(task_id, body, created_by, created_at) VALUES (?, 'b', ?, 'x')");
      for (const t of tasks) for (const author of users) insC.run(t, author);
      const rows = db
        .prepare(
          `SELECT c.comment_id, c.created_by, t.created_by AS t_created_by, cu.team_id AS creator_team_id
             FROM task_comments c JOIN weekly_tasks t ON t.task_id = c.task_id JOIN users cu ON cu.user_id = t.created_by`
        )
        .all();
      for (const id of users) {
        const user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(id);
        const vis = commentVisibilitySql(user);
        const sqlIds = db
          .prepare(
            `SELECT c.comment_id FROM task_comments c JOIN weekly_tasks t ON t.task_id = c.task_id
               JOIN users cu ON cu.user_id = t.created_by WHERE ${vis.sql} ORDER BY c.comment_id`
          )
          .all(...vis.params)
          .map((r) => r.comment_id);
        const jsIds = rows
          .filter((r) => canViewComment(user, r, { created_by: r.t_created_by }, r.creator_team_id))
          .map((r) => r.comment_id);
        assert.deepEqual(sqlIds, jsIds, user.email);
        // F절: 활성 사용자는 역할·팀·원등록자 관계와 무관하게 전체, 중지 계정은 0
        assert.equal(jsIds.length, user.is_active ? rows.length : 0, user.email);
      }
    } finally {
      db.close();
    }
  });
});

describe('5단계 코멘트 API', () => {
  let srv;
  let h;
  let fin; let fin2; let finLead; let plan; let planLead; let law; let cfo;
  before(async () => {
    srv = await startServer({ FAKE_NOW });
    h = await setup(srv);
    fin = await h.login('fin.member@example.com');
    fin2 = await h.login('fin.member2@example.com');
    finLead = await h.login('fin.leader@example.com');
    plan = await h.login('plan.member@example.com');
    planLead = await h.login('plan.leader@example.com');
    law = await h.login('law.member@example.com');
    cfo = await h.login('cfo@example.com');
  });
  after(async () => {
    await srv.stop();
  });

  test('미로그인 401', async () => {
    const cl = client(srv.base);
    for (const [m, p, b] of [
      ['get', '/api/tasks/1/comments'],
      ['post', '/api/tasks/1/comments', { body: 'x' }],
      ['patch', '/api/comments/1', { body: 'x', version: 1 }],
      ['del', '/api/comments/1?version=1'],
    ]) {
      const r = await cl[m](p, b);
      assert.equal(r.status, 401, `${m} ${p}`);
    }
  });

  test('같은 업무에 팀원·동료·팀장·다른 팀 팀장·CFO 코멘트 → 모든 계정이 같은 전체 목록·comment_count(F절)', async () => {
    const t = await mkTask(fin, { title: 'T1 원등록자 김재무', action: 'confirm' });
    const c1 = await mkComment(fin, t.task_id, '원등록자 본인');
    const c2 = await mkComment(fin2, t.task_id, '같은 팀 동료');
    const c3 = await mkComment(finLead, t.task_id, '재무팀장');
    const c4 = await mkComment(planLead, t.task_id, '기획팀장');
    const c5 = await mkComment(cfo, t.task_id, 'CFO 의견');
    const c6 = await mkComment(plan, t.task_id, '다른 팀 팀원');
    const all = [c1, c2, c3, c4, c5, c6].map((c) => c.comment_id);

    // 응답 형식
    assert.deepEqual({ ...c3, comment_id: 0, created_at: '' }, {
      comment_id: 0, task_id: t.task_id, body: '재무팀장', version: 1,
      created_by: { user_id: h.uid('fin.leader@example.com'), display_name: '이재무장', org_label: '재무팀' },
      created_at: '', created_date: '2026-11-25', updated_at: null, can_edit: true, can_delete: true,
    });
    assert.match(c3.created_at, KST_ISO);
    assert.equal(c3.created_at, '2026-11-25T10:00:00+09:00'); // 앱 시계(FAKE_NOW)로 기록
    assert.equal(c5.created_by.org_label, 'CFO');

    // 원등록자·같은 팀 동료·재무팀장·다른 팀 팀장·CFO·다른 팀 팀원·코멘트 안 쓴 다른 팀 팀원 모두 같은 전체
    const expect = [fin, fin2, finLead, planLead, cfo, plan, law].map((cl) => [cl, all, 'all']);
    const bodies = [];
    for (const [cl, ids, scope] of expect) {
      const r = await cl.get(`/api/tasks/${t.task_id}/comments`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.json.comments.map((c) => c.comment_id), ids, scope);
      assert.equal(r.json.visible_count, ids.length);
      assert.equal(r.json.scope, scope);
      assert.equal(r.json.task_id, t.task_id);
      // 본인 것만 can_edit
      const me = (await cl.get('/api/me')).json.user_id;
      for (const c of r.json.comments) {
        assert.equal(c.can_edit, c.created_by.user_id === me);
        assert.equal(c.can_delete, c.created_by.user_id === me);
      }
      // 본문·작성자·버전은 계정과 무관하게 동일(can_edit/can_delete만 계정별)
      bodies.push(JSON.stringify(r.json.comments.map(({ can_edit, can_delete, ...rest }) => rest)));
      // comment_count: 단건·주간 목록 모두 삭제되지 않은 전체 건수
      const one = (await cl.get(`/api/tasks/${t.task_id}`)).json;
      assert.equal(one.comment_count, ids.length);
      const wk = (await cl.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
      assert.equal(wk.plan.items.find((i) => i.task_id === t.task_id).comment_count, ids.length);
      // 응답에 전체 개수 등 다른 개수 필드가 없음
      assert.deepEqual(Object.keys(r.json).sort(), ['comments', 'scope', 'task_id', 'visible_count']);
    }
    assert.equal(new Set(bodies).size, 1);
    // created_at 오름차순(같은 시각이면 comment_id 순)
    assert.deepEqual([...all].sort((a, b) => a - b), all);
  });

  test('기획팀원이 재무팀 페이지에 등록한 업무: 재무팀장·기획팀장·팀원 모두 전체(등록 팀 페이지 무관, F절)', async () => {
    const t = await mkTask(plan, { title: '기획팀원이 재무팀 페이지에 등록' });
    assert.equal(t.team_id, 2);
    const a = await mkComment(finLead, t.task_id, '재무팀장 코멘트');
    const b = await mkComment(planLead, t.task_id, '기획팀장 코멘트');
    const c = await mkComment(fin, t.task_id, '재무팀원 코멘트');
    const d = await mkComment(plan, t.task_id, '원등록자 코멘트');
    const allIds = [a, b, c, d].map((x) => x.comment_id);
    for (const cl of [finLead, planLead, fin, fin2, plan, law, cfo]) {
      assert.deepEqual(await visibleIds(cl, t.task_id), allIds);
      assert.equal((await cl.get(`/api/tasks/${t.task_id}`)).json.comment_count, 4);
      const wk = (await cl.get(`/api/teams/2/weekly?report_date=${RD}`)).json;
      assert.equal(wk.plan.items.find((i) => i.task_id === t.task_id).comment_count, 4);
    }
  });

  test('POST: 본문의 created_by·이름은 무시(세션 사용자), 모든 업무 상태·CFO 작성 가능', async () => {
    const t = await mkTask(fin, { title: '작성자 위조 시도' });
    const r = await fin2.post(`/api/tasks/${t.task_id}/comments`, {
      body: '위조', created_by: h.uid('cfo@example.com'), display_name: '강씨에프오', user_id: 1, version: 9, task_id: 99999,
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.created_by.user_id, h.uid('fin.member2@example.com'));
    assert.equal(r.json.version, 1);
    assert.equal(r.json.task_id, t.task_id);
    assert.equal((await cfo.post(`/api/tasks/${t.task_id}/comments`, { body: 'CFO도 작성' })).status, 201);
    // 형식 오류
    for (const raw of ['[1]', '"x"', 'null']) {
      const x = await fin.raw('POST', `/api/tasks/${t.task_id}/comments`, raw);
      assert.equal(x.status, 400, raw);
    }
    const bad = await fin.post(`/api/tasks/${t.task_id}/comments`, { body: 5 });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'VALIDATION_ERROR');
    assert.ok(bad.json.error.fields.body);
    // 없는·형식 오류 업무는 400보다 404 먼저
    for (const id of ['999999', 'abc', '0']) {
      const g = await fin.get(`/api/tasks/${id}/comments`);
      assert.equal(g.status, 404);
      assert.equal(g.json.error.code, 'TASK_NOT_FOUND');
      const p = await fin.post(`/api/tasks/${id}/comments`, { body: '' });
      assert.equal(p.status, 404);
      assert.equal(p.json.error.code, 'TASK_NOT_FOUND');
    }
  });

  test('수정·삭제: 404(없음·삭제·형식) -> 403 COMMENT_FORBIDDEN(남의 코멘트, 팀장·CFO 포함) -> version 400 -> 409 -> 본문 400, 업무 status·version 불변', async () => {
    const t = await mkTask(fin, { title: '권한·순서 확인', action: 'confirm' });
    const c1 = await mkComment(fin, t.task_id, '원등록자');
    const c2 = await mkComment(fin2, t.task_id, '동료 원본');
    const c3 = await mkComment(planLead, t.task_id, '기획팀장 것');
    const taskBefore = (await fin.get(`/api/tasks/${t.task_id}`)).json;
    const pick = (x) => ({ status: x.status, version: x.version, updated_at: x.updated_at, updated_by: x.updated_by, confirmed_by: x.confirmed_by, confirmed_at: x.confirmed_at });

    // 작성자 아님 -> 403 (version 누락보다 먼저). F절: 이전에 404였던 다른 팀 팀장·동료·다른 팀 팀원도 이제 403
    for (const [cl, c] of [[finLead, c2], [cfo, c1], [cfo, c3], [fin, c2], [fin, c3], [planLead, c2], [fin2, c1], [plan, c3], [planLead, c1]]) {
      for (const p of [
        await cl.patch(`/api/comments/${c.comment_id}`, { body: '남의 것' }),
        await cl.patch(`/api/comments/${c.comment_id}`, { body: '남의 것', version: 1 }),
      ]) {
        assert.equal(p.status, 403);
        assert.equal(p.json.error.code, 'COMMENT_FORBIDDEN');
      }
      for (const d of [await cl.del(`/api/comments/${c.comment_id}`), await cl.del(`/api/comments/${c.comment_id}?version=1`)]) {
        assert.equal(d.status, 403);
        assert.equal(d.json.error.code, 'COMMENT_FORBIDDEN');
      }
    }
    // 없음·형식 오류 -> 같은 404
    const r404 = [];
    for (const [cl, id] of [[planLead, 999999], [planLead, 'abc'], [cfo, 0], [fin, '1e3']]) {
      const p = await cl.patch(`/api/comments/${id}`, { body: 'x', version: 1 });
      const d = await cl.del(`/api/comments/${id}?version=1`);
      for (const x of [p, d]) {
        assert.equal(x.status, 404, String(id));
        assert.equal(x.json.error.code, 'COMMENT_NOT_FOUND');
        r404.push(JSON.stringify(x.json));
      }
    }
    assert.equal(new Set(r404).size, 1);

    // 작성자 본인: version 누락·형식 400
    let x = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '수정' });
    assert.equal(x.status, 400);
    assert.ok(x.json.error.fields.version);
    x = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '수정', version: '1' });
    assert.equal(x.status, 400);
    x = await fin2.raw('PATCH', `/api/comments/${c2.comment_id}`, '[]');
    assert.equal(x.status, 400);
    // 낡은 version + 빈 본문 -> 409가 먼저
    x = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '', version: 7 });
    assert.equal(x.status, 409);
    assert.equal(x.json.error.code, 'VERSION_CONFLICT');
    assert.equal(x.json.error.current.comment_id, c2.comment_id);
    assert.equal(x.json.error.current.body, '동료 원본');
    // 본문 400
    x = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '  ', version: 1 });
    assert.equal(x.status, 400);
    assert.ok(x.json.error.fields.body);

    // 정상 수정
    x = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '동료 수정본\r\n둘째 줄', version: 1, created_by: h.uid('cfo@example.com') });
    assert.equal(x.status, 200);
    assert.equal(x.json.version, 2);
    assert.equal(x.json.body, '동료 수정본\n둘째 줄');
    assert.equal(x.json.updated_at, '2026-11-25T10:00:00+09:00');
    assert.equal(x.json.created_by.user_id, h.uid('fin.member2@example.com'));
    assert.equal(x.json.created_at, c2.created_at);
    // no-op(정규화 후 같은 값): version·updated_at 유지
    const noop = await fin2.patch(`/api/comments/${c2.comment_id}`, { body: '  동료 수정본\n둘째 줄  ', version: 2 });
    assert.equal(noop.status, 200);
    assert.deepEqual(noop.json, x.json);
    // 다른 사람 응답에도 수정 반영
    const seen = (await fin.get(`/api/tasks/${t.task_id}/comments`)).json.comments.find((c) => c.comment_id === c2.comment_id);
    assert.equal(seen.version, 2);
    assert.equal(seen.can_edit, false);

    // 같은 version 동시 수정: 하나만 성공
    const [a, b] = await Promise.all([
      fin.patch(`/api/comments/${c1.comment_id}`, { body: '동시 A', version: 1 }),
      fin.patch(`/api/comments/${c1.comment_id}`, { body: '동시 B', version: 1 }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);

    // 삭제: version 누락 400, 낡은 version 409, 정상 204
    assert.equal((await fin2.del(`/api/comments/${c2.comment_id}`)).status, 400);
    assert.equal((await fin2.del(`/api/comments/${c2.comment_id}?version=abc`)).status, 400);
    const stale = await fin2.del(`/api/comments/${c2.comment_id}?version=1`);
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.current.version, 2);
    assert.equal((await fin2.del(`/api/comments/${c2.comment_id}?version=2`)).status, 204);
    for (const cl of [fin, finLead, cfo, fin2]) {
      assert.ok(!(await visibleIds(cl, t.task_id)).includes(c2.comment_id));
    }
    for (const cl of [cfo, fin2, finLead, planLead, plan]) assert.equal((await cl.get(`/api/tasks/${t.task_id}`)).json.comment_count, 2);
    assert.equal((await fin2.del(`/api/comments/${c2.comment_id}?version=3`)).status, 404);
    assert.equal((await fin2.patch(`/api/comments/${c2.comment_id}`, { body: 'x', version: 3 })).status, 404);

    // 업무 status·version·updated_*·확정 기록 불변
    const taskAfter = (await fin.get(`/api/tasks/${t.task_id}`)).json;
    assert.equal(taskBefore.status, 'confirmed');
    assert.deepEqual(pick(taskAfter), pick(taskBefore));

    // DB: 삭제자·시각 기록(소프트 삭제), 행은 남음
    const db = new DatabaseSync(srv.dbPath, { readOnly: true });
    try {
      const row = db.prepare('SELECT * FROM task_comments WHERE comment_id = ?').get(c2.comment_id);
      assert.equal(row.deleted_by, h.uid('fin.member2@example.com'));
      assert.ok(row.deleted_at);
      assert.equal(row.body, '동료 수정본\n둘째 줄');
    } finally {
      db.close();
    }
  });

  test('업무 삭제 후: 코멘트 조회·작성 404 TASK_NOT_FOUND(CFO 포함), 코멘트 수정·삭제 404 COMMENT_NOT_FOUND', async () => {
    const t = await mkTask(fin, { title: '삭제될 업무' });
    const c = await mkComment(fin2, t.task_id, '남아 있던 코멘트');
    assert.equal((await fin.del(`/api/tasks/${t.task_id}?version=${t.version}`)).status, 204);
    for (const cl of [fin, cfo, fin2]) {
      const g = await cl.get(`/api/tasks/${t.task_id}/comments`);
      assert.equal(g.status, 404);
      assert.equal(g.json.error.code, 'TASK_NOT_FOUND');
      const p = await cl.post(`/api/tasks/${t.task_id}/comments`, { body: '삭제된 업무에 작성' });
      assert.equal(p.status, 404);
      assert.equal(p.json.error.code, 'TASK_NOT_FOUND');
    }
    const p = await fin2.patch(`/api/comments/${c.comment_id}`, { body: 'x', version: 1 });
    assert.equal(p.status, 404);
    assert.equal(p.json.error.code, 'COMMENT_NOT_FOUND');
    const d = await fin2.del(`/api/comments/${c.comment_id}?version=1`);
    assert.equal(d.status, 404);
    assert.equal(d.json.error.code, 'COMMENT_NOT_FOUND');
  });

  test('본문 경계(API): 0/1/1000/1001자, CRLF, 제어 문자, NFC, 이모지', async () => {
    const t = await mkTask(fin, { title: '본문 경계' });
    const post = (body) => fin.post(`/api/tasks/${t.task_id}/comments`, { body });
    for (const bad of ['', '   \n\t ', '가'.repeat(1001), '😀'.repeat(1001), '벨\u0007소리', 'NUL\u0000']) {
      const r = await post(bad);
      assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 30));
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      assert.ok(r.json.error.fields.body);
    }
    for (const [input, saved] of [
      ['a', 'a'],
      ['가'.repeat(1000), '가'.repeat(1000)],
      ['😀'.repeat(1000), '😀'.repeat(1000)],
      [`  ${'나'.repeat(1000)}\r\n `, '나'.repeat(1000)],
      ['첫 줄\r\n둘째 줄', '첫 줄\n둘째 줄'],
      ['한글', '한글'],
      ['탭\t허용', '탭\t허용'],
    ]) {
      const r = await post(input);
      assert.equal(r.status, 201, JSON.stringify(r.json).slice(0, 200));
      assert.equal(r.json.body, saved);
    }
    // 수정에도 같은 규칙
    const c = await mkComment(fin, t.task_id, '수정 경계');
    assert.equal((await fin.patch(`/api/comments/${c.comment_id}`, { body: '다'.repeat(1001), version: 1 })).status, 400);
    assert.equal((await fin.patch(`/api/comments/${c.comment_id}`, { body: '제어\u001F', version: 1 })).status, 400);
    const ok = await fin.patch(`/api/comments/${c.comment_id}`, { body: '다'.repeat(1000), version: 1 });
    assert.equal(ok.status, 200);
  });

  test('중지 계정: 로그인 403, 세션이 있던 중 중지되면 코멘트 API 403 ACCOUNT_INACTIVE·생성 안 됨', async () => {
    const r = await client(srv.base).post('/api/dev/login', { user_id: h.uid('stopped.member@example.com') });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'ACCOUNT_INACTIVE');

    const t = await mkTask(fin, { title: '중지 계정 확인' });
    const stoppedId = h.uid('stopped.member@example.com');
    const setActive = (v) => {
      const db = new DatabaseSync(srv.dbPath);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        db.prepare('UPDATE users SET is_active = ? WHERE user_id = ?').run(v, stoppedId);
      } finally {
        db.close();
      }
    };
    setActive(1);
    const st = await h.login('stopped.member@example.com');
    const own = await mkComment(st, t.task_id, '중지 전 작성');
    setActive(0); // 세션은 남아 있음 -> 공통 처리로 403
    const p = await st.post(`/api/tasks/${t.task_id}/comments`, { body: '중지 후 작성' });
    assert.equal(p.status, 403);
    assert.equal(p.json.error.code, 'ACCOUNT_INACTIVE');
    // 중지된 계정의 과거 코멘트는 모든 계정에 계속 보이고 이름 표시
    for (const cl of [fin, cfo, law]) {
      const list = (await cl.get(`/api/tasks/${t.task_id}/comments`)).json.comments;
      assert.deepEqual(list.map((c) => c.comment_id), [own.comment_id]);
      assert.equal(list[0].created_by.display_name, '서중지');
    }
    // 중지 후(첫 403에서 세션 종료 → 이후 401) 조회·수정·삭제 모두 거부, 코멘트 불변
    for (const x of [
      await st.get(`/api/tasks/${t.task_id}/comments`),
      await st.patch(`/api/comments/${own.comment_id}`, { body: 'x', version: 1 }),
      await st.del(`/api/comments/${own.comment_id}?version=1`),
    ]) assert.ok([401, 403].includes(x.status), String(x.status));
    const still = (await fin.get(`/api/tasks/${t.task_id}/comments`)).json.comments;
    assert.deepEqual(still.map((c) => [c.comment_id, c.body, c.version]), [[own.comment_id, '중지 전 작성', 1]]);
  });

  test('DB 최후 방어선: 작성자·작성 시각·업무 변경 트리거, 본문 길이 CHECK', () => {
    const db = new DatabaseSync(srv.dbPath);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const c = db.prepare('SELECT comment_id FROM task_comments WHERE deleted_at IS NULL LIMIT 1').get();
      assert.throws(() => db.prepare('UPDATE task_comments SET created_by = created_by + 1 WHERE comment_id = ?').run(c.comment_id), /immutable/);
      assert.throws(() => db.prepare("UPDATE task_comments SET created_at = 'y' WHERE comment_id = ?").run(c.comment_id), /immutable/);
      assert.throws(() => db.prepare('UPDATE task_comments SET task_id = task_id + 1 WHERE comment_id = ?').run(c.comment_id), /immutable/);
      assert.throws(() => db.prepare('UPDATE task_comments SET body = ? WHERE comment_id = ?').run('x'.repeat(1001), c.comment_id), /CHECK/);
      assert.throws(() => db.prepare("UPDATE task_comments SET body = '' WHERE comment_id = ?").run(c.comment_id), /CHECK/);
    } finally {
      db.close();
    }
  });
});

describe('5단계 원등록자 소속 변경(가상 명단 재반영)', () => {
  let srv;
  let dir;
  before(async () => {
    srv = await startServer({ FAKE_NOW });
    dir = tmpDir();
  });
  after(async () => {
    await srv.stop();
    rmDir(dir);
  });

  test('박기획이 기획팀 -> 재무팀으로 옮겨도 모든 계정이 같은 전체(소속 무관, F절)', async () => {
    const h = await setup(srv);
    const plan = await h.login('plan.member@example.com');
    const planLead = await h.login('plan.leader@example.com');
    const finLead = await h.login('fin.leader@example.com');
    const t = await mkTask(plan, { team_id: 1, group_name: '기획', title: '기획팀 업무' });
    const x = await mkComment(planLead, t.task_id, '기획팀장');
    const y = await mkComment(finLead, t.task_id, '재무팀장');
    const z = await mkComment(plan, t.task_id, '원등록자');
    const ids = [x, y, z].map((c) => c.comment_id);
    for (const cl of [planLead, finLead, plan]) {
      assert.deepEqual(await visibleIds(cl, t.task_id), ids);
      assert.equal((await cl.get(`/api/tasks/${t.task_id}`)).json.comment_count, 3);
    }

    const r = reseed(srv.dbPath, dir, (text) => {
      const out = text.replace('| 박기획 | plan.member@example.com | 기획팀 |', '| 박기획 | plan.member@example.com | 재무팀 |');
      assert.notEqual(out, text);
      return out;
    });
    assert.match(r.stdout, /DB 반영: 추가 0, 변경 1, /);

    // 세션 유지, 같은 user_id, 업무의 등록 팀·원등록자는 그대로
    const me = (await plan.get('/api/me')).json;
    assert.equal(me.user_id, h.uid('plan.member@example.com'));
    assert.equal(me.team.team_name, '재무팀');
    const after1 = (await planLead.get(`/api/tasks/${t.task_id}`)).json;
    assert.equal(after1.team_id, 1);
    assert.equal(after1.created_by.user_id, me.user_id);

    for (const cl of [finLead, planLead, plan]) {
      assert.deepEqual(await visibleIds(cl, t.task_id), ids);
      assert.equal((await cl.get(`/api/tasks/${t.task_id}`)).json.comment_count, 3);
      const wk = (await cl.get(`/api/teams/1/weekly?report_date=${RD}`)).json;
      assert.equal(wk.plan.items.find((i) => i.task_id === t.task_id).comment_count, 3);
    }
    assert.equal(after1.comment_count, 3);
    // 이전 팀 팀장: 남의 코멘트는 403(보이지만 작성자 아님)
    const p = await planLead.patch(`/api/comments/${z.comment_id}`, { body: 'x', version: 1 });
    assert.equal(p.status, 403);
    assert.equal(p.json.error.code, 'COMMENT_FORBIDDEN');
    // 코멘트 작성자 표시는 현재 소속
    const zNow = (await finLead.get(`/api/tasks/${t.task_id}/comments`)).json.comments.find((c) => c.comment_id === z.comment_id);
    assert.equal(zNow.created_by.org_label, '재무팀');
  });
});

describe('5단계 KST 날짜 경계(앱 시계 FAKE_NOW)', () => {
  for (const [fake, date, iso] of [
    ['2026-11-24T23:59:59+09:00', '2026-11-24', '2026-11-24T23:59:59+09:00'],
    ['2026-11-25T00:00:00+09:00', '2026-11-25', '2026-11-25T00:00:00+09:00'],
    ['2026-11-24T14:59:59Z', '2026-11-24', '2026-11-24T23:59:59+09:00'],
  ]) {
    test(`FAKE_NOW ${fake} -> created_date ${date}`, async () => {
      const srv = await startServer({ FAKE_NOW: fake, TZ: 'America/Los_Angeles' });
      try {
        const h = await setup(srv);
        const fin = await h.login('fin.member@example.com');
        const t = await mkTask(fin, { title: '날짜 경계' });
        const c = await mkComment(fin, t.task_id, '자정 경계');
        assert.equal(c.created_at, iso);
        assert.equal(c.created_date, date);
        const e = await fin.patch(`/api/comments/${c.comment_id}`, { body: '수정', version: 1 });
        assert.equal(e.json.updated_at, iso);
      } finally {
        await srv.stop();
      }
    });
  }
});

describe('schema 6 -> 7 마이그레이션(데이터 보존)', () => {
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
      return {
        version: db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value,
        tasks: db.prepare('SELECT * FROM weekly_tasks ORDER BY task_id').all().map((r) => ({ ...r })),
        users: db.prepare('SELECT * FROM users ORDER BY user_id').all().map((r) => ({ ...r })),
        groups: db.prepare('SELECT * FROM team_groups ORDER BY team_id, group_name').all().map((r) => ({ ...r })),
        objects: db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map((r) => `${r.type}:${r.name}`),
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

  test('openDb: v6 -> 7, 기존 행·사용자·인덱스 보존, task_comments·인덱스·트리거 추가, 멱등', () => {
    const p = path.join(dir, 'v6a.db');
    makeV6Db(p, USERS);
    const before6 = snap(p);
    assert.equal(before6.version, '6');
    assert.ok(!before6.objects.includes('table:task_comments'));
    const { result: db, logs } = quiet(() => openDb(p));
    db.close();
    assert.ok(logs.some((m) => /\[migrate\] DB 스키마 6 -> 7 완료/.test(m)), logs.join('\n'));
    assert.ok(!logs.some((m) => /5 -> 6/.test(m)));
    const after7 = snap(p);
    assert.equal(after7.version, SCHEMA_VERSION);
    assert.deepEqual(after7.tasks, before6.tasks);
    assert.deepEqual(after7.users, before6.users);
    assert.deepEqual(after7.groups, before6.groups);
    for (const o of before6.objects) assert.ok(after7.objects.includes(o), o);
    for (const o of ['table:task_comments', 'index:idx_task_comments_task', 'trigger:trg_task_comments_creator_immutable']) {
      assert.ok(after7.objects.includes(o), o);
    }
    // 새 DB와 같은 열 구성
    const fresh = openDb(':memory:');
    const freshCols = fresh.prepare('PRAGMA table_info(task_comments)').all().map((c) => `${c.name}:${c.type}:${c.notnull}`);
    fresh.close();
    const m = new DatabaseSync(p, { readOnly: true });
    assert.deepEqual(m.prepare('PRAGMA table_info(task_comments)').all().map((c) => `${c.name}:${c.type}:${c.notnull}`), freshCols);
    assert.deepEqual(m.prepare('PRAGMA index_info(idx_task_comments_task)').all().map((c) => c.name), ['task_id', 'created_at']);
    m.close();
    const { result: again } = quiet(() => openDb(p));
    again.close();
    assert.deepEqual(snap(p), after7);
  });

  test('실패 시 원상태: 버전 6·task_comments 없음·행 그대로', () => {
    const p = path.join(dir, 'v6fail.db');
    makeV6Db(p, USERS);
    const b = snap(p);
    quiet(() => assert.throws(() => openDb(p, { beforeCommit: () => { throw new Error('강제 실패'); } }), /강제 실패/));
    assert.deepEqual(snap(p), b);
  });

  test('v5 DB는 6을 거쳐 7까지 한 번에(로그 두 줄), 기존 행 보존', () => {
    const p = path.join(dir, 'v5to7.db');
    makeV5Db(p, USERS);
    const { result: db, logs } = quiet(() => openDb(p));
    db.close();
    assert.ok(logs.some((m) => /DB 스키마 5 -> 6 완료/.test(m)));
    assert.ok(logs.some((m) => /DB 스키마 6 -> 7 완료/.test(m)));
    const s = snap(p);
    assert.equal(s.version, SCHEMA_VERSION);
    assert.ok(s.objects.includes('table:task_comments'));
  });

  test('npm run db:migrate: v6 -> 7 완료, 다시 실행하면 이미 최신', () => {
    const p = path.join(dir, 'v6script.db');
    makeV6Db(p, USERS);
    const b = snap(p);
    const run = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-migrate.js')], { env: childEnv({ DB_PATH: p }), encoding: 'utf8' });
    let r = run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /schema_version 6 -> 8 완료/);
    assert.deepEqual(snap(p).tasks, b.tasks);
    r = run();
    assert.equal(r.status, 0);
    assert.match(r.stdout, /이미 최신\(schema_version 8\)/);
  });

  test('v6 DB로 서버 기동: 자동 마이그레이션 후 기존 업무에 코멘트 작성·조회, 업무 version 불변', async () => {
    const d = tmpDir();
    const p = path.join(d, 'v6srv.db');
    const ids = makeV6Db(p, USERS);
    const srv = await startServer({ DB_PATH: p, FAKE_NOW });
    try {
      assert.match(srv.output(), /\[migrate\] DB 스키마 6 -> 7 완료/);
      const h = await setup(srv);
      const lead = await h.login('fin.leader@example.com');
      const fin = await h.login('fin.member@example.com');
      const before = (await fin.get(`/api/tasks/${ids.P}`)).json;
      assert.equal(before.comment_count, 0);
      const c = await mkComment(lead, ids.P, '마이그레이션 후 첫 코멘트');
      assert.deepEqual(await visibleIds(fin, ids.P), [c.comment_id]);
      assert.deepEqual(await visibleIds(await h.login('plan.member@example.com'), ids.P), [c.comment_id]); // 원등록자와 무관
      const afterT = (await fin.get(`/api/tasks/${ids.P}`)).json;
      assert.equal(afterT.comment_count, 1);
      assert.equal(afterT.version, before.version);
      assert.equal(afterT.status, before.status);
    } finally {
      await srv.stop();
      rmDir(d);
    }
  });
});
