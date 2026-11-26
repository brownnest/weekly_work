'use strict';
// schema_version 5 -> 6(4단계 G4) -> 7(5단계) 데이터 보존 마이그레이션. 모두 임시 DB, 가상 계정만.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { openDb, SCHEMA_VERSION } = require('../server/db');
const { ROOT, tmpDir, rmDir, childEnv, startServer, client } = require('./helpers');
const { makeV5Db } = require('./fixtures/schema_v5');

const USERS = [
  { email: 'fin.member@example.com', display_name: '김재무', team_id: 2, role: 'member' },
  { email: 'fin.leader@example.com', display_name: '이재무장', team_id: 2, role: 'leader' },
  { email: 'plan.member@example.com', display_name: '박기획', team_id: 1, role: 'member' },
  { email: 'cfo@example.com', display_name: '강씨에프오', team_id: null, role: 'cfo' },
];

function snapshot(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      version: db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value,
      cols: db.prepare('PRAGMA table_info(weekly_tasks)').all().map((c) => c.name),
      idx: db.prepare('PRAGMA index_list(weekly_tasks)').all().map((i) => i.name).sort(),
      tasks: db.prepare('SELECT * FROM weekly_tasks ORDER BY task_id').all().map((r) => ({ ...r })),
      users: db.prepare('SELECT * FROM users ORDER BY user_id').all().map((r) => ({ ...r })),
      groups: db.prepare('SELECT COUNT(*) AS n FROM team_groups').get().n,
    };
  } finally {
    db.close();
  }
}

const strip = (rows) => rows.map(({ carry_key, ...rest }) => rest); // eslint-disable-line no-unused-vars

