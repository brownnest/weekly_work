'use strict';
// 명단 가져오기 검증. 모든 데이터는 가상(@example.com)이며 실제 employee_list.md 없이 동작한다.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDb, DEFAULT_SEED_FILE } = require('../server/db');
const { parseRoster, applyRoster, findMissingAccounts, formatReport, TEAM_NAME_ALIASES } = require('../server/roster');
const { ROOT, tmpDir, childEnv, rmDir } = require('./helpers');

const HEAD5 = '| 이름 | 회사 이메일(로그인 계정) | 소속팀 | 앱 역할 | 사용 여부 |\n|---|---|---|---|---|\n';
const HEAD4 = '| 이름 | 회사 이메일(로그인 계정) | 소속팀 | 앱 역할 |\n|---|---|---|---|\n';
const types = (p) => p.errors.map((e) => e.type);
const count = (db) => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const userByEmail = (db, e) => db.prepare('SELECT * FROM users WHERE email = ?').get(e);

describe('parseRoster 검증', () => {
  test('가상 계정 파일 검증 통과(타 부서 없음)', () => {
    const p = parseRoster(fs.readFileSync(DEFAULT_SEED_FILE, 'utf8'));
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.equal(p.rows.length, 11);
    assert.equal(p.hasActiveColumn, true);
    assert.deepEqual(p.counts.byRole, { member: 7, leader: 3, cfo: 1 });
    const cfo = p.rows.find((r) => r.role === 'cfo');
    assert.equal(cfo.team_id, null);
    assert.ok(p.rows.every((r) => !('dept_name' in r)));
  });

  test('표는 제목이 아니라 열 이름으로 찾는다(열 순서 무관, 다른 표 무시)', () => {
    const md = [
      '# 아무 제목',
      '',
      '| 항목 | 값 |',
      '|---|---|',
      '| a | b |',
      '',
      '### 전혀 다른 제목',
      '| 앱 역할 | 소속팀 | 회사 이메일(로그인 계정) | 이름 | 사용 여부 |',
      '|:---|---|---|---|---:|',
      '| 팀장 | 준법팀 | t1@example.com | 가상일 | 사용 |',
    ].join('\n');
    const p = parseRoster(md);
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.equal(p.rows[0].role, 'leader');
    assert.equal(p.rows[0].team_id, 3);
    assert.equal(p.rows[0].line, 10);
  });

  test('필수 열이 없으면 MISSING_COLUMN, 표가 없으면 TABLE_NOT_FOUND', () => {
    const p = parseRoster('| 이름 | 소속팀 |\n|---|---|\n| 가상 | 재무팀 |\n');
    assert.equal(p.ok, false);
    assert.deepEqual(p.errors.map((e) => e.column).sort(), ['앱 역할', '회사 이메일(로그인 계정)'].sort());
    assert.deepEqual(types(parseRoster('표 없음')), ['TABLE_NOT_FOUND']);
  });

  test('필수값 누락', () => {
    const p = parseRoster(HEAD5 + '|  | a@example.com | 재무팀 | 팀원 | 사용 |\n| 가상 | b@example.com | 재무팀 |  | 사용 |\n| 가상2 | c@example.com | 재무팀 | 팀원 |  |\n');
    assert.equal(p.ok, false);
    assert.deepEqual(
      p.errors.map((e) => [e.line, e.type, e.column]),
      [
        [3, 'REQUIRED_MISSING', '이름'],
        [4, 'REQUIRED_MISSING', '앱 역할'],
        [5, 'REQUIRED_MISSING', '사용 여부'],
      ]
    );
  });

  test('이메일 형식 오류와 대소문자 무시 중복', () => {
    const p = parseRoster(
      HEAD5 +
        '| 가 | dup@example.com | 재무팀 | 팀원 | 사용 |\n' +
        '| 나 | DUP@Example.com | 기획팀 | 팀원 | 사용 |\n' +
        '| 다 | not-an-email | 기획팀 | 팀원 | 사용 |\n'
    );
    assert.equal(p.ok, false);
    assert.deepEqual(p.errors, [
      { line: 4, type: 'DUPLICATE_EMAIL', firstLine: 3 },
      { line: 5, type: 'INVALID_EMAIL' },
    ]);
  });

  test('잘못된 역할 값 INVALID_ROLE, 타 부서는 UNSUPPORTED_ROLE(I-03)', () => {
    const p = parseRoster(
      HEAD5 +
        '| 가 | a@example.com | 재무팀 | 관리자 | 사용 |\n' +
        '| 나 | b@example.com | 재무팀 | 본부 팀원 | 사용 |\n' +
        '| 다 | c@example.com | 영업팀 | 타 부서 | 사용 |\n' +
        '| 라 | d@example.com | 재무팀 | 타 부서 | 중지 |\n'
    );
    assert.deepEqual(
      p.errors.map((e) => [e.line, e.type]),
      [
        [3, 'INVALID_ROLE'],
        [4, 'INVALID_ROLE'],
        [5, 'UNSUPPORTED_ROLE'],
        [6, 'UNSUPPORTED_ROLE'],
      ]
    );
  });

  test('경영기획팀은 기획팀(team_id 1)으로 매핑(I-01), 별칭은 한 곳에 정의', () => {
    assert.deepEqual(TEAM_NAME_ALIASES, { 경영기획팀: '기획팀' });
    const p = parseRoster(HEAD5 + '| 가 | a@example.com | 경영기획팀 | 팀원 | 사용 |\n| 나 | b@example.com | 경영기획팀 | 팀장 | 사용 |\n');
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.deepEqual(p.rows.map((r) => r.team_id), [1, 1]);
  });

  test('그 밖의 알 수 없는 팀명은 오류, CFO 역할에 경영기획팀은 불일치', () => {
    const p = parseRoster(
      HEAD5 +
        '| 가 | a@example.com | 기획 | 팀원 | 사용 |\n' +
        '| 나 | b@example.com | 재무 | 팀장 | 사용 |\n' +
        '| 다 | c@example.com | CFO | 팀원 | 사용 |\n' +
        '| 라 | d@example.com | 경영기획팀 | CFO | 사용 |\n'
    );
    assert.deepEqual(types(p), ['UNKNOWN_TEAM', 'UNKNOWN_TEAM', 'INVALID_TEAM_FOR_ROLE', 'INVALID_TEAM_FOR_ROLE']);
  });

  test('CFO는 소속팀 CFO만', () => {
    const p = parseRoster(HEAD5 + '| 가 | a@example.com | 재무팀 | CFO | 사용 |\n| 다 | c@example.com | CFO | CFO | 사용 |\n');
    assert.deepEqual(types(p), ['INVALID_TEAM_FOR_ROLE']);
  });

  test('사용 여부 값 오류', () => {
    const p = parseRoster(HEAD5 + '| 가 | a@example.com | 재무팀 | 팀원 | Y |\n');
    assert.deepEqual(types(p), ['INVALID_ACTIVE_VALUE']);
  });

  test('사용 여부 열이 없으면 명단 포함 계정은 모두 사용(I-04/I-06)', () => {
    const p = parseRoster(HEAD4 + '| 가 | a@example.com | 재무팀 | 팀원 |\n| 나 | b@example.com | CFO | CFO |\n');
    assert.equal(p.ok, true);
    assert.equal(p.hasActiveColumn, false);
    assert.deepEqual(p.rows.map((r) => r.is_active), [1, 1]);
    assert.equal(p.counts.active, 2);
  });

  test('칸 수 불일치', () => {
    const p = parseRoster(HEAD5 + '| 가 | a@example.com | 재무팀 | 팀원 |\n');
    assert.deepEqual(types(p), ['ROW_FORMAT']);
  });
});

