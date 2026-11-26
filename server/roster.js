'use strict';
// 직원 명단(Markdown 표) 검증·반영 모듈. scripts/와 server/에서 공유한다.
// - 표는 제목이 아니라 열 이름으로 찾는다.
// - 팀명 별칭은 TEAM_NAME_ALIASES 한 곳에만 정의한다(결정 I-01). 그 밖의 알 수 없는 팀명은 오류로 보고한다.
// - `앱 역할`이 `타 부서`이면 UNSUPPORTED_ROLE 오류(결정 I-03).
// - `사용 여부` 열은 선택이다. 없으면 명단에 있는 계정은 모두 `사용`(결정 I-04/I-06).
// - 반영 시 DB에 있으나 명단에 없는 계정은 is_active=0으로 중지한다(계정 삭제 안 함, 세션은 첫 요청에 미들웨어가 403과 함께 삭제).
// - 오류가 하나라도 있으면 아무것도 반영하지 않는다.
// - 보고서(formatReport)에는 이름·이메일을 넣지 않는다(행 번호·건수·오류 유형만).

const { ROLE_BY_SOURCE_LABEL } = require('./permissions');
const { HQ_TEAMS, withTransaction, nowIso } = require('./db');

const COL = Object.freeze({
  name: '이름',
  email: '회사 이메일(로그인 계정)',
  team: '소속팀',
  role: '앱 역할',
  active: '사용 여부',
});
const REQUIRED_COLUMNS = [COL.name, COL.email, COL.team, COL.role];
const ACTIVE_VALUES = Object.freeze({ 사용: 1, 중지: 0 });
const CFO_TEAM_LABEL = 'CFO';
// 명단 소속팀 별칭 -> 정식 팀명. 별칭은 이 표에만 둔다.
const TEAM_NAME_ALIASES = Object.freeze({ 경영기획팀: '기획팀' });
// 명단에 나올 수 있지만 앱이 지원하지 않는 역할
const UNSUPPORTED_ROLE_LABELS = Object.freeze(['타 부서']);
const EMAIL_RE = /^[^\s@<>()\[\],;:"]+@[^\s@<>()\[\],;:"]+\.[^\s@<>()\[\],;:"]+$/;

const ERROR_LABELS = Object.freeze({
  TABLE_NOT_FOUND: '필수 열(이름, 회사 이메일(로그인 계정), 소속팀, 앱 역할)을 가진 표가 없음',
  MISSING_COLUMN: '필수 열 누락',
  AMBIGUOUS_TABLE: '필수 열을 가진 표가 둘 이상',
  ROW_FORMAT: '행의 칸 수가 머리글과 다름',
  REQUIRED_MISSING: '필수값 누락',
  INVALID_EMAIL: '이메일 형식 오류',
  DUPLICATE_EMAIL: '이메일 중복(대소문자 무시)',
  INVALID_ROLE: '앱 역할 값 오류(팀원/팀장/CFO)',
  UNSUPPORTED_ROLE: '지원하지 않는 앱 역할(타 부서 계정은 만들지 않음)',
  UNKNOWN_TEAM: '알 수 없는 소속팀(팀원·팀장은 기획팀/재무팀/준법팀, 별칭 경영기획팀)',
  INVALID_TEAM_FOR_ROLE: '역할과 소속팀 불일치',
  INVALID_ACTIVE_VALUE: '사용 여부 값 오류(사용/중지)',
});

const normHeader = (s) => s.replace(/\s+/g, ' ').trim();

/** 명단 소속팀 값을 정식 팀명으로 바꾼다(별칭 표에 없으면 그대로). */
function canonicalTeamName(team) {
  return Object.prototype.hasOwnProperty.call(TEAM_NAME_ALIASES, team) ? TEAM_NAME_ALIASES[team] : team;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparatorRow = (cells) => cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));

