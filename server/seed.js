'use strict';
const fs = require('node:fs');
const { DEFAULT_SEED_FILE, userCount } = require('./db');
const { parseRoster, applyRoster, nonVirtualRowCount } = require('./roster');

/** 명단 파일을 검증하고 반영한다(오류가 있으면 전체 미반영, 명단에 없는 계정은 중지). */
function seedFromFile(db, file = DEFAULT_SEED_FILE) {
  const parsed = parseRoster(fs.readFileSync(file, 'utf8'));
  const applied = applyRoster(db, parsed);
  return { parsed, applied };
}

/**
 * users가 비어 있을 때만 가상 계정을 시드한다(AUTH_MODE=dev 전용 호출).
 * SEED_FILE이 가상 계정(@example.com)이 아닌 행을 담고 있으면 반영하지 않는다(실제 명단의 dev DB 유입 차단).
 */
function seedIfEmpty(db, file = DEFAULT_SEED_FILE) {
  if (userCount(db) > 0) return null;
  if (!fs.existsSync(file)) return null;
  const parsed = parseRoster(fs.readFileSync(file, 'utf8'));
  if (nonVirtualRowCount(parsed) > 0) {
    return { parsed, applied: { written: false, reason: 'NON_VIRTUAL_ROSTER' } };
  }
  return { parsed, applied: applyRoster(db, parsed) };
}

module.exports = { seedFromFile, seedIfEmpty };