describe('applyRoster 반영', () => {
  test('재적용 시 같은 email은 같은 user_id 유지, 변경은 갱신', () => {
    const db = openDb(':memory:');
    const v1 = parseRoster(HEAD5 + '| 가상A | a@example.com | 재무팀 | 팀원 | 사용 |\n| 가상B | b@example.com | 기획팀 | 팀장 | 사용 |\n');
    const r1 = applyRoster(db, v1);
    assert.deepEqual(r1, {
      written: true, inserted: 2, updated: 0, unchanged: 0, deactivated_user_ids: [], already_inactive_missing_user_ids: [],
    });
    const ids1 = db.prepare('SELECT user_id, email FROM users ORDER BY email').all();

    const v2 = parseRoster(HEAD5 + '| 가상B | b@example.com | 기획팀 | 팀장 | 사용 |\n| 가상A | A@EXAMPLE.com | 준법팀 | 팀원 | 중지 |\n');
    const r2 = applyRoster(db, v2);
    assert.equal(r2.updated, 1);
    assert.equal(r2.unchanged, 1);
    const rows = db.prepare('SELECT user_id, lower(email) AS email, team_id, is_active FROM users ORDER BY lower(email)').all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].user_id, ids1[0].user_id);
    assert.equal(rows[1].user_id, ids1[1].user_id);
    assert.equal(rows[0].team_id, 3);
    assert.equal(rows[0].is_active, 0);

    const r3 = applyRoster(db, v2);
    assert.equal(r3.unchanged, 2);
    assert.equal(r3.updated, 0);
    db.close();
  });

  test('사용 여부 열이 없어도 반영(전원 사용)', () => {
    const db = openDb(':memory:');
    const p = parseRoster(HEAD4 + '| 가상 | a@example.com | 경영기획팀 | 팀원 |\n');
    const r = applyRoster(db, p);
    assert.equal(r.written, true);
    const u = userByEmail(db, 'a@example.com');
    assert.equal(u.is_active, 1);
    assert.equal(u.team_id, 1);
    db.close();
  });

  test('검증 오류가 하나라도 있으면 아무것도 쓰지 않음(추가·중지 모두)', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(HEAD5 + '| 기존 | old@example.com | 재무팀 | 팀원 | 사용 |\n'));
    const before = db.prepare('SELECT * FROM users').all();
    const p = parseRoster(HEAD5 + '| 가상 | a@example.com | 재무팀 | 팀원 | 사용 |\n| 가상2 | b@example.com | 영업팀 | 타 부서 | 사용 |\n');
    assert.deepEqual(applyRoster(db, p), { written: false, reason: 'VALIDATION_FAILED' });
    assert.deepEqual(db.prepare('SELECT * FROM users').all(), before);
    db.close();
  });
});

