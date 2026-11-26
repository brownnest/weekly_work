// 1단계 화면 검증 (qa-reviewer). headless Chrome + CDP(Node 내장 WebSocket). 실행: node qa/stage1_ui.mjs
// 2026-11-24 갱신(2단계 QA): 가상 계정 11명(타 부서 없음), 로그인 후 #/(첫 화면)로 이동,
// 핵심가치 = 사용자 제공 배너 + 텍스트(자유·소통·행복 span 항목 + 부제).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, Results, HEADER4_PROBE, header4Ok, header4Why } from './lib.mjs';

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }

const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile');
fs.rmSync(PROFILE, { recursive: true, force: true });
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=9333', `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* */ }
    await sleep(200);
  }
  throw new Error('CDP 연결 실패');
}
const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + expr); return r.result.value; };
const waitFor = async (expr, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(`!!(${expr})`)) return true; await sleep(100); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const shot = async (name) => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, `ui_${name}.png`), Buffer.from(r.data, 'base64')); };
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(300); };
const cookieVal = async () => ((await cdp('Network.getAllCookies')).cookies.find((c) => c.name === 'ww_session') || null);

const DB = path.join(OUT, 'qa_ui.db');
rmDb(DB);
const srv = await startServer({ PORT: '3100', DB_PATH: DB, AUTH_MODE: 'dev' });
const B = srv.base;
const db = new DatabaseSync(DB); db.exec('PRAGMA busy_timeout=5000');
const uid = (local) => db.prepare('SELECT user_id FROM users WHERE email=?').get(`${local}@example.com`).user_id;
const CV_EXPECT = ['자유', '소통', '행복'];
const CV_SUB = '자유, 소통, 행복이 넘치는 우리들의 업무 공간';
// 4차(화면 배치 개선) 갱신: 핵심가치 텍스트 띠·앱 바 로고/회사명/앱 제목 링크 삭제, 배너(banner-wide.jpg) 안 문구 온전·비율 유지,
// (4단계 G6) 배너 사용자 칩 제거. 탭 제목은 현행 유지(HD-08). 판정 식은 qa/lib.mjs HEADER4_PROBE/header4Ok 공용.
const checkHeader = async (id, where) => {
  const h = await ev(HEADER4_PROBE);
  const loggedIn = !(await ev('location.hash')).startsWith('#/login');
  R.check(id, `${where}: 배너(문서 최상단, 문구 온전·비율 유지) + 핵심가치 띠·앱 바 로고 없음, 사용자 칩 없음·빈 자리 없음(4단계 G6)`, header4Ok(h, { loggedIn }), header4Why(h, { loggedIn }));
  R.check(id, `${where}: 탭 제목 '…원익피앤이 경영관리본부 주간업무·일정관리'(현행 유지), 임시 표기 없음`, !!h && h.title.endsWith('원익피앤이 경영관리본부 주간업무·일정관리') && !h.legacy.temp, h?.title);
};