/** Markdown 텍스트에서 표 목록을 찾는다. line은 1부터 시작하는 파일 행 번호. */
function findTables(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim().startsWith('|') && i + 1 < lines.length && isSeparatorRow(splitRow(lines[i + 1]))) {
      const header = splitRow(lines[i]).map(normHeader);
      const headerLine = i + 1;
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push({ line: i + 1, cells: splitRow(lines[i]) });
        i++;
      }
      tables.push({ headerLine, header, rows });
    } else {
      i++;
    }
  }
  return tables;
}

/**
 * 명단 텍스트를 검증한다. DB를 건드리지 않는다.
 * 반환: { ok, hasActiveColumn, headerLine, totalRows, rows, errors, counts }
 */
function parseRoster(text) {
  const errors = [];
  const result = {
    ok: false,
    hasActiveColumn: false,
    headerLine: null,
    totalRows: 0,
    rows: [],
    // 표에 적힌 모든 이메일(소문자, 검증 오류 행 포함). "명단에 없는 기존 계정" 비교용이며 출력하지 않는다.
    listedEmails: new Set(),
    errors,
    counts: { byRole: {}, active: 0, inactive: 0 },
  };

  const tables = findTables(String(text || ''));
  const full = tables.filter((t) => REQUIRED_COLUMNS.every((c) => t.header.includes(c)));
  if (full.length === 0) {
    const partial = tables.filter((t) => REQUIRED_COLUMNS.some((c) => t.header.includes(c)));
    if (partial.length > 0) {
      const t = partial[0];
      for (const c of REQUIRED_COLUMNS) {
        if (!t.header.includes(c)) errors.push({ line: t.headerLine, type: 'MISSING_COLUMN', column: c });
      }
    } else {
      errors.push({ line: null, type: 'TABLE_NOT_FOUND' });
    }
    return result;
  }
  if (full.length > 1) {
    for (const t of full) errors.push({ line: t.headerLine, type: 'AMBIGUOUS_TABLE' });
    return result;
  }

  const table = full[0];
  result.headerLine = table.headerLine;
  const idx = {
    name: table.header.indexOf(COL.name),
    email: table.header.indexOf(COL.email),
    team: table.header.indexOf(COL.team),
    role: table.header.indexOf(COL.role),
    active: table.header.indexOf(COL.active),
  };
  result.hasActiveColumn = idx.active >= 0;

  const hqTeamByName = new Map(HQ_TEAMS.map((t) => [t.team_name, t.team_id]));
  const seenEmail = new Map(); // lower(email) -> 최초 행 번호

  for (const { line, cells } of table.rows) {
    if (cells.every((c) => c === '')) continue; // 빈 행 무시
    result.totalRows++;
    const rawEmail = cells[idx.email];
    if (rawEmail) result.listedEmails.add(rawEmail.trim().toLowerCase());
    if (cells.length !== table.header.length) {
      errors.push({ line, type: 'ROW_FORMAT' });
      continue;
    }
    const rowErrors = [];
    const name = cells[idx.name];
    const email = cells[idx.email];
    const team = cells[idx.team];
    const roleLabel = cells[idx.role];
    const activeLabel = idx.active >= 0 ? cells[idx.active] : null;

    for (const [key, col] of [['name', COL.name], ['email', COL.email], ['team', COL.team], ['role', COL.role]]) {
      if (!cells[idx[key]]) rowErrors.push({ line, type: 'REQUIRED_MISSING', column: col });
    }
    if (idx.active >= 0 && !activeLabel) rowErrors.push({ line, type: 'REQUIRED_MISSING', column: COL.active });

    if (email) {
      if (!EMAIL_RE.test(email)) {
        rowErrors.push({ line, type: 'INVALID_EMAIL' });
      } else {
        const key = email.toLowerCase();
        if (seenEmail.has(key)) rowErrors.push({ line, type: 'DUPLICATE_EMAIL', firstLine: seenEmail.get(key) });
        else seenEmail.set(key, line);
      }
    }

    let role = null;
    if (roleLabel) {
      if (UNSUPPORTED_ROLE_LABELS.includes(roleLabel)) rowErrors.push({ line, type: 'UNSUPPORTED_ROLE' });
      else if (Object.prototype.hasOwnProperty.call(ROLE_BY_SOURCE_LABEL, roleLabel)) role = ROLE_BY_SOURCE_LABEL[roleLabel];
      else rowErrors.push({ line, type: 'INVALID_ROLE' });
    }

    let teamId = null;
    let aliasMapped = false;
    if (role && team) {
      if (role === 'member' || role === 'leader') {
        const canonical = canonicalTeamName(team);
        if (hqTeamByName.has(canonical)) {
          teamId = hqTeamByName.get(canonical);
          aliasMapped = canonical !== team;
        }
        else if (team === CFO_TEAM_LABEL) rowErrors.push({ line, type: 'INVALID_TEAM_FOR_ROLE' });
        else rowErrors.push({ line, type: 'UNKNOWN_TEAM' });
      } else if (role === 'cfo') {
        if (team !== CFO_TEAM_LABEL) rowErrors.push({ line, type: 'INVALID_TEAM_FOR_ROLE' });
      }
    }

    // `사용 여부` 열이 없으면 명단에 있는 계정은 사용(1)
    let isActive = idx.active >= 0 ? null : 1;
    if (idx.active >= 0 && activeLabel) {
      if (Object.prototype.hasOwnProperty.call(ACTIVE_VALUES, activeLabel)) isActive = ACTIVE_VALUES[activeLabel];
      else rowErrors.push({ line, type: 'INVALID_ACTIVE_VALUE' });
    }

    if (rowErrors.length) {
      errors.push(...rowErrors);
      continue;
    }
    result.rows.push({ line, display_name: name, email, role, team_id: teamId, is_active: isActive, alias_mapped: aliasMapped });
    result.counts.byRole[role] = (result.counts.byRole[role] || 0) + 1;
    if (isActive === 1) result.counts.active++;
    if (isActive === 0) result.counts.inactive++;
  }

  result.ok = errors.length === 0;
  return result;
}