describe('명단에 없으면 자동 중지(I-04/I-06)', () => {
  const ROWS3 =
    HEAD5 +
    '| 가상A | a@example.com | 재무팀 | 팀원 | 사용 |\n' +
    '| 가상B | b@example.com | 기획팀 | 팀장 | 사용 |\n' +
    '| 가상C | c@example.com | 준법팀 | 팀원 | 사용 |\n';
  const ROWS2 = HEAD5 + '| 가상A | a@example.com | 재무팀 | 팀원 | 사용 |\n| 가상C | c@example.com | 준법팀 | 팀원 | 사용 |\n';

  test('빠진 계정은 삭제하지 않고 is_active=0, 세션은 남김(미들웨어가 403 처리), 다른 데이터 유지', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const b = userByEmail(db, 'b@example.com');
    const a = userByEmail(db, 'a@example.com');
    const ins = db.prepare("INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, 'x', '9999')");
    ins.run('hb', b.user_id);
    ins.run('ha', a.user_id);
    db.prepare("INSERT INTO auth_events(user_id, event, at) VALUES (?, 'login_success', 'x')").run(b.user_id);

    const r = applyRoster(db, parseRoster(ROWS2));
    assert.deepEqual(r, {
      written: true, inserted: 0, updated: 0, unchanged: 2, deactivated_user_ids: [b.user_id], already_inactive_missing_user_ids: [],
    });
    const after = userByEmail(db, 'b@example.com');
    assert.equal(after.is_active, 0);
    assert.equal(after.user_id, b.user_id);
    assert.equal(after.display_name, b.display_name);
    assert.equal(count(db), 3);
    // D7-02: 중지 반영 시 세션을 지우지 않는다(첫 요청 403 ACCOUNT_INACTIVE는 미들웨어 몫)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(b.user_id).n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(a.user_id).n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ?').get(b.user_id).n, 1);

    // 다시 적용하면 새로 중지한 계정 0건, 이미 중지 1건
    const r2 = applyRoster(db, parseRoster(ROWS2));
    assert.deepEqual(r2.deactivated_user_ids, []);
    assert.deepEqual(r2.already_inactive_missing_user_ids, [b.user_id]);

    // 명단에 다시 넣으면 사용으로 복구(같은 user_id), 중지 전 세션은 되살아나지 않게 삭제
    applyRoster(db, parseRoster(ROWS3));
    assert.equal(userByEmail(db, 'b@example.com').is_active, 1);
    assert.equal(userByEmail(db, 'b@example.com').user_id, b.user_id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(b.user_id).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(a.user_id).n, 1);
    db.close();
  });

  test('명단에서 중지로 바꾼 계정: 세션 유지(미들웨어 403), 사용 복구 시 세션 삭제', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const a = userByEmail(db, 'a@example.com');
    db.prepare("INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES ('h', ?, 'x', '9999')").run(a.user_id);
    const stopped = ROWS3.replace('| 재무팀 | 팀원 | 사용 |', '| 재무팀 | 팀원 | 중지 |');
    applyRoster(db, parseRoster(stopped));
    assert.equal(userByEmail(db, 'a@example.com').is_active, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
    applyRoster(db, parseRoster(stopped)); // 변경 없음: 세션 그대로
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);
    applyRoster(db, parseRoster(ROWS3));
    assert.equal(userByEmail(db, 'a@example.com').is_active, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    db.close();
  });

  test('보고 문구는 건수와 user_id만, 이름·이메일 없음', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const b = userByEmail(db, 'b@example.com');
    const parsed = parseRoster(ROWS2);
    const out = formatReport(parsed, applyRoster(db, parsed));
    assert.ok(out.includes(`명단에 없어 중지한 계정 1건: user_id ${b.user_id}`), out);
    assert.ok(!out.includes('가상B') && !out.includes('b@example.com'), out);
    const out0 = formatReport(parseRoster(ROWS3), applyRoster(db, parseRoster(ROWS3)));
    assert.match(out0, /명단에 없어 중지한 계정 0건/);
    db.close();
  });

  test('대소문자·공백만 다른 이메일은 명단에 있는 것으로 본다', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const p = parseRoster(
      HEAD5 +
        '| 가상A | A@EXAMPLE.COM | 재무팀 | 팀원 | 사용 |\n' +
        '| 가상B |  b@Example.com  | 기획팀 | 팀장 | 사용 |\n' +
        '| 가상C | c@example.com | 준법팀 | 팀원 | 사용 |\n'
    );
    assert.deepEqual(findMissingAccounts(db, p), { active: [], inactive: [] });
    db.close();
  });

  test('검증 오류 행의 이메일도 명단에 있는 것으로 비교', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const p = parseRoster(HEAD5 + '| 가상A | a@example.com | 재무팀 | 팀원 | 사용 |\n' + '| 가상B | b@example.com | 기획 | 팀장 | 사용 |\n');
    assert.equal(p.ok, false);
    const c = userByEmail(db, 'c@example.com');
    assert.deepEqual(findMissingAccounts(db, p), { active: [c.user_id], inactive: [] });
    db.close();
  });

  test('명단 표를 찾지 못하면 비교하지 않음(null)', () => {
    const db = openDb(':memory:');
    applyRoster(db, parseRoster(ROWS3));
    const p = parseRoster('표 없음');
    assert.equal(findMissingAccounts(db, p), null);
    assert.match(formatReport(p, { written: false, reason: 'VALIDATION_FAILED', missing: null }), /비교 생략/);
    db.close();
  });
});

