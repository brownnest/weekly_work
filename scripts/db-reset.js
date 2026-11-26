'use strict';
// 로컬 개발 DB를 삭제하고 새 스키마로 만든 뒤 가상 계정을 시드한다.
// 개발 DB(가상 데이터 전용) 재생성용이다. AUTH_MODE가 dev가 아니면 거부한다.
// 사용: npm run db:reset   (서버를 먼저 종료)   환경 변수 DB_PATH, SEED_FILE
const fs = require('node:fs');
const path = require('node:path');
const { openDb, DEFAULT_DB_PATH, DEFAULT_SEED_FILE } = require('../server/db');
const { seedFromFile } = require('../server/seed');
const { parseRoster, nonVirtualRowCount } = require('../server/roster');

const authMode = process.env.AUTH_MODE || 'dev';
if (authMode !== 'dev') {
  console.error(`[db:reset] AUTH_MODE=${authMode}: 개발 DB 재생성은 AUTH_MODE=dev에서만 할 수 있습니다.`);
  process.exit(1);
}
const dbPath = path.resolve(process.env.DB_PATH || DEFAULT_DB_PATH);
const seedFile = process.env.SEED_FILE || DEFAULT_SEED_FILE;

// DB를 지우기 전에 시드 파일을 확인한다. 가상 계정(@example.com)이 아닌 행이 있으면 아무것도 바꾸지 않는다.
if (!fs.existsSync(seedFile)) {
  console.error(`[db:reset] 시드 파일이 없습니다: ${path.basename(seedFile)}`);
  process.exit(1);
}
const nonVirtual = nonVirtualRowCount(parseRoster(fs.readFileSync(seedFile, 'utf8')));
if (nonVirtual > 0) {
  console.error(
    `[db:reset] 시드 파일에 가상 계정(@example.com)이 아닌 행 ${nonVirtual}건이 있어 중단합니다(DB 미변경). ` +
      '실제 명단은 로컬 개발 DB에 넣지 않습니다.'
  );
  process.exit(1);
}

for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
  try {
    fs.rmSync(f, { force: true });
  } catch (err) {
    console.error(
      `[db:reset] ${path.basename(f)}을(를) 삭제할 수 없습니다(${err.code}). 서버가 실행 중이면 먼저 종료한 뒤 다시 실행하세요.`
    );
    process.exit(1);
  }
}

const db = openDb(dbPath);
try {
  const { parsed, applied } = seedFromFile(db, seedFile);
  if (!applied.written) {
    console.error(`[db:reset] 가상 계정을 반영하지 못했습니다(오류 ${parsed.errors.length}건).`);
    process.exitCode = 1;
  } else {
    console.log(`[db:reset] ${path.basename(dbPath)} 재생성 완료: 가상 계정 ${applied.inserted}건`);
  }
} finally {
  db.close();
}