try {
  // 미로그인 진입
  await go(`${B}/`);
  const okLogin = await waitFor(`${q('account-list')}`);
  R.check('S1-01/S1-12', '미로그인 / 진입 → 계정 전환 화면(#/login), 계정 11행', okLogin && (await ev('location.hash')) === '#/login' && (await ev(`document.querySelectorAll('[data-testid^="account-row-"]').length`)) === 11, await ev('location.hash'));
  R.check('S1-05', '계정 선택 목록에 "타 부서" 표시 없음, 역할은 본부 팀원·본부 팀장·CFO만', !(await ev(`${q('account-list')}.innerText.includes('타 부서')`)) && (await ev(`[...document.querySelectorAll('[data-testid="account-list"] td[data-label="역할"]')].every(t=>['본부 팀원','본부 팀장','CFO'].includes(t.textContent))`)));
  R.check('U-한국어', 'html lang=ko, 제목·머리글 한국어', (await ev('document.documentElement.lang')) === 'ko' && /계정 전환/.test(await ev('document.title')) && (await ev(`[...document.querySelectorAll('th')].map(t=>t.textContent).join(',')`)) === '이름,이메일,소속,역할,사용 여부,선택');
  // 4단계 G6 갱신: 배너 사용자 칩 제거 → 미로그인에도 '로그인 전' 칩 없음
  R.check('S1-12/G6', '미로그인 헤더에 사용자 칩·"로그인 전" 표시 없음(4단계 G6)', (await ev(`!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`)));
  await checkHeader('U02', '계정 전환 화면');
  const st = uid('stopped.member');
  R.check('S1-18', '계정 목록에서 중지 계정 "사용 중지" 표시', (await txt(`account-status-${st}`)) === '사용 중지');
  const g1 = uid('gildong.fin'), g2 = uid('gildong.plan');
  const rowTxt = async (id) => ev(`[...${q(`account-row-${id}`)}.querySelectorAll('td')].map(t=>t.textContent).join('|')`);
  const rg1 = await rowTxt(g1), rg2 = await rowTxt(g2);
  R.check('S1-07', '계정 목록에서 동명이인이 ID·이메일·소속으로 구분', /홍길동/.test(rg1) && /재무팀/.test(rg1) && /기획팀/.test(rg2) && rg1 !== rg2, `${rg1} || ${rg2}`);
  await shot('login');

  // 역할별 로그인
  const roles = [
    ['S1-02', 'fin.member', '김재무', '재무팀', '본부 팀원', { task_edit_all_teams: 'true', task_confirm_own: 'true', team_calendar_edit: 'true', cfo_calendar_edit: 'false' }],
    ['S1-03', 'plan.leader', '최기획장', '기획팀', '본부 팀장', { task_edit_all_teams: 'true', task_confirm_own: 'true', team_calendar_edit: 'true', cfo_calendar_edit: 'false' }],
    ['S1-04', 'cfo', '강씨에프오', 'CFO', 'CFO', { task_edit_all_teams: 'false', task_confirm_own: 'false', team_calendar_edit: 'false', cfo_calendar_edit: 'true' }],
    ['S1-06', 'law.leader', '한준법장', '준법팀', '본부 팀장', {}],
    ['S1-07', 'gildong.fin', '홍길동', '재무팀', '본부 팀원', {}],
    ['S1-07', 'gildong.plan', '홍길동', '기획팀', '본부 팀원', {}],
  ];
  const headerTexts = {};
  for (const [id, local, name, org, role, caps] of roles) {
    if (!(await waitFor(q('account-list')))) { await go(`${B}/#/login`); await waitFor(q('account-list')); }
    const u = uid(local);
    await ev(`${q(`account-select-${u}`)}.click()`);
    const home = await waitFor(`${q('home-view')} && location.hash.startsWith('#/') && !location.hash.startsWith('#/login')`, 8000);
    const hashAfter = await ev('location.hash');
    R.check(id, `${local}: 로그인 후 첫 화면(#/)으로 이동`, home && (hashAfter === '#/' || hashAfter.startsWith('#/?')), hashAfter);
    // 4단계 G6: 사용자 칩이 없어 #/me는 주소로 연다
    await go(`${B}/#/me`);
    const ok = await waitFor(q('me-view'));
    const shown = { name: await txt('current-user-name'), org: await txt('current-user-org'), role: await txt('current-user-role'), id: await txt('current-user-id'),
      header: (await ev(`document.querySelector('header.site-header').innerText`)).replace(/\s+/g, ' ').trim() };
    headerTexts[local] = shown.header;
    R.check(id, `${local}: 본문에 이름·소속·역할·ID 표시`, ok && shown.name === name && shown.org === org && shown.role === role && shown.id === String(u), JSON.stringify(shown));
    // 4단계 G6 갱신: 상단 헤더 사용자 칩 제거(이름·소속·역할은 #/me 본문에서 확인, 위 검사)
    R.check(id, `${local}: [G6] 상단 헤더에 사용자 이름·소속·역할 칩 없음`, (await ev(`!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`)) && !shown.header.includes(name), shown.header);
    const capv = await ev(`Object.fromEntries([...document.querySelectorAll('[data-testid^="capability-"]')].filter(e=>e.dataset.value!==undefined).map(e=>[e.dataset.testid.replace('capability-',''), e.dataset.value]))`);
    const capOk = Object.entries(caps).every(([k, v]) => capv[k] === v);
    if (Object.keys(caps).length) R.check(id, `${local}: 권한 목록 표시가 PRD 권한표와 일치`, capOk && Object.keys(capv).length === 9, JSON.stringify(capv));
    await checkHeader('U02', `${local} 내 정보 화면`);
    if (local === 'fin.member' || local === 'cfo') await shot(`me_${local}`);
    const ck = await cookieVal();
    R.check('계약', `${local}: 세션 쿠키 HttpOnly, JS에서 document.cookie로 읽을 수 없음`, ck && ck.httpOnly && !(await ev('document.cookie')).includes('ww_session'));
    await ev(`${q('switch-account-button')}.click()`);
    const back = await waitFor(`${q('account-list')} && location.hash==='#/login'`);
    const after = await ev(`fetch('/api/me',{credentials:'same-origin'}).then(r=>r.status)`);
    // 4단계 G6 갱신: #/login 진입만으로 로그아웃하지 않는다(계정을 고를 때 세션 교체)
    R.check('S1-16/G6', `${local}: 계정 전환 클릭 → 계정 전환 화면, 진입만으로 세션 유지(200, G6)`, back && after === 200, `${after}`);
  }

  // 중지 계정 선택
  await waitFor(q('account-list'));
  await ev(`${q(`account-select-${st}`)}.click()`);
  const errShown = await waitFor(`${q('login-error')} && !${q('login-error')}.hidden`);
  const errText = await txt('login-error');
  const meStatus = await ev(`fetch('/api/me').then(r=>r.status)`);
  R.check('S1-10', '중지 계정 선택 → 한국어 오류 표시', errShown && /사용이 중지된 계정/.test(errText || ''), errText);
  R.check('S1-10', '중지 계정 선택 후 계정 전환 화면 유지, 헤더 사용자 칩 없음(G6), 쿠키 없음, /api/me 401',
    (await ev('location.hash')) === '#/login' && !!(await ev(q('login-view'))) && (await ev(`!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`)) && !(await cookieVal()) && meStatus === 401, `hash=${await ev('location.hash')} me=${meStatus}`);
  R.check('S1-10', '오류 후 다른 계정 버튼 다시 사용 가능', (await ev(`[...document.querySelectorAll('[data-testid^="account-select-"]')].every(b=>!b.disabled)`)) === true);
  await shot('stopped_error');

  // 재검증(1차) D-03: 1280x900에서 맨 아래 중지 계정 선택 시 오류 상자가 뷰포트 안 + 포커스
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await go(`${B}/#/login`); await cdp('Page.reload'); await sleep(400); await waitFor(q('account-list'));
  const lastIsStopped = await ev(`(() => { const b=[...document.querySelectorAll('[data-testid^="account-select-"]')]; return b[b.length-1].dataset.testid; })()`);
  await ev(`${q(`account-select-${st}`)}.scrollIntoView({block:'end'})`); await sleep(200);
  const pre = await ev(`(() => { const e=${q('login-error')}; const r=e.getBoundingClientRect(); return { scrollY, ih: innerHeight, iw: innerWidth, errTop: r.top, errHidden: e.hidden, tabindex: e.getAttribute('tabindex'), role: e.getAttribute('role') }; })()`);
  await ev(`${q(`account-select-${st}`)}.click()`);
  await waitFor(`${q('login-error')} && !${q('login-error')}.hidden`);
  await sleep(700);
  const post = await ev(`(() => { const e=${q('login-error')}; const r=e.getBoundingClientRect(); return { scrollY, ih: innerHeight, top: r.top, bottom: r.bottom, h: r.height, active: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.testid : null, text: e.textContent }; })()`);
  R.check('D-03', `1280x900 뷰포트, 맨 아래 행이 중지 계정, 클릭 전 맨 아래로 스크롤됨, 오류 상자 tabindex=-1·role=alert`, pre.iw === 1280 && pre.ih === 900 && lastIsStopped === `account-select-${st}` && pre.scrollY > 0 && pre.tabindex === '-1' && pre.role === 'alert', JSON.stringify({ ...pre, lastIsStopped }));
  R.check('D-03', '중지 계정 오류 상자가 뷰포트 안에 완전히 표시', post.h > 0 && post.top >= 0 && post.bottom <= post.ih && /사용이 중지된 계정/.test(post.text || ''), JSON.stringify(post));
  R.check('D-03', 'document.activeElement가 오류 상자(login-error)', post.active === 'login-error', String(post.active));
  R.check('D-03', '오류 후에도 계정 전환 화면 유지·쿠키 없음·버튼 재활성', (await ev('location.hash')) === '#/login' && !(await cookieVal()) && (await ev(`[...document.querySelectorAll('[data-testid^="account-select-"]')].every(b=>!b.disabled)`)) === true);
  await shot('stopped_error_1280');
  // 다른 정상 계정 로그인 시 오류 상자 숨김
  await ev(`${q(`account-select-${uid('fin.member')}`)}.click()`);
  R.check('D-03', '오류 후 정상 계정 선택 → 로그인 성공(회귀, 첫 화면)', await waitFor(q('home-view'), 8000));
  await go(`${B}/#/login`); await waitFor(q('account-list'));
  // D-03 보강: 1280x900에서는 스크롤 여유가 작으므로(오류 상자가 원래 위치에서도 보일 수 있음) 1280x600에서도 확인
  for (const H of [900, 600]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: H, deviceScaleFactor: 1, mobile: false });
    await go(`${B}/#/login`); await cdp('Page.reload'); await sleep(400); await waitFor(q('account-list'));
    await ev(`${q(`account-select-${st}`)}.scrollIntoView({block:'end'})`); await sleep(200);
    const preY = await ev('scrollY');
    await ev(`${q(`account-select-${st}`)}.click()`);
    await waitFor(`${q('login-error')} && !${q('login-error')}.hidden`); await sleep(700);
    const pp = await ev(`(() => { const e=${q('login-error')}; const r=e.getBoundingClientRect(); return { scrollY, ih: innerHeight, top: r.top, bottom: r.bottom, docTop: r.top+scrollY, active: document.activeElement?.dataset?.testid ?? null }; })()`);
    const naturalBottom = pp.docTop + (pp.bottom - pp.top) - preY; // 스크롤 이동이 없었다면 오류 상자 하단의 화면 위치
    R.check('D-03', `1280x${H}: 클릭 전 scrollY=${preY}, 스크롤 없었다면 오류 상자 하단 ${Math.round(naturalBottom)}px → 실제 뷰포트 안(${Math.round(pp.top)}~${Math.round(pp.bottom)}) + 포커스`, pp.top >= 0 && pp.bottom <= pp.ih && pp.active === 'login-error', JSON.stringify({ preY, naturalBottom, ...pp }));
    if (H === 600) { R.check('D-03', '1280x600: 수정 전 동작이라면 오류 상자가 화면 밖(naturalBottom<0)인 조건에서 시험됨', naturalBottom < 0, String(naturalBottom)); await shot('stopped_error_1280x600'); }
  }
  await cdp('Emulation.clearDeviceMetricsOverride');

  // 로그인 중 중지 → 안내 후 계정 선택 화면
  const f2 = uid('fin.member2');
  await ev(`${q(`account-select-${f2}`)}.click()`);
  await waitFor(q('home-view'), 8000);
  db.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(f2);
  await cdp('Page.reload'); await sleep(500); // 첫 화면에서 새로고침(중지 후 첫 요청)
  const noticeOk = await waitFor(q('login-notice'));
  R.check('S1-11', '로그인 중 중지 → 새로고침 시 사용 중지 안내 + 계정 전환 화면', noticeOk && /사용 중지/.test((await txt('login-notice')) || '') && (await ev('location.hash')) === '#/login', await txt('login-notice'));
  R.check('S1-11', '중지 후 헤더 사용자 칩 없음(G6), 세션 쿠키 제거', (await ev(`!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`)) && !(await cookieVal()));
  await shot('inactive_notice');
  db.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(f2);

  // 모바일 폭에서 헤더 줄바꿈
  await cdp('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 1, mobile: true });
  await go(`${B}/#/login`); await waitFor(q('account-list'));
  const mob = await ev(`(() => { const b=${q('banner')}; return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, hsw: b.scrollWidth, hcw: b.clientWidth }; })()`);
  R.check('U02', '360px 폭에서 배너 가로 넘침 없음(4차: 핵심가치 띠 삭제)', mob.hsw <= mob.hcw, JSON.stringify(mob));
  R.check('추가', '360px 폭에서 페이지 가로 스크롤 없음', mob.sw <= mob.cw, JSON.stringify(mob));
  await shot('mobile_login');
  // 재검증(1차) D-01 회귀: 360px 폭에서 로그인 후 헤더(이름 · 소속 · 역할)가 가로로 넘치지 않음
  for (const local of ['plan.leader', 'cfo', 'gildong.plan']) {
    await go(`${B}/#/login`); await waitFor(q('account-list'));
    await ev(`${q(`account-select-${uid(local)}`)}.click()`); await waitFor(q('home-view'), 8000);
    await go(`${B}/#/me`); await waitFor(q('me-view'));
    const m2 = await ev(`(() => { const u=document.querySelector('header.site-header'); const r=u.getBoundingClientRect(); return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, right: r.right, chip: !!document.querySelector('[data-testid^="header-user"]'), org: (${q('current-user-org')}||{}).textContent }; })()`);
    R.check('D-01/G6', `360px 폭 ${local}: 헤더 사용자 칩 없음(G6), #/me 본문 소속 표시, 페이지 가로 넘침 없음, 헤더가 화면 안`, !m2.chip && !!m2.org && m2.sw <= m2.cw && m2.right <= m2.cw + 0.5, JSON.stringify(m2));
    if (local === 'plan.leader') await shot('mobile_me_leader');
    await ev(`${q('switch-account-button')}.click()`); await waitFor(q('account-list'));
  }
  await cdp('Emulation.clearDeviceMetricsOverride');
} finally {
  db.close();
  await srv.stop();
}

// AUTH_MODE=prod 화면
const DB2 = path.join(OUT, 'qa_ui_prod.db'); rmDb(DB2);
const p = await startServer({ PORT: '3101', DB_PATH: DB2, AUTH_MODE: 'prod' });
try {
  await go(`${p.base}/`);
  const shown = await waitFor(q('accounts-error'));
  R.check('S1-17', 'AUTH_MODE=prod 화면: 가상 계정 목록 미노출, 로컬 전용 안내', shown && !(await ev(q('account-list'))) && /로컬 개발 모드/.test((await txt('accounts-error')) || ''), await txt('accounts-error'));
  await checkHeader('U02', 'prod 계정 화면');
  await shot('prod_login');
} finally {
  await p.stop();
  ws.close();
  chrome.kill();
}
R.save('ui_results.json');
setTimeout(() => process.exit(0), 300);