describe('CLI', () => {
  after(() => rmDir(dir));
  const dir = tmpDir();
  const run = (script, args, dbPath) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], {
      encoding: 'utf8',
      env: childEnv({ DB_PATH: dbPath }),
    });

  test('import:check는 이름·이메일을 출력하지 않고 행 번호·오류 유형만 출력', () => {
    const f = path.join(dir, 'bad.md');
    fs.writeFileSync(f, '## 직원 명단\n\n' + HEAD4 + '| 가상사람 | secret.person@example.com | 기획 | 팀원 |\n| 가상둘 | two@example.com | 영업팀 | 타 부서 |\n');
    const r = run('import-check.js', [f], path.join(dir, 'none.db'));
    assert.equal(r.status, 1);
    const out = r.stdout + r.stderr;
    assert.ok(!out.includes('가상사람') && !out.includes('secret.person') && !out.includes('two@example.com'), out);
    assert.match(out, /UNKNOWN_TEAM/);
    assert.match(out, /UNSUPPORTED_ROLE/);
    assert.match(out, /5행/);
    assert.match(out, /사용 여부 열: 없음/);
  });

  test('seed: 사용 여부 열 없는 명단도 반영(전원 사용), 경영기획팀은 기획팀', () => {
    const f = path.join(dir, 'ok_no_active.md');
    fs.writeFileSync(f, HEAD4 + '| 가상둘 | two@example.com | 경영기획팀 | 팀원 |\n');
    const dbPath = path.join(dir, 'seed.db');
    const r = run('seed.js', [f], dbPath);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /추가 1/);
    const db = openDb(dbPath);
    const u = userByEmail(db, 'two@example.com');
    db.close();
    assert.equal(u.is_active, 1);
    assert.equal(u.team_id, 1);
  });

  test('seed: 오류가 하나라도 있으면 전체 미반영(종료코드 1)', () => {
    const f = path.join(dir, 'err.md');
    fs.writeFileSync(f, HEAD5 + '| 가상 | ok.e@example.com | 재무팀 | 팀원 | 사용 |\n| 가상2 | other.e@example.com | 영업팀 | 타 부서 | 사용 |\n');
    const dbPath = path.join(dir, 'err.db');
    const r = run('seed.js', [f], dbPath);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /전체 미반영/);
    const db = openDb(dbPath);
    assert.equal(count(db), 0);
    db.close();
  });

  test('seed 재실행 시 user_id 유지', () => {
    const dbPath = path.join(dir, 'seed2.db');
    assert.equal(run('seed.js', [], dbPath).status, 0);
    let db = openDb(dbPath);
    const before = db.prepare('SELECT user_id, email FROM users ORDER BY user_id').all();
    db.close();
    const second = run('seed.js', [], dbPath);
    assert.equal(second.status, 0);
    assert.match(second.stdout, /추가 0, 변경 0, 동일 11/);
    assert.match(second.stdout, /명단에 없어 중지한 계정 0건/);
    db = openDb(dbPath);
    assert.deepEqual(db.prepare('SELECT user_id, email FROM users ORDER BY user_id').all(), before);
    db.close();
  });

  test('seed 재적용: 빠진 계정 중지, 건수·user_id만 출력', () => {
    const dbPath = path.join(dir, 'seed3.db');
    const f3 = path.join(dir, 'r3.md');
    const f2 = path.join(dir, 'r2.md');
    fs.writeFileSync(f3, HEAD5 + '| 가상하나 | one.x@example.com | 재무팀 | 팀원 | 사용 |\n| 가상빠짐 | gone.x@example.com | 기획팀 | 팀원 | 사용 |\n');
    fs.writeFileSync(f2, HEAD5 + '| 가상하나 | one.x@example.com | 재무팀 | 팀원 | 사용 |\n');
    assert.equal(run('seed.js', [f3], dbPath).status, 0);
    let db = openDb(dbPath);
    const gone = userByEmail(db, 'gone.x@example.com');
    db.close();
    const r = run('seed.js', [f2], dbPath);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.ok(out.includes(`명단에 없어 중지한 계정 1건: user_id ${gone.user_id}`), out);
    assert.ok(!out.includes('가상빠짐') && !out.includes('gone.x') && !out.includes('one.x') && !out.includes('example.com'), out);
    db = openDb(dbPath);
    const after = userByEmail(db, 'gone.x@example.com');
    db.close();
    assert.equal(after.user_id, gone.user_id);
    assert.equal(after.is_active, 0);
  });

  test('import:check(dry-run)는 "중지 예정 N건"을 보고하고 DB를 바꾸지 않음', () => {
    const dbPath = path.join(dir, 'check.db');
    const f3 = path.join(dir, 'c3.md');
    fs.writeFileSync(
      f3,
      HEAD5 +
        '| 가상가 | ga.y@example.com | 재무팀 | 팀원 | 사용 |\n| 가상나 | na.y@example.com | 기획팀 | 팀원 | 사용 |\n| 가상다 | da.y@example.com | 준법팀 | 팀원 | 사용 |\n'
    );
    assert.equal(run('seed.js', [f3], dbPath).status, 0);
    let db = openDb(dbPath);
    const ids = db
      .prepare("SELECT user_id FROM users WHERE email IN ('na.y@example.com', 'da.y@example.com') ORDER BY user_id")
      .all()
      .map((x) => x.user_id);
    const snapshot = db.prepare('SELECT * FROM users ORDER BY user_id').all();
    db.close();

    const f1 = path.join(dir, 'c1.md');
    fs.writeFileSync(f1, HEAD4 + '| 가상가 | ga.y@example.com | 재무팀 | 팀원 |\n');
    const r = run('import-check.js', [f1], dbPath);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.ok(out.includes(`명단에 없어 중지 예정 2건: user_id ${ids.join(', ')}`), out);
    assert.match(out, /dry-run/);
    assert.ok(!out.includes('가상') && !out.includes('example.com'), out);
    db = openDb(dbPath);
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY user_id').all(), snapshot);
    db.close();
  });

  test('import:check는 DB 파일이 없으면 비교를 생략하고 DB를 만들지 않음', () => {
    const dbPath = path.join(dir, 'absent', 'none.db');
    const f1 = path.join(dir, 'c1b.md');
    fs.writeFileSync(f1, HEAD5 + '| 가상가 | ga.z@example.com | 재무팀 | 팀원 | 사용 |\n');
    const r = run('import-check.js', [f1], dbPath);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /비교 생략\(DB 파일 없음/);
    assert.equal(fs.existsSync(dbPath), false);
  });
});

