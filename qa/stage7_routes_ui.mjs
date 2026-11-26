// 7단계 X-03 새로고침·직접 URL 전 경로 (U02, W06) 독립 검증 (qa-reviewer). 실행: node qa/stage7_routes_ui.mjs
// - 서버 PORT 3520, DB qa/out/s7_routes.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00
// - headless Chrome CDP 9520, 시간대 America/Los_Angeles
// - 팀원(김재무)·팀장(최기획장)·CFO(강씨에프오) × 폭 1920·1280·360 × 경로 30개: about:blank → 주소 입력 → 판정 → 새로고침 → 재판정
//   판정: 기대 화면 testid, U02 헤더 규칙(header4Ok), 사이드바 세 팀 링크·현재 팀 강조, '홈' 링크 없음, 사용자 표시 없음, 가로 스크롤 없음,
//   작성·수정 폼 등록자 = 이름, 경로 방문 중 변경 요청(POST/PATCH/DELETE) 0건, alert 0건, 스크립트 예외 0건, favicon 404 0건
// - 미로그인 보호 경로 → 로그인 → 원래 경로 복귀(O-9)
// - 결과 qa/out/s7_routes_results.json, 표 qa/out/s7_routes_matrix.json, 스크린샷 일부 qa/out/s7_routes_*.png
import fs from 'node:fs';
import path from 'node:path';
import { Results, OUT, HEADER4_PROBE, header4Ok, header4Why, meIsExpr, waitAsync } from './lib.mjs';
import { cleanProcessEnv, bootServer, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const A = await bootServer({ port: 3520, db: path.join(OUT, 's7_routes.db'), fakeNow: '2026-11-24T10:00:00+09:00' });
const { B, U, api } = A;
const br = await launchBrowser({ cdpPort: 9520, profileName: 'chrome-profile-s7routes', prefix: 's7_routes' });
const t = await br.newTab('R');
const T = domTools(t, B, A);
const matrix = [];
try {
  // 데이터 준비(API)
  const task = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '회계', title: 'QA7 경로 업무', action: 'confirm' })).json;
  const del = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '회계', title: 'QA7 삭제 업무' })).json;
  await api('fin.member', 'DELETE', `/api/tasks/${del.task_id}?version=1`);
  const ev = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 경로 일정', all_day: false, start_date: '2026-11-30', start_time: '10:00', end_date: '2026-11-30', end_time: '11:00', recurrence: { freq: 'weekly', end_type: 'count', count: 4 } })).json;
  const evv = (await api('fin.member', 'GET', `/api/events/${ev.event_id}`)).json.version;
  const dOcc = await api('fin.member', 'DELETE', `/api/events/${ev.event_id}?version=${evv}&scope=occurrence&date=2026-12-07`);
  const cfoEv = (await api('cfo', 'POST', '/api/calendars/cfo/events', { title: 'QA7 CFO', all_day: true, start_date: '2027-01-05', end_date: '2027-01-05' })).json;
  R.check('준비', '업무·삭제 업무·반복 일정(12/07 회차 삭제)·CFO 일정 준비', task.task_id && ev.event_id && dOcc.status === 204 && cfoEv.event_id, DQ([task.task_id, ev.event_id, dOcc.status]));

  const G = encodeURIComponent('회계');
  const ROUTES = [
    // [분류, 경로, 역할별 기대 testid {member, leader, cfo} 또는 공통, 팀 강조 id, 폼 여부]
    ['공통', '#/login', 'login-view', null],
    ['공통', '#/', 'calendar-view', null],
    ['공통', '#/?calendar=cfo&month=2027-01', 'calendar-view', null, `${q('calendar-title')}?.textContent==='2027년 1월'`],
    ['공통', '#/me', 'me-view', null],
    ['업무', '#/team/1', 'team-view', 1],
    ['업무', '#/team/2', 'team-view', 2],
    ['업무', '#/team/3', 'team-view', 3],
    ['업무', `#/team/2?week=2026-12-04&group=${G}`, 'team-view', 2, `${q('group-filter')}?.value==='회계'`],
    ['업무', `#/team/2/new?type=plan&week=2026-11-27&group=${G}`, { member: 'task-form', leader: 'task-form', cfo: 'task-new-forbidden' }, 2],
    ['업무', '#/team/2/new?type=actual&week=2026-11-27', { member: 'task-form', leader: 'task-form', cfo: 'task-new-forbidden' }, 2],
    ['업무', `#/task/${task.task_id}?group=${G}`, 'task-detail', 2],
    ['업무', `#/task/${task.task_id}/edit?group=${G}`, { member: 'task-form', leader: 'task-form', cfo: 'task-edit-forbidden' }, 2],
    ['일정', '#/calendar/new?calendar=team-2&date=2026-11-30', { member: 'event-form', leader: 'event-form', cfo: 'event-forbidden' }, null],
    ['일정', '#/calendar/new?calendar=cfo&date=2026-11-30', { member: 'event-forbidden', leader: 'event-forbidden', cfo: 'event-form' }, null],
    ['일정', `#/calendar/event/${ev.event_id}?date=2026-11-30`, 'event-detail', null],
    ['일정', `#/calendar/event/${ev.event_id}/edit?date=2026-11-30&scope=occurrence`, { member: 'event-form', leader: 'event-form', cfo: 'event-forbidden' }, null],
    ['일정', `#/calendar/event/${ev.event_id}/edit?date=2026-11-30&scope=series`, { member: 'event-form', leader: 'event-form', cfo: 'event-forbidden' }, null],
    ['일정', `#/calendar/event/${cfoEv.event_id}/edit?date=2027-01-05&scope=series`, { member: 'event-forbidden', leader: 'event-forbidden', cfo: 'event-form' }, null],
    ['오류', '#/team/99', 'team-not-found', null],
    ['오류', '#/team/2?week=2026-11-26', 'week-invalid', 2],
    ['오류', '#/team/2?week=abc', 'week-invalid', 2],
    ['오류', `#/team/2?group=${encodeURIComponent('없는값')}`, 'team-view', 2, `${q('group-filter')}?.value==='' && !location.hash.includes('group=')`],
    ['오류', '#/team/2/new?type=foo&week=2026-11-27', { member: 'task-new-invalid-type', leader: 'task-new-invalid-type', cfo: ['task-new-invalid-type', 'task-new-forbidden'] }, 2],
    ['오류', '#/task/999999', 'task-not-found', null],
    ['오류', `#/task/${del.task_id}`, 'task-not-found', null],
    ['오류', '#/calendar/event/999999', 'event-not-found', null],
    ['오류', `#/calendar/event/${ev.event_id}?date=2026-12-07`, 'event-not-found', null],
    ['오류', '#/nope', 'not-found', null],
  ];
  const ROLES = [['member', 'fin.member'], ['leader', 'plan.leader'], ['cfo', 'cfo']];
  const WIDTHS = [[1920, 1080, false], [1280, 800, false], [360, 760, true]];
  const settled = `!document.querySelector('#main [data-testid="loading"]') && document.querySelector('#main') && document.querySelector('#main').children.length > 0`;
  const PROBE_EXTRA = `(() => { const nav=${q('team-nav')}; const links = nav ? [...nav.querySelectorAll('a')].map(a=>a.textContent.trim()) : null;
    const active = nav ? [...nav.querySelectorAll('a[aria-current="page"]')].map(a=>a.textContent.trim()) : [];
    const author = ${q('task-author')} ? ${q('task-author')}.value : (${q('event-registrant')} ? ${q('event-registrant')}.value : null);
    const bodyTxt = document.body.innerText;
    return { links, active, author, homeLink: !!document.querySelector('[data-testid="home-link"]'), nullText: /null|undefined/.test(document.querySelector('#main')?.innerText || ''), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`;
  const TEAMNAME = { 1: '기획팀', 2: '재무팀', 3: '준법팀' };
  let bad = 0; const fails = [];
  for (const [role, who] of ROLES) {
    R.check('준비', `${who} 로그인`, await T.uiLogin(who));
    for (const [w, h, mobile] of WIDTHS) {
      await t.viewport(w, h, mobile);
      for (const [cat, route, exp, teamId, extra] of ROUTES) {
        const want = typeof exp === 'string' ? [exp] : [].concat(exp[role]);
        const r0 = t.reqs.length; const d0 = t.dialogs.length; const e0 = t.errs.length;
        const res = { role, w, cat, route, want: want.join('|') };
        for (const phase of ['open', 'reload']) {
          if (phase === 'open') await t.fresh(`${B}/${route}`); else await t.reload();
          const ok = await t.waitFor(`${settled} && (${want.map((x) => `!!${q(x)}`).join(' || ')})${extra ? ` && (${extra})` : ''}`, 8000);
          await sleep(120);
          const hd = await t.ev(HEADER4_PROBE); const ex = await t.ev(PROBE_EXTRA);
          const isLogin = route === '#/login';
          const navOk = isLogin || route === '#/nope' ? true : (DQ(ex.links) === DQ(['기획팀', '재무팀', '준법팀']) && (teamId ? DQ(ex.active) === DQ([TEAMNAME[teamId]]) : true));
          const formAuthor = want.some((x) => /form/.test(x)) && (await t.ev(`!!(${q('task-form')}||${q('event-form')})`)) ? ex.author === (route.includes('/edit') ? (route.includes(String(cfoEv.event_id)+'/edit') ? '강씨에프오' : '김재무') : A.NAME[who]) : true;
          res[phase] = { ok, header: header4Ok(hd), why: header4Ok(hd) ? '' : header4Why(hd), navOk, nav: ex.links, active: ex.active, formAuthor, author: ex.author, home: ex.homeLink, nullText: ex.nullText, hs: ex.sw > ex.vw };
        }
        const mut = t.reqs.slice(r0).filter((x) => x.method !== 'GET' && /\/api\//.test(x.url) && !/\/api\/dev\/login/.test(x.url));
        res.mutations = mut.length; res.dialogs = t.dialogs.length - d0; res.errs = t.errs.length - e0;
        const pass = ['open', 'reload'].every((p) => res[p].ok && res[p].header && res[p].navOk && res[p].formAuthor && !res[p].home && !res[p].hs) && res.mutations === 0 && res.dialogs === 0 && res.errs === 0;
        res.pass = pass; res.nullText = res.open.nullText || res.reload.nullText;
        matrix.push(res);
        if (!pass) { bad++; fails.push(res); }
        if (w === 1280 && ['#/', `#/task/${task.task_id}/edit?group=${G}`, '#/nope'].includes(route)) await t.shot(`${role}_${w}_${route.replace(/[^a-z0-9]+/gi, '_').slice(0, 30)}`);
      }
    }
  }
  const total = matrix.length;
  R.check('X-03/U02', `3역할 × 3폭 × ${ROUTES.length}경로 = ${total}칸(각 열기+새로고침): 기대 화면, 배너 규칙, 사이드바 세 팀·현재 팀 강조, 홈 링크·사용자 표시 없음, 가로 스크롤 없음, 폼 등록자 이름(작성 = 본인, 수정 = 원등록자), 변경 요청·alert·예외 0`, bad === 0, bad ? DQ(fails.slice(0, 4).map((f) => ({ r: f.role, w: f.w, route: f.route, open: f.open, reload: f.reload, m: f.mutations }))) : `${total}칸 통과`);
  const nullCells = matrix.filter((m) => m.nullText).map((m) => `${m.role}/${m.w}/${m.route}`);
  R.check('X-03/U02', '본문에 "null"·"undefined" 문자열 노출 없음', nullCells.length === 0, nullCells.length ? `${nullCells.length}칸: ${nullCells.slice(0, 8).join(', ')}` : '');
  const cfoForms = matrix.filter((m) => m.role === 'cfo' && /new\?type=|\/edit/.test(m.route) && m.route.includes('task')).every((m) => m.mutations === 0);
  R.check('X-03', '권한 밖 경로(CFO 업무 작성·수정, 팀원 CFO 일정 수정)는 안내만, 변경 요청 0건', cfoForms && matrix.filter((m) => /forbidden/.test(m.want)).every((m) => m.mutations === 0), '');

  // 미로그인 → 로그인 → 원래 경로 복귀
  await t.viewport(1280, 800);
  await t.ev(`fetch('/api/logout',{method:'POST',credentials:'same-origin'})`);
  const target = `#/team/2?week=2026-12-04&group=${G}`;
  await t.fresh(`${B}/${target}`); await t.waitFor(q('login-view'));
  const loginH = await T.hash(); const hdL = await t.ev(HEADER4_PROBE);
  await t.ev(`${q(`account-select-${U['fin.member']}`)}.click()`);
  await waitAsync(t.ev, meIsExpr('김재무'), 8000); await t.waitFor(q('team-view'));
  const back = await T.hash();
  R.check('X-03/U02', `미로그인 보호 경로 → #/login(배너 표시) → 로그인 후 원래 경로(${target}) 복귀`, loginH.startsWith('#/login') && header4Ok(hdL) && back === target, `${loginH} → ${back}`);
  // 계정 전환 #/login → 이재무장, #/me
  R.check('U02', '로그인 상태 #/login → 이재무장 선택 → 세션 교체(#/me)', await T.switchInTab('fin.leader'));
  await t.fresh(`${B}/#/me`); await t.waitFor(q('me-view'));
  const me = await t.ev(`${q('me-view')}.innerText`);
  R.check('U02', '#/me: 이재무장 · 재무팀 · 팀장 표시, 화면에 로그인·내 정보 링크 없음', /이재무장/.test(me) && /재무팀/.test(me) && /팀장/.test(me) && !(await t.ev(`[...document.querySelectorAll('a')].some(a=>/^(로그인|내 정보|계정 전환)$/.test(a.textContent.trim()) || a.getAttribute('href')==='#/me' || a.getAttribute('href')==='#/login')`)), me.replace(/\s+/g, ' ').slice(0, 120));
  // 배너 클릭 → #/
  await t.fresh(`${B}/#/team/3`); await t.waitFor(q('team-view')); await T.click('banner-home-link'); await t.waitFor(`location.hash==='#/' || location.hash.startsWith('#/?')`);
  R.check('U02', '배너 클릭 → #/', /^#\/(\?|$)/.test(await T.hash()), await T.hash());
  const fav = t.bad.filter((b) => /favicon/.test(b.url));
  R.check('D7/favicon', `전 경로 방문 중 favicon 404 0건(4xx ${t.bad.length}건은 모두 API 기대 응답인지)`, fav.length === 0 && t.bad.every((b) => /\/api\//.test(b.url)), DQ({ fav, other: t.bad.filter((b) => !/\/api\//.test(b.url)).slice(0, 3) }));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 600));
} finally {
  fs.writeFileSync(path.join(OUT, 's7_routes_matrix.json'), JSON.stringify(matrix, null, 1));
  R.save('s7_routes_results.json');
  await br.close();
  await A.stop();
}