/**
 * DB에 있지만 명단 표에 이메일이 없는 계정. 명단 표를 찾지 못했으면 비교할 수 없으므로 null.
 * 반환: { active: [user_id…](중지 대상), inactive: [user_id…](이미 중지) } 각 오름차순.
 */
function findMissingAccounts(db, parsed) {
  if (parsed.headerLine == null) return null;
  const listed = parsed.listedEmails || new Set();
  const out = { active: [], inactive: [] };
  for (const u of db.prepare('SELECT user_id, email, is_active FROM users ORDER BY user_id').all()) {
    if (listed.has(String(u.email).trim().toLowerCase())) continue;
    (u.is_active === 1 ? out.active : out.inactive).push(u.user_id);
  }
  return out;
}

/**
 * 검증 결과를 DB에 반영한다(email 기준 upsert, 같은 email은 같은 user_id 유지).
 * 명단에 없는 사용 중 계정은 is_active=0으로 바꾼다(계정·과거 기록은 유지).
 * 중지할 때 세션은 지우지 않는다: 인증 미들웨어(app.js requireAuth)가 매 요청 users.is_active를 DB에서 다시 읽어
 * 중지 계정의 첫 요청에 403 ACCOUNT_INACTIVE를 돌려주며 그때 세션을 삭제한다(이후 401). stage1_spec R-06, stage7_spec X-06.
 * 반대로 중지 → 사용으로 복구할 때는 남아 있던 이전 세션을 삭제한다(중지 전 세션이 되살아나지 않게).
 * 검증 오류가 하나라도 있으면 아무것도 쓰지 않는다.
 */