// 7단계: 실제 명단이 로컬 개발 DB(AUTH_MODE=dev)에 들어가지 않도록 하는 안전장치.
// 가상 도메인이 아닌 예시로 예약 도메인 @example.org를 쓴다(실제 주소 아님).
describe('dev 모드: 가상 계정(@example.com)이 아닌 명단 반영 차단', () => {
  const { startServer, client } = require('./helpers');
  const dir = tmpDir();
  after(() => rmDir(dir));
  const nonVirtual = path.join(dir, 'non_virtual.md');
  fs.writeFileSync(
    nonVirtual,
    HEAD4 + '| 가상하나 | one.v@example.com | 재무팀 | 팀원 |\n| 외부사람 | outside.v@example.org | 기획팀 | 팀원 |\n'
  );
  const runSeed = (env) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'seed.js'), nonVirtual], { encoding: 'utf8', env: childEnv(env) });

  test('nonVirtualRowCount: 대소문자·공백 무시, 가상 도메인 외 행 수', () => {
    const { nonVirtualRowCount } = require('../server/roster');
    const p = parseRoster(HEAD4 + '| 가 | A.B@EXAMPLE.COM | 재무팀 | 팀원 |\n| 나 | c@example.com.evil.test | 기획팀 | 팀원 |\n');
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.equal(nonVirtualRowCount(p), 1);
    assert.equal(nonVirtualRowCount(parseRoster(fs.readFileSync(DEFAULT_SEED_FILE, 'utf8'))), 0);
  });

  test('seed(AUTH_MODE 기본 dev): 종료코드 1, DB 파일을 만들지 않고 건수만 출력', () => {
    const dbPath = path.join(dir, 'dev_block.db');
    const r = runSeed({ DB_PATH: dbPath });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(out, /가상 계정\(@example\.com\)이 아닌 행 1건/);
    assert.ok(!out.includes('외부사람') && !out.includes('outside.v') && !out.includes('one.v'), out);
    assert.equal(fs.existsSync(dbPath), false);
  });

  test('seed(AUTH_MODE=prod): 차단하지 않음(운영 반영 경로)', () => {
    const dbPath = path.join(dir, 'prod_ok.db');
    const r = runSeed({ DB_PATH: dbPath, AUTH_MODE: 'prod' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const db = openDb(dbPath);
    assert.equal(count(db), 2);
    db.close();
  });

  test('db:reset: SEED_FILE이 가상 명단이 아니면 기존 DB를 지우지 않고 중단', () => {
    const dbPath = path.join(dir, 'reset_keep.db');
    const db = openDb(dbPath);
    db.close();
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-reset.js')], {
      encoding: 'utf8',
      env: childEnv({ DB_PATH: dbPath, SEED_FILE: nonVirtual }),
    });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(out, /DB 미변경/);
    assert.ok(!out.includes('outside.v'), out);
    assert.equal(fs.existsSync(dbPath), true);
  });

  test('서버(dev) 빈 DB + 가상이 아닌 SEED_FILE: 자동 시드 안 함(계정 0건, 경고)', async () => {
    const srv = await startServer({ SEED_FILE: nonVirtual });
    try {
      const r = await client(srv.base).get('/api/dev/accounts');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, []);
      assert.match(srv.output(), /NON_VIRTUAL_ROSTER/);
      assert.ok(!srv.output().includes('outside.v'), srv.output());
    } finally {
      await srv.stop();
    }
  });
});

