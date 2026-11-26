// 7단계 운영·경계 시험 (qa-reviewer). 실행: node qa/stage7_ops.mjs
// D: 포트 점유 시 기동 안내·종료코드 1 (임시 포트 3530 + 실제 dev 서버가 점유한 3000, 모두 임시 DB)
// X-06: 작업 도중 계정 중지(명단 사본 '중지' / 행 삭제) — 서버 3531·DB qa/out/s7_x06.db, 명단 사본은 OS 임시 폴더(저장소 밖)
// X-09 #1: 가상 CFO 2번째 계정(cfo2@example.com, 임시 명단 사본) → 다른 CFO가 등록한 CFO 일정 수정·삭제
// X-09 #2: 일정 수정 화면에서 입력 중 역할이 CFO로 바뀐 뒤 저장 → 403 안내·입력 보존
// X-04·X-05·W01: FAKE_NOW 경계(서버 3532, 같은 DB로 재기동), 브라우저 시간대 America/Los_Angeles
// - 가상 계정만. 3000 서버·data/app.db는 쓰지 않는다(3000은 포트 점유 시험에서 listen 실패만 확인).
// - 결과 qa/out/s7_ops_results.json, 스크린샷 qa/out/s7_ops_*.png
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Results, OUT, ROOT, rmDb, raw, meIsExpr, waitAsync, HEADER4_PROBE, header4Ok } from './lib.mjs';
import { cleanProcessEnv, bootServer, attachApi, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const code5 = (r) => `${r.status} ${r.json?.error?.code ?? ''}`;
const npmRun = (args, env) => { const r = spawnSync('npm', args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', shell: true, timeout: 60000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const nodeRun = (args, env) => { const r = spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-s7-'));
const VIRT = fs.readFileSync(path.join(ROOT, 'data', 'virtual_employees.md'), 'utf8');
const rosterCopy = (name, fn) => { const p = path.join(TMP, name); fs.writeFileSync(p, fn(VIRT)); return p; };
const br = await launchBrowser({ cdpPort: 9530, profileName: 'chrome-profile-s7ops', prefix: 's7_ops' });

try {
  // ===================== D: 포트 점유 =====================
  {
    const hold = net.createServer(); await new Promise((r) => hold.listen(3530, '127.0.0.1', r));
    const db = path.join(OUT, 's7_port.db'); rmDb(db);
    const a = npmRun(['start'], { PORT: '3530', DB_PATH: db });
    const b = nodeRun(['server/index.js'], { PORT: '3530', DB_PATH: db });
    await new Promise((r) => hold.close(r));
    const line = (o) => o.split('\n').find((l) => /\[error\]/.test(l)) || '';
    R.check('D7/포트', 'npm start(PORT 3530 점유) → "[error] 서버를 시작할 수 없습니다: EADDRINUSE … 포트 3530을(를) 다른 프로세스가 사용 중입니다" 한국어 안내, 종료코드 1(npm·node 모두)', a.code === 1 && b.code === 1 && /서버를 시작할 수 없습니다: EADDRINUSE/.test(b.out) && /포트 3530을\(를\) 다른 프로세스가 사용 중입니다/.test(b.out) && /EADDRINUSE/.test(a.out), `npm=${a.code} node=${b.code} :: ${line(b.out)}`);
    const db2 = path.join(OUT, 's7_port3000.db'); rmDb(db2);
    const c = nodeRun(['server/index.js'], { PORT: '3000', DB_PATH: db2 });
    const h = await raw('http://127.0.0.1:3000', 'GET', '/api/health');
    R.check('D7/포트', '실제 dev 서버가 점유한 3000으로 기동 시도(임시 DB) → 같은 안내·종료코드 1, 기존 3000 서버는 계속 200', c.code === 1 && /포트 3000을\(를\) 다른 프로세스가 사용 중입니다/.test(c.out) && h.status === 200, `${c.code} :: ${line(c.out)} / health ${h.status}`);
  }

  // ===================== X-06: 작업 도중 중지 =====================
  const DB6 = path.join(OUT, 's7_x06.db');
  const A = await bootServer({ port: 3531, db: DB6, fakeNow: '2026-11-24T10:00:00+09:00' });
  const { B, U, api, qdb } = A;
  const seedCopy = (file) => nodeRun(['scripts/seed.js', file], { DB_PATH: DB6 });
  // 오재무의 과거 기록(업무·코멘트·일정)
  const myTask = (await api('fin.member2', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'actual', group_name: '자금', title: 'QA7 오재무 업무' })).json;
  const finTask = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'QA7 김재무 업무' })).json;
  const myCm = (await api('fin.member2', 'POST', `/api/tasks/${finTask.task_id}/comments`, { body: 'QA7 오재무 코멘트' })).json;
  const myEv = (await api('fin.member2', 'POST', '/api/calendars/team-2/events', { title: 'QA7 오재무 일정', all_day: true, start_date: '2026-11-25', end_date: '2026-11-25' })).json;
  R.check('X-06 준비', '오재무 과거 업무·코멘트·일정 생성', myTask.task_id && myCm.comment_id && myEv.event_id, '');
  const t1 = await br.newTab('t1'); const T1 = domTools(t1, B, A);
  R.check('X-06#1', '오재무 화면 로그인', await T1.uiLogin('fin.member2'));
  const t2 = await br.newTab('t2'); const T2 = domTools(t2, B, A);
  const t3 = await br.newTab('t3'); const T3 = domTools(t3, B, A);
  await t1.fresh(`${B}/#/task/${finTask.task_id}/edit`); await t1.waitFor(q('save-draft'));
  await T1.setVal('task-title', 'QA7 김재무 업무(오재무 수정 중)');
  await t2.fresh(`${B}/#/calendar/new?calendar=team-2&date=2026-11-30`); await t2.waitFor(q('event-form'));
  await T2.setVal('event-title', 'QA7 중지 직전 일정');
  await t3.fresh(`${B}/#/task/${finTask.task_id}`); await t3.waitFor(q('comment-input'));
  await T3.setVal('comment-input', 'QA7 중지 직전 코멘트');
  R.check('X-06#1', '업무 수정·일정 등록·코멘트 입력 화면 3탭 열림', (await T1.exists('task-form')) && (await T2.exists('event-form')) && (await T3.exists('comment-input')), '');
  const stopCopy = rosterCopy('stop.md', (s) => s.replace('| 오재무 | fin.member2@example.com | 재무팀 | 팀원 | 사용 |', '| 오재무 | fin.member2@example.com | 재무팀 | 팀원 | 중지 |'));
  const sc = seedCopy(stopCopy);
  R.check('X-06#2', '서버 켠 채 명단 사본(오재무 중지) 반영 → is_active 0, 세션 삭제 여부 기록', sc.code === 0 && qdb('SELECT is_active FROM users WHERE user_id=?', U['fin.member2'])[0].is_active === 0, sc.out.split('\n').filter((l) => /DB 반영|중지/.test(l)).join(' / ') + ` | sessions=${qdb('SELECT COUNT(*) n FROM sessions WHERE user_id=?', U['fin.member2'])[0].n}`);
  const nT = qdb('SELECT COUNT(*) n FROM weekly_tasks')[0].n; const nC = qdb('SELECT COUNT(*) n FROM task_comments')[0].n; const nE = qdb('SELECT COUNT(*) n FROM calendar_events')[0].n;
  const tRow = qdb('SELECT version,title FROM weekly_tasks WHERE task_id=?', finTask.task_id)[0];
  const tabRes = [];
  for (const [tab, T, btn] of [[t1, T1, 'save-draft'], [t2, T2, 'event-save'], [t3, T3, 'comment-submit']]) {
    const r0 = tab.reqs.length; const b0 = tab.bad.length;
    await T.click(btn); await tab.waitFor(q('login-view'), 6000); await sleep(400);
    const notice = await tab.ev(`(${q('login-notice')}||{}).textContent ?? ''`);
    tabRes.push({ tab: tab.label, status: tab.bad.slice(b0).filter((b) => /\/api\//.test(b.url)).map((b) => b.status), hash: await T.hash(), notice: notice.slice(0, 60) });
  }
  const after = await api('fin.member2', 'GET', '/api/me');
  const again = await api('fin.member2', 'GET', '/api/teams');
  const relog = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U['fin.member2'] } });
  R.check('X-06#3/P01', '세 탭 저장 → 모두 거부되어 로그인 화면으로 이동, 생성·변경 0건', tabRes.every((x) => x.hash.startsWith('#/login') && x.status.some((s) => s === 401 || s === 403)) && qdb('SELECT COUNT(*) n FROM weekly_tasks')[0].n === nT && qdb('SELECT COUNT(*) n FROM task_comments')[0].n === nC && qdb('SELECT COUNT(*) n FROM calendar_events')[0].n === nE && DQ(qdb('SELECT version,title FROM weekly_tasks WHERE task_id=?', finTask.task_id)[0]) === DQ(tRow), DQ(tabRes));
  const firstStatus = tabRes[0].status[0];
  R.check('X-06#3/spec', '첫 요청 403 ACCOUNT_INACTIVE + 사용 중지 안내(stage7_spec X-06 #3·R-06 기대)', firstStatus === 403 && /중지/.test(tabRes[0].notice), `첫 응답 ${firstStatus}, 안내 "${tabRes[0].notice}" (명단 반영이 세션을 먼저 삭제하면 401)`);
  R.check('X-06#3/P01', '이후 요청 401(조회 포함), 재로그인 403 ACCOUNT_INACTIVE', after.status === 401 && again.status === 401 && relog.status === 403 && relog.json?.error?.code === 'ACCOUNT_INACTIVE', `${after.status} ${again.status} ${relog.status}`);
  // 로그인 화면에서 직접 오재무 선택 시 안내
  await t1.fresh(`${B}/#/login`); await t1.waitFor(q(`account-select-${U['fin.member2']}`) + ' || ' + q(`account-row-${U['fin.member2']}`));
  const rowTxt = await t1.ev(`(${q(`account-row-${U['fin.member2']}`)}||{}).innerText ?? ''`);
  // #4 다른 계정으로 이름 유지
  const g1 = (await api('fin.member', 'GET', `/api/tasks/${myTask.task_id}`)).json; const g2 = (await api('fin.member', 'GET', `/api/tasks/${finTask.task_id}/comments`)).json; const g3 = (await api('fin.member', 'GET', `/api/events/${myEv.event_id}`)).json;
  R.check('X-06#4/U01', '다른 계정 조회: 오재무가 쓴 업무 등록자·코멘트 작성자·일정 등록자 이름 "오재무" 유지', g1.created_by?.display_name === '오재무' && g2.comments.some((c) => c.created_by?.display_name === '오재무') && g3.created_by?.display_name === '오재무', DQ({ rowTxt: rowTxt.replace(/\s+/g, ' ').slice(0, 60) }));
  // #5 행 삭제 사본: 먼저 원복 → 로그인 → 행 삭제 반영
  let rs = seedCopy(path.join(ROOT, 'data', 'virtual_employees.md'));
  await A.login('fin.member2', true);
  const okMe = await api('fin.member2', 'GET', '/api/me');
  const delCopy = rosterCopy('del.md', (s) => s.split('\n').filter((l) => !l.includes('fin.member2@example.com')).join('\n'));
  const dc = seedCopy(delCopy);
  const m5 = await api('fin.member2', 'GET', '/api/teams/2/weekly?week=2026-11-27');
  const m5b = await api('fin.member2', 'GET', '/api/calendars/team-2/events?month=2026-11');
  R.check('X-06#5/spec', '행 삭제 사본 반영 후에도 첫 요청 403 ACCOUNT_INACTIVE → 이후 401', m5.status === 403 && m5.json?.error?.code === 'ACCOUNT_INACTIVE' && m5b.status === 401, `${code5(m5)} / ${m5b.status}`);
  const u5 = qdb('SELECT is_active, display_name FROM users WHERE user_id=?', U['fin.member2'])[0];
  R.check('X-06#5/P01', '명단에서 행 삭제 사본 반영 → 자동 중지(행 유지, 이름 유지), 출력은 user_id만, 이후 조회(팀 현황·캘린더) 거부', okMe.status === 200 && dc.code === 0 && /명단에 없어 중지한 계정 1건: user_id 7/.test(dc.out) && !/@/.test(dc.out.replace(/@example\.com/g, '')) && u5.is_active === 0 && u5.display_name === '오재무' && [401, 403].includes(m5.status) && [401, 403].includes(m5b.status), `${okMe.status} ${dc.out.split('\n').find((l) => /중지한/.test(l))} → ${m5.status}/${m5b.status}`);
  // #6 원복
  rs = seedCopy(path.join(ROOT, 'data', 'virtual_employees.md'));
  await A.login('fin.member2', true);
  const back6 = await api('fin.member2', 'GET', '/api/me');
  R.check('X-06#6', '기본 가상 명단 재반영 → 오재무 로그인 가능(user_id 7 유지)', rs.code === 0 && back6.status === 200 && back6.json?.user_id === U['fin.member2'], `${rs.code} ${back6.status}`);

  // ===================== X-09 #1 가상 CFO 2 =====================
  const cfoE = (await api('cfo', 'POST', '/api/calendars/cfo/events', { title: 'QA7 CFO 일정', all_day: false, start_date: '2026-11-26', start_time: '09:00', end_date: '2026-11-26', end_time: '10:00', recurrence: { freq: 'weekly', end_type: 'count', count: 3 } })).json;
  const cfo2Copy = rosterCopy('cfo2.md', (s) => s.replace('| 서중지 |', '| 가상씨에프오2 | cfo2@example.com | CFO | CFO | 사용 |\n| 서중지 |'));
  const c2 = seedCopy(cfo2Copy);
  const A2 = await attachApi(B, DB6);
  const cfo2Id = A2.U.cfo2;
  let v = (await A2.api('cfo2', 'GET', `/api/events/${cfoE.event_id}`)).json.version;
  const p1 = await A2.api('cfo2', 'PATCH', `/api/events/${cfoE.event_id}`, { version: v, scope: 'series', title: 'QA7 CFO 일정(cfo2 수정)' });
  v = p1.json?.version;
  const p2 = await A2.api('cfo2', 'PATCH', `/api/events/${cfoE.event_id}`, { version: v, scope: 'occurrence', occurrence_date: '2026-12-03', start_time: '15:00', end_time: '16:00' });
  v = (await A2.api('cfo2', 'GET', `/api/events/${cfoE.event_id}`)).json.version;
  const p3 = await A2.api('cfo2', 'DELETE', `/api/events/${cfoE.event_id}?version=${v}&scope=occurrence&date=2026-12-10`);
  const g = (await A2.api('cfo', 'GET', `/api/events/${cfoE.event_id}`)).json;
  const cal2 = (await A2.api('cfo2', 'GET', '/api/calendars')).json;
  // 화면: cfo2로 상세에서 수정 버튼 보임
  const t4 = await br.newTab('t4'); const T4 = domTools(t4, B, A2);
  await T4.uiLogin('cfo2');
  await t4.fresh(`${B}/#/calendar/event/${cfoE.event_id}?date=2026-11-26`); await t4.waitFor(q('event-detail'));
  const btns = { edit: await T4.exists('event-edit'), del: await T4.exists('event-delete') };
  v = (await A2.api('cfo2', 'GET', `/api/events/${cfoE.event_id}`)).json.version;
  const p4 = await A2.api('cfo2', 'DELETE', `/api/events/${cfoE.event_id}?version=${v}&scope=series`);
  R.check('X-09#1/P03/C04', `명단 사본에 cfo2 추가(user_id ${cfo2Id}) → 강씨에프오 CFO 일정을 cfo2가 시리즈 수정 200·회차 수정 200·회차 삭제 204, 등록자 강씨에프오 유지·수정자 가상씨에프오2, 화면 수정·삭제 버튼 보임, 시리즈 삭제 204`, c2.code === 0 && p1.status === 200 && p2.status === 200 && p3.status === 204 && g.created_by?.display_name === '강씨에프오' && g.updated_by?.display_name === '가상씨에프오2' && btns.edit && btns.del && p4.status === 204 && (cal2.calendars || cal2).find?.((c) => c.calendar_id === 'cfo')?.can_edit === true, DQ({ c2: c2.out.split('\n').find((l) => /DB 반영/.test(l)), p: [p1.status, p2.status, p3.status, p4.status], btns }));
  // 원복(cfo2 자동 중지)
  const r9 = seedCopy(path.join(ROOT, 'data', 'virtual_employees.md'));
  R.check('X-09#1', `기본 명단 재반영 → cfo2 자동 중지(user_id ${cfo2Id})`, r9.code === 0 && qdb('SELECT is_active FROM users WHERE email=?', 'cfo2@example.com')[0].is_active === 0 && new RegExp(`중지한 계정 1건: user_id ${cfo2Id}`).test(r9.out), r9.out.split('\n').find((l) => /중지한/.test(l)));

  // ===================== X-09 #2 일정 수정 화면 403 입력 보존 =====================
  const te = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 팀 일정', all_day: true, start_date: '2026-11-27', end_date: '2026-11-27' })).json;
  const t5 = await br.newTab('t5'); const T5 = domTools(t5, B, A);
  await T5.uiLogin('fin.member');
  await t5.fresh(`${B}/#/calendar/event/${te.event_id}/edit?date=2026-11-27&scope=series`); await t5.waitFor(q('event-form'));
  await T5.setVal('event-title', 'QA7 팀 일정(입력 중)'); await T5.setVal('event-description', '입력한 설명');
  const roleCopy = rosterCopy('role.md', (s) => s.replace('| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 사용 |', '| 김재무 | fin.member@example.com | CFO | CFO | 사용 |'));
  const rc = seedCopy(roleCopy);
  const before = qdb('SELECT version,title FROM calendar_events WHERE event_id=?', te.event_id)[0];
  await T5.click('event-save'); await t5.waitFor(`${q('event-form-error')} && !${q('event-form-error')}.hidden`);
  const e2 = { msg: await T5.txt('event-form-error'), title: await T5.getVal('event-title'), desc: await T5.getVal('event-description'), h: await T5.hash() };
  await t5.shot('x09_2_role_change_403');
  R.check('X-09#2', '김재무 일정 수정 중 명단 사본으로 역할 CFO 반영 → 저장 403 안내, 입력(제목·설명) 보존, 수정 화면 유지, 데이터 불변', rc.code === 0 && /권한/.test(e2.msg || '') && e2.title === 'QA7 팀 일정(입력 중)' && e2.desc === '입력한 설명' && /\/edit/.test(e2.h) && DQ(qdb('SELECT version,title FROM calendar_events WHERE event_id=?', te.event_id)[0]) === DQ(before), DQ(e2));
  const r10 = seedCopy(path.join(ROOT, 'data', 'virtual_employees.md'));
  R.check('X-09#2', '기본 명단 재반영 → 김재무 재무팀 팀원 복귀', r10.code === 0 && DQ(qdb('SELECT team_id, role FROM users WHERE user_id=?', U['fin.member'])[0]) === DQ({ team_id: 2, role: 'member' }), '');
  await A.stop();

  // ===================== X-04 연말 · X-05 주말 · W01 =====================
  const DB4 = path.join(OUT, 's7_x04.db'); rmDb(DB4);
  const boot = async (fn) => bootServer({ port: 3532, db: DB4, fakeNow: fn, keepDb: true });
  const tw = await br.newTab('tw');
  const viewWeek = async (S, TW, team = 2) => { await tw.fresh(`${S.B}/#/team/${team}`); await tw.waitFor(`${q('team-view')} && ${q('week-label')}`); return { label: await TW.txt('week-label'), a: await TW.txt('actual-range'), p: await TW.txt('plan-range'), h: await TW.hash() }; };
  const viewCal = async (S, TW) => { await tw.fresh(`${S.B}/#/`); await tw.waitFor(`${q('calendar-title')} && (${q('calendar-count')}||${q('calendar-empty')})`); return { title: await TW.txt('calendar-title'), today: await tw.ev(`(document.querySelector('.is-today')||{}).dataset?.testid ?? null`) }; };
  // 1) 2026-12-24
  let S = await boot('2026-12-24T10:00:00+09:00'); let TW = domTools(tw, S.B, S);
  const p1225 = (await S.api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-12-25', kind: 'plan', group_name: '자금', title: 'QA7 연말 계획', action: 'confirm' })).json;
  const rec = (await S.api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 매주 금', all_day: false, start_date: '2026-12-18', start_time: '10:00', end_date: '2026-12-18', end_time: '11:00', recurrence: { freq: 'weekly', end_type: 'count', count: 5 } })).json;
  R.check('X-04#1', '12/24: 12/25 보고 차주 계획·매주 금 반복(12/18 시작, 5회) 생성', p1225.task_id && rec.event_id, '');
  await S.stop();
  // 2~4) 2026-12-31
  S = await boot('2026-12-31T10:00:00+09:00'); TW = domTools(tw, S.B, S);
  await TW.uiLogin('fin.member');
  let wv = await viewWeek(S, TW);
  const act = (await S.api('fin.member', 'POST', `/api/tasks/${p1225.task_id}/to-actual`)).json;
  R.check('X-04#2/W01', `12/31 기본 주차 → 2027-01-01 보고(실적 12/28~01/01, 계획 01/04~01/08), 12/25 계획 실적 생성 → 2027-01-01 실적`, /2027년 1월 1일/.test(wv.label || '') && /2026\/12\/28.*2027\/01\/01/.test(wv.a || '') && /01\/04.*01\/08/.test(wv.p || '') && act.report_date === '2027-01-01' && act.kind === 'actual', DQ({ wv, act: act.report_date }));
  await tw.fresh(`${S.B}/#/team/2/new?type=plan&week=2027-01-01`); await tw.waitFor(`${q('carry-source-select')} && !${q('carry-source-select')}.disabled && /건|없습니다/.test((${q('carry-source-status')}||{}).textContent||'')`);
  const o3 = await tw.ev(`[...${q('carry-source-select')}.options].map(o=>Number(o.value)).filter(Boolean)`);
  await TW.setVal('carry-source-select', String(act.task_id)); await TW.setVal('task-group', '자금'); await TW.click('save-confirm');
  await tw.waitFor(`location.hash.startsWith('#/team/2?week=2027-01-01')`); await sleep(300);
  const c3 = S.qdb("SELECT * FROM weekly_tasks WHERE source_action='carry' AND deleted_at IS NULL")[0];
  R.check('X-04#3/W04', '2027-01-01 보고 차주 계획 작성: 후보 = 2027-01-01 실적·12/25 계획 → 이월 저장(계획 2027-01-01 보고 = 01/04~01/08 대상)', o3.includes(act.task_id) && o3.includes(p1225.task_id) && c3?.report_date === '2027-01-01' && c3.kind === 'plan' && c3.source_task_id === act.task_id, DQ({ o3, c3: c3 && [c3.report_date, c3.kind] }));
  let v4 = (await S.api('fin.member', 'GET', `/api/events/${rec.event_id}`)).json.version;
  await tw.fresh(`${S.B}/#/?calendar=team-2&month=2026-12`); await tw.waitFor(q('calendar-count'));
  await TW.click('calendar-next'); await tw.waitFor(`${q('calendar-title')}.textContent==='2027년 1월'`); await sleep(300);
  await tw.fresh(`${S.B}/#/calendar/event/${rec.event_id}/edit?date=2027-01-01&scope=occurrence`); await tw.waitFor(q('event-form'));
  await TW.setVal('event-start-time', '13:00'); await TW.setVal('event-end-time', '14:00'); await TW.click('event-save');
  await tw.waitFor(`location.hash.startsWith('#/?calendar=team-2&month=2027-01')`); await sleep(200);
  v4 = (await S.api('fin.member', 'GET', `/api/events/${rec.event_id}`)).json.version;
  const d4 = await S.api('fin.leader', 'DELETE', `/api/events/${rec.event_id}?version=${v4}&scope=occurrence&date=2026-12-25`);
  const dec = (await S.api('fin.member', 'GET', '/api/calendars/team-2/events?month=2026-12')).json.events.filter((e) => e.event_id === rec.event_id).map((e) => e.occurrence_date + '@' + e.start_time);
  const jan = (await S.api('fin.member', 'GET', '/api/calendars/team-2/events?month=2027-01')).json.events.filter((e) => e.event_id === rec.event_id).map((e) => e.occurrence_date + '@' + e.start_time);
  await tw.fresh(`${S.B}/#/?calendar=team-2&month=2027-01`); await tw.waitFor(q('calendar-count')); await sleep(200);
  const janCell = await tw.ev(`[...document.querySelectorAll('[data-testid^="calendar-event-${rec.event_id}-2027-01-01"]')].map(a=>a.textContent.trim())`);
  R.check('X-04#4/C03', '12월 → 다음 달 2027-01, 1/1 회차만 13:00(화면), 12/25 회차 삭제 → 12월 12/18만, 1월 1/1(13:00)·1/8·1/15(10:00) 유지', DQ(dec) === DQ(['2026-12-18@10:00']) && DQ(jan) === DQ(['2027-01-01@13:00', '2027-01-08@10:00', '2027-01-15@10:00']) && d4.status === 204 && janCell.some((x) => /13:00/.test(x)), DQ({ dec, jan, janCell }));
  await S.stop();
  // 5) 2027-01-04
  S = await boot('2027-01-04T09:00:00+09:00'); TW = domTools(tw, S.B, S);
  await TW.uiLogin('fin.member');
  wv = await viewWeek(S, TW); let cv = await viewCal(S, TW);
  R.check('X-04#5/W01', '2027-01-04 기본 주차 → 2027-01-08 보고, 캘린더 기본 월 2027년 1월, 오늘 강조 01-04', /2027년 1월 8일/.test(wv.label || '') && cv.title === '2027년 1월' && /2027-01-04/.test(cv.today || ''), DQ({ wv, cv }));
  await S.stop();
  // X-05 주말·월요일
  const x5 = [];
  for (const [fn, want, todayD] of [['2026-11-28T10:00:00+09:00', '11월 27일', '2026-11-28'], ['2026-11-29T23:59:59+09:00', '11월 27일', '2026-11-29'], ['2026-11-30T00:00:00+09:00', '12월 4일', '2026-11-30']]) {
    S = await boot(fn); TW = domTools(tw, S.B, S);
    await TW.uiLogin('fin.member');
    wv = await viewWeek(S, TW); cv = await viewCal(S, TW);
    const cmt = (await S.api('plan.member', 'POST', `/api/tasks/${p1225.task_id}/comments`, { body: `QA7 ${fn}` })).json;
    x5.push({ fn, label: wv.label, today: cv.today, cdate: cmt.created_date, ok: (wv.label || '').includes(want) && (cv.today || '').includes(todayD) && cmt.created_date === todayD });
    await S.stop();
  }
  R.check('X-05/W01', '토 11-28·일 11-29 23:59:59 → 11/27 보고, 월 11-30 00:00 → 12/04 보고. 캘린더 오늘 강조·코멘트 등록일 KST(브라우저 LA)', x5.every((x) => x.ok), DQ(x5));
  // W01 역할별 + 중지 + 잘못된 week
  S = await boot('2026-11-24T10:00:00+09:00'); TW = domTools(tw, S.B, S);
  const w1 = [];
  for (const who of ['fin.member', 'fin.leader', 'cfo']) {
    await TW.uiLogin(who);
    for (const team of who === 'cfo' ? [1, 2, 3] : [2]) {
      await tw.fresh(`${S.B}/#/team/${team}?week=2026-11-27`); await tw.waitFor(`${q('team-view')} && ${q('week-label')}`);
      w1.push({ who, team, label: await TW.txt('week-label'), a: await TW.txt('actual-range'), p: await TW.txt('plan-range'), newLink: await TW.exists('task-new-link-plan') });
    }
  }
  await TW.uiLogin('fin.member');
  await tw.fresh(`${S.B}/#/team/2`); await tw.waitFor(q('week-picker'));
  await TW.setVal('week-picker', '2026-11-25'); await tw.waitFor(`location.hash.includes('week=2026-11-27')`); await sleep(300);
  const pick = { h: await TW.hash(), label: await TW.txt('week-label') };
  await tw.fresh(`${S.B}/#/team/2?week=2026-11-26`); await tw.waitFor(q('week-invalid'));
  const inval = await TW.txt('week-invalid');
  await tw.fresh(`${S.B}/#/login`); await tw.waitFor(q(`account-select-${S.U['stopped.member']}`) + ' || ' + q(`account-row-${S.U['stopped.member']}`));
  const stopBtn = await tw.ev(`!!${q(`account-select-${S.U['stopped.member']}`)} && !${q(`account-select-${S.U['stopped.member']}`)}.disabled`);
  if (stopBtn) { await tw.ev(`${q(`account-select-${S.U['stopped.member']}`)}.click()`); await sleep(600); }
  const stopUi = { btn: stopBtn, err: await tw.ev(`(${q('login-error')}||${q('login-notice')}||{}).textContent ?? ''`), row: await tw.ev(`(${q(`account-row-${S.U['stopped.member']}`)}||{}).innerText ?? ''`) };
  const stopApi = await raw(S.B, 'POST', '/api/dev/login', { body: { user_id: S.U['stopped.member'] } });
  await S.stop();
  R.check('W01', '팀원·팀장(재무팀)·CFO(세 팀) 11/27 보고: "2026년 11월 27일(금) 보고", 실적 11/23~11/27, 계획 11/30~12/04, CFO 작성 링크 없음', w1.every((x) => /2026년 11월 27일\(금\)/.test(x.label || '') && /11\/23.*11\/27/.test(x.a || '') && /11\/30.*12\/04/.test(x.p || '') && (x.who === 'cfo' ? !x.newLink : x.newLink)), DQ(w1));
  R.check('W01', '날짜 선택 2026-11-25 → week=2026-11-27, 금요일 아닌 주소 week=2026-11-26 → 오류 안내', /week=2026-11-27/.test(pick.h) && /11월 27일/.test(pick.label || '') && /금요일/.test(inval || ''), DQ({ pick, inval }));
  R.check('W01/P01', '중지 서중지 dev 로그인 403 ACCOUNT_INACTIVE, 화면에 사용 중지 안내(버튼 비활성 또는 오류)', stopApi.status === 403 && stopApi.json?.error?.code === 'ACCOUNT_INACTIVE' && (/중지/.test(stopUi.err) || /중지/.test(stopUi.row)), DQ(stopUi));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 700));
} finally {
  R.save('s7_ops_results.json');
  await br.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('명단 사본 폴더 삭제:', !fs.existsSync(TMP));
}
