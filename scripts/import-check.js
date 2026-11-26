'use strict';
// 명단 파일 검증(dry-run). DB에 쓰지 않는다. 이름·이메일은 출력하지 않는다.
// DB_PATH(기본 data/app.db)가 있으면 읽기 전용으로 열어 "명단에 없어 중지 예정" 건수와 user_id를 보고한다.
// 사용: npm run import:check -- <명단.md>
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { DEFAULT_DB_PATH } = require('../server/db');
const { parseRoster, formatReport, findMissingAccounts, rosterSummaryCounts, formatSummaryCounts } = require('../server/roster');

const arg = process.argv[2];
if (!arg) {
  console.error('사용법: npm run import:check -- <명단 파일.md>');
  process.exit(2);
}
const file = path.resolve(arg);
if (!fs.existsSync(file)) {
  console.error(`파일이 없습니다: ${path.basename(file)}`);
  process.exit(2);
}
const parsed = parseRoster(fs.readFileSync(file, 'utf8'));
console.log(`[import:check] ${path.basename(file)} (dry-run, DB 미변경)`);

const applyResult = { written: false, reason: parsed.ok ? 'DRY_RUN' : 'VALIDATION_FAILED' };
const dbPath = process.env.DB_PATH || DEFAULT_DB_PATH;
if (!fs.existsSync(dbPath)) {
  applyResult.missingNote = `중지 예정 계정: 비교 생략(DB 파일 없음: ${path.basename(dbPath)})`;
} else {
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    applyResult.missing = findMissingAccounts(db, parsed);
  } catch (err) {
    applyResult.missingNote = `중지 예정 계정: 비교 생략(DB를 읽을 수 없음: ${err.code || 'ERROR'})`;
  } finally {
    if (db) db.close();
  }
}
console.log(formatReport(parsed, applyResult));
// 유효 행 요약(건수만, 이름·이메일 미출력)
console.log(formatSummaryCounts(rosterSummaryCounts(parsed)));
console.log(parsed.ok ? '결과: 검증 통과' : '결과: 검증 실패');
process.exitCode = parsed.ok ? 0 : 1;