// 7단계: import:check 요약 건수(팀별·별칭 매핑·같은 이름). 이름·이메일은 출력하지 않는다.
describe('import:check 요약 건수', () => {
  const { rosterSummaryCounts } = require('../server/roster');
  const dir = tmpDir();
  after(() => rmDir(dir));
  const nfd = '가상동명'.normalize('NFD');
  assert.notEqual(nfd, '가상동명');
  const md =
    HEAD4 +
    '| 가상동명 | dup.a1@example.com | 재무팀 | 팀원 |\n' +
    '| 가상동명 | dup.a2@example.org | 경영기획팀 | 팀원 |\n' +
    `| ${nfd} | dup.a3@example.com | 준법팀 | 팀장 |\n` +
    '| 가상둘이 | dup.b1@example.com | 경영기획팀 | 팀장 |\n' +
    '| 가상둘이 | dup.b2@example.com | 기획팀 | 팀원 |\n' +
    '| 가상혼자 | solo.c@example.com | 재무팀 | 팀원 |\n' +
    '| 가상씨에프오 | cfo.c@example.com | CFO | CFO |\n';

  test('rosterSummaryCounts: 팀별·별칭 매핑·같은 이름(NFC) 건수', () => {
    const p = parseRoster(md);
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.deepEqual(rosterSummaryCounts(p), {
      byTeam: { 기획팀: 3, 재무팀: 2, 준법팀: 1, CFO: 1 },
      aliasMapped: 2,
      duplicateNames: { names: 2, rows: 5 },
    });
  });

  test('오류 행은 요약에서 제외(유효 행 기준)', () => {
    const p = parseRoster(md + '| 가상혼자 | bad.c@example.com | 영업팀 | 팀원 |\n');
    assert.equal(p.ok, false);
    const s = rosterSummaryCounts(p);
    assert.deepEqual(s.duplicateNames, { names: 2, rows: 5 });
    assert.equal(s.byTeam.재무팀, 2);
  });

  test('가상 계정 명단: 동명이인 1명(2행), 별칭 0', () => {
    const s = rosterSummaryCounts(parseRoster(fs.readFileSync(DEFAULT_SEED_FILE, 'utf8')));
    assert.deepEqual(s, { byTeam: { 기획팀: 3, 재무팀: 5, 준법팀: 2, CFO: 1 }, aliasMapped: 0, duplicateNames: { names: 1, rows: 2 } });
  });

  test('CLI 출력: 건수만 있고 이름·이메일 없음, DB 미생성', () => {
    const f = path.join(dir, 'summary.md');
    fs.writeFileSync(f, md);
    const dbPath = path.join(dir, 'none.db');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'import-check.js'), f], {
      encoding: 'utf8',
      env: childEnv({ DB_PATH: dbPath }),
    });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 0, out);
    assert.match(out, /유효 행 팀별: 기획팀 3, 재무팀 2, 준법팀 1, CFO 1/);
    assert.match(out, /별칭 매핑\(경영기획팀→기획팀\) 행: 2건/);
    assert.match(out, /같은 이름\(NFC·앞뒤 공백 제거 기준\) 2행 이상: 이름 2개, 해당 행 5건/);
    for (const s of ['가상동명', nfd, '가상둘이', '가상혼자', '가상씨에프오', 'example.com', 'example.org', 'dup.']) {
      assert.ok(!out.includes(s), `출력에 ${s} 포함:\n${out}`);
    }
    assert.equal(fs.existsSync(dbPath), false);
  });
});

