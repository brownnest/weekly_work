'use strict';
// schema_version 6(4단계 G, 코멘트 이전) DB를 만드는 테스트 전용 도구. 가상 계정(@example.com)만 쓴다.
// v5 픽스처(makeV5Db)에 4단계 G4 마이그레이션 단계(stepV5toV6)만 적용해 v6 상태로 만든다(task_comments 없음).
const { DatabaseSync } = require('node:sqlite');
const { makeV5Db } = require('./schema_v5');
const { stepV5toV6 } = require('../../server/db');

function makeV6Db(dbPath, users) {
  const ids = makeV5Db(dbPath, users);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('BEGIN IMMEDIATE');
    try {
      stepV5toV6(db);
      db.prepare("UPDATE schema_meta SET value = '6' WHERE key = 'schema_version'").run();
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    db.close();
  }
  return ids;
}

module.exports = { makeV6Db };
