'use strict';
// DB 스키마를 현재 버전으로 올린다(데이터 보존). 서버 기동 시에도 자동으로 하므로 선택 사항이다.
// - schema_version 5 -> 6: weekly_tasks.carry_key 추가·백필, 활성 파생 인덱스 교체(4단계 G4).
// - schema_version 6 -> 7: task_comments 테이블·인덱스·작성자 불변 트리거 추가(5단계).
// - schema_version 7 -> 8: calendar_events·calendar_event_exceptions 테이블·인덱스·불변 트리거 추가(6단계). v5·v6은 8까지 한 트랜잭션.
// - 5 미만은 자동 마이그레이션하지 않는다(안내 후 종료코드 1). 로컬 dev DB는 `npm run db:reset`으로 재생성.
// 사용: npm run db:migrate   (서버를 먼저 종료)   환경 변수 DB_PATH
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDb, SCHEMA_VERSION, DEFAULT_DB_PATH } = require('../server/db');

const dbPath = path.resolve(process.env.DB_PATH || DEFAULT_DB_PATH);
if (!fs.existsSync(dbPath)) {
  console.error(`[db:migrate] DB 파일이 없습니다: ${path.basename(dbPath)} (서버를 시작하면 새로 만들어집니다)`);
  process.exit(1);
}

function versionOf(p) {
  const db = new DatabaseSync(p, { readOnly: true });
  try {
    const meta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'").get();
    if (!meta) return 'unknown';
    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
    return row ? row.value : 'unknown';
  } finally {
    db.close();
  }
}

const before = versionOf(dbPath);
let db;
try {
  db = openDb(dbPath); // v5·v6·v7이면 여기서 v8로 마이그레이션(로그 출력)
} catch (err) {
  if (err && err.code === 'SCHEMA_VERSION_MISMATCH') {
    console.error(`[db:migrate] ${err.message}`);
    process.exit(1);
  }
  throw err;
}
db.close();
if (before === SCHEMA_VERSION) {
  console.log(`[db:migrate] ${path.basename(dbPath)}: 이미 최신(schema_version ${SCHEMA_VERSION})입니다.`);
} else {
  console.log(`[db:migrate] ${path.basename(dbPath)}: schema_version ${before} -> ${SCHEMA_VERSION} 완료`);
}
