// 6단계 API 독립 검증 (qa-reviewer) — 월간 일정과 반복 회차. 실행: node qa/stage6_api.mjs
// 기준: docs/api_contract_stage6.md A~D절 + F절(F1~F14, 우선. F14 = D6-01 수정 후 형식 오류 코드, 2026-11-26 재검증 추가), docs/stage6_spec.md(R1~R14·M1~M6·세트 E·4.4·권한표·S6-01~92), PRD 6·7단계(C01~C04, P01·P03·U01).
// - 서버 A: PORT 3200, DB qa/out/s6_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00
// - 서버 B: PORT 3201(같은 DB, 다른 프로세스) — 프로세스 간 동시 수정
// - 서버 C: PORT 3202(같은 DB) — FAKE_NOW 별 기본 월(KST)
// - 마이그레이션: qa/out/s6_v7src/*(5단계 코드가 만든 v7 DB 사본) → qa/out/s6_mig*.db 복사, PORT 3203~3205
// - 중지 계정: 저장소 밖(OS 임시 폴더) 가상 명단 사본 → `npm run seed -- <사본>`(DB_PATH=qa/out/s6_api.db)
// - 3000 dev 서버: 읽기 위주 스모크(QA6 접두어 일정 1건 등록 후 소프트 삭제), data/app.db는 읽기 전용으로 v8·기존 업무 확인
// - 가상 계정만. 제품 코드는 수정하지 않는다. 결과 qa/out/s6_api_results.json, 권한 대조표 qa/out/s6_api_matrix.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, OUT, rmDb, startServer, raw, tokenFrom, Results } from './lib.mjs';

const R = new Results();
for (const k of ['DB_PATH', 'PORT', 'FAKE_NOW', 'SEED_FILE', 'AUTH_MODE', 'HOST', 'SESSION_TTL_HOURS', 'COOKIE_SECURE']) delete process.env[k];
const DB = path.join(OUT, 's6_api.db');
rmDb(DB);
const BASE_ENV = { HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev' };
const FN = '2026-11-24T10:00:00+09:00';
const srv = await startServer({ ...BASE_ENV, PORT: '3200', FAKE_NOW: FN });
const B = srv.base;
const srv2 = await startServer({ ...BASE_ENV, PORT: '3201', FAKE_NOW: FN });
const B2 = srv2.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const L = (a) => a.email.split('@')[0];
const U = Object.fromEntries(acc.map((a) => [L(a), a.user_id]));
const NAME = Object.fromEntries(acc.map((a) => [L(a), a.display_name]));
const ACTIVE = ['fin.member', 'fin.member2', 'gildong.fin', 'fin.leader', 'plan.member', 'gildong.plan', 'plan.leader', 'law.member', 'law.leader', 'cfo'];
const C = {};
const login = async (l, base = B) => { const r = await raw(base, 'POST', '/api/dev/login', { body: { user_id: U[l] } }); const t = tokenFrom(r.setCookies); C[l] = t ? `ww_session=${t}` : null; return r; };
for (const l of ACTIVE) await login(l);
const call = (m, p, who, body, base = B) => raw(base, m, p, { headers: who ? { cookie: C[who] } : {}, body });
const sum = (r) => `${r.status} ${r.text.slice(0, 300)}`;
const err = (r, s, code) => r.status === s && r.json?.error?.code === code;
const hasKo = (s) => typeof s === 'string' && /[가-힣]/.test(s);
const fieldErr = (r, f) => r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && hasKo(r.json.error.fields?.[f]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const qdb = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const evRow = (id) => qdb('SELECT * FROM calendar_events WHERE event_id=?', id)[0];
const excRows = (id, all = false) => qdb(`SELECT * FROM calendar_event_exceptions WHERE event_id=? ${all ? '' : 'AND deleted_at IS NULL'} ORDER BY occurrence_date`, id);
const snap = (id) => JSON.stringify([evRow(id), excRows(id, true)]);

// ---- 독립 날짜 계산(서버 코드와 무관) ----
const D = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const S = (d) => new Date(d * 864e5).toISOString().slice(0, 10);
const addD = (s, n) => S(D(s) + n);
const months = (a, b) => { const out = []; let y = +a.slice(0, 4), m = +a.slice(5, 7); const ey = +b.slice(0, 4), em = +b.slice(5, 7); while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } } return out; };
const mRange = (m) => { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return [Date.UTC(y, mo - 1, 1) / 864e5, Date.UTC(y, mo, 1) / 864e5 - 1]; };
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// 정렬(계약 C절): 회차 시작일 → 종일 먼저 → 시작 시각 → event_id → occurrence_date
const cmp = (a, b) => (a.start_date !== b.start_date ? (a.start_date < b.start_date ? -1 : 1) : a.all_day !== b.all_day ? (a.all_day ? -1 : 1)
  : (a.start_time || '') !== (b.start_time || '') ? ((a.start_time || '') < (b.start_time || '') ? -1 : 1) : a.event_id !== b.event_id ? a.event_id - b.event_id : a.occurrence_date < b.occurrence_date ? -1 : a.occurrence_date > b.occurrence_date ? 1 : 0);
let sortChecked = 0; const sortBad = [];
const month = async (who, cal, m, base = B) => {
  const r = await call('GET', `/api/calendars/${cal}/events?month=${m}`, who, undefined, base);
  if (r.status === 200 && Array.isArray(r.json?.events)) {
    sortChecked++;
    const ev = r.json.events;
    for (let i = 1; i < ev.length; i++) if (cmp(ev[i - 1], ev[i]) > 0) { sortBad.push(`${cal} ${m} #${i}`); break; }
  }
  return r;
};
const occOf = async (id, m, cal = 'team-2', who = 'fin.member') => { const r = await month(who, cal, m); if (r.status !== 200) throw new Error('month ' + sum(r)); return r.json.events.filter((e) => e.event_id === id); };
const occDates = async (id, m, cal, who) => (await occOf(id, m, cal, who)).map((e) => e.occurrence_date);
const allOccDates = async (id, ms, cal = 'team-2') => { const out = []; for (const m of ms) out.push(...(await occDates(id, m, cal))); return out; };
const tryMk = (who, cal, body) => call('POST', `/api/calendars/${cal}/events`, who, body);
const mk = async (who, cal, body) => { const r = await tryMk(who, cal, body); if (r.status !== 201) throw new Error(`mk ${who} ${cal} ${sum(r)} body=${JSON.stringify(body)}`); return r.json; };
const getEv = (id, date, who = 'fin.member') => call('GET', `/api/events/${id}${date ? `?date=${date}` : ''}`, who);
const ver = async (id) => (await getEv(id)).json.version;
const patch = (who, id, body, base = B) => call('PATCH', `/api/events/${id}`, who, body, base);
const del = (who, id, q, base = B) => call('DELETE', `/api/events/${id}?${q}`, who, undefined, base);
const occPatch = async (who, id, date, fields) => patch(who, id, { version: await ver(id), scope: 'occurrence', occurrence_date: date, ...fields });
const occDel = async (who, id, date) => del(who, id, `version=${await ver(id)}&scope=occurrence&date=${date}`);
const allDay = (start, end = start, extra = {}) => ({ title: 'QA6 종일', all_day: true, start_date: start, end_date: end, ...extra });
const timed = (sd, st, ed, et, extra = {}) => ({ title: 'QA6 시간', all_day: false, start_date: sd, start_time: st, end_date: ed, end_time: et, ...extra });
const recur = (freq, end_type = 'never', v = {}) => ({ recurrence: { freq, end_type, until: null, count: null, ...v } });

