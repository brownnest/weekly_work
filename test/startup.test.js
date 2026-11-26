'use strict';
// 서버 기동 조건: dev 모드 루프백 강제(O-5), dev 전용 가상 계정 자동 시드(O-1). 모두 임시 DB 사용.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, tmpDir, childEnv, rmDir, spawnTracked, killAndWait, startServer, client } = require('./helpers');

const ENTRY = path.join(ROOT, 'server', 'index.js');

function runExpectExit(extraEnv) {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'app.db');
  const r = spawnSync(process.execPath, [ENTRY], {
    env: childEnv({ PORT: '0', DB_PATH: dbPath, ...extraEnv }),
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 10000,
  });
  const dbCreated = fs.existsSync(dbPath);
  rmDir(dir);
  return { status: r.status, signal: r.signal, out: (r.stdout || '') + (r.stderr || ''), stderr: r.stderr || '', dbCreated };
}

/** 지정 HOST로 띄워 listening 로그를 확인한 뒤 종료한다. */
function startAndStop(extraEnv) {
  const dir = tmpDir();
  const env = childEnv({ PORT: '0', DB_PATH: path.join(dir, 'app.db'), ...extraEnv });
  const child = spawnTracked(process.execPath, [ENTRY], { env, cwd: ROOT });
  let output = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout:\n' + output)), 10000);
    const onData = (b) => {
      output += b.toString();
      if (/listening on http:\/\//.test(output)) {
        clearTimeout(timer);
        resolve(output);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`exited ${code}:\n${output}`));
    });
  }).finally(async () => {
    // 성공·실패 모두 자식이 완전히 끝난 뒤(close) 임시 폴더를 정리한다.
    await killAndWait(child);
    rmDir(dir);
  });
}

describe('O-5: AUTH_MODE=dev는 루프백 HOST에서만 기동', () => {
  for (const host of ['0.0.0.0', '::', '192.168.0.10', 'example.internal']) {
    test(`HOST=${host} → 종료코드 1, 한국어 오류, DB 미생성`, () => {
      const r = runExpectExit({ AUTH_MODE: 'dev', HOST: host });
      assert.equal(r.status, 1, r.out);
      assert.match(r.stderr, /AUTH_MODE=dev 상태에서는 루프백 주소/);
      assert.ok(r.stderr.includes(`HOST=${host}`), r.stderr);
      assert.doesNotMatch(r.out, /listening on/);
      assert.equal(r.dbCreated, false, 'DB를 열기 전에 거부해야 함');
    });
  }

  test('AUTH_MODE 미지정(기본 dev) + 비루프백 HOST도 거부', () => {
    const env = { HOST: '0.0.0.0' };
    const r = runExpectExit({ ...env, AUTH_MODE: '' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stderr, /루프백 주소/);
  });

  test('HOST=localhost는 기동', async () => {
    const out = await startAndStop({ AUTH_MODE: 'dev', HOST: 'localhost' });
    assert.match(out, /listening on http:\/\/localhost:\d+ \(AUTH_MODE=dev\)/);
  });

  test('AUTH_MODE=prod는 비루프백 HOST 제한 대상 아님(기동)', async () => {
    const out = await startAndStop({ AUTH_MODE: 'prod', HOST: '127.0.0.1' });
    assert.match(out, /AUTH_MODE=prod/);
  });
});

describe('O-1: 빈 DB 자동 가상 계정 시드는 dev 전용', () => {
  test('AUTH_MODE=prod + 빈 DB → 계정 0건, 안내 로그', async () => {
    const dir = tmpDir();
    const dbPath = path.join(dir, 'app.db');
    const child = spawnTracked(process.execPath, [ENTRY], {
      env: childEnv({ PORT: '0', HOST: '127.0.0.1', DB_PATH: dbPath, AUTH_MODE: 'prod' }),
      cwd: ROOT,
    });
    let output = '';
    let n;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout:\n' + output)), 10000);
        const on = (b) => {
          output += b.toString();
          if (/listening on/.test(output)) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on('data', on);
        child.stderr.on('data', on);
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`exited ${code}:\n${output}`));
        });
      });
      await killAndWait(child);
      const db = new DatabaseSync(dbPath);
      try {
        n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      } finally {
        db.close();
      }
    } finally {
      await killAndWait(child);
      rmDir(dir);
    }
    assert.equal(n, 0);
    assert.match(output, /AUTH_MODE=prod: 가상 계정 자동 시드를 하지 않습니다\(dev 전용\)\. 현재 사용자 계정 0건/);
    assert.doesNotMatch(output, /가상 계정 반영/);
  });

  test('AUTH_MODE=dev + 빈 DB → 가상 계정 11건 시드', async () => {
    const srv = await startServer({ AUTH_MODE: 'dev' });
    try {
      const r = await client(srv.base).get('/api/dev/accounts');
      assert.equal(r.status, 200);
      assert.equal(r.json.length, 11);
    } finally {
      await srv.stop();
    }
  });
});

describe('테스트 헬퍼: 자식 프로세스 환경 변수 격리(D-02)', () => {
  test('셸에 남은 앱 변수는 상속하지 않고 명시값만 전달, OS 필수 변수는 유지', () => {
    const keys = ['SEED_FILE', 'SESSION_TTL_HOURS', 'FAKE_NOW', 'COOKIE_SECURE', 'TZ', 'NODE_ENV', 'AUTH_MODE', 'DB_PATH', 'HOST', 'PORT'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) process.env[k] = 'leaked-' + k;
      const env = childEnv({ PORT: '0', AUTH_MODE: 'dev', FAKE_NOW: undefined });
      for (const k of keys.filter((k) => !['PORT', 'AUTH_MODE'].includes(k))) assert.equal(env[k], undefined, k);
      assert.equal(env.PORT, '0');
      assert.equal(env.AUTH_MODE, 'dev');
      const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
      if (pathKey) assert.equal(env[pathKey], process.env[pathKey]);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

// 7단계: 포트가 이미 사용 중이면 TypeError로 죽지 않고 한국어 안내 후 종료코드 1 (Express 5 listen 콜백 오류 인자)
describe('기동 실패 안내', () => {
  test('포트 사용 중(EADDRINUSE) → 안내 메시지·종료코드 1, TypeError 없음', async () => {
    const srv = await startServer({});
    try {
      const port = new URL(srv.base).port;
      const r = runExpectExit({ AUTH_MODE: 'dev', HOST: '127.0.0.1', PORT: port });
      assert.equal(r.status, 1, r.out);
      assert.match(r.stderr, /서버를 시작할 수 없습니다: EADDRINUSE/);
      assert.ok(r.stderr.includes(`포트 ${port}을(를) 다른 프로세스가 사용 중`), r.stderr);
      assert.doesNotMatch(r.out, /TypeError/);
      // 먼저 떠 있던 서버는 영향 없음
      const h = await client(srv.base).get('/api/health');
      assert.equal(h.status, 200);
    } finally {
      await srv.stop();
    }
  });
});
