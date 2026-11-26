'use strict';
// 가상 계정(또는 지정한 명단 파일)을 DB에 반영한다. email 기준 upsert라 재실행해도 user_id가 유지된다.
// DB에 있으나 명단에 없는 계정은 중지(is_active=0, 세션은 첫 요청 때 미들웨어가 403과 함께 삭제)하고 건수와 user_id만 보고한다.
// 검증 오류가 하나라도 있으면 전체 미반영.
// AUTH_MODE=dev(기본)에서는 가상 계정(@example.com) 명단만 반영한다 — 실제 명단을 로컬 개발 DB에 넣지 않기 위한 안전장치.
// 사용: npm run seed [-- <명단.md>]   환경 변수 DB_PATH로 DB 경로 변경
const path = require('node:path');
const fs = require('node:fs');
const { openDb, DEFAULT_DB_PATH, DEFAULT_SEED_FILE } = require('../server/db');
const { parseRoster, applyRoster, formatReport, findMissingAccounts, nonVirtualRowCount } = require('../server/roster');

const file = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_SEED_FILE;
if (!fs.existsSync(file)) {
  console.error(`파일이 없습니다: ${path.basename(file)}`);
  process.exit(2);
}
const authMode = process.env.AUTH_MODE || 'dev';
const parsed = parseRoster(fs.readFileSync(file, 'utf8'));

// DB를 열기 전에 검사한다(DB 파일도 만들지 않음). 출력은 건수만.
if (authMode === 'dev') {
  const n = nonVirtualRowCount(parsed);
  if (n > 0) {
    console.error(
      `[seed] AUTH_MODE=dev: 가상 계정(@example.com)이 아닌 행 ${n}건이 있어 반영하지 않습니다. ` +
        '실제 명단은 로컬 개발 DB에 넣지 않습니다(검증만 하려면 npm run import:check -- <명단 파일>).'
    );
    process.exit(1);
  }
}

let db;
try {
  db = openDb(process.env.DB_PATH || DEFAULT_DB_PATH);
} catch (err) {
  console.error(`[error] ${err.message}`);
  process.exit(1);
}
try {
  const applied = applyRoster(db, parsed);
  // 반영하지 않은 경우 현재 DB 대비 중지 예정 계정을 보고한다(user_id만).
  if (!applied.written) applied.missing = findMissingAccounts(db, parsed);
  console.log(`[seed] ${path.basename(file)}`);
  console.log(formatReport(parsed, applied));
  process.exitCode = applied.written ? 0 : 1;
} finally {
  db.close();
}
