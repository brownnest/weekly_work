'use strict';
// SQLite(node:sqlite) 연결, 스키마 생성, 기본 데이터·가상 계정 시드.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DB_PATH = path.join(ROOT, 'data', 'app.db');
const DEFAULT_SEED_FILE = path.join(ROOT, 'data', 'virtual_employees.md');

// 본부 3개 팀과 업무 그룹 (PRD 제품 목표 표). team_id는 고정한다.
const HQ_TEAMS = Object.freeze([
  { team_id: 1, team_name: '기획팀', groups: [['IR', false], ['기획', false]] },
  { team_id: 2, team_name: '재무팀', groups: [['자금', false], ['회계', false]] },
  { team_id: 3, team_name: '준법팀', groups: [['준법', true]] },
]);

// 4단계 G(schema_version 6) 활성 파생 유니크 인덱스. 새 DB와 v5->v6 마이그레이션이 같은 정의를 쓴다.
// - 실적 생성: 같은 원본의 삭제되지 않은 to_actual 파생은 하나뿐.
// - 이월: 같은 계보(carry_key)·같은 대상 주차(report_date)의 삭제되지 않은 이월 계획은 하나뿐
//   (계획 P와 P에서 만든 실적 A 중 어느 쪽에서 이월해도 1건, 동시 요청 포함).
const DERIVED_INDEX_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_tasks_to_actual ON weekly_tasks(source_task_id)
  WHERE deleted_at IS NULL AND source_action = 'to_actual';
CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_tasks_carry ON weekly_tasks(carry_key, report_date)
  WHERE deleted_at IS NULL AND source_action = 'carry';`;

const CARRY_KEY_COLUMN_SQL =
  "carry_key INTEGER NULL REFERENCES weekly_tasks(task_id) CHECK (carry_key IS NULL OR source_action IS 'carry')";

// 5단계(schema_version 7): 업무별 코멘트. docs/api_contract_stage5.md B절. 새 DB와 v6->v7 마이그레이션이 같은 정의를 쓴다.
// - body: 서버 검증(NFC·CRLF->LF·trim 후 1~1000 코드 포인트)과 같은 길이 기준의 최후 방어선.
// - 작성자(created_by)·작성 시각·소속 업무(task_id)는 생성 후 바꿀 수 없다(트리거).
// - 소프트 삭제(deleted_by/at 함께). 수정 시각 updated_at(수정 전 NULL).
const COMMENTS_SQL = `
CREATE TABLE IF NOT EXISTS task_comments (
  comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER NOT NULL REFERENCES weekly_tasks(task_id),
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  version    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by INTEGER NOT NULL REFERENCES users(user_id),
  created_at TEXT NOT NULL,
  updated_at TEXT NULL,
  deleted_by INTEGER NULL REFERENCES users(user_id),
  deleted_at TEXT NULL,
  CHECK ((deleted_by IS NULL) = (deleted_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_task_comments_created_by ON task_comments(created_by);
CREATE TRIGGER IF NOT EXISTS trg_task_comments_creator_immutable
BEFORE UPDATE OF task_id, created_by, created_at ON task_comments
WHEN NEW.task_id IS NOT OLD.task_id OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'task_comments.task_id/created_by/created_at is immutable');
END;`;

// 6단계(schema_version 8): 월간 일정과 반복 회차. docs/api_contract_stage6.md B절. 새 DB와 v7->v8 마이그레이션이 같은 정의를 쓴다.
// - 날짜·시각은 KST 로컬 값(YYYY-MM-DD, HH:MM) 그대로 저장한다(시간대 변환 없음). 기록 시각(*_at)은 UTC ISO(앱 시계).
// - calendar_id·created_by·created_at은 생성 후 바꿀 수 없다(트리거). 소프트 삭제(deleted_by/at 함께).
// - 회차 예외: 덮어쓴 필드만 값(NULL = 시리즈 값). 시간은 묶음(all_day IS NULL이면 시간 다섯 개 모두 NULL).
//   같은 회차(event_id, occurrence_date)의 활성 예외는 하나뿐(부분 유니크).
// - 길이 CHECK는 서버 검증(NFC 후 코드 포인트 수)과 같은 기준의 최후 방어선.
const CAL_DATE = "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'";
const CAL_TIME = "'[0-2][0-9]:[0-5][0-9]'";
const CALENDAR_SQL = `
CREATE TABLE IF NOT EXISTS calendar_events (
  event_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  calendar_id  TEXT NOT NULL CHECK (calendar_id = 'cfo' OR (calendar_id GLOB 'team-[1-9]*' AND calendar_id NOT GLOB 'team-*[^0-9]*')),
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  location     TEXT NOT NULL DEFAULT '' CHECK (length(location) <= 100),
  description  TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  attendees    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attendees) AND json_type(attendees) = 'array'),
  all_day      INTEGER NOT NULL CHECK (all_day IN (0, 1)),
  start_date   TEXT NOT NULL CHECK (start_date GLOB ${CAL_DATE}),
  start_time   TEXT NULL CHECK (start_time IS NULL OR start_time GLOB ${CAL_TIME}),
  end_date     TEXT NOT NULL CHECK (end_date GLOB ${CAL_DATE}),
  end_time     TEXT NULL CHECK (end_time IS NULL OR end_time GLOB ${CAL_TIME}),
  rec_freq     TEXT NOT NULL DEFAULT 'none' CHECK (rec_freq IN ('none', 'daily', 'weekly', 'monthly')),
  rec_end_type TEXT NOT NULL DEFAULT 'never' CHECK (rec_end_type IN ('never', 'until', 'count')),
  rec_until    TEXT NULL CHECK (rec_until IS NULL OR rec_until GLOB ${CAL_DATE}),
  rec_count    INTEGER NULL CHECK (rec_count IS NULL OR rec_count BETWEEN 1 AND 500),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by   INTEGER NOT NULL REFERENCES users(user_id),
  created_at   TEXT NOT NULL,
  updated_by   INTEGER NULL REFERENCES users(user_id),
  updated_at   TEXT NULL,
  deleted_by   INTEGER NULL REFERENCES users(user_id),
  deleted_at   TEXT NULL,
  CHECK ((all_day = 1) = (start_time IS NULL)),
  CHECK ((start_time IS NULL) = (end_time IS NULL)),
  CHECK (end_date >= start_date),
  CHECK ((rec_end_type = 'until') = (rec_until IS NOT NULL)),
  CHECK ((rec_end_type = 'count') = (rec_count IS NOT NULL)),
  CHECK (rec_freq <> 'none' OR rec_end_type = 'never'),
  CHECK (rec_until IS NULL OR rec_until >= start_date),
  CHECK ((updated_by IS NULL) = (updated_at IS NULL)),
  CHECK ((deleted_by IS NULL) = (deleted_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_calendar_events_calendar ON calendar_events(calendar_id, start_date);
CREATE TRIGGER IF NOT EXISTS trg_calendar_events_creator_immutable
BEFORE UPDATE OF calendar_id, created_by, created_at ON calendar_events
WHEN NEW.calendar_id IS NOT OLD.calendar_id OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'calendar_events.calendar_id/created_by/created_at is immutable');
END;

CREATE TABLE IF NOT EXISTS calendar_event_exceptions (
  exception_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        INTEGER NOT NULL REFERENCES calendar_events(event_id),
  occurrence_date TEXT NOT NULL CHECK (occurrence_date GLOB ${CAL_DATE}),
  kind            TEXT NOT NULL CHECK (kind IN ('modified', 'cancelled')),
  title           TEXT NULL CHECK (title IS NULL OR length(title) BETWEEN 1 AND 100),
  location        TEXT NULL CHECK (location IS NULL OR length(location) <= 100),
  description     TEXT NULL CHECK (description IS NULL OR length(description) <= 1000),
  attendees       TEXT NULL CHECK (attendees IS NULL OR (json_valid(attendees) AND json_type(attendees) = 'array')),
  all_day         INTEGER NULL CHECK (all_day IS NULL OR all_day IN (0, 1)),
  start_date      TEXT NULL CHECK (start_date IS NULL OR start_date GLOB ${CAL_DATE}),
  start_time      TEXT NULL CHECK (start_time IS NULL OR start_time GLOB ${CAL_TIME}),
  end_date        TEXT NULL CHECK (end_date IS NULL OR end_date GLOB ${CAL_DATE}),
  end_time        TEXT NULL CHECK (end_time IS NULL OR end_time GLOB ${CAL_TIME}),
  created_by      INTEGER NOT NULL REFERENCES users(user_id),
  created_at      TEXT NOT NULL,
  updated_by      INTEGER NULL REFERENCES users(user_id),
  updated_at      TEXT NULL,
  deleted_by      INTEGER NULL REFERENCES users(user_id),
  deleted_at      TEXT NULL,
  CHECK (all_day IS NOT NULL OR (start_date IS NULL AND start_time IS NULL AND end_date IS NULL AND end_time IS NULL)),
  CHECK (all_day IS NULL OR (start_date IS NOT NULL AND end_date IS NOT NULL AND end_date >= start_date
                             AND (all_day = 1) = (start_time IS NULL) AND (start_time IS NULL) = (end_time IS NULL))),
  CHECK (kind = 'modified' OR (title IS NULL AND location IS NULL AND description IS NULL AND attendees IS NULL AND all_day IS NULL)),
  CHECK ((updated_by IS NULL) = (updated_at IS NULL)),
  CHECK ((deleted_by IS NULL) = (deleted_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_calendar_event_exceptions_active ON calendar_event_exceptions(event_id, occurrence_date)
  WHERE deleted_at IS NULL;
CREATE TRIGGER IF NOT EXISTS trg_calendar_event_exceptions_immutable
BEFORE UPDATE OF event_id, occurrence_date, created_by, created_at ON calendar_event_exceptions
WHEN NEW.event_id IS NOT OLD.event_id OR NEW.occurrence_date IS NOT OLD.occurrence_date
  OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'calendar_event_exceptions.event_id/occurrence_date/created_by/created_at is immutable');
END;`;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teams (
  team_id   INTEGER PRIMARY KEY,
  team_name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS team_groups (
  team_id    INTEGER NOT NULL REFERENCES teams(team_id),
  group_name TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  PRIMARY KEY (team_id, group_name)
);

CREATE TABLE IF NOT EXISTS users (
  user_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  team_id      INTEGER NULL REFERENCES teams(team_id),
  role         TEXT NOT NULL CHECK (role IN ('member', 'leader', 'cfo')),
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CHECK (role NOT IN ('member', 'leader') OR team_id IS NOT NULL),
  CHECK (role <> 'cfo' OR team_id IS NULL)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS auth_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id  INTEGER NULL REFERENCES users(user_id),
  event    TEXT NOT NULL,
  at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_events_user ON auth_events(user_id);

-- 3단계: 주간업무(실적·계획). docs/api_contract_stage3.md B절.
-- 시각 열은 UTC ISO 문자열(ms 포함)로 저장하고 응답에서 KST(+09:00)로 바꾼다.
-- length()는 TEXT의 문자(코드 포인트) 수다. 서버 검증과 같은 기준의 최후 방어선.
CREATE TABLE IF NOT EXISTS weekly_tasks (
  task_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER NOT NULL REFERENCES teams(team_id),
  report_date TEXT NOT NULL CHECK (report_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kind        TEXT NOT NULL CHECK (kind IN ('actual', 'plan')),
  group_name  TEXT NOT NULL,
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  due_date    TEXT NULL CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  content     TEXT NOT NULL DEFAULT '' CHECK (length(content) <= 300),
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),
  version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by  INTEGER NOT NULL REFERENCES users(user_id),
  created_at  TEXT NOT NULL,
  updated_by  INTEGER NULL REFERENCES users(user_id),
  updated_at  TEXT NULL,
  deleted_by  INTEGER NULL REFERENCES users(user_id),
  deleted_at  TEXT NULL,
  -- 3.5단계(schema_version 4): 원등록자 확정. docs/api_contract_stage3b.md B절.
  confirmed_by INTEGER NULL REFERENCES users(user_id),
  confirmed_at TEXT NULL,
  -- 4단계(schema_version 5): 실적 생성·이월 원본 연결과 Drop. docs/api_contract_stage4.md B절.
  source_task_id INTEGER NULL REFERENCES weekly_tasks(task_id),
  source_action  TEXT NULL CHECK (source_action IS NULL OR source_action IN ('to_actual', 'carry')),
  is_dropped     INTEGER NOT NULL DEFAULT 0 CHECK (is_dropped IN (0, 1)),
  -- 4단계 G(schema_version 6): 이월 계보 키. 이월(carry) 항목에만 값. 정의는 CARRY_KEY_COLUMN_SQL과 같다.
  carry_key      INTEGER NULL REFERENCES weekly_tasks(task_id) CHECK (carry_key IS NULL OR source_action IS 'carry'),
  FOREIGN KEY (team_id, group_name) REFERENCES team_groups(team_id, group_name),
  CHECK ((updated_by IS NULL) = (updated_at IS NULL)),
  CHECK ((deleted_by IS NULL) = (deleted_at IS NULL)),
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  -- 확정 상태와 확정자 기록은 항상 함께 있고, 확정자는 원등록자뿐이다(최후 방어선).
  CHECK ((status = 'confirmed') = (confirmed_by IS NOT NULL)),
  CHECK (confirmed_by IS NULL OR confirmed_by = created_by),
  -- 원본과 동작은 함께 NULL이거나 함께 값. Drop은 이월(carry) 파생 항목에만.
  CHECK ((source_task_id IS NULL) = (source_action IS NULL)),
  -- NULL이면 CHECK가 통과되므로 IS(NULL 안전 비교)를 쓴다.
  CHECK (is_dropped = 0 OR source_action IS 'carry')
);
CREATE INDEX IF NOT EXISTS idx_weekly_tasks_week ON weekly_tasks(report_date, team_id, kind);
CREATE INDEX IF NOT EXISTS idx_weekly_tasks_created_by ON weekly_tasks(created_by);
${DERIVED_INDEX_SQL}

-- 원등록자(created_by, created_at)는 생성 후 절대 바꿀 수 없다(API 경로와 무관하게 DB에서 보장).
CREATE TRIGGER IF NOT EXISTS trg_weekly_tasks_creator_immutable
BEFORE UPDATE OF created_by, created_at ON weekly_tasks
WHEN NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'weekly_tasks.created_by/created_at is immutable');
END;
${COMMENTS_SQL}
${CALENDAR_SQL}
`;

function nowIso() {
  return new Date().toISOString();
}

// 스키마 버전. 2: role 'other'·dept_name 제거(2026-11-24 결정 I-03). 3: weekly_tasks 추가(3단계).
// 4: weekly_tasks.confirmed_by/confirmed_at 추가(3.5단계 원등록자 확정).
// 5: weekly_tasks.source_task_id/source_action/is_dropped + 활성 파생 부분 유니크 인덱스(4단계).
// 6: weekly_tasks.carry_key + 활성 파생 인덱스 교체(4단계 G: 이월은 작성 화면에서, 계보 단위 중복 방지).
// 7: task_comments 추가(5단계 업무별 코멘트).
// 8: calendar_events·calendar_event_exceptions 추가(6단계 월간 일정·반복 회차).
// v5·v6·v7 DB는 기동 시(또는 `npm run db:migrate`) 데이터를 보존한 채 한 트랜잭션으로 v8까지 자동 마이그레이션한다
// (migrateSchema: v5->v6 stepV5toV6, v6->v7 stepV6toV7, v7->v8 stepV7toV8).
// v5 미만은 자동 마이그레이션하지 않는다. 로컬 DB는 가상 데이터뿐이므로 `npm run db:reset`으로 재생성한다.
const SCHEMA_VERSION = '8';
const MIGRATABLE_FROM = Object.freeze(['5', '6', '7']);

class SchemaVersionError extends Error {
  constructor(found, dbPath) {
    super(
      `DB 스키마 버전이 맞지 않습니다(현재 ${found}, 필요 ${SCHEMA_VERSION}). ` +
        `로컬 개발 DB(${path.basename(String(dbPath))})는 가상 데이터만 있으므로 서버를 끄고 ` +
        '`npm run db:reset`으로 재생성하세요.'
    );
    this.code = 'SCHEMA_VERSION_MISMATCH';
    this.found = found;
  }
}

/** 이미 있는 DB의 schema_version. 빈 DB면 null. */
function readSchemaVersion(db) {
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'").get();
  if (hasMeta) {
    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
    return row ? row.value : 'unknown';
  }
  const anyTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get();
  return anyTable ? 'unknown' : null;
}

/**
 * DB를 열고 스키마를 맞춘다. v5·v6·v7이면 현재 버전(8)으로 자동 마이그레이션한다.
 * migrateOptions.beforeCommit: 테스트 전용(마이그레이션 실패 시 원상태 확인용 훅).
 */
function openDb(dbPath = DEFAULT_DB_PATH, migrateOptions = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    const found = readSchemaVersion(db);
    if (found !== null && found !== SCHEMA_VERSION && !MIGRATABLE_FROM.includes(found)) {
      throw new SchemaVersionError(found, dbPath);
    }
    if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
    if (found !== null && found !== SCHEMA_VERSION) {
      const m = migrateSchema(db, migrateOptions);
      for (const step of m.steps) {
        if (step.to === '6') {
          console.log(`[migrate] DB 스키마 5 -> 6 완료: 이월 항목 ${step.carry_rows}건 계보 키 채움`);
          for (const w of step.warnings) console.warn(`[migrate][warn] ${w}`);
        } else if (step.to === '7') {
          console.log('[migrate] DB 스키마 6 -> 7 완료: 코멘트 테이블(task_comments) 추가');
        } else if (step.to === '8') {
          console.log('[migrate] DB 스키마 7 -> 8 완료: 일정 테이블(calendar_events, calendar_event_exceptions) 추가');
        }
      }
    }
    db.exec(SCHEMA_SQL);
    db.prepare("INSERT OR IGNORE INTO schema_meta(key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
    seedTeams(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/**
 * v5·v6·v7 -> 현재 버전. 데이터 보존. 모든 단계를 한 트랜잭션(BEGIN IMMEDIATE)으로, 실패 시 원상태.
 * 다른 프로세스가 먼저 올렸을 수 있으므로 잠금 안에서 버전을 다시 확인한다.
 * 반환: { migrated, from, steps: [{ to, ... }] }
 */
function migrateSchema(db, { beforeCommit } = {}) {
  return withTransaction(db, () => {
    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
    const from = row ? row.value : null;
    const steps = [];
    let v = from;
    if (v === '5') {
      steps.push({ to: '6', ...stepV5toV6(db) });
      v = '6';
    }
    if (v === '6') {
      steps.push({ to: '7', ...stepV6toV7(db) });
      v = '7';
    }
    if (v === '7') {
      steps.push({ to: '8', ...stepV7toV8(db) });
      v = '8';
    }
    if (steps.length) {
      db.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(v);
      if (beforeCommit) beforeCommit(db);
    }
    return { migrated: steps.length > 0, from, steps };
  });
}

/** schema_version 7 -> 8 (6단계). 일정·회차 예외 테이블·인덱스·불변 트리거 추가. 기존 행은 건드리지 않는다. */
function stepV7toV8(db) {
  db.exec(CALENDAR_SQL);
  return {};
}

/** schema_version 6 -> 7 (5단계). task_comments 테이블·인덱스·작성자 불변 트리거 추가. 기존 행은 건드리지 않는다. */
function stepV6toV7(db) {
  db.exec(COMMENTS_SQL);
  return {};
}

/**
 * schema_version 5 -> 6 (4단계 G4) 단계. 트랜잭션은 migrateSchema가 연다.
 * 1) weekly_tasks.carry_key 열 추가
 * 2) 기존 이월(carry) 항목에 계보 키 백필 — 규칙은 server/tasks.js carryKeyOf()와 같다:
 *    원본이 plan이면 원본 id, 원본이 to_actual로 만든 actual이면 그 원본(원 계획) id, 그 외 actual이면 원본 id
 * 3) 이미 두 경로로 중복된 활성 이월(같은 키·같은 주차)은 가장 먼저 만든 것만 키를 갖고 나머지는 NULL(경고, 삭제 안 함)
 * 4) 활성 파생 유니크 인덱스 교체(ux_weekly_tasks_derived -> ux_weekly_tasks_to_actual + ux_weekly_tasks_carry)
 * 반환: { carry_rows, cleared: [task_id], warnings: [문자열] }
 */
function stepV5toV6(db) {
  {
    db.exec(`ALTER TABLE weekly_tasks ADD COLUMN ${CARRY_KEY_COLUMN_SQL}`);
    const filled = db
      .prepare(
        `UPDATE weekly_tasks AS t
            SET carry_key = (
              SELECT CASE
                       WHEN s.kind = 'plan' THEN s.task_id
                       WHEN s.source_action = 'to_actual' THEN s.source_task_id
                       ELSE s.task_id
                     END
                FROM weekly_tasks s WHERE s.task_id = t.source_task_id)
          WHERE t.source_action = 'carry'`
      )
      .run();

    // 같은 계보·같은 주차의 활성 이월이 여럿이면 가장 먼저 만든 것(created_at, task_id)만 키 유지
    const dups = db
      .prepare(
        `SELECT t.task_id, t.carry_key, t.report_date, t.team_id, t.created_at
           FROM weekly_tasks t
          WHERE t.source_action = 'carry' AND t.deleted_at IS NULL AND t.carry_key IS NOT NULL
            AND EXISTS (SELECT 1 FROM weekly_tasks o
                         WHERE o.source_action = 'carry' AND o.deleted_at IS NULL
                           AND o.carry_key = t.carry_key AND o.report_date = t.report_date
                           AND (o.created_at < t.created_at OR (o.created_at = t.created_at AND o.task_id < t.task_id)))
          ORDER BY t.task_id`
      )
      .all();
    const clear = db.prepare('UPDATE weekly_tasks SET carry_key = NULL WHERE task_id = ?');
    const warnings = [];
    for (const d of dups) {
      clear.run(d.task_id);
      warnings.push(
        `중복 이월 항목 task_id=${d.task_id}(팀 ${d.team_id}, 보고일 ${d.report_date}, 계보 ${d.carry_key})은 ` +
          '먼저 만든 이월 계획이 있어 계보 키를 비웠습니다(항목은 그대로 유지).'
      );
    }

    db.exec('DROP INDEX IF EXISTS ux_weekly_tasks_derived');
    db.exec(DERIVED_INDEX_SQL);
    return { carry_rows: Number(filled.changes), cleared: dups.map((d) => d.task_id), warnings };
  }
}

function seedTeams(db) {
  const insTeam = db.prepare('INSERT OR IGNORE INTO teams(team_id, team_name) VALUES (?, ?)');
  const insGroup = db.prepare(
    'INSERT OR IGNORE INTO team_groups(team_id, group_name, sort, is_default) VALUES (?, ?, ?, ?)'
  );
  withTransaction(db, () => {
    for (const t of HQ_TEAMS) {
      insTeam.run(t.team_id, t.team_name);
      t.groups.forEach(([name, isDefault], i) => insGroup.run(t.team_id, name, i + 1, isDefault ? 1 : 0));
    }
  });
}

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function userCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

module.exports = {
  SCHEMA_VERSION,
  MIGRATABLE_FROM,
  SchemaVersionError,
  migrateSchema,
  stepV5toV6,
  stepV6toV7,
  stepV7toV8,
  DEFAULT_DB_PATH,
  DEFAULT_SEED_FILE,
  HQ_TEAMS,
  openDb,
  withTransaction,
  userCount,
  nowIso,
};
