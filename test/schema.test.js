'use strict';
// 스키마 버전 불일치 처리와 npm run db:reset. 모두 임시 DB.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { openDb, SCHEMA_VERSION } = require('../server/db');
const { ROOT, tmpDir, childEnv, rmDir } = require('./helpers');

/** 1단계(schema_version 1) 형태의 DB를 만든다. */
function makeV1Db(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta VALUES ('schema_version', '1');
    CREATE TABLE users (user_id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
      team_id INTEGER NULL, dept_name TEXT NULL, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO users(email, display_name, team_id, dept_name, role, is_active, created_at, updated_at)
      VALUES ('old.other@example.com', '가상타부서', NULL, '영업팀', 'other', 1, 'x', 'x');
  `);
  db.close();
}

describe('스키마 버전', () => {
  const dir = tmpDir();
  after(() => rmDir(dir));

  test('새 DB는 schema_version 8, role other·dept_name 없음', () => {
    assert.equal(SCHEMA_VERSION, '8');
    const db = openDb(':memory:');
    assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value, '8');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    assert.ok(!cols.includes('dept_name'), cols.join(','));
    assert.throws(() =>
      db.prepare("INSERT INTO users(email, display_name, role, created_at, updated_at) VALUES ('o@example.com', 'o', 'other', 'x', 'x')").run()
    );
    assert.throws(() =>
      db.prepare("INSERT INTO users(email, display_name, team_id, role, created_at, updated_at) VALUES ('c@example.com', 'c', 2, 'cfo', 'x', 'x')").run()
    );
    db.close();
  });

  test('이전 버전 DB는 openDb가 SCHEMA_VERSION_MISMATCH로 거부하고 DB를 바꾸지 않음', () => {
    const dbPath = path.join(dir, 'v1.db');
    makeV1Db(dbPath);
    assert.throws(() => openDb(dbPath), (e) => e.code === 'SCHEMA_VERSION_MISMATCH' && /npm run db:reset/.test(e.message));
    const db = new DatabaseSync(dbPath);
    assert.equal(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value, '1');
    db.close();
  });

  test('이전 버전 DB로 서버 기동 시 안내 후 종료코드 1', () => {
    const dbPath = path.join(dir, 'v1b.db');
    makeV1Db(dbPath);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
      env: childEnv({ PORT: '0', HOST: '127.0.0.1', DB_PATH: dbPath, AUTH_MODE: 'dev' }),
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /DB 스키마 버전이 맞지 않습니다\(현재 1, 필요 8\)/);
    assert.match(r.stderr, /npm run db:reset/);
  });

  test('db:reset은 이전 버전 DB를 삭제하고 새 스키마 + 가상 계정 11건으로 재생성', () => {
    const dbPath = path.join(dir, 'reset.db');
    makeV1Db(dbPath);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-reset.js')], {
      env: childEnv({ DB_PATH: dbPath, AUTH_MODE: 'dev' }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /재생성 완료: 가상 계정 11건/);
    const db = openDb(dbPath);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 11);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'old.other@example.com'").get().n, 0);
    db.close();
  });

  test('2단계(schema_version 2) DB도 거부하고 db:reset 안내', () => {
    const dbPath = path.join(dir, 'v2.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version', '2');`);
    db.close();
    assert.throws(
      () => openDb(dbPath),
      (e) => e.code === 'SCHEMA_VERSION_MISMATCH' && /현재 2, 필요 8/.test(e.message) && /npm run db:reset/.test(e.message)
    );
  });

  test('3단계(schema_version 3) DB도 거부하고 db:reset 안내', () => {
    const dbPath = path.join(dir, 'v3.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version', '3');`);
    db.close();
    assert.throws(
      () => openDb(dbPath),
      (e) => e.code === 'SCHEMA_VERSION_MISMATCH' && /현재 3, 필요 8/.test(e.message) && /npm run db:reset/.test(e.message)
    );
  });

  test('3.5단계(schema_version 4) DB도 거부하고 db:reset 안내', () => {
    const dbPath = path.join(dir, 'v4.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version', '4');`);
    db.close();
    assert.throws(
      () => openDb(dbPath),
      (e) => e.code === 'SCHEMA_VERSION_MISMATCH' && /현재 4, 필요 8/.test(e.message) && /npm run db:reset/.test(e.message)
    );
  });

  test('weekly_tasks 파생 열(6): source FK, source 짝 CHECK, Drop은 carry만, carry_key, 실적 생성·이월 계보 부분 유니크', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(weekly_tasks)').all().map((c) => c.name);
    for (const c of ['source_task_id', 'source_action', 'is_dropped', 'carry_key']) assert.ok(cols.includes(c), c);
    const fks = db.prepare('PRAGMA foreign_key_list(weekly_tasks)').all();
    assert.ok(fks.some((f) => f.from === 'source_task_id' && f.table === 'weekly_tasks'));
    assert.ok(fks.some((f) => f.from === 'carry_key' && f.table === 'weekly_tasks'));
    const idx = db.prepare('PRAGMA index_list(weekly_tasks)').all();
    assert.equal(idx.find((i) => i.name === 'ux_weekly_tasks_derived'), undefined);
    for (const name of ['ux_weekly_tasks_to_actual', 'ux_weekly_tasks_carry']) {
      const u = idx.find((i) => i.name === name);
      assert.ok(u && u.unique === 1 && u.partial === 1, name);
    }
    const uid = db.prepare("INSERT INTO users(email, display_name, team_id, role, created_at, updated_at) VALUES ('s@example.com', 'a', 2, 'member', 'x', 'x')").run().lastInsertRowid;
    const ins = db.prepare(`INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, created_by, created_at, source_task_id, source_action, is_dropped, carry_key)
      VALUES (2, ?, 'plan', '자금', 't', ?, 'x', ?, ?, ?, ?)`);
    const R = '2026-11-27';
    const src = ins.run(R, uid, null, null, 0, null).lastInsertRowid;
    const src2 = ins.run(R, uid, null, null, 0, null).lastInsertRowid;
    assert.throws(() => ins.run(R, uid, null, null, 1, null)); // 원본 없는 항목 Drop 불가
    assert.throws(() => ins.run(R, uid, src, null, 0, null)); // 짝
    assert.throws(() => ins.run(R, uid, null, 'carry', 0, null)); // 짝
    assert.throws(() => ins.run(R, uid, src, 'move', 0, null)); // 동작 값
    assert.throws(() => ins.run(R, uid, src, 'to_actual', 1, null)); // Drop은 carry만
    assert.throws(() => ins.run(R, uid, src, 'carry', 2, src)); // 0/1
    assert.throws(() => ins.run(R, uid, 99999, 'carry', 0, null)); // 없는 원본
    assert.throws(() => ins.run(R, uid, src, 'to_actual', 0, src)); // carry_key는 carry만
    assert.throws(() => ins.run(R, uid, src, 'carry', 0, 99999)); // 없는 계보 키
    const d1 = ins.run(R, uid, src, 'carry', 1, src).lastInsertRowid;
    ins.run(R, uid, src, 'to_actual', 0, null); // 다른 동작은 별개
    assert.throws(() => ins.run(R, uid, src, 'to_actual', 0, null), /UNIQUE/); // 같은 원본 실적 생성 활성 2건 불가
    assert.throws(() => ins.run(R, uid, src2, 'carry', 0, src), /UNIQUE/); // 같은 계보·주차 이월 2건 불가(원본이 달라도)
    ins.run('2026-12-04', uid, src, 'carry', 0, src); // 다른 주차는 별개
    ins.run(R, uid, src, 'carry', 0, null); // 계보 키 NULL(과거 중복)은 제약 밖
    db.prepare("UPDATE weekly_tasks SET deleted_by = ?, deleted_at = 'z' WHERE task_id = ?").run(uid, d1);
    ins.run(R, uid, src2, 'carry', 0, src); // 삭제 후 재생성 가능
    db.close();
  });

  test('weekly_tasks 확정 열: confirmed_by FK, 상태·확정자 일관성, 확정자 = 원등록자 CHECK', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(weekly_tasks)').all().map((c) => c.name);
    assert.ok(cols.includes('confirmed_by') && cols.includes('confirmed_at'), cols.join(','));
    const fks = db.prepare('PRAGMA foreign_key_list(weekly_tasks)').all();
    assert.ok(fks.some((f) => f.from === 'confirmed_by' && f.table === 'users'));
    const mk = (email) => db.prepare("INSERT INTO users(email, display_name, team_id, role, created_at, updated_at) VALUES (?, 'a', 2, 'member', 'x', 'x')").run(email).lastInsertRowid;
    const u1 = mk('c1@example.com');
    const u2 = mk('c2@example.com');
    const ins = db.prepare(`INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, status, created_by, created_at, confirmed_by, confirmed_at)
      VALUES (2, '2026-11-27', 'plan', '자금', 't', ?, ?, 'x', ?, ?)`);
    ins.run('draft', u1, null, null);
    ins.run('confirmed', u1, u1, 'y');
    assert.throws(() => ins.run('confirmed', u1, null, null)); // 확정인데 확정자 없음
    assert.throws(() => ins.run('draft', u1, u1, 'y')); // 작성중인데 확정자 있음
    assert.throws(() => ins.run('confirmed', u1, u1, null)); // 확정자·시각 짝
    assert.throws(() => ins.run('confirmed', u1, u2, 'y')); // 확정자 ≠ 원등록자
    db.close();
  });

  test('weekly_tasks: 열·CHECK·FK·인덱스, created_by 변경 불가', () => {
    const db = openDb(':memory:');
    const cols = db.prepare('PRAGMA table_info(weekly_tasks)').all().map((c) => c.name);
    for (const c of ['task_id', 'team_id', 'report_date', 'kind', 'group_name', 'title', 'due_date', 'content', 'status',
      'version', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted_by', 'deleted_at']) {
      assert.ok(cols.includes(c), c);
    }
    const fks = db.prepare('PRAGMA foreign_key_list(weekly_tasks)').all();
    for (const [from, table] of [['team_id', 'teams'], ['created_by', 'users'], ['updated_by', 'users'], ['deleted_by', 'users'], ['group_name', 'team_groups']]) {
      assert.ok(fks.some((f) => f.from === from && f.table === table), `${from}->${table}`);
    }
    const idx = db.prepare('PRAGMA index_list(weekly_tasks)').all().map((i) => i.name);
    assert.ok(idx.includes('idx_weekly_tasks_week'));
    const u1 = db.prepare("INSERT INTO users(email, display_name, team_id, role, created_at, updated_at) VALUES ('a@example.com', 'a', 2, 'member', 'x', 'x')").run().lastInsertRowid;
    const u2 = db.prepare("INSERT INTO users(email, display_name, team_id, role, created_at, updated_at) VALUES ('b@example.com', 'b', 1, 'member', 'x', 'x')").run().lastInsertRowid;
    const ins = db.prepare(`INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, status, created_by, created_at)
      VALUES (?, '2026-11-27', ?, ?, 't', ?, ?, 'x')`);
    const id = ins.run(2, 'plan', '자금', 'draft', u1).lastInsertRowid;
    assert.throws(() => ins.run(2, 'other', '자금', 'draft', u1)); // kind CHECK
    assert.throws(() => ins.run(2, 'plan', '자금', 'done', u1)); // status CHECK
    assert.throws(() => ins.run(2, 'plan', 'IR', 'draft', u1)); // 기획팀 그룹은 재무팀 FK 위반
    assert.throws(() => ins.run(9, 'plan', '자금', 'draft', u1)); // 없는 팀
    assert.throws(() => ins.run(2, 'plan', '자금', 'draft', 999)); // 없는 사용자
    assert.throws(() => db.prepare('UPDATE weekly_tasks SET created_by = ? WHERE task_id = ?').run(u2, id), /immutable/);
    assert.throws(() => db.prepare("UPDATE weekly_tasks SET title = '' WHERE task_id = ?").run(id));
    assert.throws(() => db.prepare('UPDATE weekly_tasks SET content = ? WHERE task_id = ?').run('가'.repeat(301), id));
    db.prepare('UPDATE weekly_tasks SET content = ? WHERE task_id = ?').run('가'.repeat(300), id);
    db.close();
  });

  test('db:reset은 AUTH_MODE가 dev가 아니면 거부하고 DB를 지우지 않음', () => {
    const dbPath = path.join(dir, 'keep.db');
    makeV1Db(dbPath);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-reset.js')], {
      env: childEnv({ DB_PATH: dbPath, AUTH_MODE: 'prod' }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AUTH_MODE=dev에서만/);
    assert.equal(fs.existsSync(dbPath), true);
  });
});
