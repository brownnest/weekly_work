'use strict';
// 서버 진입점. 환경 변수:
//   PORT(3000) HOST(127.0.0.1) DB_PATH(data/app.db) AUTH_MODE(dev)
//   SEED_FILE(data/virtual_employees.md) SESSION_TTL_HOURS(12) COOKIE_SECURE(0)
//   FAKE_NOW(dev 전용, 주차 계산 기준 시각 고정. 예: 2026-11-28T10:00:00+09:00)
const { openDb, userCount, DEFAULT_DB_PATH, DEFAULT_SEED_FILE } = require('./db');
const { parseFakeNow } = require('./weeks');
const { seedIfEmpty } = require('./seed');
const { createApp } = require('./app');

const PORT = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;
const AUTH_MODE = process.env.AUTH_MODE || 'dev';
const SEED_FILE = process.env.SEED_FILE || DEFAULT_SEED_FILE;
const SESSION_TTL_HOURS = Number(process.env.SESSION_TTL_HOURS || 12);
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';

const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];

// O-5: 가상 계정 전환 로그인(dev)은 로컬 전용이다. 루프백이 아닌 주소에서는 기동하지 않는다(우회 옵션 없음).
if (AUTH_MODE === 'dev' && !LOOPBACK_HOSTS.includes(HOST)) {
  console.error(
    `[error] AUTH_MODE=dev 상태에서는 루프백 주소(127.0.0.1, ::1, localhost)에만 바인딩할 수 있습니다. ` +
      `현재 HOST=${HOST}. 가상 계정 전환 로그인은 로컬 전용이므로 서버를 시작하지 않습니다.`
  );
  process.exit(1);
}

// FAKE_NOW: dev 전용. 형식이 틀리면 기동하지 않는다. dev가 아니면 무시하고 경고한다.
let now = () => new Date();
const FAKE_NOW = process.env.FAKE_NOW;
if (FAKE_NOW) {
  if (AUTH_MODE !== 'dev') {
    console.warn(`[warn] FAKE_NOW는 AUTH_MODE=dev에서만 적용됩니다. 현재 AUTH_MODE=${AUTH_MODE}이므로 무시합니다.`);
  } else {
    const fixed = parseFakeNow(FAKE_NOW);
    if (!fixed) {
      console.error(
        `[error] FAKE_NOW 형식이 올바르지 않습니다: ${FAKE_NOW} (예: 2026-11-28 또는 2026-11-28T10:00:00+09:00, 시간대 필수)`
      );
      process.exit(1);
    }
    now = () => new Date(fixed.getTime());
    console.log(`[dev] FAKE_NOW 적용: ${fixed.toISOString()}`);
  }
}

let db;
try {
  db = openDb(DB_PATH);
} catch (err) {
  if (err && err.code === 'SCHEMA_VERSION_MISMATCH') {
    console.error(`[error] ${err.message}`);
    process.exit(1);
  }
  throw err;
}

// O-1: 빈 DB 자동 가상 계정 시드는 AUTH_MODE=dev일 때만 한다.
if (AUTH_MODE === 'dev') {
  const seeded = seedIfEmpty(db, SEED_FILE);
  if (seeded) {
    if (seeded.applied.written) {
      console.log(`[seed] 가상 계정 반영: 추가 ${seeded.applied.inserted}건`);
    } else if (seeded.applied.reason === 'NON_VIRTUAL_ROSTER') {
      console.warn('[seed] SEED_FILE에 가상 계정(@example.com)이 아닌 행이 있어 자동 시드를 하지 않습니다(NON_VIRTUAL_ROSTER).');
    } else {
      console.warn(`[seed] 가상 계정을 반영하지 못했습니다 (${seeded.applied.reason}, 오류 ${seeded.parsed.errors.length}건)`);
    }
  }
} else {
  const n = userCount(db);
  console.log(
    `[seed] AUTH_MODE=${AUTH_MODE}: 가상 계정 자동 시드를 하지 않습니다(dev 전용). 현재 사용자 계정 ${n}건.` +
      (n === 0 ? ' 명단은 `npm run seed -- <명단 파일>`로 반영하세요.' : '')
  );
}

const app = createApp({
  db,
  authMode: AUTH_MODE,
  sessionTtlHours: SESSION_TTL_HOURS,
  cookieSecure: COOKIE_SECURE,
  now,
});
// Express 5의 listen 콜백은 기동 실패(포트 사용 중 등) 때도 오류를 인자로 호출된다.
let startFailed = false;
function onStartError(err) {
  if (startFailed) return;
  startFailed = true;
  let hint = '';
  if (err && err.code === 'EADDRINUSE') {
    hint = ` 포트 ${PORT}을(를) 다른 프로세스가 사용 중입니다. 이전에 띄운 서버를 종료하거나 PORT를 바꿔 실행하세요.`;
  } else if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
    hint = ` 포트 ${PORT}에 바인딩할 권한이 없습니다. 다른 PORT를 쓰거나 남아 있는 프로세스를 확인하세요.`;
  } else if (err && err.code === 'EADDRNOTAVAIL') {
    hint = ` HOST=${HOST} 주소를 이 컴퓨터에서 사용할 수 없습니다.`;
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  console.error(`[error] 서버를 시작할 수 없습니다: ${err && err.code ? err.code : ''} ${err && err.message ? err.message : err}.${hint}`);
  process.exit(1);
}
const server = app.listen(PORT, HOST, (err) => {
  if (err) return onStartError(err);
  const addr = server.address();
  console.log(`listening on http://${HOST}:${addr.port} (AUTH_MODE=${AUTH_MODE})`);
});
server.on('error', onStartError);

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