const matrix = [];
const TMPD = fs.mkdtempSync(path.join(os.tmpdir(), 'ww_s6_'));
const ROSTER = fs.readFileSync(path.join(ROOT, 'data', 'virtual_employees.md'), 'utf8');
function npmSeed(file) {
  const env = { ...process.env, DB_PATH: DB }; delete env.SEED_FILE;
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'seed', ...(file ? ['--', file] : [])], { cwd: ROOT, env, encoding: 'utf8', shell: process.platform === 'win32' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const activateStopped = (t) => t.replace('| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 중지 |', '| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 사용 |');
const APPDB = path.join(ROOT, 'data', 'app.db');

try {
  // ================= B. 스키마 =================
  {
    const v = qdb("SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
    const ce = qdb('PRAGMA table_info(calendar_events)').map((c) => c.name);
    const cx = qdb('PRAGMA table_info(calendar_event_exceptions)').map((c) => c.name);
    const idx = qdb("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('calendar_events','calendar_event_exceptions') AND sql IS NOT NULL").map((x) => x.sql).join(' | ');
    const trg = qdb("SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('calendar_events','calendar_event_exceptions')").map((x) => x.sql).join(' | ');
    const needE = ['event_id', 'calendar_id', 'title', 'location', 'description', 'attendees', 'all_day', 'start_date', 'start_time', 'end_date', 'end_time', 'rec_freq', 'rec_end_type', 'rec_until', 'rec_count', 'version', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted_by', 'deleted_at'];
    const needX = ['exception_id', 'event_id', 'occurrence_date', 'kind', 'title', 'location', 'description', 'attendees', 'all_day', 'start_date', 'start_time', 'end_date', 'end_time', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted_by', 'deleted_at'];
    R.check('B', 'schema_version 8, calendar_events·calendar_event_exceptions 열(B절) 모두 존재', v === '8' && needE.every((c) => ce.includes(c)) && needX.every((c) => cx.includes(c)), `v=${v} missingE=${needE.filter((c) => !ce.includes(c))} missingX=${needX.filter((c) => !cx.includes(c))}`);
    R.check('B', '인덱스 (calendar_id, start_date) + 예외 부분 유니크 (event_id, occurrence_date) WHERE deleted_at IS NULL + created_by 불변 트리거', /calendar_id\s*,\s*start_date/.test(idx) && /UNIQUE[\s\S]*event_id\s*,\s*occurrence_date[\s\S]*WHERE\s+deleted_at\s+IS\s+NULL/i.test(idx) && /created_by/.test(trg) && /RAISE/i.test(trg), idx.slice(0, 300));
  }

  // ================= S6-03·S6-69·S6-05: 조회 =================
  {
    const exp = { member: { cfo: false, t: true }, leader: { cfo: false, t: true }, cfo: { cfo: true, t: false } };
    for (const [who, role] of [['fin.member', 'member'], ['plan.leader', 'leader'], ['cfo', 'cfo']]) {
      const r = await call('GET', '/api/calendars', who);
      const ce = Object.fromEntries((r.json?.calendars || []).map((c) => [c.calendar_id, c.can_edit]));
      R.check('S6-69', `${who}(${role}) GET /api/calendars can_edit: 팀 ${exp[role].t}·CFO ${exp[role].cfo}, 순서 CFO→기획→재무→준법, 기본 team-2`, r.status === 200 && same(r.json.calendars.map((c) => c.calendar_id), ['cfo', 'team-1', 'team-2', 'team-3']) && ce.cfo === exp[role].cfo && ['team-1', 'team-2', 'team-3'].every((k) => ce[k] === exp[role].t) && r.json.default_calendar_id === 'team-2', JSON.stringify(ce));
    }
    const r0 = await call('GET', '/api/calendars/team-2/events', 'fin.member');
    R.check('S6-02', 'month 생략 = FAKE_NOW(KST) 월 2026-11, range 11-01~11-30', r0.status === 200 && r0.json.month === '2026-11' && r0.json.range.start === '2026-11-01' && r0.json.range.end === '2026-11-30', sum(r0));
    for (const [q, st, code] of [['month=2026-13', 400, 'BAD_REQUEST'], ['month=2026-1', 400, 'BAD_REQUEST'], ['month=2026-11&month=2026-12', 400, 'BAD_REQUEST'], ['month=abcd-ef', 400, 'BAD_REQUEST'], ['month=2026-00', 400, 'BAD_REQUEST']]) {
      const r = await call('GET', `/api/calendars/team-2/events?${q}`, 'fin.member');
      R.check('S6-05', `events ?${q} → ${st}`, r.status === st && r.json?.error?.code === code, sum(r));
    }
    for (const cid of ['team-9', 'abc', 'team-0', 'CFO']) {
      const r = await call('GET', `/api/calendars/${cid}/events?month=2026-11`, 'fin.member');
      R.check('S6-05', `없는 캘린더 ${cid} → 404 CALENDAR_NOT_FOUND`, err(r, 404, 'CALENDAR_NOT_FOUND'), sum(r));
    }
    for (const p of ['/api/events/abc', '/api/events/0', '/api/events/999999', '/api/events/1.5']) {
      const r = await call('GET', p, 'fin.member');
      R.check('S6-05', `GET ${p} → 404 EVENT_NOT_FOUND`, err(r, 404, 'EVENT_NOT_FOUND'), sum(r));
    }
  }

  // ================= 3.1 반복 회차 R1~R14 =================
  const RC = [
    ['R1', '2027-01-31', 'monthly', { end_type: 'count', count: 4 }, months('2027-01', '2027-08'), ['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31'], ['2027-02-28', '2027-08-31', '2027-09-30'], '매월 31일 · 4회'],
    ['R2', '2027-01-31', 'monthly', { end_type: 'until', until: '2027-06-30' }, months('2027-01', '2027-08'), ['2027-01-31', '2027-03-31', '2027-05-31'], ['2027-06-30', '2027-07-31'], '매월 31일 · 2027-06-30까지'],
    ['R4', '2027-01-30', 'monthly', { end_type: 'count', count: 3 }, months('2027-01', '2027-07'), ['2027-01-30', '2027-03-30', '2027-04-30'], ['2027-02-28', '2027-05-30'], '매월 30일 · 3회'],
    ['R5', '2027-01-29', 'monthly', { end_type: 'count', count: 3 }, months('2027-01', '2027-07'), ['2027-01-29', '2027-03-29', '2027-04-29'], ['2027-02-28', '2027-05-29'], '매월 29일 · 3회'],
    ['R6', '2028-01-29', 'monthly', { end_type: 'count', count: 3 }, months('2028-01', '2028-06'), ['2028-01-29', '2028-02-29', '2028-03-29'], ['2028-04-29'], '매월 29일 · 3회'],
    ['R7', '2027-12-29', 'monthly', { end_type: 'count', count: 3 }, months('2027-12', '2028-05'), ['2027-12-29', '2028-01-29', '2028-02-29'], ['2028-03-29'], '매월 29일 · 3회'],
    ['R8', '2026-11-27', 'weekly', { end_type: 'until', until: '2026-12-25' }, months('2026-11', '2027-01'), ['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25'], ['2027-01-01', '2026-11-28'], '매주 금요일 · 2026-12-25까지'],
    ['R9', '2026-11-27', 'weekly', { end_type: 'until', until: '2026-12-24' }, months('2026-11', '2027-01'), ['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18'], ['2026-12-25'], '매주 금요일 · 2026-12-24까지'],
    ['R10', '2026-11-27', 'weekly', { end_type: 'count', count: 3 }, months('2026-11', '2027-01'), ['2026-11-27', '2026-12-04', '2026-12-11'], ['2026-12-18'], '매주 금요일 · 3회'],
  ];
  for (const [id, start, freq, end, ms, expOcc, notOcc, label] of RC) {
    const e = await mk('fin.member', 'team-2', allDay(start, start, { title: `QA6 ${id}`, ...recur(freq, end.end_type, end) }));
    const got = await allOccDates(e.event_id, ms);
    const perMonth = {}; for (const m of ms) perMonth[m] = got.filter((d) => d.startsWith(m)).length;
    R.check(id, `${start} ${freq} ${JSON.stringify(end)} → 회차 ${expOcc.join(',')} (조회 ${ms[0]}~${ms.at(-1)}, 월별 ${JSON.stringify(perMonth)})`, same(got, expOcc), `got=${got.join(',')}`);
    const okDates = [];
    for (const d of expOcc) { const r = await getEv(e.event_id, d); if (!(r.status === 200 && r.json.occurrence?.occurrence_date === d && r.json.occurrence.start_date === d)) okDates.push(`${d}:${r.status}`); }
    const badNot = [];
    for (const d of notOcc) { const r = await getEv(e.event_id, d); if (!err(r, 404, 'OCCURRENCE_NOT_FOUND')) badNot.push(`${d}:${r.status}`); }
    R.check(id, `GET ?date=회차 200(occurrence 값), 비회차 ${notOcc.join(',')} 404 OCCURRENCE_NOT_FOUND`, okDates.length === 0 && badNot.length === 0, `${okDates} ${badNot}`);
    const lb = e.recurrence?.label || '';
    const skipNote = freq === 'monthly' && +start.slice(8) >= 29;
    R.check(id, `recurrence.label '${label}'${skipNote ? ' + 건너뜀 안내' : ''}`, lb.startsWith(label) && (!skipNote || /건너뜀/.test(lb)), lb);
  }
  // R3 + 먼 미래(2031-03)
  {
    const e = await mk('fin.member', 'team-2', allDay('2027-01-31', '2027-01-31', { title: 'QA6 R3', ...recur('monthly') }));
    const c = {}; for (const m of ['2027-02', '2027-04', '2027-06', '2027-03', '2031-02', '2031-03', '2031-04', '2099-12']) c[m] = await occDates(e.event_id, m);
    R.check('R3', '2027-01-31 매월 종료 없음 → 2027-02·04·06 0건(빈 목록 200), 2027-03 = 03-31', c['2027-02'].length === 0 && c['2027-04'].length === 0 && c['2027-06'].length === 0 && same(c['2027-03'], ['2027-03-31']), JSON.stringify(c));
    R.check('R3', '종료 없음 먼 미래: 2031-03 = 2031-03-31, 2031-02·04 0건, 2099-12 = 2099-12-31', same(c['2031-03'], ['2031-03-31']) && !c['2031-02'].length && !c['2031-04'].length && same(c['2099-12'], ['2099-12-31']), JSON.stringify(c));
    R.check('R3', 'label 매월 31일 · 종료 없음 (해당 날짜가 없는 달은 건너뜀)', /^매월 31일 · 종료 없음/.test(e.recurrence.label) && /건너뜀/.test(e.recurrence.label), e.recurrence.label);
  }
  // R11: 횟수 5 + 12-11 개별 삭제 → 4회, 2027-01-01 생기지 않음
  {
    const e = await mk('fin.member', 'team-2', allDay('2026-11-27', '2026-11-27', { title: 'QA6 R11', ...recur('weekly', 'count', { count: 5 }) }));
    const d = await occDel('fin.member', e.event_id, '2026-12-11');
    const got = await allOccDates(e.event_id, months('2026-11', '2027-02'));
    const g1 = await getEv(e.event_id, '2027-01-01'); const g2 = await getEv(e.event_id, '2026-12-11');
    R.check('R11', '매주 금 횟수 5 → 12-11 이 일정만 삭제 204 → 표시 11-27,12-04,12-18,12-25 (개별 삭제 회차 횟수 산입, 2027-01-01 없음)', d.status === 204 && same(got, ['2026-11-27', '2026-12-04', '2026-12-18', '2026-12-25']) && err(g1, 404, 'OCCURRENCE_NOT_FOUND') && err(g2, 404, 'OCCURRENCE_NOT_FOUND'), `${d.status} ${got} g1=${g1.status} g2=${g2.status}`);
    const again = await occDel('fin.member', e.event_id, '2026-12-11');
    R.check('C6-12', '이미 cancelled 회차 재삭제 → 404 OCCURRENCE_NOT_FOUND', err(again, 404, 'OCCURRENCE_NOT_FOUND'), sum(again));
  }
  // R12
  {
    const e = await mk('fin.member', 'team-2', timed('2026-11-27', '10:00', '2026-11-27', '11:00', { title: 'QA6 R12', ...recur('weekly') }));
    const got = await occDates(e.event_id, '2027-01');
    R.check('R12', '2026-11-27 매주 종료 없음 → 2027-01 = 01-01,01-08,01-15,01-22,01-29', same(got, ['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22', '2027-01-29']), got.join(','));
  }
  // R13 + 응답 시간
  let r13id;
  {
    const e = await mk('fin.member', 'team-1', allDay('2026-11-01', '2026-11-01', { title: 'QA6 R13', ...recur('daily') }));
    r13id = e.event_id;
    const exp = Array.from({ length: 30 }, (_, i) => `2031-11-${String(i + 1).padStart(2, '0')}`);
    const got = await occDates(e.event_id, '2031-11', 'team-1');
    const tm = async (m) => { const ts = []; for (let i = 0; i < 7; i++) { const t = performance.now(); await month('fin.member', 'team-1', m); ts.push(performance.now() - t); } ts.sort((a, b) => a - b); return ts[3]; };
    const t26 = await tm('2026-11'); const t31 = await tm('2031-11'); const t9999 = await tm('9999-12');
    const g9999 = await occDates(e.event_id, '9999-12', 'team-1');
    R.check('R13', '2026-11-01 매일 종료 없음 → 2031-11 30건(11-01~11-30), 9999-12 31건', same(got, exp) && g9999.length === 31, `n=${got.length} 9999=${g9999.length}`);
    R.check('R13/C6-09', `응답 시간(중앙값): 2026-11 ${t26.toFixed(1)}ms · 2031-11 ${t31.toFixed(1)}ms · 9999-12 ${t9999.toFixed(1)}ms — 먼 미래도 큰 차이 없음(≤ 2026-11×5 + 30ms)`, t31 <= t26 * 5 + 30 && t9999 <= t26 * 5 + 30, '');
  }
  // R14
  {
    const e = await mk('fin.member', 'team-2', allDay('2026-11-27', '2026-11-27', { title: 'QA6 R14', ...recur('daily', 'count', { count: 500 }) }));
    const got = await occDates(e.event_id, '2028-04');
    const last = addD('2026-11-27', 499);
    const g1 = await getEv(e.event_id, '2028-04-09'); const g2 = await getEv(e.event_id, '2028-04-10');
    R.check('R14', `매일 횟수 500 → 마지막 회차 2028-04-09(독립 계산 ${last}), 2028-04 = 04-01~04-09 9건, ?date=04-10 404`, last === '2028-04-09' && got.length === 9 && got.at(-1) === '2028-04-09' && g1.status === 200 && err(g2, 404, 'OCCURRENCE_NOT_FOUND'), `${got.length} ${got.at(-1)} ${g1.status} ${g2.status}`);
  }

  // ================= 3.2 월 경계 M1~M6 + F5 + F4 =================
  {
    const m1 = await mk('fin.member', 'team-2', allDay('2026-11-30', '2026-12-02', { title: 'QA6 M1' }));
    const n = await occOf(m1.event_id, '2026-11'); const d = await occOf(m1.event_id, '2026-12'); const j = await occOf(m1.event_id, '2027-01');
    R.check('M1', '종일 11-30~12-02 → 11월·12월 응답 모두 같은 event_id·occurrence 2026-11-30(start 11-30, end 12-02), 1월 없음', n.length === 1 && d.length === 1 && j.length === 0 && n[0].occurrence_date === '2026-11-30' && d[0].occurrence_date === '2026-11-30' && d[0].end_date === '2026-12-02', JSON.stringify([n, d]));
    const m2r = await tryMk('fin.member', 'team-2', timed('2026-11-30', '23:00', '2026-12-01', '01:00', { title: 'QA6 M2' }));
    const m2n = m2r.status === 201 ? await occOf(m2r.json.event_id, '2026-11') : []; const m2d = m2r.status === 201 ? await occOf(m2r.json.event_id, '2026-12') : [];
    R.check('M2/F1', '시간 11-30 23:00 ~ 12-01 01:00 → 201(날짜+시각 결합 비교), 11월·12월 모두 포함', m2r.status === 201 && m2n.length === 1 && m2d.length === 1, `${m2r.status} ${m2n.length} ${m2d.length}`);
    const m3 = await mk('fin.member', 'team-2', timed('2026-11-30', '22:00', '2026-12-01', '00:00', { title: 'QA6 M3' }));
    R.check('M3/F5', '시간 22:00 ~ 익일 00:00 → 11월 포함, 12월 응답 미포함(종료 시각 배타)', (await occOf(m3.event_id, '2026-11')).length === 1 && (await occOf(m3.event_id, '2026-12')).length === 0, '');
    const m3b = await mk('fin.member', 'team-2', timed('2026-11-29', '10:00', '2026-12-01', '00:00', { title: 'QA6 M3b' }));
    R.check('F5', '반복 없음 11-29 10:00 ~ 12-01 00:00 → 12월 미포함', (await occOf(m3b.event_id, '2026-12')).length === 0 && (await occOf(m3b.event_id, '2026-11')).length === 1, '');
    const m3c = await mk('fin.member', 'team-2', timed('2026-11-30', '22:00', '2026-12-01', '00:00', { title: 'QA6 M3c', ...recur('weekly', 'count', { count: 3 }) }));
    const m3cD = await occDates(m3c.event_id, '2026-12');
    R.check('F5', '반복(매주 월 22:00~익일 00:00, 3회) → 12월 = 12-07·12-14만(11-30 회차 제외)', same(m3cD, ['2026-12-07', '2026-12-14']), m3cD.join(','));
    const m3d = await mk('fin.member', 'team-2', timed('2026-12-31', '23:00', '2027-01-01', '00:01', { title: 'QA6 M3d' }));
    R.check('F5', '대조: 12-31 23:00 ~ 01-01 00:01 → 2027-01 포함', (await occOf(m3d.event_id, '2027-01')).length === 1, '');

    const m4 = await mk('fin.member', 'team-2', allDay('2026-10-30', '2026-11-01', { title: 'QA6 M4', ...recur('weekly') }));
    const m4o = await occDates(m4.event_id, '2026-10'); const m4n = await occDates(m4.event_id, '2026-11'); const m4d = await occDates(m4.event_id, '2026-12');
    R.check('M4/F4', '매주 금 종일 3일(10-30~11-01) → 11월 = 10-30,11-06,11-13,11-20,11-27 / 12월 = 12-04,12-11,12-18,12-25(11-27 미포함) / 10월 = 10-30', same(m4n, ['2026-10-30', '2026-11-06', '2026-11-13', '2026-11-20', '2026-11-27']) && same(m4d, ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']) && same(m4o, ['2026-10-30']), `${m4o}|${m4n}|${m4d}`);
    const m5 = await mk('fin.member', 'team-2', allDay('2027-01-31', '2027-02-01', { title: 'QA6 M5', ...recur('monthly') }));
    const m5x = {}; for (const m of ['2027-02', '2027-03', '2027-04', '2027-06']) m5x[m] = await occOf(m5.event_id, m);
    R.check('M5', '매월 31일 종일 2일 → 2027-02 = occ 01-31(02/01 칸), 2027-04 = occ 03-31(04/01 칸), 4월 자체 회차 없음, 2027-06 = occ 05-31', same(m5x['2027-02'].map((e) => e.occurrence_date), ['2027-01-31']) && same(m5x['2027-04'].map((e) => e.occurrence_date), ['2027-03-31']) && m5x['2027-04'][0].end_date === '2027-04-01' && same(m5x['2027-03'].map((e) => e.occurrence_date), ['2027-03-31']) && same(m5x['2027-06'].map((e) => e.occurrence_date), ['2027-05-31']), JSON.stringify(Object.fromEntries(Object.entries(m5x).map(([k, v]) => [k, v.map((e) => e.occurrence_date)]))));
    const m6 = await mk('fin.member', 'team-2', timed('2027-01-31', '23:00', '2027-02-01', '01:00', { title: 'QA6 M6', ...recur('weekly') }));
    const m6j = await occDates(m6.event_id, '2027-01'); const m6f = await occOf(m6.event_id, '2027-02');
    R.check('M6', '매주 일 23:00~익일 01:00 → 2027-01 = 01-31, 2027-02 = 01-31(end 02-01 01:00),02-07,02-14,02-21,02-28', same(m6j, ['2027-01-31']) && same(m6f.map((e) => e.occurrence_date), ['2027-01-31', '2027-02-07', '2027-02-14', '2027-02-21', '2027-02-28']) && m6f[0].end_date === '2027-02-01' && m6f[0].end_time === '01:00', m6f.map((e) => `${e.occurrence_date}/${e.end_date} ${e.end_time}`).join(','));

    // F4: 다른 달로 옮긴 회차
    const w = await mk('fin.member', 'team-2', timed('2026-11-27', '10:00', '2026-11-27', '11:00', { title: 'QA6 F4', ...recur('weekly', 'until', { until: '2026-12-31' }) }));
    const mv = async (occ, f) => { const r = await occPatch('fin.member', w.event_id, occ, f); if (r.status !== 200) throw new Error('F4 move ' + occ + ' ' + sum(r)); };
    await mv('2026-12-25', { start_date: '2027-01-05', end_date: '2027-01-05' });
    await mv('2026-11-27', { start_date: '2026-10-20', end_date: '2026-10-20' });
    await mv('2026-12-04', { start_date: '2027-03-03', end_date: '2027-03-03' });
    await mv('2026-12-11', { start_date: '2026-12-31', start_time: '23:00', end_date: '2027-01-01', end_time: '01:00' });
    const f = {}; for (const m of ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']) f[m] = (await occOf(w.event_id, m)).map((e) => `${e.occurrence_date}@${e.start_date}${e.is_exception ? '*' : ''}`);
    R.check('F4', '옮긴 회차는 옮긴 달에 표시·원래 달에서 빠짐: 10월 11-27@10-20, 11월 없음, 12월 12-11@12-31·12-18, 1월 12-11·12-25@01-05, 3월 12-04@03-03 (is_exception)', same(f['2026-10'], ['2026-11-27@2026-10-20*']) && same(f['2026-11'], []) && same(f['2026-12'], ['2026-12-18@2026-12-18', '2026-12-11@2026-12-31*']) && same(f['2027-01'], ['2026-12-11@2026-12-31*', '2026-12-25@2027-01-05*']) && same(f['2027-02'], []) && same(f['2027-03'], ['2026-12-04@2027-03-03*']), JSON.stringify(f));
    const g = await getEv(w.event_id, '2026-12-25'); const g2 = await getEv(w.event_id, '2027-01-05');
    R.check('F4/C6-10', '옮긴 회차 상세는 원래 날짜 ?date=2026-12-25로 200(start 2027-01-05), 옮긴 날짜 ?date=2027-01-05는 404', g.status === 200 && g.json.occurrence.start_date === '2027-01-05' && g.json.occurrence.is_exception === true && err(g2, 404, 'OCCURRENCE_NOT_FOUND'), `${g.status} ${g2.status}`);
  }

  // ================= 무작위 대조(독립 참조 구현) =================
  {
    let seed = 20261126; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const LIM = { daily: [0, 1440], weekly: [6, 10080], monthly: [27, 40320] };
    const series = [];
    for (let i = 0; i < 40; i++) {
      const freq = ['daily', 'weekly', 'monthly'][i % 3];
      let y = ri(2026, 2028), mo = ri(1, 12); if (y === 2026 && mo < 10) mo = ri(10, 12);
      const dd = freq === 'monthly' ? [1, 15, 28, 29, 30, 31][ri(0, 5)] : ri(1, 28);
      const day = Math.min(dd, dim(y, mo)); if (freq === 'monthly' && dd !== day) { /* 그 달에 없는 날짜는 시작으로 못 쓰므로 31일 있는 달로 */ mo = [1, 3, 5, 7, 8, 10, 12][ri(0, 6)]; }
      const start = `${y}-${String(mo).padStart(2, '0')}-${String(freq === 'monthly' ? dd : day).padStart(2, '0')}`;
      const ad = rnd() < 0.5;
      let body;
      if (ad) { const dur = rnd() < 0.3 ? LIM[freq][0] : ri(0, LIM[freq][0]); body = allDay(start, addD(start, dur)); }
      else {
        const st = ri(0, 23 * 60 + 59); const lenMax = LIM[freq][1]; const len = rnd() < 0.2 ? lenMax : rnd() < 0.2 ? (1440 - st) : ri(1, Math.min(lenMax, 3000));
        const e = st + len; const ed = addD(start, Math.floor(e / 1440)); const et = e % 1440; const hm = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
        body = timed(start, hm(st), ed, hm(et));
      }
      const et = ['never', 'until', 'count'][ri(0, 2)];
      const rv = et === 'until' ? { until: addD(start, ri(0, 900)) } : et === 'count' ? { count: rnd() < 0.1 ? 500 : ri(1, 40) } : {};
      body.title = `QA6 RND${i}`; Object.assign(body, recur(freq, et, rv));
      const r = await tryMk('fin.member', 'team-3', body);
      if (r.status !== 201) { R.check('RND', `무작위 일정 ${i} 등록`, false, `${sum(r)} ${JSON.stringify(body)}`); continue; }
      series.push({ id: r.json.event_id, body });
    }
    // 참조: 회차 시작일 목록
    const refOcc = (b, horizon) => {
      const s = D(b.start_date); const rr = b.recurrence; const until = rr.end_type === 'until' ? D(rr.until) : Infinity; const cnt = rr.end_type === 'count' ? rr.count : Infinity;
      const out = [];
      if (rr.freq === 'monthly') {
        const sy = +b.start_date.slice(0, 4), sm = +b.start_date.slice(5, 7), sd = +b.start_date.slice(8, 10);
        for (let k = 0; out.length < cnt; k++) { const yy = sy + Math.floor((sm - 1 + k) / 12), mm = ((sm - 1 + k) % 12) + 1; if (Date.UTC(yy, mm - 1, 1) / 864e5 > horizon) break; if (sd > dim(yy, mm)) continue; const d = Date.UTC(yy, mm - 1, sd) / 864e5; if (d > until) break; out.push(d); }
      } else { const step = rr.freq === 'daily' ? 1 : 7; for (let n = 0; n < cnt; n++) { const d = s + n * step; if (d > until || d > horizon) break; out.push(d); } }
      return out;
    };
    const expMonth = (m) => {
      const [ms, me] = mRange(m); const out = [];
      for (const { id, body: b } of series) {
        const dur = D(b.end_date) - D(b.start_date);
        for (const o of refOcc(b, me)) {
          let last = o + dur; if (!b.all_day && b.end_time === '00:00' && dur > 0) last -= 1;
          if (o <= me && last >= ms) out.push(`${id}|${S(o)}|${S(o)}|${S(o + dur)}|${b.all_day ? '' : b.start_time}|${b.all_day ? '' : b.end_time}`);
        }
      }
      return out.sort();
    };
    const ids = new Set(series.map((x) => x.id)); const bad = [];
    const MS = [...months('2026-09', '2029-12'), '2031-03', '2033-02'];
    let cells = 0;
    for (const m of MS) {
      const r = await month('fin.member', 'team-3', m);
      const got = r.json.events.filter((e) => ids.has(e.event_id)).map((e) => `${e.event_id}|${e.occurrence_date}|${e.start_date}|${e.end_date}|${e.all_day ? '' : e.start_time}|${e.all_day ? '' : e.end_time}`).sort();
      const exp = expMonth(m); cells += exp.length;
      if (!same(got, exp)) { const gs = new Set(got), es = new Set(exp); bad.push(`${m}: 누락 ${exp.filter((x) => !gs.has(x)).slice(0, 3)} 초과 ${got.filter((x) => !es.has(x)).slice(0, 3)}`); }
    }
    R.check('RND/C6-08·09', `무작위 반복 일정 ${series.length}건(매일·매주·매월, 종일·시간, 자정 넘김·00:00 종료, 종료 없음·종료일·횟수(500 포함)) × ${MS.length}개월 응답 = 독립 참조 계산 (기대 회차-칸 ${cells}개)`, series.length === 40 && bad.length === 0, bad.slice(0, 4).join(' ; '));
  }

  // ================= 3.3 입력 검증 + S6-13·S6-16·S6-17 =================
  {
    const T = (o = {}) => timed('2026-11-27', '10:00', '2026-11-27', '11:00', { title: 'QA6 검증', ...o });
    const A = (s, e, o = {}) => allDay(s, e, { title: 'QA6 검증', ...o });
    const cases = [
      ['횟수 0', T(recur('weekly', 'count', { count: 0 })), 'recurrence'], ['횟수 501', T(recur('weekly', 'count', { count: 501 })), 'recurrence'],
      ['횟수 1.5', T(recur('weekly', 'count', { count: 1.5 })), 'recurrence'], ['횟수 "abc"', T(recur('weekly', 'count', { count: 'abc' })), 'recurrence'], ['횟수 "5"(문자열)', T(recur('weekly', 'count', { count: '5' })), 'recurrence'],
      ['횟수 1', T(recur('weekly', 'count', { count: 1 })), 201], ['횟수 500', T(recur('weekly', 'count', { count: 500 })), 201],
      ['종료일 < 시작일', T(recur('weekly', 'until', { until: '2026-11-26' })), 'recurrence'], ['종료일 = 시작일', T(recur('weekly', 'until', { until: '2026-11-27' })), 201],
      ['종료일 +5년(2031-11-27)', T(recur('daily', 'until', { until: '2031-11-27' })), 201], ['종료일 +5년+1일(2031-11-28)', T(recur('daily', 'until', { until: '2031-11-28' })), 'recurrence'],
      ['F7 2028-02-29 시작 → 2033-02-28', A('2028-02-29', '2028-02-29', recur('weekly', 'until', { until: '2033-02-28' })), 201], ['F7 2028-02-29 시작 → 2033-03-01', A('2028-02-29', '2028-02-29', recur('weekly', 'until', { until: '2033-03-01' })), 'recurrence'],
      ['종료일 형식 오류', T(recur('weekly', 'until', { until: '2026/12/31' })), 'recurrence'], ['freq yearly', T(recur('yearly')), 'recurrence'], ['end_type x', T(recur('weekly', 'x')), 'recurrence'],
      ['매일 + 종일 2일', A('2026-11-27', '2026-11-28', recur('daily')), 'recurrence'], ['매일 + 종일 1일', A('2026-11-27', '2026-11-27', recur('daily')), 201],
      ['매일 + 시간 24시간', timed('2026-11-27', '10:00', '2026-11-28', '10:00', recur('daily')), 201], ['매일 + 시간 24시간 1분', timed('2026-11-27', '10:00', '2026-11-28', '10:01', recur('daily')), 'recurrence'],
      ['매주 + 종일 7일(금~목)', A('2026-11-27', '2026-12-03', recur('weekly')), 201], ['매주 + 종일 8일', A('2026-11-27', '2026-12-04', recur('weekly')), 'recurrence'],
      ['매주 + 시간 168시간', timed('2026-11-27', '10:00', '2026-12-04', '10:00', recur('weekly')), 201], ['매주 + 시간 168시간 1분', timed('2026-11-27', '10:00', '2026-12-04', '10:01', recur('weekly')), 'recurrence'],
      ['매월 + 종일 28일', A('2026-11-01', '2026-11-28', recur('monthly')), 201], ['매월 + 종일 29일', A('2026-11-01', '2026-11-29', recur('monthly')), 'recurrence'],
      ['매월 + 시간 672시간', timed('2026-11-01', '10:00', '2026-11-29', '10:00', recur('monthly')), 201], ['매월 + 시간 672시간 1분', timed('2026-11-01', '10:00', '2026-11-29', '10:01', recur('monthly')), 'recurrence'],
      ['반복 없음 종일 end-start 30일', A('2026-11-01', '2026-12-01'), 201], ['반복 없음 종일 end-start 31일', A('2026-11-01', '2026-12-02'), 'end'],
      ['반복 없음 시간 31일 정확히', timed('2026-11-01', '00:00', '2026-12-02', '00:00'), 201], ['반복 없음 시간 31일 1분', timed('2026-11-01', '00:00', '2026-12-02', '00:01'), 'end'],
      ['같은 날 10:00~10:00', timed('2026-11-27', '10:00', '2026-11-27', '10:00'), 'end'], ['같은 날 10:00~09:00', timed('2026-11-27', '10:00', '2026-11-27', '09:00'), 'end'],
      ['종일 end < start', A('2026-11-27', '2026-11-26'), 'end'], ['F1 23:00 ~ 익일 01:00', timed('2026-11-27', '23:00', '2026-11-28', '01:00'), 201], ['시간 일정 전날 종료', timed('2026-11-27', '09:00', '2026-11-26', '23:00'), 'end'],
      ['없는 날짜 2026-02-30', A('2026-02-30', '2026-02-30'), 'start_date'], ['종료 시각 24:00', timed('2026-11-27', '10:00', '2026-11-27', '24:00'), 'end_time'], ['시작 시각 9:00', timed('2026-11-27', '9:00', '2026-11-27', '11:00'), 'start_time'],
      ['all_day 누락', { title: 'QA6', start_date: '2026-11-27', end_date: '2026-11-27' }, 'all_day'], ['all_day "true"(문자열)', { title: 'QA6', all_day: 'true', start_date: '2026-11-27', end_date: '2026-11-27' }, 'all_day'],
      ['제목 누락', { all_day: true, start_date: '2026-11-27', end_date: '2026-11-27' }, 'title'], ['제목 ""', A('2026-11-27', '2026-11-27', { title: '' }), 'title'], ['제목 공백만', A('2026-11-27', '2026-11-27', { title: '   ' }), 'title'],
      ['제목 101자', A('2026-11-27', '2026-11-27', { title: '가'.repeat(101) }), 'title'], ['제목 100자', A('2026-11-27', '2026-11-27', { title: '가'.repeat(100) }), 201], ['제목 이모지 100자(코드 포인트)', A('2026-11-27', '2026-11-27', { title: '😀'.repeat(100) }), 201],
      ['제목 줄바꿈', A('2026-11-27', '2026-11-27', { title: '가\n나' }), 'title'], ['제목 \\u0007', A('2026-11-27', '2026-11-27', { title: '가\u0007' }), 'title'], ['제목 숫자', A('2026-11-27', '2026-11-27', { title: 123 }), 'title'],
      ['장소 101자', A('2026-11-27', '2026-11-27', { location: '나'.repeat(101) }), 'location'], ['장소 100자', A('2026-11-27', '2026-11-27', { location: '나'.repeat(100) }), 201], ['장소 줄바꿈', A('2026-11-27', '2026-11-27', { location: 'a\nb' }), 'location'],
      ['설명 1001자', A('2026-11-27', '2026-11-27', { description: '다'.repeat(1001) }), 'description'], ['설명 1000자', A('2026-11-27', '2026-11-27', { description: '다'.repeat(1000) }), 201], ['설명 \\u0007', A('2026-11-27', '2026-11-27', { description: '가\u0007' }), 'description'],
      ['참석자 31명', A('2026-11-27', '2026-11-27', { attendees: Array.from({ length: 31 }, (_, i) => `사람${i}`) }), 'attendees'], ['참석자 30명', A('2026-11-27', '2026-11-27', { attendees: Array.from({ length: 30 }, (_, i) => `사람${i}`) }), 201],
      ['참석자 31자 이름', A('2026-11-27', '2026-11-27', { attendees: ['라'.repeat(31)] }), 'attendees'], ['참석자 30자 이름', A('2026-11-27', '2026-11-27', { attendees: ['라'.repeat(30)] }), 201],
      ['참석자 문자열(배열 아님)', A('2026-11-27', '2026-11-27', { attendees: '홍길동, 김철수' }), 'attendees'], ['참석자 숫자 원소', A('2026-11-27', '2026-11-27', { attendees: [1] }), 'attendees'], ['참석자 줄바꿈 이름', A('2026-11-27', '2026-11-27', { attendees: ['가\n나'] }), 'attendees'],
      ['참석자 중복 제거 후 30명(원소 31개)', A('2026-11-27', '2026-11-27', { attendees: [...Array.from({ length: 30 }, (_, i) => `사람${i}`), '사람0'] }), 201],
    ];
    const bad = [];
    for (const [label, body, expct] of cases) {
      const r = await tryMk('fin.member', 'team-2', body);
      const ok = expct === 201 ? r.status === 201 : fieldErr(r, expct);
      if (!ok) bad.push(`${label}: 기대 ${expct} 실제 ${sum(r).slice(0, 160)}`);
      matrix.push({ tag: 'V', label, expect: expct, status: r.status, fields: r.json?.error?.fields || null });
    }
    R.check('S6-27/S6-13/S6-16/S6-17', `입력 검증 ${cases.length}건(3.3절 표 전체 + 필드 경계, 오류는 400 VALIDATION_ERROR + fields.<필드> 한국어)`, bad.length === 0, bad.join(' ; '));
    const fe = await tryMk('fin.member', 'team-2', A('2026-11-27', '2026-11-26'));
    R.check('S6-16', 'fields.end 메시지 한국어', hasKo(fe.json?.error?.fields?.end), fe.json?.error?.fields?.end);
    // 정규화
    const nfd = '한글'; // '한글' NFD
    const e1 = await mk('fin.member', 'team-2', A('2026-11-27', '2026-11-27', { title: `  QA6 ${nfd}  `, location: '  본관  ', description: '줄1\r\n줄2\t탭\r\n', attendees: ['홍길동', '김철수', '홍길동', '  ', '이영희', ` ${'홍'}길동 `] }));
    R.check('C6-05', 'NFC·앞뒤 공백 제거·CRLF→LF·참석자 빈 값/중복 제거(첫 순서)·NFD 이름 NFC', e1.title === 'QA6 한글' && e1.location === '본관' && e1.description === '줄1\n줄2\t탭' && same(e1.attendees, ['홍길동', '김철수', '이영희']), JSON.stringify([e1.title, e1.location, e1.description, e1.attendees]));
    const e2 = await mk('fin.member', 'team-2', { ...A('2026-11-27', '2026-11-27'), recurrence: { freq: 'none', end_type: 'count', count: 5, until: '2026-12-31' } });
    R.check('C6-07', 'freq=none + 종료 값 → 무시, 저장 never/null, label 반복 없음', e2.recurrence.freq === 'none' && e2.recurrence.end_type === 'never' && e2.recurrence.until === null && e2.recurrence.count === null && e2.recurrence.label === '반복 없음' && e2.is_recurring === false, JSON.stringify(e2.recurrence));
    const e3 = await mk('fin.member', 'team-2', T({ ...recur('weekly', 'until', { until: '2026-11-27' }) }));
    R.check('3.3', '종료일 = 시작일 → 회차 1개', same(await allOccDates(e3.event_id, ['2026-11', '2026-12'], 'team-2'), ['2026-11-27']), '');
    const e4 = await mk('fin.member', 'team-2', A('2026-11-27', '2026-11-27', { start_time: '10:00', end_time: '11:00' }));
    R.check('C6-06', '종일이면 시각 무시(null)', e4.start_time === null && e4.end_time === null && e4.all_day === true, JSON.stringify([e4.start_time, e4.end_time]));
    // S6-14 위조
    const sp = await mk('fin.member', 'team-2', A('2026-11-27', '2026-11-27', { title: 'QA6 위조', created_by: U.cfo, display_name: '강씨에프오', created_at: '2020-01-01T00:00:00+09:00', updated_by: U.cfo, event_id: 1, version: 99, calendar_id: 'cfo' }));
    const row = evRow(sp.event_id);
    R.check('S6-14/U01', 'POST 본문 created_by·display_name·created_at·updated_by·version·calendar_id 무시 → 등록자 김재무(세션), 시각 앱 시계(FAKE_NOW 2026-11-24), version 1, calendar team-2', sp.created_by.user_id === U['fin.member'] && sp.created_by.display_name === '김재무' && sp.created_at.startsWith('2026-11-24T') && sp.version === 1 && sp.calendar_id === 'team-2' && row.created_by === U['fin.member'] && row.updated_by === null, JSON.stringify([sp.created_by, sp.created_at, sp.version, sp.calendar_id]));
    const bodyBad = await raw(B, 'POST', '/api/calendars/team-2/events', { headers: { cookie: C['fin.member'], 'content-type': 'application/json' }, body: '[1,2]' });
    R.check('C절', 'POST 본문이 배열 → 400', bodyBad.status === 400, sum(bodyBad));
  }

  // ================= C02 (API) — 종일·복수 참석자 등록 → 다른 직원 상세 수정 유지 =================
  {
    const e = await mk('fin.member', 'team-2', allDay('2026-11-30', '2026-12-02', { title: 'QA6 분기 결산 점검', attendees: ['홍길동', '김철수', '홍길동', '', '이영희'] }));
    const p = await patch('fin.member2', e.event_id, { version: e.version, location: '본관 2층', description: '1행\n2행\n3행' });
    const g = await getEv(e.event_id, null, 'law.member');
    R.check('S6-11/S6-12/C02/U01', '종일 11-30~12-02 + 참석자 3명 등록 → 오재무가 장소·설명 수정 200 → 재조회 유지, 등록자 김재무·수정자 오재무, 설명 줄바꿈 보존, 11월·12월 표시', p.status === 200 && g.json.location === '본관 2층' && g.json.description === '1행\n2행\n3행' && same(g.json.attendees, ['홍길동', '김철수', '이영희']) && g.json.created_by.display_name === '김재무' && g.json.updated_by.display_name === '오재무' && g.json.updated_at && (await occOf(e.event_id, '2026-11')).length === 1 && (await occOf(e.event_id, '2026-12')).length === 1, sum(p).slice(0, 200));
    const src = fs.readdirSync(path.join(ROOT, 'server')).map((f) => fs.readFileSync(path.join(ROOT, 'server', f), 'utf8')).join('\n');
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    R.check('C02/C6-16', '초대·알림 없음(정적 확인): server/에 메일·외부 요청·알림 코드 없음, 의존성 express 하나, 응답에 invite/notify 키 없음', !/nodemailer|smtp|sendMail|https?\.request\(|fetch\(|notif|invite/i.test(src) && same(Object.keys(pkg.dependencies || {}), ['express']) && !/invite|notif/i.test(JSON.stringify(g.json)), Object.keys(pkg.dependencies || {}).join(','));
    const tables = qdb("SELECT name FROM sqlite_master WHERE type='table'").map((x) => x.name);
    R.check('C6-16', '참석자는 users와 연결 안 함(참석자·초대 테이블 없음, attendees는 JSON 텍스트)', !tables.some((t) => /attend|invite|notif/i.test(t)) && typeof evRow(e.event_id).attendees === 'string', tables.join(','));
  }

  // ================= 세트 E (스펙 4.1) =================
  const SERIES_E = { title: '주간 자금 회의', all_day: false, start_date: '2026-11-27', start_time: '10:00', end_date: '2026-11-27', end_time: '11:00', location: '본관 3층', attendees: ['김재무', '오재무'] };
  async function setE(end = { end_type: 'until', until: '2026-12-31' }, ops = ['12-04', '12-11', '12-18', '12-25']) {
    const e = await mk('fin.member', 'team-2', { ...SERIES_E, recurrence: { freq: 'weekly', until: null, count: null, ...end } });
    const id = e.event_id; const res = [];
    if (ops.includes('12-04')) res.push(await occPatch('plan.member', id, '2026-12-04', { start_time: '14:00', end_time: '15:00' }));
    if (ops.includes('12-11')) res.push(await occPatch('fin.member2', id, '2026-12-11', { title: '자금 회의(연기)' }));
    if (ops.includes('12-18')) res.push(await occDel('fin.leader', id, '2026-12-18'));
    if (ops.includes('12-25')) res.push(await occPatch('fin.member', id, '2026-12-25', { start_date: '2027-01-05', end_date: '2027-01-05' }));
    const bad = res.filter((r) => ![200, 204].includes(r.status));
    if (bad.length) throw new Error('setE ' + bad.map(sum).join(' | '));
    return id;
  }
  const view = async (id, m) => (await occOf(id, m)).map((e) => ({ occ: e.occurrence_date, title: e.title, s: `${e.start_date} ${e.start_time}`, e: `${e.end_date} ${e.end_time}`, loc: e.location, x: e.is_exception, by: e.created_by?.display_name }));
  {
    const id = await setE();
    const rows = excRows(id);
    const by = Object.fromEntries(rows.map((x) => [x.occurrence_date, x]));
    const timeOnly = (x) => x && x.kind === 'modified' && x.title === null && x.location === null && x.description === null && x.attendees === null && x.all_day !== null;
    R.check('S6-30/S6-33/S6-31/S6-32', '예외 저장 내용: 12-04 시간 묶음만, 12-11 title만, 12-18 cancelled, 12-25 시간 묶음(날짜 포함)', timeOnly(by['2026-12-04']) && by['2026-12-04'].start_time === '14:00' && by['2026-12-11']?.title === '자금 회의(연기)' && by['2026-12-11'].all_day === null && by['2026-12-11'].location === null && by['2026-12-18']?.kind === 'cancelled' && timeOnly(by['2026-12-25']) && by['2026-12-25'].start_date === '2027-01-05', JSON.stringify(rows.map((x) => [x.occurrence_date, x.kind, x.title, x.all_day, x.start_date, x.start_time])));
    const n = await view(id, '2026-11'); const d = await view(id, '2026-12'); const j = await view(id, '2027-01');
    R.check('C03/S6-30~32', '11월 11-27 10:00 / 12월 12-04 14:00(나머지 10:00)·12-11 제목 연기·12-18 없음·12-25 없음 / 1월 01-05(occ 12-25)', same(n.map((x) => x.s), ['2026-11-27 10:00']) && same(d.map((x) => `${x.occ}|${x.s}|${x.title}`), ['2026-12-04|2026-12-04 14:00|주간 자금 회의', '2026-12-11|2026-12-11 10:00|자금 회의(연기)']) && same(j.map((x) => `${x.occ}|${x.s}|${x.x}`), ['2026-12-25|2027-01-05 10:00|true']), JSON.stringify({ n, d, j }));
    // 월 이동 후에도 유지
    const d2 = await view(id, '2026-12'); await view(id, '2027-01'); await view(id, '2026-11'); const d3 = await view(id, '2026-12');
    R.check('C03', '월 이동(12→1→11→12) 후에도 개별 수정·삭제 유지', same(d, d2) && same(d, d3), '');
    const g04 = await getEv(id, '2026-12-04'); const g11 = await getEv(id, '2026-12-11'); const g27 = await getEv(id, '2026-11-27'); const gs = await getEv(id);
    R.check('S6-71/U01', '12-04 회차 상세: 등록자 김재무, occurrence.updated_by 박기획, overridden [time], 시리즈 updated_by = 마지막 변경자 김재무(12-25 이동), 다른 회차 등록자도 김재무', g04.json.created_by.display_name === '김재무' && g04.json.occurrence.updated_by?.display_name === '박기획' && same(g04.json.occurrence.overridden, ['time']) && g04.json.occurrence.is_exception === true && gs.json.updated_by?.display_name === '김재무' && g27.json.created_by.display_name === '김재무' && g27.json.occurrence.is_exception === false && g27.json.occurrence.updated_by === null && g11.json.occurrence.updated_by?.display_name === '오재무' && same(g11.json.occurrence.overridden, ['title']), JSON.stringify([g04.json.occurrence.updated_by, gs.json.updated_by, g11.json.occurrence.overridden]));
    R.check('C6-15', '세트 E: 회차 변경 4회 → 시리즈 version 5', gs.json.version === 5, String(gs.json.version));
    const summ = (await occOf(id, '2026-12'))[0];
    R.check('C절', '회차 요약 필드(event_id·occurrence_date·calendar_id·title·all_day·start/end·location·is_recurring·is_exception·created_by{user_id,display_name,org_label})', ['event_id', 'occurrence_date', 'calendar_id', 'title', 'all_day', 'start_date', 'start_time', 'end_date', 'end_time', 'location', 'is_recurring', 'is_exception', 'created_by'].every((k) => k in summ) && summ.is_recurring === true && summ.created_by.org_label === '재무팀', JSON.stringify(summ));

    // ---- S6-40: 전체 수정 후 예외 보존 ----
    const v0 = await ver(id);
    const p = await patch('law.leader', id, { version: v0, scope: 'series', title: '주간 자금·회계 회의', start_time: '09:00', end_time: '10:00', location: '본관 5층' });
    const n2 = await view(id, '2026-11'); const d4 = await view(id, '2026-12'); const j2 = await view(id, '2027-01');
    const exp42 = {
      n: ['2026-11-27|주간 자금·회계 회의|2026-11-27 09:00|본관 5층|false'],
      d: ['2026-12-04|주간 자금·회계 회의|2026-12-04 14:00|본관 5층|true', '2026-12-11|자금 회의(연기)|2026-12-11 09:00|본관 5층|true'],
      j: ['2026-12-25|주간 자금·회계 회의|2027-01-05 10:00|본관 5층|true'],
    };
    const fmt = (a) => a.map((x) => `${x.occ}|${x.title}|${x.s}|${x.loc}|${x.x}`);
    R.check('S6-40 (완료 조건)', '한준법장 전체 수정(제목·09:00~10:00·본관 5층, 규칙 불변) 200(F10 없음) → 4.2표: 덮어쓴 필드 유지(12-04 14:00, 12-11 제목, 12-25 1/5 10:00), 안 덮어쓴 필드 새 값, 12-18 숨김 유지', p.status === 200 && same(fmt(n2), exp42.n) && same(fmt(d4), exp42.d) && same(fmt(j2), exp42.j), `${p.status} ${JSON.stringify({ n: fmt(n2), d: fmt(d4), j: fmt(j2) })}`);
    const g04b = await getEv(id, '2026-12-04'); const gsb = await getEv(id);
    R.check('S6-40/U01', '전체 수정 후: 모든 회차 등록자 김재무, 시리즈 updated_by 한준법장, 12-04 occurrence.updated_by 박기획 유지', [...n2, ...d4, ...j2].every((x) => x.by === '김재무') && gsb.json.updated_by.display_name === '한준법장' && gsb.json.created_by.display_name === '김재무' && g04b.json.occurrence.updated_by.display_name === '박기획', JSON.stringify([gsb.json.updated_by, g04b.json.occurrence.updated_by]));
    const d5 = await view(id, '2026-12'); await view(id, '2027-01'); await view(id, '2026-11'); const d6 = await view(id, '2026-12');
    R.check('S6-40', '전체 수정 후 월 이동 유지', same(d4, d5) && same(d4, d6), '');

    // ---- F8: 입력 400이 F10 409보다 먼저 ----
    const vA = await ver(id);
    const p8 = await patch('fin.member', id, { version: vA, title: '', recurrence: { freq: 'weekly', end_type: 'until', until: '2026-12-11' } });
    R.check('F8', '규칙 변경(예외 소멸) + 빈 제목 → 400 fields.title(F10 409보다 먼저)', fieldErr(p8, 'title'), sum(p8));
    // ---- E1: 종료일 12-11 → F10 ----
    const beforeE1 = snap(id);
    const p9 = await patch('fin.member', id, { version: vA, recurrence: { freq: 'weekly', end_type: 'until', until: '2026-12-11' } });
    const rm = p9.json?.error?.removed || [];
    R.check('F10/S6-41', '종료일 12-31→12-11 (플래그 없음) → 409 EXCEPTIONS_WILL_BE_REMOVED, removed_count 2, removed = [12-18 cancelled, 12-25 modified], 데이터·version 불변', err(p9, 409, 'EXCEPTIONS_WILL_BE_REMOVED') && p9.json.error.removed_count === 2 && same(rm.map((x) => `${x.occurrence_date}:${x.kind}`).sort(), ['2026-12-18:cancelled', '2026-12-25:modified']) && snap(id) === beforeE1 && hasKo(p9.json.error.message), sum(p9));
    const p10 = await patch('fin.member', id, { version: vA, recurrence: { freq: 'weekly', end_type: 'until', until: '2026-12-11' }, confirm_remove_exceptions: true });
    const ex1 = excRows(id, true);
    const j3 = await view(id, '2027-01'); const d7 = await view(id, '2026-12');
    R.check('S6-41 E1', '확인 플래그 재전송 200 → 회차 11-27·12-04·12-11, 1/5 칸에서도 사라짐, 12-18·12-25 예외 소프트 삭제(deleted_by 김재무), 12-04·12-11 예외 유지', p10.status === 200 && j3.length === 0 && same(d7.map((x) => x.occ), ['2026-12-04', '2026-12-11']) && ex1.filter((x) => ['2026-12-18', '2026-12-25'].includes(x.occurrence_date)).every((x) => x.deleted_at && x.deleted_by === U['fin.member']) && ex1.filter((x) => ['2026-12-04', '2026-12-11'].includes(x.occurrence_date)).every((x) => !x.deleted_at), JSON.stringify(ex1.map((x) => [x.occurrence_date, x.kind, !!x.deleted_at])));
    // ---- E2: 되돌림 → 예외 부활 없음 ----
    const p11 = await patch('fin.member', id, { version: p10.json.version, recurrence: { freq: 'weekly', end_type: 'until', until: '2026-12-31' } });
    const d8 = await view(id, '2026-12'); const j4 = await view(id, '2027-01');
    R.check('S6-41 E2', '종료일 다시 12-31 → 200(F10 없음), 12-18·12-25가 예외 없는 일반 회차로(12-25는 12/25 09:00 시리즈 값), 1/5 없음, 예외 부활 없음', p11.status === 200 && same(d8.map((x) => `${x.occ}|${x.s}|${x.x}`), ['2026-12-04|2026-12-04 14:00|true', '2026-12-11|2026-12-11 09:00|true', '2026-12-18|2026-12-18 09:00|false', '2026-12-25|2026-12-25 09:00|false']) && j4.length === 0 && excRows(id).length === 2, `${p11.status} ${JSON.stringify(d8)}`);

    // ---- 4.4 개별 수정 저장 규칙 ----
    const vB = await ver(id);
    const q1 = await patch('fin.member', id, { version: vB, scope: 'occurrence', occurrence_date: '2026-12-11', title: '주간 자금·회계 회의' });
    const x11 = excRows(id).find((x) => x.occurrence_date === '2026-12-11');
    const g11b = await getEv(id, '2026-12-11');
    R.check('S6-34/F6', '12-11 제목을 시리즈 제목과 같게 → 덮어쓰기 해제, 덮어쓴 필드 없음 → 예외 소프트 삭제(is_exception false)', q1.status === 200 && !x11 && g11b.json.occurrence.is_exception === false, `${sum(q1).slice(0, 120)} exc=${JSON.stringify(x11)}`);
    const q2 = await patch('fin.member', id, { version: await ver(id), title: '주간 회의(새 제목)' });
    R.check('S6-34', '이후 전체 제목 수정 → 12-11도 새 제목', q2.status === 200 && (await view(id, '2026-12')).find((x) => x.occ === '2026-12-11').title === '주간 회의(새 제목)', '');
    const q3 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-04', start_time: '09:00', end_time: '10:00' });
    R.check('S6-34/F6', '12-04 시간을 시리즈와 같게 되돌림 → 시간 묶음 해제, 예외 소프트 삭제', q3.status === 200 && !excRows(id).find((x) => x.occurrence_date === '2026-12-04') && q3.json.occurrence.is_exception === false, sum(q3).slice(0, 160));
    const q4 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-18', title: 'x', recurrence: { freq: 'daily' } });
    R.check('S6-34', '이 일정만 수정에 recurrence 포함 → 400 fields.recurrence', fieldErr(q4, 'recurrence'), sum(q4));
    const q4b = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-18', recurrence: null });
    R.check('S6-34', '이 일정만 수정에 recurrence: null 포함 → 400 fields.recurrence', fieldErr(q4b, 'recurrence'), sum(q4b));
    const q5 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-05', title: 'x' });
    R.check('S6-34', '규칙상 회차가 아닌 날짜 12-05 → 404 OCCURRENCE_NOT_FOUND', err(q5, 404, 'OCCURRENCE_NOT_FOUND'), sum(q5));
    const q6 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', title: 'x' });
    R.check('F8', 'occurrence_date 누락 → 400 fields.occurrence_date', fieldErr(q6, 'occurrence_date'), sum(q6));
    const q7 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026/12/04', title: 'x' });
    R.check('F8', 'occurrence_date 형식 오류(2026/12/04) → 400 fields.occurrence_date', fieldErr(q7, 'occurrence_date'), sum(q7));
    const q7b = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: 20261204, title: 'x' });
    R.check('F8', 'occurrence_date 숫자 → 400 fields.occurrence_date', fieldErr(q7b, 'occurrence_date'), sum(q7b));
    // F14 (D6-01 수정): 형식 오류·없는 날짜 400, 형식은 맞지만 회차 아님 404, GET은 404 유지
    {
      const vv = await ver(id); const snapBefore = JSON.stringify([qdb('SELECT * FROM calendar_events WHERE event_id=?', id), excRows(id, true)]);
      const bad = [];
      for (const d of ['2026/12/04', '2026-12-4', '2026-02-30', '20261204', ' 2026-12-04']) {
        const p = await patch('fin.member', id, { version: vv, scope: 'occurrence', occurrence_date: d, title: 'x' });
        if (!fieldErr(p, 'occurrence_date')) bad.push(`PATCH ${d}:${p.status}`);
        const dl = await del('fin.member', id, `version=${vv}&scope=occurrence&date=${encodeURIComponent(d)}`);
        if (!fieldErr(dl, 'date')) bad.push(`DELETE ${d}:${dl.status}`);
        const g = await getEv(id, encodeURIComponent(d));
        if (!err(g, 404, 'OCCURRENCE_NOT_FOUND')) bad.push(`GET ${d}:${g.status}`);
      }
      const pn = await patch('fin.member', id, { version: vv, scope: 'occurrence', occurrence_date: '2026-12-05', title: 'x' });
      const dn = await del('fin.member', id, `version=${vv}&scope=occurrence&date=2026-12-05`);
      if (!err(pn, 404, 'OCCURRENCE_NOT_FOUND')) bad.push(`PATCH 2026-12-05:${pn.status}`);
      if (!err(dn, 404, 'OCCURRENCE_NOT_FOUND')) bad.push(`DELETE 2026-12-05:${dn.status}`);
      const dArr = await raw(B, 'DELETE', `/api/events/${id}?version=${vv}&scope=occurrence&date=2026-12-11&date=2026-12-18`, { headers: { cookie: C['fin.member'] } });
      if (dArr.status !== 400) bad.push(`DELETE date 중복:${dArr.status}`);
      R.check('F14/D6-01', 'PATCH occurrence_date·DELETE date 형식 오류·없는 날짜(2026/12/04, 2026-12-4, 2026-02-30, 20261204, 앞 공백) → 400 fields.occurrence_date / fields.date, 형식은 맞지만 회차 아님(12-05) → 404, GET ?date= 형식 오류는 404 유지, 데이터 불변', bad.length === 0 && JSON.stringify([qdb('SELECT * FROM calendar_events WHERE event_id=?', id), excRows(id, true)]) === snapBefore, bad.join(', '));
    }
    const q8 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-18', start_date: '2026-12-18', end_date: '2026-12-26' });
    R.check('F2', '매주 반복 회차 수정에서 회차 길이 8일+ → 400(반복 간격 상한)', q8.status === 400 && q8.json?.error?.code === 'VALIDATION_ERROR', sum(q8));
    const q9 = await patch('fin.member', id, { version: await ver(id), scope: 'bogus' });
    R.check('C절', 'scope 잘못된 값 → 400 fields.scope', fieldErr(q9, 'scope'), sum(q9));
    // 참석자 순서·NFC 비교(F6)
    const q10 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-18', attendees: ['오재무', '김재무'] });
    R.check('F6', '참석자 순서만 바꿈 → 다른 값(attendees 덮어쓰기)', q10.status === 200 && same(q10.json.occurrence.overridden, ['attendees']) && same(q10.json.occurrence.attendees, ['오재무', '김재무']), sum(q10).slice(0, 200));
    const vNoop = await ver(id);
    const q11 = await patch('fin.member', id, { version: vNoop, scope: 'occurrence', occurrence_date: '2026-11-27', title: '주간 회의(새 제목)'.normalize('NFD') + '  ' });
    R.check('F6/S6-77', '정규화하면 같은 제목(NFD+공백) 회차 PATCH → no-op(200, version 유지, 예외 없음)', q11.status === 200 && (await ver(id)) === vNoop && !excRows(id).find((x) => x.occurrence_date === '2026-11-27'), sum(q11).slice(0, 120));
    // S6-44 calendar_id 무시
    const q12 = await patch('fin.member', id, { version: await ver(id), calendar_id: 'team-1', location: '본관 6층' });
    R.check('S6-44/C6-03', '전체 수정 PATCH에 calendar_id team-1 → 200, calendar_id team-2 그대로', q12.status === 200 && q12.json.calendar_id === 'team-2' && evRow(id).calendar_id === 'team-2', sum(q12).slice(0, 120));
    const q13 = await patch('fin.member', id, { version: await ver(id), location: '본관 7층', created_by: U.cfo, updated_by: U.cfo });
    R.check('U01', 'PATCH 본문 created_by·updated_by 위조 → 등록자 김재무·수정자 세션(김재무)', q13.status === 200 && q13.json.created_by.user_id === U['fin.member'] && q13.json.updated_by.user_id === U['fin.member'], '');
    // 옮긴 회차 재수정은 원래 날짜로
    const q14 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-25', start_date: '2027-01-06', end_date: '2027-01-06' });
    const q15 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-25', title: '재수정' });
    const g25 = await getEv(id, '2026-12-25');
    R.check('S6-34', '옮긴 회차(12-25→01-06) 재수정은 occurrence_date 2026-12-25로 200, 시간 덮어쓰기 유지 + 제목 추가', q14.status === 200 && q15.status === 200 && g25.json.occurrence.start_date === '2027-01-06' && g25.json.occurrence.title === '재수정' && same(g25.json.occurrence.overridden.sort(), ['time', 'title']), JSON.stringify(g25.json.occurrence));
    // F11 범위 제한 없음(시작일 앞·종료일 뒤로 이동)
    const q16 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-18', start_date: '2025-06-01', end_date: '2025-06-01' });
    R.check('F11', '회차를 시리즈 시작 이전(2025-06-01)으로 이동 → 200, 2025-06 조회에 표시', q16.status === 200 && (await occDates(id, '2025-06')).includes('2026-12-18'), sum(q16).slice(0, 120));
    // cancelled 회차 접근
    await occDel('fin.member', id, '2026-12-04');
    const c1 = await getEv(id, '2026-12-04'); const c2 = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-12-04', title: 'x' }); const c3 = await del('fin.member', id, `version=${await ver(id)}&scope=occurrence&date=2026-12-04`);
    R.check('S6-34/C6-12', '이미 cancelled 회차 GET ?date·PATCH·DELETE → 모두 404 OCCURRENCE_NOT_FOUND', [c1, c2, c3].every((r) => err(r, 404, 'OCCURRENCE_NOT_FOUND')), [c1, c2, c3].map((r) => r.status).join(','));
    // cancelled 위에 다시 수정 회차 만들 수 없음 + 수정 회차를 삭제하면 cancelled로
    const c4 = await occDel('fin.member', id, '2026-12-25');
    R.check('C6-12', '수정 회차(12-25)를 이 일정만 삭제 → 204, 1월에서 사라짐, 예외 kind cancelled', c4.status === 204 && !(await occDates(id, '2027-01')).includes('2026-12-25') && excRows(id).find((x) => x.occurrence_date === '2026-12-25')?.kind === 'cancelled', '');
  }

  // ---- E3: 시작일 요일 변경 → 예외 전부 소멸 ----
  {
    const id = await setE();
    const v = await ver(id);
    const p = await patch('fin.member', id, { version: v, start_date: '2026-11-26', end_date: '2026-11-26' });
    const p2 = await patch('fin.member', id, { version: v, start_date: '2026-11-26', end_date: '2026-11-26', confirm_remove_exceptions: true });
    const d = await occOf(id, '2026-12'); const j = await occOf(id, '2027-01');
    R.check('S6-42 E3', '시작일 11-26(목)으로 → 409 removed_count 4 → 확인 후 200, 회차 모두 목요일(12-03·10·17·24·31), 예외 전부 표시 제외(1/5 없음)', err(p, 409, 'EXCEPTIONS_WILL_BE_REMOVED') && p.json.error.removed_count === 4 && p2.status === 200 && same(d.map((e) => e.occurrence_date), ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31']) && d.every((e) => !e.is_exception && e.title === '주간 자금 회의') && j.length === 0 && excRows(id).length === 0, `${p.status} ${p.json?.error?.removed_count} ${p2.status}`);
  }
  // ---- E4·E5 ----
  {
    const id = await setE({ end_type: 'count', count: 5 }, ['12-04', '12-18', '12-25']);
    const p = await patch('fin.member', id, { version: await ver(id), recurrence: { freq: 'weekly', end_type: 'count', count: 10 } });
    const all = await allOccDates(id, months('2026-11', '2027-02'));
    R.check('S6-43 E4', '횟수 5 → 10 → 200(F10 없음), 예외 3건 유지, 회차 추가(12-18 cancelled·12-25는 1/5로 이동해 목록 9건)', p.status === 200 && excRows(id).length === 3 && all.length === 9 && all.includes('2027-01-29'), `${p.status} ${all}`);
    const id2 = await setE({ end_type: 'until', until: '2026-12-31' }, ['12-04', '12-18', '12-25']);
    const p2 = await patch('fin.member', id2, { version: await ver(id2), start_date: '2026-11-20', end_date: '2026-11-20' });
    R.check('S6-43 E5', '종료일 기준, 시작일을 한 주 앞(11-20)으로 → 200(F10 없음), 예외 3건 유지, 11-20 회차 추가', p2.status === 200 && excRows(id2).length === 3 && (await occDates(id2, '2026-11')).includes('2026-11-20'), sum(p2).slice(0, 160));
    const id3 = await setE({ end_type: 'count', count: 5 }, ['12-04', '12-25']);
    const p3 = await patch('fin.member', id3, { version: await ver(id3), start_date: '2026-11-20', end_date: '2026-11-20' });
    const p3b = await patch('fin.member', id3, { version: await ver(id3), start_date: '2026-11-20', end_date: '2026-11-20', confirm_remove_exceptions: true });
    R.check('S6-43 E5', '횟수 기준, 시작일 한 주 앞 → 마지막 회차 12-18로 당겨져 409 removed [12-25 modified]만 → 확인 후 12-04 예외 유지', err(p3, 409, 'EXCEPTIONS_WILL_BE_REMOVED') && same(p3.json.error.removed, [{ occurrence_date: '2026-12-25', kind: 'modified' }]) && p3b.status === 200 && same(excRows(id3).map((x) => x.occurrence_date), ['2026-12-04']), `${sum(p3).slice(0, 200)}`);
  }
  // ---- F3: 반복 없음 전환 ----
  {
    const id = await setE({ end_type: 'until', until: '2026-12-31' }, ['12-11']);
    const v = await ver(id);
    const p = await patch('fin.member', id, { version: v, recurrence: { freq: 'none' } });
    const p2 = await patch('fin.member', id, { version: v, recurrence: { freq: 'none' }, confirm_remove_exceptions: true });
    const d = await occOf(id, '2026-12'); const n = await occOf(id, '2026-11');
    const occReq = await patch('fin.member', id, { version: await ver(id), scope: 'occurrence', occurrence_date: '2026-11-27', title: 'x' });
    R.check('F3/F10', '반복 → 반복 없음(예외 1건) → 409 removed_count 1 → 확인 후 200, 모든 예외 소프트 삭제, 11-27 1건만, is_recurring false, 이후 scope=occurrence 400 fields.scope', err(p, 409, 'EXCEPTIONS_WILL_BE_REMOVED') && p.json.error.removed_count === 1 && p2.status === 200 && p2.json.is_recurring === false && p2.json.recurrence.label === '반복 없음' && excRows(id).length === 0 && d.length === 0 && n.length === 1 && fieldErr(occReq, 'scope'), `${p.status} ${p2.status} ${d.length} ${n.length} ${occReq.status}`);
    const id2 = await setE({ end_type: 'until', until: '2026-12-31' }, []);
    const p3 = await patch('fin.member', id2, { version: await ver(id2), recurrence: { freq: 'none' } });
    R.check('F3/F10', '예외 없는 시리즈 반복 없음 전환 → 플래그 없이 바로 200', p3.status === 200 && p3.json.is_recurring === false, sum(p3).slice(0, 120));
    // 예외가 사라지지 않는 규칙 변경(같은 날 시간만) → 플래그 없이 저장
    const id3 = await setE({ end_type: 'until', until: '2026-12-31' }, ['12-04', '12-18']);
    const p4 = await patch('fin.member', id3, { version: await ver(id3), recurrence: { freq: 'weekly', end_type: 'until', until: '2027-03-31' } });
    R.check('F10', '예외가 사라지지 않는 규칙 변경(종료일 연장) → 플래그 없이 200, 예외 2건 유지', p4.status === 200 && excRows(id3).length === 2, sum(p4).slice(0, 120));
    // 반복 없는 일정 scope=occurrence
    const ne = await mk('fin.member', 'team-2', allDay('2026-11-30'));
    const s1 = await patch('fin.member', ne.event_id, { version: 1, scope: 'occurrence', occurrence_date: '2026-11-30', title: 'x' });
    const s2 = await del('fin.member', ne.event_id, 'version=1&scope=occurrence&date=2026-11-30');
    const s3 = await getEv(ne.event_id, '2026-11-30'); const s4 = await getEv(ne.event_id, '2026-12-01');
    R.check('S6-34/C절', '반복 없는 일정 scope=occurrence PATCH·DELETE → 400 fields.scope, GET ?date=start_date 200·다른 날짜 404', fieldErr(s1, 'scope') && fieldErr(s2, 'scope') && s3.status === 200 && err(s4, 404, 'OCCURRENCE_NOT_FOUND'), `${s1.status} ${s2.status} ${s3.status} ${s4.status}`);
  }

  // ================= C04·S6-50~53 삭제 =================
  {
    const id = await setE();
    const v = await ver(id);
    const d = await del('plan.member', id, `version=${v}&scope=series`);
    const left = await allOccDates(id, ['2026-11', '2026-12', '2027-01']);
    const g1 = await getEv(id); const g2 = await getEv(id, '2026-12-04'); const row = evRow(id);
    R.check('S6-50/C04', '박기획 반복 전체 삭제 204 → 11·12·1월 회차·옮긴 회차(1/5) 없음, GET·?date 404 EVENT_NOT_FOUND, DB 행 유지 + deleted_by 박기획·deleted_at', d.status === 204 && left.length === 0 && err(g1, 404, 'EVENT_NOT_FOUND') && err(g2, 404, 'EVENT_NOT_FOUND') && row && row.deleted_by === U['plan.member'] && !!row.deleted_at && row.title === '주간 자금 회의', `${d.status} ${left} ${g1.status} ${g2.status} ${row?.deleted_by}`);
    const p = await patch('fin.member', id, { version: v + 1, title: 'x' }); const dd = await del('fin.member', id, `version=${v + 1}`);
    R.check('S6-52', '삭제된 일정 PATCH·DELETE → 404 EVENT_NOT_FOUND', err(p, 404, 'EVENT_NOT_FOUND') && err(dd, 404, 'EVENT_NOT_FOUND'), `${p.status} ${dd.status}`);
    const ne = await mk('fin.member', 'team-2', allDay('2026-11-26', '2026-11-26', { title: 'QA6 단건 삭제' }));
    const d2 = await del('fin.member', ne.event_id, 'version=1');
    R.check('S6-51/C04', '반복 없는 일정 삭제(scope 생략) 204, 목록 제외', d2.status === 204 && (await occOf(ne.event_id, '2026-11')).length === 0, String(d2.status));
    const d3 = await del('fin.member', r13id, `version=${await ver(r13id)}&scope=series`);
    R.check('S6-53/C04', '종료 없음 매일 반복 전체 삭제 후 2031-11 조회 0건', d3.status === 204 && (await occDates(r13id, '2031-11', 'team-1')).length === 0, String(d3.status));
    const ne2 = await mk('fin.member', 'team-2', allDay('2026-11-26', '2026-11-26', { title: 'QA6 삭제 검증', ...recur('weekly', 'count', { count: 3 }) }));
    const x1 = await del('fin.member', ne2.event_id, ''); const x2 = await del('fin.member', ne2.event_id, 'version=abc'); const x3 = await del('fin.member', ne2.event_id, 'version=0');
    const x4 = await del('fin.member', ne2.event_id, 'version=1&scope=occurrence'); const x5 = await del('fin.member', ne2.event_id, 'version=1&scope=bogus');
    const x6 = await del('fin.member', ne2.event_id, 'version=1&scope=occurrence&date=2026-11-27');
    R.check('S6-78/C절', 'DELETE version 누락·abc·0 → 400, scope=occurrence date 누락 → 400 fields.date, scope 오류 → 400, 비회차 date → 404', [x1, x2, x3].every((r) => fieldErr(r, 'version')) && fieldErr(x4, 'date') && fieldErr(x5, 'scope') && err(x6, 404, 'OCCURRENCE_NOT_FOUND') && evRow(ne2.event_id).version === 1, [x1, x2, x3, x4, x5, x6].map((r) => r.status).join(','));
  }

  // ================= S6-75~78 동시 수정 =================
  {
    const id = await setE({ end_type: 'until', until: '2026-12-31' }, []);
    const v = await ver(id);
    const a = await patch('fin.member', id, { version: v, title: 'A 저장' });
    const b = await patch('fin.member2', id, { version: v, title: 'B 저장' });
    R.check('S6-75', '같은 version으로 A 저장 200 → B 저장 409 VERSION_CONFLICT + error.current(시리즈 상세, version v+1, 제목 A 저장)', a.status === 200 && err(b, 409, 'VERSION_CONFLICT') && b.json.error.current?.version === v + 1 && b.json.error.current?.title === 'A 저장' && b.json.error.current?.event_id === id && hasKo(b.json.error.message), sum(b).slice(0, 200));
    const v2 = await ver(id);
    const o1 = await patch('fin.member', id, { version: v2, scope: 'occurrence', occurrence_date: '2026-12-04', title: 'A 회차' });
    const o2 = await patch('fin.member2', id, { version: v2, scope: 'occurrence', occurrence_date: '2026-12-11', title: 'B 회차' });
    R.check('S6-76', 'A가 12-04 회차 수정 → B가 이전 version으로 12-11 회차 수정 → 409(시리즈 단일 version), current.occurrence = 12-11', o1.status === 200 && err(o2, 409, 'VERSION_CONFLICT') && o2.json.error.current?.occurrence?.occurrence_date === '2026-12-11' && !excRows(id).find((x) => x.occurrence_date === '2026-12-11'), sum(o2).slice(0, 160));
    const od = await del('fin.member2', id, `version=${v2}&scope=occurrence&date=2026-12-18`);
    const sd = await del('fin.member2', id, `version=${v2}&scope=series`);
    R.check('S6-76', '이전 version으로 회차 삭제·전체 삭제 → 409, 데이터 불변', err(od, 409, 'VERSION_CONFLICT') && err(sd, 409, 'VERSION_CONFLICT') && !evRow(id).deleted_at && !excRows(id).find((x) => x.occurrence_date === '2026-12-18'), `${od.status} ${sd.status}`);
    // no-op
    const cur = (await getEv(id)).json; const rowB = evRow(id);
    const n1 = await patch('fin.member2', id, { version: cur.version, title: cur.title, location: cur.location, description: cur.description, attendees: cur.attendees, all_day: cur.all_day, start_date: cur.start_date, start_time: cur.start_time, end_date: cur.end_date, end_time: cur.end_time, recurrence: { freq: cur.recurrence.freq, end_type: cur.recurrence.end_type, until: cur.recurrence.until, count: cur.recurrence.count } });
    const rowA = evRow(id);
    R.check('S6-77', '값이 같은 series PATCH(전 필드) → 200, version·updated_by·updated_at 유지', n1.status === 200 && rowA.version === rowB.version && rowA.updated_by === rowB.updated_by && rowA.updated_at === rowB.updated_at, `${n1.status} ${rowB.version}->${rowA.version} ${rowB.updated_by}->${rowA.updated_by}`);
    const occ = (await getEv(id, '2026-12-04')).json.occurrence;
    const n2 = await patch('fin.member2', id, { version: cur.version, scope: 'occurrence', occurrence_date: '2026-12-04', title: occ.title, location: occ.location, start_time: occ.start_time });
    const rowC = evRow(id); const exc04 = excRows(id).find((x) => x.occurrence_date === '2026-12-04');
    R.check('S6-77', '값이 같은 occurrence PATCH → 200, version·updated_by 유지, 예외 updated_by 그대로(null)', n2.status === 200 && rowC.version === rowB.version && rowC.updated_by === rowB.updated_by && exc04.updated_by === null, `${n2.status} ${rowC.version}`);
    const n3 = await patch('fin.member2', id, { version: cur.version });
    R.check('S6-77', '필드 없이 version만 → no-op 200', n3.status === 200 && evRow(id).version === rowB.version, String(n3.status));
    const bad = [];
    for (const vv of [undefined, null, '1', 0, -1, 1.5, '']) {
      const r = await patch('fin.member', id, vv === undefined ? { title: 'x' } : { version: vv, title: 'x' });
      if (!fieldErr(r, 'version')) bad.push(`${JSON.stringify(vv)}:${r.status}`);
    }
    R.check('S6-78', 'PATCH version 누락·null·"1"·0·-1·1.5·"" → 400 fields.version', bad.length === 0, bad.join(','));
    // 프로세스 간 동시 요청
    const v3 = await ver(id);
    const both = await Promise.all([patch('fin.member', id, { version: v3, title: '동시 A' }), patch('fin.member2', id, { version: v3, title: '동시 B' }, B2)]);
    const st = both.map((r) => r.status).sort();
    R.check('C6-15', '다른 프로세스(3200·3201) 동시 series PATCH 같은 version → 200 1건 + 409 1건, version +1만', same(st, [200, 409]) && evRow(id).version === v3 + 1, `${st}`);
    const v4 = await ver(id);
    const both2 = await Promise.all([del('fin.member', id, `version=${v4}&scope=occurrence&date=2026-12-25`), del('fin.member2', id, `version=${v4}&scope=occurrence&date=2026-12-25`, B2)]);
    const st2 = both2.map((r) => r.status).sort();
    R.check('C6-15', '동시 같은 회차 삭제 → 204 1건 + 409 1건, cancelled 예외 1행', same(st2, [204, 409]) && excRows(id, true).filter((x) => x.occurrence_date === '2026-12-25').length === 1, `${st2}`);
    const v5 = await ver(id);
    const both3 = await Promise.all([patch('fin.member', id, { version: v5, scope: 'occurrence', occurrence_date: '2026-12-18', title: '동시 회차 A' }), patch('fin.member2', id, { version: v5, scope: 'occurrence', occurrence_date: '2026-12-18', title: '동시 회차 B' }, B2)]);
    const st3 = both3.map((r) => r.status).sort();
    R.check('C6-15', '동시 같은 회차 수정 → 200 1건 + 409 1건, 예외 1행', same(st3, [200, 409]) && excRows(id, true).filter((x) => x.occurrence_date === '2026-12-18').length === 1, `${st3}`);
  }

  // ================= 처리 순서 (C6-17·F8, S6-70) =================
  {
    const id = await setE({ end_type: 'until', until: '2026-12-31' }, ['12-18']);
    const v = await ver(id);
    const before = snap(id);
    const o1 = await patch('cfo', id, { version: v - 1, title: '' });
    R.check('S6-70', 'CFO가 팀 일정에 낡은 version + 빈 제목 PATCH → 403 FORBIDDEN(409·400보다 먼저)', err(o1, 403, 'FORBIDDEN') && hasKo(o1.json.error.message), sum(o1));
    const o2 = await patch('cfo', 999999, { version: 1 }); const o2b = await patch('cfo', 'abc', { version: 1 });
    R.check('S6-70', '없는 일정 PATCH → 404 EVENT_NOT_FOUND(403보다 먼저)', err(o2, 404, 'EVENT_NOT_FOUND') && err(o2b, 404, 'EVENT_NOT_FOUND'), `${o2.status} ${o2b.status}`);
    const o3 = await patch('fin.member', id, { scope: 'occurrence', occurrence_date: '2026-12-18', title: '' });
    R.check('F8', 'version 누락 + cancelled 회차 + 빈 제목 → 400 fields.version(먼저)', fieldErr(o3, 'version'), sum(o3));
    const o4 = await patch('fin.member', id, { version: v - 1, scope: 'occurrence', occurrence_date: '2026-12-18', title: '' });
    R.check('F8', '낡은 version + cancelled 회차 → 404 OCCURRENCE_NOT_FOUND(409보다 먼저)', err(o4, 404, 'OCCURRENCE_NOT_FOUND'), sum(o4));
    const o5 = await patch('fin.member', id, { version: v - 1, scope: 'occurrence', occurrence_date: '2026-12-11', title: '' });
    R.check('F8', '낡은 version + 정상 회차 + 빈 제목 → 409(입력 400보다 먼저)', err(o5, 409, 'VERSION_CONFLICT'), sum(o5));
    const o6 = await patch('fin.member', id, { version: v - 1, title: '' });
    R.check('F8', '시리즈: 낡은 version + 빈 제목 → 409', err(o6, 409, 'VERSION_CONFLICT'), sum(o6));
    const o7 = await call('POST', '/api/calendars/cfo/events', 'fin.member', { title: '' });
    const o8 = await call('POST', '/api/calendars/team-9/events', 'cfo', { title: '' });
    R.check('C6-17', 'POST: 권한 밖 캘린더 + 빈 본문 → 403(400보다 먼저), 없는 캘린더 → 404(403보다 먼저)', err(o7, 403, 'FORBIDDEN') && err(o8, 404, 'CALENDAR_NOT_FOUND'), `${o7.status} ${o8.status}`);
    R.check('C6-17', '거부된 요청 후 데이터 불변', snap(id) === before, '');
  }

  // ================= 권한 대조표 (C6-02, P01·P03, S6-60~66) =================
  {
    const CALS = ['cfo', 'team-1', 'team-2', 'team-3'];
    const owner = (cal) => (cal === 'cfo' ? 'cfo' : 'fin.member');
    const fx = {};
    for (const cal of CALS) fx[cal] = (await mk(owner(cal), cal, timed('2026-11-02', '09:00', '2026-11-02', '10:00', { title: `QA6 권한 ${cal}`, ...recur('weekly') }))).event_id;
    const allowed = (who, cal) => (cal === 'cfo' ? who === 'cfo' : who !== 'cfo');
    let k = 0; const bad = [];
    for (const who of ACTIVE) {
      for (const cal of CALS) {
        const ok = allowed(who, cal); const id = fx[cal];
        const res = {};
        // 조회
        const g = await month(who, cal, '2026-11'); const gd = await getEv(id, null, who);
        res.view = g.status === 200 && g.json.events.some((e) => e.event_id === id) && g.json.can_edit === ok && gd.status === 200 && gd.json.can_edit === ok && gd.json.can_delete === ok;
        // 등록
        const cntBefore = qdb('SELECT COUNT(*) n FROM calendar_events WHERE calendar_id=?', cal)[0].n;
        const p = await tryMk(who, cal, allDay('2026-11-10', '2026-11-10', { title: `QA6 권한 등록 ${who}` }));
        res.post = ok ? p.status === 201 && p.json.created_by.user_id === U[who] : err(p, 403, 'FORBIDDEN') && qdb('SELECT COUNT(*) n FROM calendar_events WHERE calendar_id=?', cal)[0].n === cntBefore;
        // 회차 수정 / 회차 삭제 / 전체 수정
        const dOcc = addD('2026-11-02', 7 * (++k)); const dDel = addD('2026-11-02', 7 * (++k));
        const s0 = snap(id);
        const po = await patch(who, id, { version: await ver(id), scope: 'occurrence', occurrence_date: dOcc, title: `회차 ${who}` });
        res.patchOcc = ok ? po.status === 200 && po.json.created_by.user_id === U[owner(cal)] && po.json.occurrence.updated_by.user_id === U[who] && po.json.updated_by.user_id === U[who] : err(po, 403, 'FORBIDDEN') && snap(id) === s0;
        const s1 = snap(id);
        const dl = await del(who, id, `version=${await ver(id)}&scope=occurrence&date=${dDel}`);
        res.delOcc = ok ? dl.status === 204 : err(dl, 403, 'FORBIDDEN') && snap(id) === s1;
        const s2 = snap(id);
        const ps = await patch(who, id, { version: await ver(id), location: `장소 ${who}` });
        res.patchSeries = ok ? ps.status === 200 && ps.json.created_by.user_id === U[owner(cal)] && ps.json.updated_by.user_id === U[who] && ps.json.location === `장소 ${who}` : err(ps, 403, 'FORBIDDEN') && snap(id) === s2;
        // 전체 삭제(다른 등록자 일정)
        const t = await mk(owner(cal), cal, allDay('2026-11-11', '2026-11-11', { title: `QA6 삭제 대상 ${who}`, ...recur('daily', 'count', { count: 2 }) }));
        const s3 = snap(t.event_id);
        const ds = await del(who, t.event_id, 'version=1&scope=series');
        res.delSeries = ok ? ds.status === 204 && evRow(t.event_id).deleted_by === U[who] : err(ds, 403, 'FORBIDDEN') && snap(t.event_id) === s3;
        matrix.push({ tag: 'PERM', who, cal, allowed: ok, statuses: { post: p.status, patchOcc: po.status, delOcc: dl.status, patchSeries: ps.status, delSeries: ds.status }, res });
        for (const [op, v] of Object.entries(res)) if (!v) bad.push(`${who}/${cal}/${op}(${ok ? '허용' : '거부'})`);
      }
    }
    R.check('C6-02/P01/P03/S6-60~64', `권한 대조표 활성 10계정 × 4캘린더 × (조회·등록·회차 수정·회차 삭제·전체 수정·전체 삭제) = ${ACTIVE.length * 4 * 6}칸: 팀 캘린더 = 팀원·팀장 전 팀(다른 등록자 포함), CFO 캘린더 = CFO만, 거부 시 403 FORBIDDEN·데이터 불변, 등록자 유지·수정자 갱신`, bad.length === 0, bad.slice(0, 10).join(', '));
    const pt = await call('POST', '/api/tasks', 'cfo', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'QA6 CFO 업무' });
    R.check('S6-63/P03', 'CFO 주간업무 작성 POST /api/tasks → 403 (회귀)', pt.status === 403, sum(pt));
    const ce = await getEv(fx.cfo, '2026-11-02', 'fin.member');
    R.check('S6-62/P03', '팀원(김재무)이 CFO 일정 상세 조회 200, can_edit·can_delete false, 등록자 강씨에프오', ce.status === 200 && ce.json.can_edit === false && ce.json.can_delete === false && ce.json.created_by.display_name === '강씨에프오' && ce.json.calendar_name === 'CFO', sum(ce).slice(0, 120));
    // S6-03: 조회 결과 역할 무관 동일
    const diff = [];
    for (const cal of CALS) for (const m of ['2026-11', '2026-12']) {
      const a = await month('law.member', cal, m); const c = await month('cfo', cal, m); const f = await month('plan.leader', cal, m);
      if (!(a.status === 200 && same(a.json.events, c.json.events) && same(a.json.events, f.json.events))) diff.push(`${cal}/${m}`);
    }
    R.check('S6-03/C6-01', '4개 캘린더 × 2개월 events: 팀원·팀장·CFO 응답 목록 동일(조회 역할 무관)', diff.length === 0, diff.join(','));
  }

  // ================= 미로그인·중지 계정 (S6-67·S6-68) =================
  {
    const e = await mk('fin.member', 'team-2', allDay('2026-11-30', '2026-11-30', { title: 'QA6 인증' }));
    const eps = [['GET', '/api/calendars'], ['GET', '/api/calendars/team-2/events?month=2026-11'], ['POST', '/api/calendars/team-2/events', allDay('2026-11-30')], ['GET', `/api/events/${e.event_id}`], ['PATCH', `/api/events/${e.event_id}`, { version: 1, title: 'x' }], ['DELETE', `/api/events/${e.event_id}?version=1`]];
    const r401 = [];
    for (const [m, p, b] of eps) { const r = await call(m, p, null, b); if (!err(r, 401, 'UNAUTHENTICATED')) r401.push(`${m} ${p}:${r.status}`); }
    const bogus = await raw(B, 'GET', '/api/calendars', { headers: { cookie: 'ww_session=deadbeef' } });
    R.check('S6-68', '미로그인 6개 엔드포인트(+캘린더 목록) → 401 UNAUTHENTICATED, 위조 세션 401, 데이터 불변', r401.length === 0 && bogus.status === 401 && evRow(e.event_id).version === 1, r401.join(','));
    const l0 = await login('stopped.member');
    R.check('S6-67', '서중지(중지) dev 로그인 → 403 ACCOUNT_INACTIVE', err(l0, 403, 'ACCOUNT_INACTIVE'), sum(l0));
    const f1 = path.join(TMPD, 'roster_active.md'); fs.writeFileSync(f1, activateStopped(ROSTER));
    const s1 = npmSeed(f1);
    const l1 = await login('stopped.member');
    const pre = await tryMk('stopped.member', 'team-2', allDay('2026-11-25', '2026-11-25', { title: 'QA6 중지 전 등록' }));
    const s2 = npmSeed(null);
    const res = [];
    for (const [m, p, b] of [...eps, ['GET', `/api/events/${pre.json?.event_id}`]]) { const r = await call(m, p, 'stopped.member', b); res.push(`${m} ${p.split('?')[0]}:${r.status}${r.json?.error?.code ? '/' + r.json.error.code : ''}`); }
    const allDenied = res.every((x) => /:(401\/UNAUTHENTICATED|403\/ACCOUNT_INACTIVE)$/.test(x));
    R.check('S6-67/P01', '명단 사본 사용 반영 → 로그인·등록 201 → 원 명단 재반영(중지) → 같은 세션의 조회 포함 모든 일정 요청 거부(seed가 중지 계정 세션 삭제 → 401, 기존 공통 처리)', s1.code === 0 && l1.status === 200 && pre.status === 201 && s2.code === 0 && allDenied && evRow(e.event_id).version === 1, `seed=${s1.code}/${s2.code} login=${l1.status} pre=${pre.status} | ${res.join(' ; ')}`);
    // 세션이 남은 상태에서 계정만 중지된 경우(403 경로): 시험 DB에서 재활성·로그인 후 users.is_active만 0으로 바꾼다(세션 행 유지)
    //   (첫 거부 응답이 그 계정의 세션을 모두 지우므로 엔드포인트마다 재활성·재로그인 후 중지)
    const setActive = (v) => { const w = new DatabaseSync(DB); try { w.exec('PRAGMA busy_timeout=5000'); w.prepare('UPDATE users SET is_active = ? WHERE user_id = ?').run(v, U['stopped.member']); } finally { w.close(); } };
    const res2 = [];
    for (const [m, p, bb] of eps) { setActive(1); await login('stopped.member'); setActive(0); const r = await call(m, p, 'stopped.member', bb); res2.push(`${m} ${p.split('?')[0]}:${r.status}${r.json?.error?.code ? '/' + r.json.error.code : ''}`); }
    const again = await call('GET', '/api/calendars', 'stopped.member');
    npmSeed(null);
    const stillStopped = qdb('SELECT is_active FROM users WHERE user_id=?', U['stopped.member'])[0].is_active === 0;
    R.check('S6-67/C6-01', '세션 유지 + 계정 중지 → 조회 포함 일정 6개 엔드포인트 모두 403 ACCOUNT_INACTIVE, 이후 같은 세션 401(세션 정리), 데이터 불변', res2.every((x) => /:403\/ACCOUNT_INACTIVE$/.test(x)) && again.status === 401 && stillStopped && evRow(e.event_id).version === 1, res2.join(' ; ') + ' | after=' + again.status);
    const kept = await getEv(pre.json.event_id, null, 'fin.member');
    R.check('S6-67', '중지 후에도 그 계정이 등록한 일정은 유지·등록자 서중지 표시(과거 기록 유지)', kept.status === 200 && kept.json.created_by.display_name === '서중지' && (await occOf(pre.json.event_id, '2026-11')).length === 1, sum(kept).slice(0, 120));
  }

  // ================= 기본 월(KST) — 서버 C =================
  {
    const bad = [];
    for (const [fn, expM] of [['2026-11-30T23:30:00Z', '2026-12'], ['2028-02-29T23:59:00+09:00', '2028-02'], ['2026-12-31T15:00:00Z', '2027-01'], ['2026-12-31T14:59:00Z', '2026-12']]) {
      const s = await startServer({ ...BASE_ENV, PORT: '3202', FAKE_NOW: fn });
      try {
        const t = tokenFrom((await raw(s.base, 'POST', '/api/dev/login', { body: { user_id: U['fin.member'] } })).setCookies);
        const r = await raw(s.base, 'GET', '/api/calendars/team-2/events', { headers: { cookie: `ww_session=${t}` } });
        const c = await raw(s.base, 'GET', '/api/calendars', { headers: { cookie: `ww_session=${t}` } });
        if (!(r.json?.month === expM && c.json?.today_kst?.startsWith(expM))) bad.push(`${fn}→${r.json?.month}/${c.json?.today_kst}`);
      } finally { await s.stop(); }
    }
    R.check('C6-06/C01', 'month 생략 기본 월 = FAKE_NOW의 KST 월(UTC 경계 4건: 11-30T23:30Z→12월, 12-31T15:00Z→2027-01, 14:59Z→12월, 윤일)', bad.length === 0, bad.join(','));
  }

  // ================= S6-90 마이그레이션 v7 → v8 =================
  {
    const hashDb = (p) => { const d = new DatabaseSync(p, { readOnly: true }); try {
      const v = d.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value;
      const h = (sql) => { try { return crypto.createHash('sha256').update(JSON.stringify(d.prepare(sql).all())).digest('hex').slice(0, 16); } catch { return 'X'; } };
      const n = (t) => { try { return d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch { return null; } };
      return { v, users: h('SELECT * FROM users ORDER BY user_id'), teams: h('SELECT * FROM teams ORDER BY team_id'), groups: h('SELECT * FROM team_groups ORDER BY 1,2'), tasks: h('SELECT * FROM weekly_tasks ORDER BY task_id'), comments: h('SELECT * FROM task_comments ORDER BY comment_id'), sessions: h('SELECT * FROM sessions ORDER BY 1'), auth: h('SELECT * FROM auth_events ORDER BY 1'),
        nTasks: n('weekly_tasks'), nComments: n('task_comments'), nEvents: n('calendar_events'), nExc: n('calendar_event_exceptions') };
    } finally { d.close(); } };
    const cp = (src, dst) => { rmDb(dst); for (const s of ['', '-wal', '-shm']) if (fs.existsSync(src + s)) fs.copyFileSync(src + s, dst + s); };
    const SRC = path.join(OUT, 's6_v7src');
    let port = 3203;
    for (const name of ['s5_policy_oldv7_api', 's5_mig']) {
      const src = path.join(SRC, `${name}.db`);
      if (!fs.existsSync(src)) { R.check('S6-90', `v7 원본 ${name} 없음`, false, src); continue; }
      const dst = path.join(OUT, `s6_mig_${name}.db`); cp(src, dst);
      const pre = hashDb(dst);
      const m = await startServer({ ...BASE_ENV, DB_PATH: dst, PORT: String(port++), FAKE_NOW: FN });
      try {
        const post = hashDb(dst);
        const keys = ['users', 'teams', 'groups', 'tasks', 'comments', 'sessions'];
        R.check('S6-90', `v7 DB(${name}: 업무 ${pre.nTasks}건·코멘트 ${pre.nComments}건) 기동 → schema 8, users·teams·team_groups·weekly_tasks·task_comments·sessions 해시 동일, 일정 테이블 빈 상태, 로그 '7 -> 8'`, pre.v === '7' && post.v === '8' && keys.every((k) => pre[k] === post[k]) && post.nEvents === 0 && post.nExc === 0 && /7 -> 8/.test(m.log), `pre=${JSON.stringify(pre)} post=${JSON.stringify(post)} log=${m.log.split('\n').filter((x) => /migrate/.test(x)).join('|')}`);
        const ma = (await raw(m.base, 'GET', '/api/dev/accounts')).json;
        const fid = ma.find((a) => a.email === 'fin.member@example.com').user_id;
        const tk = `ww_session=${tokenFrom((await raw(m.base, 'POST', '/api/dev/login', { body: { user_id: fid } })).setCookies)}`;
        const d = new DatabaseSync(dst, { readOnly: true });
        let tid, nc;
        try { const row = d.prepare('SELECT task_id, COUNT(c.comment_id) n FROM weekly_tasks t LEFT JOIN task_comments c USING(task_id) WHERE t.deleted_at IS NULL AND (c.deleted_at IS NULL OR c.comment_id IS NULL) GROUP BY task_id ORDER BY n DESC LIMIT 1').get(); tid = row.task_id; nc = row.n; } finally { d.close(); }
        const gt = await raw(m.base, 'GET', `/api/tasks/${tid}`, { headers: { cookie: tk } });
        const gc = await raw(m.base, 'GET', `/api/tasks/${tid}/comments`, { headers: { cookie: tk } });
        const ne = await raw(m.base, 'POST', '/api/calendars/team-2/events', { headers: { cookie: tk }, body: allDay('2026-11-30', '2026-11-30', { title: 'QA6 마이그레이션 후' }) });
        R.check('S6-90', `마이그레이션 DB에서 기존 업무(${tid}) 조회 200·코멘트 ${nc}건 그대로, 일정 등록 201`, gt.status === 200 && gc.status === 200 && (gc.json.comments || []).length === nc && gt.json.comment_count === nc && ne.status === 201, `${gt.status} ${gc.status} ${(gc.json?.comments || []).length}/${nc} ${ne.status}`);
      } finally { await m.stop(); }
    }
    // 실패 시 원상태: v7 사본에 calendar_events 이름의 VIEW를 만들어 v8 단계가 실패하게 함
    {
      const dst = path.join(OUT, 's6_mig_fail.db'); cp(path.join(SRC, 's5_policy_oldv7_api.db'), dst);
      { const d = new DatabaseSync(dst); try { d.exec('CREATE VIEW calendar_events AS SELECT 1 AS x'); } finally { d.close(); } }
      const pre = hashDb(dst);
      let exited = '', log = '';
      try { const m = await startServer({ ...BASE_ENV, DB_PATH: dst, PORT: String(port++), FAKE_NOW: FN }); log = m.log; await m.stop(); exited = 'started'; } catch (e) { exited = 'exited'; log = e.message; }
      const post = hashDb(dst);
      const d = new DatabaseSync(dst, { readOnly: true }); let hasExc; try { hasExc = !!d.prepare("SELECT 1 FROM sqlite_master WHERE name='calendar_event_exceptions'").get(); } finally { d.close(); }
      R.check('S6-90', 'v7→v8 단계 실패(충돌 객체) → 서버 기동 중단, schema 7 그대로, 기존 데이터 해시 동일, 새 테이블 없음(원상태)', exited === 'exited' && post.v === '7' && ['users', 'tasks', 'comments', 'sessions'].every((k) => pre[k] === post[k]) && !hasExc, `${exited} v=${post.v} exc=${hasExc} ${log.split('\n').slice(0, 3).join(' | ').slice(0, 200)}`);
    }
  }

  // ================= 3000 dev 서버·data/app.db (읽기 위주) =================
  {
    const d = new DatabaseSync(APPDB, { readOnly: true });
    let info;
    try { info = { v: d.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value, tasks: d.prepare('SELECT COUNT(*) n FROM weekly_tasks').get().n, live: d.prepare('SELECT COUNT(*) n FROM weekly_tasks WHERE deleted_at IS NULL').get().n, comments: d.prepare('SELECT COUNT(*) n FROM task_comments').get().n, users: d.prepare('SELECT COUNT(*) n FROM users').get().n, events: d.prepare('SELECT COUNT(*) n FROM calendar_events').get().n, tables: d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('calendar_events','calendar_event_exceptions','weekly_tasks','task_comments')").get().n }; } finally { d.close(); }
    R.check('S6-90(dev)', `data/app.db(읽기 전용): schema 8, 기존 테이블·새 테이블 존재, 업무 ${info.tasks}건(삭제 안 됨 ${info.live})·코멘트 ${info.comments}건·계정 ${info.users}명 남아 있음`, info.v === '8' && info.tables === 4 && info.users === 11 && info.tasks >= 1, JSON.stringify(info));
    const D3 = 'http://127.0.0.1:3000';
    let reach = null; try { reach = await raw(D3, 'GET', '/api/dev/accounts'); } catch (e) { reach = null; }
    if (reach?.status === 200) {
      const fid = reach.json.find((a) => a.email === 'fin.member@example.com')?.user_id;
      const tk = `ww_session=${tokenFrom((await raw(D3, 'POST', '/api/dev/login', { body: { user_id: fid } })).setCookies)}`;
      const h = { cookie: tk };
      const cl = await raw(D3, 'GET', '/api/calendars', { headers: h });
      const ev = await raw(D3, 'GET', '/api/calendars/team-2/events?month=2026-11', { headers: h });
      const cr = await raw(D3, 'POST', '/api/calendars/team-2/events', { headers: h, body: { title: 'QA6 dev 스모크(자동 삭제)', all_day: false, start_date: '2026-12-31', start_time: '23:00', end_date: '2027-01-01', end_time: '01:00', recurrence: { freq: 'weekly', end_type: 'count', count: 2 } } });
      const j = cr.status === 201 ? await raw(D3, 'GET', '/api/calendars/team-2/events?month=2027-01', { headers: h }) : null;
      const dl = cr.status === 201 ? await raw(D3, 'DELETE', `/api/events/${cr.json.event_id}?version=${cr.json.version}&scope=series`, { headers: h }) : null;
      const gone = cr.status === 201 ? await raw(D3, 'GET', `/api/events/${cr.json.event_id}`, { headers: h }) : null;
      R.check('dev 3000', '실행 중 dev 서버(3000)도 6단계 코드: calendars·events 200(can_edit 포함), QA6 반복 일정 등록 201 → 2027-01에 occ 12-31·01-07 → 전체 삭제 204 → 404(정리 완료)', cl.status === 200 && ev.status === 200 && typeof ev.json.can_edit === 'boolean' && cr.status === 201 && same(j.json.events.filter((e) => e.event_id === cr.json.event_id).map((e) => e.occurrence_date), ['2026-12-31', '2027-01-07']) && dl.status === 204 && gone.status === 404, `${cl.status} ${ev.status} ${cr.status} ${dl?.status} ${gone?.status}`);
    } else R.check('dev 3000', '실행 중 dev 서버(3000) 접속', false, '접속 불가 — 미검증');
  }
  R.check('S6-04', `모든 events 응답(${sortChecked}회) 정렬 = 시작일 → 종일 먼저 → 시작 시각 → event_id → occurrence_date`, sortBad.length === 0 && sortChecked > 100, sortBad.slice(0, 5).join(','));
} catch (e) {
  R.check('실행', '스크립트 예외 없이 완료', false, e.stack);
} finally {
  await srv.stop(); await srv2.stop();
  fs.rmSync(TMPD, { recursive: true, force: true });
  R.check('안전', '명단 사본은 저장소 밖 임시 폴더에서 삭제', !fs.existsSync(TMPD), TMPD);
  fs.writeFileSync(path.join(OUT, 's6_api_matrix.json'), JSON.stringify(matrix, null, 1));
  R.save('s6_api_results.json');
}