describe('schema 5 -> 8 마이그레이션(5->6 단계 포함)', () => {
  const dir = tmpDir();
  after(() => rmDir(dir));

  test('openDb: 열 추가·carry_key 백필(계보 규칙)·중복은 먼저 만든 것만 키 유지·행과 연결 보존·인덱스 교체', () => {
    const dbPath = path.join(dir, 'v5a.db');
    const ids = makeV5Db(dbPath, USERS);
    const before = snapshot(dbPath);
    assert.equal(before.version, '5');
    assert.ok(!before.cols.includes('carry_key'));

    const warns = [];
    const origWarn = console.warn;
    const origLog = console.log;
    console.warn = (m) => warns.push(String(m));
    console.log = () => {};
    let db;
    try {
      db = openDb(dbPath);
    } finally {
      console.warn = origWarn;
      console.log = origLog;
    }
    db.close();

    const afterS = snapshot(dbPath);
    assert.equal(afterS.version, SCHEMA_VERSION);
    assert.ok(afterS.cols.includes('carry_key'));
    assert.ok(afterS.idx.includes('ux_weekly_tasks_carry') && afterS.idx.includes('ux_weekly_tasks_to_actual'));
    assert.ok(!afterS.idx.includes('ux_weekly_tasks_derived'));
    // 행·값·원본 연결·확정·Drop·삭제 기록 모두 보존(삭제 없음)
    assert.equal(afterS.tasks.length, before.tasks.length);
    assert.deepEqual(strip(afterS.tasks), before.tasks);
    assert.deepEqual(afterS.users, before.users);
    assert.equal(afterS.groups, 5);
    const key = (id) => afterS.tasks.find((t) => t.task_id === id).carry_key;
    assert.equal(key(ids.C1), ids.P); // 계획 원본 -> 원본 id
    assert.equal(key(ids.C2), null); // 실적 A(P에서 생성) 경로 = 같은 계보·같은 주 중복 -> 나중 것 NULL
    assert.equal(key(ids.CX), ids.X); // 일반 실적 원본 -> 원본 id
    assert.equal(key(ids.CD), ids.P2); // 삭제된 이월도 키 채움(제약은 활성만)
    for (const id of [ids.P, ids.A, ids.X, ids.P2]) assert.equal(key(id), null); // 이월 아닌 항목은 NULL
    assert.equal(afterS.tasks.find((t) => t.task_id === ids.C2).is_dropped, 1); // Drop 보존
    assert.equal(warns.filter((w) => w.includes(`task_id=${ids.C2}`)).length, 1, warns.join('\n'));

    // 다시 열어도 그대로(멱등)
    const again = openDb(dbPath);
    again.close();
    assert.deepEqual(snapshot(dbPath).tasks, afterS.tasks);
  });

  test('실패 시 원상태(트랜잭션 롤백): 버전 5·열·인덱스·행 그대로', () => {
    const dbPath = path.join(dir, 'v5fail.db');
    makeV5Db(dbPath, USERS);
    const before = snapshot(dbPath);
    const origLog = console.log;
    console.log = () => {};
    try {
      assert.throws(
        () => openDb(dbPath, { beforeCommit: () => { throw new Error('강제 실패'); } }),
        /강제 실패/
      );
    } finally {
      console.log = origLog;
    }
    assert.deepEqual(snapshot(dbPath), before);
  });

  test('서버 기동 시 자동 마이그레이션 후 이월 규칙 적용: 과거 이월이 있는 계보는 계획·실적 경로 모두 409', async () => {
    const d = tmpDir();
    const dbPath = path.join(d, 'v5srv.db');
    const ids = makeV5Db(dbPath, USERS);
    const before = snapshot(dbPath);
    const srv = await startServer({ DB_PATH: dbPath, FAKE_NOW: '2026-11-25T10:00:00+09:00' });
    try {
      assert.match(srv.output(), /\[migrate\] DB 스키마 5 -> 6 완료/);
      assert.match(srv.output(), new RegExp(`\\[migrate\\]\\[warn\\] 중복 이월 항목 task_id=${ids.C2}`));
      const accounts = (await client(srv.base).get('/api/dev/accounts')).json;
      const fin = client(srv.base);
      const finId = accounts.find((a) => a.email === 'fin.member@example.com').user_id;
      assert.equal((await fin.post('/api/dev/login', { user_id: finId })).status, 200);
      const lead = client(srv.base);
      assert.equal((await lead.post('/api/dev/login', { user_id: accounts.find((a) => a.email === 'fin.leader@example.com').user_id })).status, 200);

      // 기존 항목 응답: 연결·Drop 보존
      const c2 = (await fin.get(`/api/tasks/${ids.C2}`)).json;
      assert.equal(c2.source.task_id, ids.A);
      assert.equal(c2.is_dropped, true);
      assert.deepEqual((await fin.get(`/api/tasks/${ids.P}`)).json.derived.map((x) => x.task_id), [ids.A, ids.C1]);
      assert.equal((await fin.get(`/api/tasks/${ids.CD}`)).status, 404); // 삭제된 항목은 여전히 숨김

      const body = (src) => ({ team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: '새 이월', carry_from_task_id: src });
      const r1 = await fin.post('/api/tasks', body(ids.P));
      assert.equal(r1.status, 409);
      assert.equal(r1.json.error.code, 'DUPLICATE_DERIVED');
      assert.equal(r1.json.error.existing.task_id, ids.C1);
      const r2 = await lead.post('/api/tasks', body(ids.A)); // A의 원등록자 = 팀장
      assert.equal(r2.status, 409);
      assert.equal(r2.json.error.existing.task_id, ids.C1);
      // 후보 조회: P(11/20 계획)는 이미 이월됨
      const cand = (await fin.get('/api/tasks/carry-candidates?team_id=2&report_date=2026-11-27')).json;
      const p = cand.items.find((i) => i.task_id === ids.P);
      assert.deepEqual(p.existing_carry, { task_id: ids.C1, report_date: '2026-11-27', title: '계획 P 이월' });
      // 삭제된 이월만 있던 P2는 다시 이월 가능
      const r3 = await fin.post('/api/tasks', body(ids.P2));
      assert.equal(r3.status, 201, JSON.stringify(r3.json));

      const now = snapshot(dbPath);
      assert.equal(now.version, '8');
      assert.deepEqual(strip(now.tasks.filter((t) => t.task_id <= ids.CD)), before.tasks);
    } finally {
      await srv.stop();
      rmDir(d);
    }
  });

  test('npm run db:migrate(scripts/db-migrate.js): v5 -> 8, 최신이면 안내, v4는 안내 후 종료코드 1, 파일 없음 1', () => {
    const run = (dbPath) =>
      spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-migrate.js')], { env: childEnv({ DB_PATH: dbPath }), encoding: 'utf8' });
    const v5 = path.join(dir, 'v5script.db');
    const ids = makeV5Db(v5, USERS);
    const before = snapshot(v5);
    let r = run(v5);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /schema_version 5 -> 8 완료/);
    assert.match(r.stderr, new RegExp(`task_id=${ids.C2}`));
    assert.deepEqual(strip(snapshot(v5).tasks), before.tasks);
    r = run(v5);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /이미 최신\(schema_version 8\)/);

    const v4 = path.join(dir, 'v4script.db');
    const db = new DatabaseSync(v4);
    db.exec("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO schema_meta VALUES ('schema_version', '4');");
    db.close();
    r = run(v4);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /현재 4, 필요 8/);
    assert.match(r.stderr, /npm run db:reset/);

    r = run(path.join(dir, 'missing.db'));
    assert.equal(r.status, 1);
    assert.equal(fs.existsSync(path.join(dir, 'missing.db')), false);
  });
});
