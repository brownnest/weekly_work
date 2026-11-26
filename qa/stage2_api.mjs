// 2단계 API 독립 검증 (qa-reviewer). 실행: node qa/stage2_api.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계): 계약 변경에 따른 기대값 갱신 — schema_version 7→8, events 응답에 can_edit 추가(api_contract_stage6 C절).
// - FAKE_NOW별로 서버를 다시 띄워 /api/weeks/current, /api/calendars, /api/teams/:id/weekly, events 기본 월을 확인한다.
// - 같은 시나리오를 서버 프로세스 TZ=UTC, TZ=America/Los_Angeles에서도 반복한다(KST 고정 계산 확인).
// - 기대값은 docs/stage2_spec.md 3.1 표와 docs/api_contract_stage2.md B·C절에서 손으로 옮긴 값이다(제품 코드 import 없음).
// DB: qa/out/s2_api*.db (매 실행 초기화), 포트 3110~3114.
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, OUT, rmDb, startServer, raw, tokenFrom, Results, deepEq } from './lib.mjs';

const R = new Results();
const DB = path.join(OUT, 's2_api.db');
rmDb(DB);

// [id, FAKE_NOW, today_kst, report, aStart, aEnd, pStart, pEnd, prev, next]
const W = [
  ['S2-01', '2026-11-23T09:00:00+09:00', '2026-11-23', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-02', '2026-11-24T10:00:00+09:00', '2026-11-24', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-03', '2026-11-27T18:00:00+09:00', '2026-11-27', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-04', '2026-11-28T10:00:00+09:00', '2026-11-28', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-05', '2026-11-29T23:59:59+09:00', '2026-11-29', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-06', '2026-11-30T00:00:00+09:00', '2026-11-30', '2026-12-04', '2026-11-30', '2026-12-04', '2026-12-07', '2026-12-11', '2026-11-27', '2026-12-11'],
  ['S2-07', '2026-11-29T14:59:59Z', '2026-11-29', '2026-11-27', '2026-11-23', '2026-11-27', '2026-11-30', '2026-12-04', '2026-11-20', '2026-12-04'],
  ['S2-08', '2026-11-29T15:00:00Z', '2026-11-30', '2026-12-04', '2026-11-30', '2026-12-04', '2026-12-07', '2026-12-11', '2026-11-27', '2026-12-11'],
  ['S2-09', '2026-12-27T12:00:00+09:00', '2026-12-27', '2026-12-25', '2026-12-21', '2026-12-25', '2026-12-28', '2027-01-01', '2026-12-18', '2027-01-01'],
  ['S2-10', '2026-12-28T09:00:00+09:00', '2026-12-28', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
  ['S2-11', '2026-12-31T10:00:00+09:00', '2026-12-31', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
  ['S2-12', '2027-01-01T10:00:00+09:00', '2027-01-01', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
  ['S2-13', '2027-01-02T10:00:00+09:00', '2027-01-02', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
  ['S2-14', '2027-01-03T10:00:00+09:00', '2027-01-03', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
  ['S2-15', '2027-01-04T09:00:00+09:00', '2027-01-04', '2027-01-08', '2027-01-04', '2027-01-08', '2027-01-11', '2027-01-15', '2027-01-01', '2027-01-15'],
  ['S2-16', '2026-12-31T15:00:00Z', '2027-01-01', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'],
];
// 라벨 기대값 (계약 B·C절: 시작·종료 연도가 다를 때만 양쪽 연도)
const LABELS = {
  'S2-02': ['2026년 11월 27일(금) 보고', '11/23(월) ~ 11/27(금)', '11/30(월) ~ 12/04(금)'],
  'S2-06': ['2026년 12월 4일(금) 보고', '11/30(월) ~ 12/04(금)', '12/07(월) ~ 12/11(금)'],
  'S2-09': ['2026년 12월 25일(금) 보고', '12/21(월) ~ 12/25(금)', '2026/12/28(월) ~ 2027/01/01(금)'],
  'S2-11': ['2027년 1월 1일(금) 보고', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)'],
  'S2-15': ['2027년 1월 8일(금) 보고', '01/04(월) ~ 01/08(금)', '01/11(월) ~ 01/15(금)'],
};
const WEEK_KEYS = ['report_date', 'report_label', 'today_kst', 'is_current', 'actual', 'plan', 'prev_report_date', 'next_report_date'].sort();

async function login(B, local) {
  const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
  const a = acc.find((x) => x.email === `${local}@example.com`);
  const r = await raw(B, 'POST', '/api/dev/login', { body: { user_id: a.user_id } });
  return { cookie: `ww_session=${tokenFrom(r.setCookies)}`, user_id: a.user_id };
}
const get = (B, p, cookie, extra = {}) => raw(B, 'GET', p, { headers: { cookie, ...extra } });

function checkWeek(tag, id, w, row, isCurrent = true) {
  const [, , today, rep, as, ae, ps, pe, prev, next] = row;
  const ok = w && w.today_kst === today && w.report_date === rep && w.actual?.start === as && w.actual?.end === ae && w.plan?.start === ps && w.plan?.end === pe
    && w.prev_report_date === prev && w.next_report_date === next && w.is_current === isCurrent && deepEq(Object.keys(w).sort(), WEEK_KEYS);
  R.check(id, `${tag} today ${today} → 보고 ${rep}, 실적 ${as}~${ae}, 계획 ${ps}~${pe}, prev/next ${prev}/${next}, is_current ${isCurrent}`, ok,
    w ? `${w.today_kst} ${w.report_date} ${w.actual?.start}~${w.actual?.end} ${w.plan?.start}~${w.plan?.end} ${w.prev_report_date}/${w.next_report_date} cur=${w.is_current}` : 'null');
  if (LABELS[id]) {
    const [rl, al, pl] = LABELS[id];
    R.check(id, `${tag} 라벨 "${rl}" / "${al}" / "${pl}"`, w.report_label === rl && w.actual.label === al && w.plan.label === pl, `${w.report_label} / ${w.actual.label} / ${w.plan.label}`);
  }
}

// ---------- 1) FAKE_NOW × 서버 TZ ----------
const TZS = [undefined, 'UTC', 'America/Los_Angeles'];
let port = 3110;
for (const tz of TZS) {
  const tag = tz ? `[TZ=${tz}]` : '[TZ 기본(Asia/Seoul)]';
  for (const row of W) {
    const [id, fake, today] = row;
    const env = { PORT: String(port), HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: fake };
    if (tz) env.TZ = tz;
    const srv = await startServer(env);
    try {
      const B = srv.base;
      const { cookie } = await login(B, 'fin.member');
      const cur = await get(B, '/api/weeks/current', cookie);
      checkWeek(tag, id, cur.json, row, true);
      if (!tz) {
        const cal = await get(B, '/api/calendars', cookie);
        const tw = await get(B, '/api/teams/2/weekly', cookie);
        const ev = await get(B, '/api/calendars/team-2/events', cookie);
        R.check(id, `${tag} /api/calendars today_kst=${today}`, cal.json?.today_kst === today, cal.json?.today_kst);
        R.check(id, `${tag} /api/teams/2/weekly(report_date 생략) week = /weeks/current, actual/plan 범위·items []`,
          deepEq(tw.json?.week, cur.json) && tw.json.actual.start === row[4] && tw.json.actual.end === row[5] && tw.json.plan.start === row[6] && tw.json.plan.end === row[7]
          && deepEq(tw.json.actual.items, []) && deepEq(tw.json.plan.items, []), JSON.stringify({ a: tw.json?.actual, p: tw.json?.plan }));
        R.check(id, `${tag} events month 생략 → KST 월 ${today.slice(0, 7)}`, ev.json?.month === today.slice(0, 7), ev.json?.month);
      }
      if (tz === 'America/Los_Angeles' && id === 'S2-02') {
        // 서버 프로세스가 실제로 다른 시간대에서 돌았는지(로그로 확인 불가하므로 별도 node로 확인)
      }
    } finally {
      await srv.stop();
    }
  }
  port++;
}
// TZ 적용 여부 자체 확인(Windows Node에서 TZ 환경 변수가 반영되는지)
for (const tz of ['UTC', 'America/Los_Angeles']) {
  const out = await new Promise((res) => {
    const c = spawn(process.execPath, ['-e', 'console.log(new Date(Date.UTC(2026,10,29,15,0,0)).getDate()+"|"+Intl.DateTimeFormat().resolvedOptions().timeZone)'], { env: { ...process.env, TZ: tz } });
    let s = ''; c.stdout.on('data', (b) => (s += b)); c.on('exit', () => res(s.trim()));
  });
  const expDate = tz === 'UTC' ? '29' : '29'; // 2026-11-29T15:00Z → UTC 29일, LA 29일(07:00). KST라면 30일
  R.check('TZ', `서버 프로세스 TZ=${tz} 실제 반영(로컬 날짜 ${expDate}일, KST였다면 30일)`, out.startsWith(`${expDate}|`) && out.includes(tz), out);
}

// ---------- 2) 지정 주차·오류·권한 (FAKE_NOW 2026-11-24T10:00+09:00) ----------
const srv = await startServer({ PORT: '3113', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const B = srv.base;
const db = new DatabaseSync(DB);
db.exec('PRAGMA busy_timeout=5000');
try {
  const fin = await login(B, 'fin.member');
  const C = fin.cookie;
  const cur = (await get(B, '/api/weeks/current', C)).json;
  const s20 = await get(B, '/api/weeks?report_date=2026-11-27', C);
  R.check('S2-20', '/api/weeks?report_date=2026-11-27 = /current 객체, is_current true', s20.status === 200 && deepEq(s20.json, cur) && s20.json.is_current === true);
  const s21 = await get(B, '/api/weeks?report_date=2027-01-01', C);
  checkWeek('', 'S2-21', s21.json, ['S2-21', '', '2026-11-24', '2027-01-01', '2026-12-28', '2027-01-01', '2027-01-04', '2027-01-08', '2026-12-25', '2027-01-08'], false);
  const s22a = await get(B, '/api/weeks?report_date=2026-11-20', C);
  checkWeek('과거', 'S2-22', s22a.json, ['', '', '2026-11-24', '2026-11-20', '2026-11-16', '2026-11-20', '2026-11-23', '2026-11-27', '2026-11-13', '2026-11-27'], false);
  const s22b = await get(B, '/api/weeks?report_date=2026-12-04', C);
  checkWeek('미래', 'S2-22', s22b.json, ['', '', '2026-11-24', '2026-12-04', '2026-11-30', '2026-12-04', '2026-12-07', '2026-12-11', '2026-11-27', '2026-12-11'], false);
  // 먼 과거·미래(범위 제한 없음 WK-07)·윤년
  const far = await get(B, '/api/weeks?report_date=2028-03-03', C);
  R.check('WK-07', '먼 미래 2028-03-03(윤년 2/29 포함 주) 200, 실적 2028-02-28~03-03', far.status === 200 && far.json.actual.start === '2028-02-28' && far.json.actual.end === '2028-03-03' && far.json.actual.label === '02/28(월) ~ 03/03(금)', far.json?.actual?.label);
  for (const d of ['2026-11-26', '2026-11-28', '2026-11-23', '2026-11-29', '2027-01-02']) {
    const r = await get(B, `/api/weeks?report_date=${d}`, C);
    R.check('S2-23', `report_date=${d}(금요일 아님) → 400 INVALID_REPORT_DATE`, r.status === 400 && r.json?.error?.code === 'INVALID_REPORT_DATE' && /[가-힣]/.test(r.json.error.message), `${r.status} ${r.text}`);
  }
  const badQs = ['report_date=20261127', 'report_date=2026-13-01', 'report_date=2026-02-30', 'report_date=', 'report_date=2026-11-27T00:00', 'report_date=%202026-11-27', 'report_date=2026-1-27', 'report_date=abc', '', 'report_date=2026-11-27&report_date=2026-12-04', 'report_date[]=2026-11-27', 'report_date=2027-02-29', 'report_date=0000-01-07'];
  for (const qs of badQs) {
    const r = await get(B, `/api/weeks${qs ? '?' + qs : ''}`, C);
    R.check('S2-24', `/api/weeks?${qs || '(쿼리 없음)'} → 400 BAD_REQUEST`, r.status === 400 && r.json?.error?.code === 'BAD_REQUEST', `${r.status} ${r.text}`);
  }
  // 팀 주간의 report_date 오류
  for (const [qs, st, code] of [['report_date=2026-11-26', 400, 'INVALID_REPORT_DATE'], ['report_date=abc', 400, 'BAD_REQUEST'], ['report_date=2026-02-30', 400, 'BAD_REQUEST'], ['report_date=2027-01-01', 200, null], ['report_date=', 200, null]]) {
    const r = await get(B, `/api/teams/2/weekly?${qs}`, C);
    R.check('S2-35', `/api/teams/2/weekly?${qs} → ${st}${code ? ' ' + code : ''}`, r.status === st && (code ? r.json?.error?.code === code : true), `${r.status} ${r.json?.error?.code ?? r.json?.week?.report_date}`);
  }
  for (const t of ['99', '0', '4', 'abc', '2.0', '02', '-1', '%20']) {
    const r = await get(B, `/api/teams/${t}/weekly`, C);
    R.check('S2-35', `/api/teams/${t}/weekly → 404 TEAM_NOT_FOUND`, r.status === 404 && r.json?.error?.code === 'TEAM_NOT_FOUND', `${r.status} ${r.text}`);
  }
  // 팀 응답 형식
  const expTeams = {
    1: { team_id: 1, team_name: '기획팀', groups: ['IR', '기획'], default_group: null },
    2: { team_id: 2, team_name: '재무팀', groups: ['자금', '회계'], default_group: null },
    3: { team_id: 3, team_name: '준법팀', groups: ['준법'], default_group: '준법' },
  };
  for (const t of [1, 2, 3]) {
    const r = await get(B, `/api/teams/${t}/weekly?report_date=2026-11-27`, C);
    R.check('S2-30/31', `/api/teams/${t}/weekly team 객체·can_edit true·키 = 계약`, r.status === 200 && deepEq(r.json.team, expTeams[t]) && r.json.can_edit === true
      && deepEq(Object.keys(r.json).sort(), ['actual', 'can_edit', 'plan', 'team', 'week']) && !r.text.includes('경영기획팀'), JSON.stringify(r.json.team));
  }
  // /api/calendars (S2-41, S2-42, CL-08)
  const expCal = (role) => {
    const m = role !== 'cfo';
    return [
      { calendar_id: 'cfo', name: 'CFO', kind: 'cfo', team_id: null, can_edit: !m },
      { calendar_id: 'team-1', name: '기획팀', kind: 'team', team_id: 1, can_edit: m },
      { calendar_id: 'team-2', name: '재무팀', kind: 'team', team_id: 2, can_edit: m },
      { calendar_id: 'team-3', name: '준법팀', kind: 'team', team_id: 3, can_edit: m },
    ];
  };
  for (const [local, role] of [['fin.member', 'member'], ['plan.leader', 'leader'], ['law.member', 'member'], ['cfo', 'cfo']]) {
    const s = await login(B, local);
    const c = await get(B, '/api/calendars', s.cookie);
    R.check(local === 'cfo' ? 'S2-42' : 'S2-41', `${local}: /api/calendars 순서 CFO→기획→재무→준법, 기본 team-2, today 2026-11-24, can_edit(${role})`,
      c.status === 200 && deepEq(c.json, { default_calendar_id: 'team-2', today_kst: '2026-11-24', calendars: expCal(role) }), c.text);
    const tw = await get(B, '/api/teams/2/weekly', s.cookie);
    const expEdit = role !== 'cfo';
    R.check(role === 'cfo' ? 'S2-36' : role === 'leader' ? 'S2-37' : 'S2-30', `${local}: /api/teams/2/weekly 조회 200, can_edit ${expEdit}`, tw.status === 200 && tw.json.can_edit === expEdit, String(tw.json?.can_edit));
    // 신원 위조 헤더·쿼리를 넣어도 can_edit 불변
    const spoof = await raw(B, 'GET', `/api/teams/2/weekly?role=${role === 'cfo' ? 'member' : 'cfo'}&user_id=1`, { headers: { cookie: s.cookie, 'x-role': role === 'cfo' ? 'member' : 'cfo', 'x-user-id': '1' } });
    const spoofC = await raw(B, 'GET', `/api/calendars?role=cfo`, { headers: { cookie: s.cookie, 'x-role': 'cfo' } });
    R.check('위조', `${local}: role·user_id 위조 쿼리·헤더 무시(can_edit ${expEdit}, calendars 동일)`, spoof.status === 200 && spoof.json.can_edit === expEdit && deepEq(spoofC.json.calendars, expCal(role)));
  }
  // events (S2-43, S2-44/45 range, S2-48)
  for (const [cid, month, range] of [['cfo', '2026-11', ['2026-11-01', '2026-11-30']], ['team-2', '2027-01', ['2027-01-01', '2027-01-31']], ['team-2', '2027-02', ['2027-02-01', '2027-02-28']], ['team-1', '2025-12', ['2025-12-01', '2025-12-31']], ['team-3', '2028-02', ['2028-02-01', '2028-02-29']], ['team-2', '2026-12', ['2026-12-01', '2026-12-31']]]) {
    const r = await get(B, `/api/calendars/${cid}/events?month=${month}`, C);
    R.check('S2-43~45', `events ${cid} ${month} → range ${range.join('~')}, events [] (6단계 계약 C절: can_edit 추가 — 조회자 김재무 기준 팀 true·CFO false)`, r.status === 200 && deepEq(r.json, { calendar_id: cid, month, range: { start: range[0], end: range[1] }, can_edit: cid !== 'cfo', events: [] }), r.text);
  }
  for (const [p, st, code] of [
    ['/api/calendars/team-9/events?month=2026-11', 404, 'CALENDAR_NOT_FOUND'],
    ['/api/calendars/TEAM-2/events?month=2026-11', 404, 'CALENDAR_NOT_FOUND'],
    ['/api/calendars/team-02/events?month=2026-11', 404, 'CALENDAR_NOT_FOUND'],
    ['/api/calendars/team-2/events?month=2026-13', 400, 'BAD_REQUEST'],
    ['/api/calendars/team-2/events?month=2026-1', 400, 'BAD_REQUEST'],
    ['/api/calendars/team-2/events?month=2026-00', 400, 'BAD_REQUEST'],
    ['/api/calendars/team-2/events?month=2026-11-01', 400, 'BAD_REQUEST'],
    ['/api/calendars/team-2/events?month=2026-11&month=2026-12', 400, 'BAD_REQUEST'],
  ]) {
    const r = await get(B, p, C);
    R.check('S2-48', `${p.replace('/api/calendars/', '')} → ${st} ${code}`, r.status === st && r.json?.error?.code === code, `${r.status} ${r.text}`);
  }
  // tasks (S2-54)
  for (const t of ['1', 'abc', '0', '-1', '999999999999']) {
    const r = await get(B, `/api/tasks/${t}`, C);
    R.check('S2-54', `/api/tasks/${t} → 404 TASK_NOT_FOUND`, r.status === 404 && r.json?.error?.code === 'TASK_NOT_FOUND', `${r.status} ${r.text}`);
  }
  // S2-25 미로그인 401
  for (const p of ['/api/weeks/current', '/api/weeks?report_date=2026-11-27', '/api/calendars', '/api/calendars/team-2/events?month=2026-11', '/api/teams/2/weekly', '/api/tasks/1']) {
    const r = await raw(B, 'GET', p);
    R.check('S2-25', `로그아웃 상태 ${p} → 401 UNAUTHENTICATED`, r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', `${r.status}`);
  }
  // 로그아웃 후 이전 쿠키
  const tmp = await login(B, 'plan.member');
  await raw(B, 'POST', '/api/logout', { headers: { cookie: tmp.cookie } });
  const afterLo = await get(B, '/api/weeks/current', tmp.cookie);
  R.check('S2-25', '로그아웃 후 이전 쿠키로 /api/weeks/current → 401', afterLo.status === 401);
  // S2-26 로그인 중 중지 → 403 후 401 (fin.member2; stopped.member는 처음부터 로그인 불가)
  const f2 = await login(B, 'fin.member2');
  const pre = await get(B, '/api/weeks/current', f2.cookie);
  db.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(f2.user_id);
  const seq = [];
  for (const p of ['/api/weeks/current', '/api/calendars', '/api/teams/2/weekly', '/api/tasks/1', '/api/weeks?report_date=2026-11-27']) seq.push((await get(B, p, f2.cookie)).status);
  R.check('S2-26', '중지 후 첫 요청 403 ACCOUNT_INACTIVE, 이후 모두 401', pre.status === 200 && seq[0] === 403 && seq.slice(1).every((s) => s === 401), JSON.stringify([pre.status, ...seq]));
  const f2b = await login(B, 'fin.member2'); // 403이어야 함 → 쿠키 없음
  R.check('S2-26', '중지 상태 재로그인 불가', f2b.cookie === 'ww_session=null');
  // 각 엔드포인트가 독립적으로 403을 내는지(첫 요청이 events·teams·tasks여도)
  for (const p of ['/api/calendars/team-2/events?month=2026-11', '/api/teams/2/weekly', '/api/tasks/1', '/api/weeks?report_date=2026-11-27', '/api/calendars']) {
    db.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(f2.user_id);
    const s = await login(B, 'fin.member2');
    db.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(f2.user_id);
    const a = await get(B, p, s.cookie), b = await get(B, p, s.cookie);
    R.check('S2-26', `중지 후 ${p} 첫 요청 403 → 401`, a.status === 403 && a.json?.error?.code === 'ACCOUNT_INACTIVE' && b.status === 401, `${a.status}/${b.status}`);
  }
  db.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(f2.user_id);
  const stopped = (await raw(B, 'GET', '/api/dev/accounts')).json.find((a) => a.email === 'stopped.member@example.com');
  const sl = await raw(B, 'POST', '/api/dev/login', { body: { user_id: stopped.user_id } });
  R.check('S2-26', 'stopped.member 로그인 403(세션 없음)', sl.status === 403 && tokenFrom(sl.setCookies) === null);
  // 원본 banner.png는 웹에서 제공되지 않음, 웹용 합성본만 제공 (S2-62)
  // 4차(화면 배치 개선) 갱신: 배너는 banner-wide*.jpg(문구 띠) + banner-scene*.jpg(인물·사인 장면)을 쓴다.
  const bp = await raw(B, 'GET', '/banner.png');
  const imgs = {};
  for (const p of ['/img/banner-wide.jpg', '/img/banner-wide@2x.jpg', '/img/banner-scene.jpg', '/img/banner-scene@2x.jpg']) { const r = await raw(B, 'GET', p); imgs[p] = `${r.status} ${r.headers['content-type']}`; }
  R.check('S2-62', '/banner.png 미제공(404), /img/banner-wide(@2x)·banner-scene(@2x).jpg 200 image/jpeg', bp.status === 404 && Object.values(imgs).every((v) => /^200 image[/]jpeg/.test(v)), `${bp.status} ${JSON.stringify(imgs)}`);
  const html = (await raw(B, 'GET', '/')).text;
  const htmlNoComment = html.split('<!--').map((p, i) => (i ? p.slice(p.indexOf('-->') + 3) : p)).join('');
  const refs = [...htmlNoComment.matchAll(/(?:src|srcset)="([^"]+)"/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(/[ ]+/)[0])).filter((u) => /[.](png|jpe?g|svg|webp)$/i.test(u));
  R.check('S2-62', 'index.html이 banner.png를 참조하지 않음(주석 제외), 배너 이미지는 /img/ 경로만 참조(banner-wide.jpg 포함)', !htmlNoComment.includes('banner.png') && refs.length > 0 && refs.every((u) => u.startsWith('/img/')) && refs.includes('/img/banner-wide.jpg'), JSON.stringify(refs));
  // SPA 진입점: 모든 해시 경로는 같은 index.html(서버 경로는 /)
  R.check('U02', 'GET / 200 text/html, lang=ko', /text\/html/.test((await raw(B, 'GET', '/')).headers['content-type']) && /<html lang="ko">/.test(html));
} finally {
  db.close();
  await srv.stop();
}

// ---------- 3) FAKE_NOW 형식 오류는 기동 거부, dev 외에는 무시 ----------
{
  let refused = false, log = '';
  try { const s = await startServer({ PORT: '3114', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-28T10:00:00' }); await s.stop(); } catch (e) { refused = /exited 1/.test(e.message); log = e.message; }
  R.check('계약', 'FAKE_NOW 시간대 없는 시각 → 기동 거부(종료코드 1)', refused, log.split('\n').slice(1, 2).join(''));
  refused = false;
  try { const s = await startServer({ PORT: '3114', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: 'tomorrow' }); await s.stop(); } catch (e) { refused = /exited 1/.test(e.message); }
  R.check('계약', 'FAKE_NOW 형식 오류 → 기동 거부', refused);
  // prod: FAKE_NOW 무시 → 실제 KST 오늘. 세션은 DB에 직접 넣어 확인(가상 계정 DB 복사 사용)
  const s = await startServer({ PORT: '3114', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'prod', FAKE_NOW: '2030-01-04T10:00:00+09:00' });
  try {
    const d = new DatabaseSync(DB);
    const tok = crypto.randomBytes(32).toString('base64url');
    const uid = d.prepare("SELECT user_id FROM users WHERE email='fin.member@example.com'").get().user_id;
    d.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(crypto.createHash('sha256').update(tok).digest('hex'), uid, new Date().toISOString(), new Date(Date.now() + 3600e3).toISOString());
    d.close();
    const before = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    const r = await raw(s.base, 'GET', '/api/weeks/current', { headers: { cookie: `ww_session=${tok}` } });
    const after = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    R.check('계약', `AUTH_MODE=prod: FAKE_NOW 무시, today_kst = 실제 KST 날짜(${before})`, r.status === 200 && (r.json.today_kst === before || r.json.today_kst === after) && /FAKE_NOW는 AUTH_MODE=dev에서만/.test(s.log), `${r.status} ${r.json?.today_kst}`);
  } finally {
    await s.stop();
  }
}
R.save('s2_api_results.json');
