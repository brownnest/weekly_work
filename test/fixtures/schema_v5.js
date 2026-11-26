'use strict';
// schema_version 5(4단계 G 이전) DB를 만드는 테스트 전용 도구. DDL은 v5 server/db.js SCHEMA_SQL 그대로다.
// 가상 계정(@example.com)만 쓴다.
const { DatabaseSync } = require('node:sqlite');

const V5_SQL = `
CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE teams (team_id INTEGER PRIMARY KEY, team_name TEXT NOT NULL UNIQUE);
CREATE TABLE team_groups (
  team_id    INTEGER NOT NULL REFERENCES teams(team_id),
  group_name TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  PRIMARY KEY (team_id, group_name)
);
CREATE TABLE users (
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
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE auth_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id  INTEGER NULL REFERENCES users(user_id),
  event    TEXT NOT NULL,
  at       TEXT NOT NULL
);
CREATE INDEX idx_auth_events_user ON auth_events(user_id);
CREATE TABLE weekly_tasks (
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
  confirmed_by INTEGER NULL REFERENCES users(user_id),
  confirmed_at TEXT NULL,
  source_task_id INTEGER NULL REFERENCES weekly_tasks(task_id),
  source_action  TEXT NULL CHECK (source_action IS NULL OR source_action IN ('to_actual', 'carry')),
  is_dropped     INTEGER NOT NULL DEFAULT 0 CHECK (is_dropped IN (0, 1)),
  FOREIGN KEY (team_id, group_name) REFERENCES team_groups(team_id, group_name),
  CHECK ((updated_by IS NULL) = (updated_at IS NULL)),
  CHECK ((deleted_by IS NULL) = (deleted_at IS NULL)),
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  CHECK ((status = 'confirmed') = (confirmed_by IS NOT NULL)),
  CHECK (confirmed_by IS NULL OR confirmed_by = created_by),
  CHECK ((source_task_id IS NULL) = (source_action IS NULL)),
  CHECK (is_dropped = 0 OR source_action IS 'carry')
);
CREATE INDEX idx_weekly_tasks_week ON weekly_tasks(report_date, team_id, kind);
CREATE INDEX idx_weekly_tasks_created_by ON weekly_tasks(created_by);
CREATE UNIQUE INDEX ux_weekly_tasks_derived ON weekly_tasks(source_task_id, source_action)
  WHERE deleted_at IS NULL AND source_task_id IS NOT NULL;
CREATE TRIGGER trg_weekly_tasks_creator_immutable
BEFORE UPDATE OF created_by, created_at ON weekly_tasks
WHEN NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'weekly_tasks.created_by/created_at is immutable');
END;
INSERT INTO schema_meta VALUES ('schema_version', '5');
INSERT INTO teams VALUES (1, '기획팀'), (2, '재무팀'), (3, '준법팀');
INSERT INTO team_groups VALUES (1, 'IR', 1, 0), (1, '기획', 2, 0), (2, '자금', 1, 0), (2, '회계', 2, 0), (3, '준법', 1, 1);
`;

/**
 * v5 DB 파일을 만들고 이월 기록을 넣는다. 반환: 시나리오 task_id 모음.
 * 사용자는 가상 계정 명단(data/virtual_employees.md)과 같은 email로 만들어 서버 dev 로그인에 쓸 수 있게 한다.
 * - P  : fin.member 계획(11/20)            - A  : P에서 실적 생성(11/27 실적, 실행 fin.leader)
 * - C1 : P에서 이월(11/27 계획, 먼저)       - C2 : A에서 이월(11/27 계획, 나중) => 같은 계보 중복
 * - X  : fin.member 실적(11/20), CX: X에서 이월(11/20 계획)
 * - CD : P2에서 이월 후 삭제된 항목, P2: 계획(11/20)
 */
function makeV5Db(dbPath, users) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(V5_SQL);
    const insU = db.prepare(
      "INSERT INTO users(email, display_name, team_id, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')"
    );
    const uid = {};
    for (const u of users) uid[u.email] = Number(insU.run(u.email, u.display_name, u.team_id, u.role).lastInsertRowid);
    const fin = uid['fin.member@example.com'];
    const lead = uid['fin.leader@example.com'];
    const ins = db.prepare(
      `INSERT INTO weekly_tasks(team_id, report_date, kind, group_name, title, due_date, content, status, version,
         created_by, created_at, confirmed_by, confirmed_at, source_task_id, source_action, is_dropped, deleted_by, deleted_at)
       VALUES (2, ?, ?, '자금', ?, NULL, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const add = (o) =>
      Number(
        ins.run(
          o.rd, o.kind, o.title, o.content || '', o.confirmed ? 'confirmed' : 'draft', o.by, o.at,
          o.confirmed ? o.by : null, o.confirmed ? o.at : null, o.src ?? null, o.action ?? null, o.dropped ? 1 : 0,
          o.deleted ? o.by : null, o.deleted ? '2026-11-21T00:00:00.000Z' : null
        ).lastInsertRowid
      );
    const P = add({ rd: '2026-11-20', kind: 'plan', title: '계획 P', by: fin, at: '2026-11-18T01:00:00.000Z', confirmed: true });
    const A = add({ rd: '2026-11-27', kind: 'actual', title: '계획 P', by: lead, at: '2026-11-18T02:00:00.000Z', src: P, action: 'to_actual' });
    const C1 = add({ rd: '2026-11-27', kind: 'plan', title: '계획 P 이월', by: fin, at: '2026-11-18T03:00:00.000Z', src: P, action: 'carry' });
    const C2 = add({ rd: '2026-11-27', kind: 'plan', title: '실적 A 이월', by: lead, at: '2026-11-18T04:00:00.000Z', src: A, action: 'carry', dropped: true });
    const X = add({ rd: '2026-11-20', kind: 'actual', title: '실적 X', by: fin, at: '2026-11-18T05:00:00.000Z' });
    const CX = add({ rd: '2026-11-20', kind: 'plan', title: '실적 X 이월', by: fin, at: '2026-11-18T06:00:00.000Z', src: X, action: 'carry' });
    const P2 = add({ rd: '2026-11-20', kind: 'plan', title: '계획 P2', by: fin, at: '2026-11-18T07:00:00.000Z' });
    const CD = add({ rd: '2026-11-27', kind: 'plan', title: '삭제된 이월', by: fin, at: '2026-11-18T08:00:00.000Z', src: P2, action: 'carry', deleted: true });
    return { uid, P, A, C1, C2, X, CX, P2, CD };
  } finally {
    db.close();
  }
}

module.exports = { V5_SQL, makeV5Db };