function applyRoster(db, parsed) {
  if (!parsed.ok) return { written: false, reason: 'VALIDATION_FAILED' };

  const find = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE');
  const insert = db.prepare(
    `INSERT INTO users(email, display_name, team_id, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const update = db.prepare(
    `UPDATE users SET email = ?, display_name = ?, team_id = ?, role = ?, is_active = ?, updated_at = ?
     WHERE user_id = ?`
  );
  const deactivate = db.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE user_id = ? AND is_active = 1');
  const deleteSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const stats = {
    written: true,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    deactivated_user_ids: [],
    already_inactive_missing_user_ids: [],
  };
  withTransaction(db, () => {
    const ts = nowIso();
    for (const r of parsed.rows) {
      const cur = find.get(r.email);
      if (!cur) {
        insert.run(r.email, r.display_name, r.team_id, r.role, r.is_active, ts, ts);
        stats.inserted++;
        continue;
      }
      const same =
        cur.email === r.email &&
        cur.display_name === r.display_name &&
        cur.team_id === r.team_id &&
        cur.role === r.role &&
        cur.is_active === r.is_active;
      if (same) {
        stats.unchanged++;
      } else {
        update.run(r.email, r.display_name, r.team_id, r.role, r.is_active, ts, cur.user_id);
        if (cur.is_active === 0 && r.is_active === 1) deleteSessions.run(cur.user_id);
        stats.updated++;
      }
    }
    // 명단에 없는 계정: 삭제하지 않고 중지(과거 기록 유지). 세션은 미들웨어가 첫 요청에 403과 함께 삭제
    const missing = findMissingAccounts(db, parsed);
    for (const id of missing.active) deactivate.run(ts, id);
    stats.deactivated_user_ids = missing.active;
    stats.already_inactive_missing_user_ids = missing.inactive;
  });
  return stats;
}

const idList = (ids) => (ids.length ? `: user_id ${ids.join(', ')}` : '');

/** 반영 후 보고 줄. 건수·user_id만 출력한다. */
function formatDeactivated(applied) {
  const lines = [`명단에 없어 중지한 계정 ${applied.deactivated_user_ids.length}건${idList(applied.deactivated_user_ids)}`];
  const already = applied.already_inactive_missing_user_ids || [];
  if (already.length) lines.push(`명단에 없고 이미 중지 상태인 계정 ${already.length}건${idList(already)}`);
  return lines.join('\n');
}

/** 반영하지 않았을 때(dry-run·검증 실패) 보고 줄. 건수·user_id만 출력한다. */
function formatPlanned(missing) {
  if (missing === null) return '명단에 없는 계정: 비교 생략(명단 표를 찾지 못함)';
  const lines = [`명단에 없어 중지 예정 ${missing.active.length}건${idList(missing.active)}`];
  if (missing.inactive.length) lines.push(`명단에 없고 이미 중지 상태인 계정 ${missing.inactive.length}건${idList(missing.inactive)}`);
  return lines.join('\n');
}

/** 사람이 읽는 검증 보고서. 이름·이메일·셀 값은 출력하지 않는다. */
function formatReport(parsed, applyResult) {
  const out = [];
  out.push(`표 머리글 행: ${parsed.headerLine ?? '-'}`);
  out.push(`데이터 행: ${parsed.totalRows}건, 유효: ${parsed.rows.length}건, 오류: ${parsed.errors.length}건`);
  const roleCounts = ['member', 'leader', 'cfo'].map((r) => `${r} ${parsed.counts.byRole[r] || 0}`).join(', ');
  out.push(`유효 행 역할별: ${roleCounts}`);
  out.push(
    `사용 여부 열: ${parsed.hasActiveColumn ? '있음' : '없음(명단 포함 계정은 사용)'} (사용 ${parsed.counts.active}, 중지 ${parsed.counts.inactive})`
  );

  if (parsed.errors.length) {
    const byType = new Map();
    for (const e of parsed.errors) {
      if (!byType.has(e.type)) byType.set(e.type, []);
      byType.get(e.type).push(e);
    }
    out.push('오류 유형별:');
    for (const [type, list] of byType) {
      const where = list
        .map((e) => {
          let s = e.line == null ? '-' : `${e.line}행`;
          if (e.column) s += `(${e.column})`;
          if (e.firstLine) s += `(최초 ${e.firstLine}행)`;
          return s;
        })
        .join(', ');
      out.push(`  - ${type} ${ERROR_LABELS[type] || ''}: ${list.length}건 [${where}]`);
    }
  }

  if (applyResult) {
    if (applyResult.written) {
      out.push(`DB 반영: 추가 ${applyResult.inserted}, 변경 ${applyResult.updated}, 동일 ${applyResult.unchanged}`);
      out.push(formatDeactivated(applyResult));
    } else {
      if (applyResult.reason === 'VALIDATION_FAILED') out.push('DB 반영 안 함: 검증 오류가 있어 전체 미반영');
      else if (applyResult.reason === 'DRY_RUN') out.push('DB 반영 안 함: 검증만 수행(dry-run)');
      if (applyResult.missingNote) out.push(applyResult.missingNote);
      else if (applyResult.missing !== undefined) out.push(formatPlanned(applyResult.missing));
    }
  }
  return out.join('\n');
}

/**
 * 유효 행 요약 건수(import:check 보고용). 이름·이메일은 반환하지 않는다.
 * byTeam: 정식 팀명(기획팀·재무팀·준법팀) + CFO 별 건수, aliasMapped: 별칭(예: 경영기획팀)으로 매핑된 행 수,
 * duplicateNames: 이름(NFC·앞뒤 공백 제거)이 같은 행이 2행 이상인 이름의 개수(names)와 그 행 수(rows).
 */
function rosterSummaryCounts(parsed) {
  const byTeam = {};
  for (const t of HQ_TEAMS) byTeam[t.team_name] = 0;
  byTeam[CFO_TEAM_LABEL] = 0;
  const teamNameById = new Map(HQ_TEAMS.map((t) => [t.team_id, t.team_name]));
  let aliasMapped = 0;
  const nameCounts = new Map();
  for (const r of parsed.rows) {
    const label = r.role === 'cfo' ? CFO_TEAM_LABEL : teamNameById.get(r.team_id);
    if (label) byTeam[label] = (byTeam[label] || 0) + 1;
    if (r.alias_mapped) aliasMapped++;
    const key = String(r.display_name).normalize('NFC').trim();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const dups = [...nameCounts.values()].filter((n) => n >= 2);
  return { byTeam, aliasMapped, duplicateNames: { names: dups.length, rows: dups.reduce((a, b) => a + b, 0) } };
}

/** rosterSummaryCounts 결과를 줄 단위 문자열로(건수만). */
function formatSummaryCounts(summary) {
  const teams = Object.entries(summary.byTeam).map(([k, v]) => `${k} ${v}`).join(', ');
  const aliases = Object.entries(TEAM_NAME_ALIASES).map(([a, c]) => `${a}→${c}`).join(', ');
  return [
    `유효 행 팀별: ${teams}`,
    `별칭 매핑(${aliases}) 행: ${summary.aliasMapped}건`,
    `같은 이름(NFC·앞뒤 공백 제거 기준) 2행 이상: 이름 ${summary.duplicateNames.names}개, 해당 행 ${summary.duplicateNames.rows}건`,
  ].join('\n');
}

/** 로컬(dev) 반영 허용 도메인. 가상 계정 명단(data/virtual_employees.md)은 모두 이 도메인이다. */
const VIRTUAL_EMAIL_DOMAIN = '@example.com';

/** 유효 행 중 가상 계정(@example.com)이 아닌 행 수. dev 반영 차단에 쓴다(값은 반환하지 않음). */
function nonVirtualRowCount(parsed) {
  return parsed.rows.filter((r) => !String(r.email).trim().toLowerCase().endsWith(VIRTUAL_EMAIL_DOMAIN)).length;
}

module.exports = {
  rosterSummaryCounts,
  formatSummaryCounts,
  VIRTUAL_EMAIL_DOMAIN,
  nonVirtualRowCount,
  COL,
  REQUIRED_COLUMNS,
  ERROR_LABELS,
  TEAM_NAME_ALIASES,
  canonicalTeamName,
  findTables,
  parseRoster,
  applyRoster,
  findMissingAccounts,
  formatDeactivated,
  formatPlanned,
  formatReport,
};
