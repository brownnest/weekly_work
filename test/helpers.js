'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
}

/**
 * 자식 프로세스(server/index.js, scripts/*)에 넘길 환경 변수를 만든다.
 * 셸에 남은 앱 변수(SEED_FILE, SESSION_TTL_HOURS, FAKE_NOW, COOKIE_SECURE, TZ, NODE_ENV 등)가
 * 테스트 결과를 바꾸거나 실제 명단 경로가 섞이지 않도록, OS 동작에 필요한 변수만 상속하고
 * 앱 변수는 테스트가 명시한 값만 넣는다. 값이 undefined인 키는 넣지 않는다.
 */
const OS_ENV_WHITELIST = new Set(
  [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
    'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  ].map((k) => k.toUpperCase()),
);

function childEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (OS_ENV_WHITELIST.has(k.toUpperCase())) env[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) env[k] = String(v);
  }
  return env;
}

/**
 * 임시 디렉터리를 삭제한다. Windows에서 자식 종료 직후 파일 핸들(SQLite WAL 등, 백신 검사)이
 * 늦게 풀려 ENOTEMPTY/EPERM/EBUSY가 나는 경우가 있어 재시도하고, 그래도 실패하면 경고만 남긴다.
 * 정리 실패가 테스트 실패로 번지지 않게 한다(임시 폴더는 OS 임시 경로 아래라 남아도 무해).
 */
function rmDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (e) {
    process.emitWarning(`임시 디렉터리 정리 실패(무시): ${dir} (${e.code || e.message})`);
  }
}

/**
 * 자식 프로세스가 완전히 끝날 때까지(종료 + stdio 닫힘 = 'close') 기다린다.
 * spawnTracked로 만든 자식은 이미 끝났어도 즉시 반환된다.
 */
const closePromises = new WeakMap();
function spawnTracked(cmd, args, opts) {
  const child = spawn(cmd, args, opts);
  closePromises.set(child, new Promise((res) => child.once('close', () => res())));
  return child;
}
function waitClose(child) {
  const p = closePromises.get(child);
  if (p) return p;
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((res) => child.once('close', () => res()));
}

/** 자식을 종료하고 완전히 끝날 때까지 기다린다. */
async function killAndWait(child) {
  const done = waitClose(child);
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await done;
}

/** 임시 DB로 실제 진입점(server/index.js)을 띄운다. */
function startServer(extraEnv = {}) {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'app.db');
  const env = childEnv({ PORT: '0', HOST: '127.0.0.1', DB_PATH: dbPath, AUTH_MODE: 'dev', ...extraEnv });
  const child = spawnTracked(process.execPath, [path.join(ROOT, 'server', 'index.js')], { env, cwd: ROOT });
  let output = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout:\n' + output)), 10000);
    const onData = (buf) => {
      output += buf.toString();
      const m = output.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({
          base: `http://127.0.0.1:${m[1]}`,
          dbPath,
          dir,
          output: () => output,
          stop: async () => {
            await killAndWait(child);
            rmDir(dir);
          },
        });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited (${code}):\n${output}`));
    });
  }).catch(async (e) => {
    // 기동 실패·타임아웃 시에도 자식 종료와 임시 폴더 정리를 보장
    await killAndWait(child);
    rmDir(dir);
    throw e;
  });
}

/** 쿠키를 유지하는 간단한 클라이언트 */
function client(base) {
  let cookie = null;
  async function req(method, p, body, headers = {}, rawBody) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const payload = rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body);
    const res = await fetch(base + p, { method, headers: h, body: payload });
    const setCookies = res.headers.getSetCookie();
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      const [k, v] = pair.split('=');
      if (k === 'ww_session') cookie = v ? `ww_session=${v}` : null;
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not json */
    }
    return { status: res.status, json, headers: res.headers, setCookies };
  }
  return {
    get: (p, headers) => req('GET', p, undefined, headers),
    post: (p, body, headers) => req('POST', p, body, headers),
    patch: (p, body, headers) => req('PATCH', p, body, headers),
    del: (p, headers) => req('DELETE', p, undefined, headers),
    /** 본문 문자열을 그대로 보낸다(형식 오류 검증용). contentType 기본 application/json */
    raw: (method, p, text, contentType = 'application/json') => req(method, p, undefined, { 'content-type': contentType }, text),
    get cookie() {
      return cookie;
    },
    set cookie(v) {
      cookie = v;
    },
  };
}

module.exports = { ROOT, tmpDir, childEnv, rmDir, spawnTracked, waitClose, killAndWait, startServer, client };