// D7-02 (stage1_spec R-06, stage7_spec X-06 #3): 명단 반영으로 중지된 로그인 사용자의 첫 요청은 403 ACCOUNT_INACTIVE, 이후 401.
describe('명단 반영 중지 → 로그인 중 사용자 첫 요청 403', () => {
  const { startServer, client } = require('./helpers');
  const dir = tmpDir();
  after(() => rmDir(dir));
  const virtual = fs.readFileSync(DEFAULT_SEED_FILE, 'utf8');
  const dropMember2 = (md) => md.split(/\r?\n/).filter((l) => !l.includes('fin.member2@example.com')).join('\n');
  const seedCli = (file, dbPath) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'seed.js'), file], { encoding: 'utf8', env: childEnv({ DB_PATH: dbPath }) });
  const userIdOf = (dbPath, email) => {
    const db = openDb(dbPath);
    const id = userByEmail(db, email).user_id;
    db.close();
    return id;
  };

  for (const [label, edit] of [
    ['명단에서 행이 빠져 자동 중지', dropMember2],
    ['사용 여부를 중지로 변경', (md) => md.replace(/(\| fin\.member2@example\.com \| 재무팀 \| 팀원 \| )사용( \|)/, '$1중지$2')],
  ]) {
    test(label, async () => {
      const edited = edit(virtual);
      assert.notEqual(edited, virtual);
      const file = path.join(dir, `r_${label.length}.md`);
      fs.writeFileSync(file, edited);
      const srv = await startServer({});
      try {
        const id = userIdOf(srv.dbPath, 'fin.member2@example.com');
        const cl = client(srv.base);
        const other = client(srv.base);
        assert.equal((await cl.post('/api/dev/login', { user_id: id })).status, 200);
        assert.equal((await other.post('/api/dev/login', { user_id: userIdOf(srv.dbPath, 'fin.member@example.com') })).status, 200);
        const savedCookie = cl.cookie;
        assert.equal((await cl.get('/api/me')).status, 200);

        const r = seedCli(file, srv.dbPath);
        assert.equal(r.status, 0, r.stdout + r.stderr);

        const first = await cl.get('/api/teams');
        assert.equal(first.status, 403);
        assert.equal(first.json.error.code, 'ACCOUNT_INACTIVE');
        const second = await cl.get('/api/me', { cookie: savedCookie });
        assert.equal(second.status, 401);
        assert.equal(second.json.error.code, 'UNAUTHENTICATED');
        // 다른 사용자 세션은 영향 없음
        assert.equal((await other.get('/api/me')).status, 200);

        // 명단 복구 후에도 중지 전 세션은 되살아나지 않음(401), 새 로그인은 가능
        const back = seedCli(DEFAULT_SEED_FILE, srv.dbPath);
        assert.equal(back.status, 0, back.stdout + back.stderr);
        assert.equal((await cl.get('/api/me', { cookie: savedCookie })).status, 401);
        assert.equal((await client(srv.base).post('/api/dev/login', { user_id: id })).status, 200);
      } finally {
        await srv.stop();
      }
    });
  }

  test('중지 후 첫 요청 전에 명단이 복구되면 이전 세션은 401(되살아나지 않음)', async () => {
    const file = path.join(dir, 'r_gap.md');
    fs.writeFileSync(file, dropMember2(virtual));
    const srv = await startServer({});
    try {
      const id = userIdOf(srv.dbPath, 'fin.member2@example.com');
      const cl = client(srv.base);
      assert.equal((await cl.post('/api/dev/login', { user_id: id })).status, 200);
      assert.equal(seedCli(file, srv.dbPath).status, 0);
      assert.equal(seedCli(DEFAULT_SEED_FILE, srv.dbPath).status, 0);
      assert.equal((await cl.get('/api/me')).status, 401);
    } finally {
      await srv.stop();
    }
  });
});
