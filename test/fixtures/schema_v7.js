'use strict';
// schema_version 7(5단계, 일정 테이블 이전) DB를 만드는 테스트 전용 도구. 가상 계정(@example.com)만 쓴다.
// v6 픽스처(makeV6Db)에 5단계 마이그레이션 단계(stepV6toV7)만 적용하고, 기존 업무에 코멘트 2건(1건은 삭제됨)을 넣는다.
const { DatabaseSync } = require('node:sqlite');
const { makeV6Db } = require('./schema_v6');
const { stepV6toV7 } = require('../../server/db');

function makeV7Db(dbPath, users) {
  const ids = makeV6Db(dbPath, users);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('BEGIN IMMEDIATE');
    try {
      stepV6toV7(db);
      const author = ids.uid[users[0].email];
      const other = ids.uid[users[1].email];
      const ins = db.prepare('INSERT INTO task_comments(task_id, body, version, created_by, created_at) VALUES (?, ?, 1, ?, ?)');
      const c1 = Number(ins.run(ids.P, 'v7 코멘트', author, '2026-11-20T01:00:00.000Z').lastInsertRowid);
      const c2 = Number(ins.run(ids.P, 'v7 삭제된 코멘트', other, '2026-11-20T02:00:00.000Z').lastInsertRowid);
      db.prepare("UPDATE task_comments SET deleted_by = ?, deleted_at = '2026-11-20T03:00:00.000Z', version = 2 WHERE comment_id = ?").run(other, c2);
      db.prepare("UPDATE schema_meta SET value = '7' WHERE key = 'schema_version'").run();
      db.exec('COMMIT');
      ids.comments = { c1, c2 };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    db.close();
  }
  return ids;
}

module.exports = { makeV7Db };
