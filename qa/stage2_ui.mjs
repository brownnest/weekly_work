// 2단계 화면 독립 검증 (qa-reviewer). headless Chrome + CDP(Node 내장 WebSocket). 실행: node qa/stage2_ui.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계 계약 D절): S2-47 event-date→event-start-date/event-end-date·저장 활성·안내 문구 없음, S2-60 #/calendar/event/1 → event-not-found(빈 DB), CL-08 event-readonly-notice→event-forbidden(저장 버튼 없음).
// - 서버는 FAKE_NOW별로 다시 띄운다(포트 3120~3123, DB qa/out/s2_ui.db 매 실행 초기화).
// - 브라우저 시간대는 America/Los_Angeles로 바꿔 둔다(화면이 브라우저 시계·시간대로 날짜를 계산하면 드러나도록).
// - 스크린샷: qa/out/s2_*.png
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, Results, HEADER4_PROBE, header4Ok, header4Why, BANNER_ALT } from './lib.mjs';

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }

const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s2');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9334;
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* */ }
    await sleep(200);
  }
  throw new Error('CDP 연결 실패');
}
const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seqNo = 0; const pending = new Map();
const requests = [];
const resp = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  if (m.method === 'Network.responseReceived') resp.push({ url: m.params.response.url, status: m.params.response.status });
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') + ' :: ' + expr.slice(0, 200)); return r.result.value; };
const waitFor = async (expr, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* 탐색 중 */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const exists = (tid) => ev(`!!${q(tid)}`);
const hash = () => ev('location.hash');
const shot = async (name, full = false) => {
  const p = { format: 'png' };
  if (full) {
    const m = await cdp('Page.getLayoutMetrics');
    p.captureBeyondViewport = true;
    p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 };
  }
  const r = await cdp('Page.captureScreenshot', p);
  const f = path.join(OUT, `s2_${name}.png`);
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  return f;
};
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(250); };
const reload = async () => { await cdp('Page.reload', { ignoreCache: true }); await sleep(400); };
const desktop = () => cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
const mobile = (w) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 760, deviceScaleFactor: 1, mobile: true });
await desktop();

const DB = path.join(OUT, 's2_ui.db');
rmDb(DB);
let srv = null; let B = null; let uids = {};
async function restart(fake, port = 3120) {
  if (srv) await srv.stop();
  srv = await startServer({ PORT: String(port), HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: fake });
  B = srv.base;
  const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
  uids = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
}
async function uiLogin(local) {
  await go(`${B}/#/login`);
  if (!(await waitFor(q('account-list')))) { await reload(); await waitFor(q('account-list')); }
  await ev(`${q(`account-select-${uids[local]}`)}.click()`);
  return waitFor(`${q('home-view')} || ${q('team-view')} || ${q('task-new-view')} || ${q('me-view')}`, 8000);
}
// (4차) 핵심가치 텍스트 띠 삭제로 CV_ITEMS 검사는 제거, 부제 문구는 배너 alt(BANNER_ALT)로 검사
const CV_SUB = '자유, 소통, 행복이 넘치는 우리들의 업무 공간';
// 공통 헤더 상태 — 4차(화면 배치 개선) 기준으로 갱신: 핵심가치 텍스트 띠·앱 바 로고 없음, 배너 안 문구 온전·비율 왜곡 없음,
// (4단계 G6) 배너 사용자 칩 제거(로그인 전후 모두 없음). 판정 식은 qa/lib.mjs HEADER4_PROBE/header4Ok 공용.
const headerState = () => ev(HEADER4_PROBE);
const headerOk = (h, loggedIn = true) => header4Ok(h, { loggedIn });
const sigs = new Set();
const shots = {};

try {
  // ================= A. FAKE_NOW 2026-11-24T10:00+09:00 =================
  await restart('2026-11-24T10:00:00+09:00');

  // --- S2-55 로그아웃 상태에서 보호 경로 → #/login
  await go(`${B}/#/team/2`);
  R.check('S2-55', '로그아웃 상태 #/team/2 직접 열기 → #/login', await waitFor(`location.hash==='#/login' && ${q('account-list')}`), await hash());
  for (const p of ['#/', '#/team/2/new?type=actual&week=2026-11-27', '#/calendar/new?calendar=team-2&date=2026-11-25', '#/nope']) {
    await go(`${B}/${p}`); await reload();
    R.check('S2-55', `로그아웃 상태 ${p} 새로고침 → #/login`, await waitFor(`location.hash==='#/login' && ${q('account-list')}`), await hash());
  }
  // --- U02 로그인 화면
  await go(`${B}/#/login`); await reload(); await waitFor(q('account-list'));
  let h = await headerState();
  R.check('S2-60', '#/login(새로고침): 최상단 배너(문구 온전·비율 유지·콘텐츠 폭) + alt, 핵심가치 띠·앱 바 로고 없음, 사용자 칩 없음(4단계 G6)', headerOk(h, false), header4Why(h, { loggedIn: false }));
  sigs.add(h.sig);
  R.check('S1-01', '계정 선택 목록 11행(타 부서 없음)', (await ev(`document.querySelectorAll('[data-testid^="account-row-"]').length`)) === 11);
  shots.desktop_login = await shot('desktop_login');

  // --- 로그인 후 첫 화면(#/)
  await ev('sessionStorage.clear()');
  await ev(`${q(`account-select-${uids['fin.member']}`)}.click()`);
  const landed = await waitFor(q('home-view'), 8000);
  R.check('S2-40', 'fin.member 로그인 → 첫 화면 #/ 이동', landed && ((await hash()) === '#/' || (await hash()).startsWith('#/?')), await hash());
  await waitFor(q('calendar-empty'));
  const nav = await ev(`[...document.querySelectorAll('[data-testid="team-nav"] a')].map(a=>[a.textContent,a.getAttribute('href')])`);
  R.check('S2-40/C01/HD-06', '좌측 탐색은 팀 링크 기획팀→재무팀→준법팀(#/team/1·2·3)만, 홈 링크 없음 (3.5단계 갱신)', JSON.stringify(nav) === JSON.stringify([['기획팀', '#/team/1'], ['재무팀', '#/team/2'], ['준법팀', '#/team/3']]) && !(await exists('home-link')), JSON.stringify(nav));
  const calInfo = await ev(`(() => { const g=${q('calendar-grid')}; const tds=[...g.querySelectorAll('td')];
    return { title: ${q('calendar-title')}.textContent, sel: ${q('calendar-select')}.value, selText: ${q('calendar-select')}.selectedOptions[0].textContent,
      heads: [...g.querySelectorAll('th')].map(t=>t.textContent), first: tds[0].dataset.date, inMonth: tds.filter(t=>t.dataset.testid&&t.dataset.testid.startsWith('calendar-day-')).length,
      todays: tds.filter(t=>t.classList.contains('is-today')).map(t=>t.dataset.date), cur: tds.filter(t=>t.getAttribute('aria-current')==='date').map(t=>t.dataset.date),
      nov1col: tds.findIndex(t=>t.dataset.date==='2026-11-01') % 7, last: tds[tds.length-1].dataset.date } })()`);
  R.check('S2-40', '2026년 11월 캘린더, 11/1~11/30(30칸), 선택값 재무팀', calInfo.title === '2026년 11월' && calInfo.inMonth === 30 && calInfo.sel === 'team-2' && calInfo.selText === '재무팀', JSON.stringify(calInfo));
  R.check('S2-40', '오늘(서버 today_kst 2026-11-24)만 강조(is-today·aria-current)', JSON.stringify(calInfo.todays) === '["2026-11-24"]' && JSON.stringify(calInfo.cur) === '["2026-11-24"]', JSON.stringify(calInfo.todays));
  R.check('계약(월요일 시작)', '요일 머리글 월~일, 첫 칸 2026-10-26(월), 11/1(일)은 7번째 열, 마지막 칸 2026-12-06(일)', calInfo.heads.join('') === '월화수목금토일' && calInfo.first === '2026-10-26' && calInfo.nov1col === 6 && calInfo.last === '2026-12-06', JSON.stringify(calInfo));
  const opts = await ev(`[...${q('calendar-select')}.options].map(o=>[o.value,o.textContent])`);
  R.check('S2-41', '드롭다운 순서 CFO, 기획팀, 재무팀, 준법팀(첫 항목 CFO)', JSON.stringify(opts) === JSON.stringify([['cfo', 'CFO'], ['team-1', '기획팀'], ['team-2', '재무팀'], ['team-3', '준법팀']]), JSON.stringify(opts));
  R.check('S2-40', '재무팀 캘린더 날짜 칸 등록 링크 30개(팀원 team can_edit)', (await ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`)) === 30);
  h = await headerState(); R.check('S2-60', '#/ 첫 화면: 배너(4차 헤더)', headerOk(h), JSON.stringify(h)); sigs.add(h.sig);
  // 4단계 G6 갱신: 배너 사용자 칩 제거 — 헤더에 사용자 표시 없음
  const hdr = (await ev(`document.querySelector('header.site-header').innerText`)).replace(/\s+/g, ' ').trim();
  R.check('S1-02/G6', '헤더에 사용자 칩·이름 없음(4단계 G6)', (await ev(`!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`)) && !hdr.includes('김재무'), hdr);
  shots.desktop_home = await shot('desktop_home');

  // S2-43 CFO 선택 → 요청·월 유지·일정 없음·등록 링크 없음
  requests.length = 0;
  await ev(`(() => { const s=${q('calendar-select')}; s.value='cfo'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await waitFor(`${q('calendar-empty')} && ${q('calendar-empty')}.textContent.includes('CFO')`);
  const cfoReq = requests.filter((u) => u.includes('/api/calendars/'));
  R.check('S2-43', 'CFO 선택 → GET /api/calendars/cfo/events?month=2026-11 요청, 월 11월 유지, 일정 없음 표시', cfoReq.some((u) => u.endsWith('/api/calendars/cfo/events?month=2026-11')) && (await txt('calendar-title')) === '2026년 11월', `${cfoReq.join(',')} | ${await txt('calendar-empty')}`);
  R.check('CL-08', '팀원이 CFO 캘린더 선택 시 날짜 등록 링크 0개 + 조회 전용 안내', (await ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`)) === 0 && /조회만/.test((await txt('calendar-readonly-notice')) || '') && !(await ev(`${q('calendar-readonly-notice')}.hidden`)), await txt('calendar-readonly-notice'));
  // CL-06 다음 달 이동 후 캘린더 변경 시 월 유지
  await ev(`${q('calendar-next')}.click()`); await waitFor(`${q('calendar-title')}.textContent==='2026년 12월'`);
  requests.length = 0;
  await ev(`(() => { const s=${q('calendar-select')}; s.value='team-1'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await waitFor(`${q('calendar-empty')} && ${q('calendar-empty')}.textContent.includes('기획팀')`);
  R.check('CL-06', '12월로 이동 후 기획팀 선택 → 12월 유지, team-1 events?month=2026-12 요청', (await txt('calendar-title')) === '2026년 12월' && requests.some((u) => u.endsWith('/api/calendars/team-1/events?month=2026-12')), requests.filter((u) => u.includes('/events')).join(','));
  // Q-03(계약): 탭 세션 동안 선택 유지
  await ev(`${q('team-link-2')}.click()`); await waitFor(q('team-view'));
  await ev(`${q('banner-home-link')}.click()`); await waitFor(`${q('home-view')} && ${q('calendar-select')}`); // 3.5단계: 홈 링크 삭제 → 배너 링크
  R.check('계약(Q-03)', '다른 화면 다녀와도 같은 탭에서 캘린더 선택(기획팀) 유지', (await ev(`${q('calendar-select')}.value`)) === 'team-1', await ev(`${q('calendar-select')}.value`));
  await ev(`(() => { const s=${q('calendar-select')}; s.value='team-2'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await ev(`${q('calendar-today')}.click()`); await waitFor(`${q('calendar-title')}.textContent==='2026년 11월'`);

  // S2-47 날짜 클릭 → 일정 등록 틀
  await ev(`${q('calendar-add-2026-11-25')}.click()`);
  await waitFor(q('event-new-view'));
  const evn = { hash: await hash(), date: await ev(`${q('event-start-date')}.value`), end: await ev(`${q('event-end-date')}.value`), cal: await ev(`${q('event-calendar')}.value`), save: await ev(`${q('event-save')}.disabled`), note6: /6단계에서 연결/.test(await ev('document.body.innerText')) };
  R.check('S2-47', '25일 클릭 → #/calendar/new?calendar=team-2&date=2026-11-25, 시작·종료 날짜·캘린더 미리 입력, 저장 활성(6단계 갱신: event-start-date/end-date, 2단계 안내 문구 제거)', evn.hash === '#/calendar/new?calendar=team-2&date=2026-11-25' && evn.date === '2026-11-25' && evn.end === '2026-11-25' && evn.cal === 'team-2' && evn.save === false && !evn.note6, JSON.stringify(evn));
  h = await headerState(); R.check('S2-60', '#/calendar/new(클릭 이동): 배너(4차 헤더)', headerOk(h)); sigs.add(h.sig);

  // S2-30 좌측 재무팀 → 팀 페이지
  await go(`${B}/#/`); await waitFor(q('home-view'));
  await ev(`${q('team-link-2')}.click()`);
  await waitFor(`${q('team-view')} && ${q('week-label')}`);
  const team = async () => ({ hash: await hash(), title: await txt('team-title'), label: await txt('week-label'), a: await txt('actual-range'), p: await txt('plan-range'),
    ae: await txt('actual-empty'), pe: await txt('plan-empty'), na: await exists('task-new-link-actual'), np: await exists('task-new-link-plan'), picker: await ev(`(${q('week-picker')}||{}).value`) });
  let t = await team();
  R.check('S2-30', '재무팀 클릭 → #/team/2, 2026년 11월 27일(금) 보고, 실적 11/23(월) ~ 11/27(금), 계획 11/30(월) ~ 12/04(금), 두 영역 미등록, 작성 버튼',
    t.hash === '#/team/2' && t.title.includes('재무팀') && t.label === '2026년 11월 27일(금) 보고' && t.a === '11/23(월) ~ 11/27(금)' && t.p === '11/30(월) ~ 12/04(금)' && t.ae === '미등록' && t.pe === '미등록' && t.na && t.np, JSON.stringify(t));
  R.check('S2-30', '"이번 주" 표시, 좌측 재무팀 링크 aria-current', (await exists('week-is-current')) && (await ev(`${q('team-link-2')}.getAttribute('aria-current')`)) === 'page');
  h = await headerState(); R.check('S2-60', '#/team/2(클릭 이동): 배너(4차 헤더)', headerOk(h)); sigs.add(h.sig);
  shots.desktop_team = await shot('desktop_team');
  // S2-31
  for (const [id, name] of [[1, '기획팀'], [3, '준법팀']]) {
    await ev(`${q(`team-link-${id}`)}.click()`);
    await waitFor(`location.hash==='#/team/${id}' && ${q('team-title')} && ${q('team-title')}.textContent.includes('${name}')`);
    t = await team();
    R.check('S2-31', `${name} 클릭 → #/team/${id}, 같은 주차, 팀명 표시, "경영기획팀" 없음`, t.hash === `#/team/${id}` && t.label === '2026년 11월 27일(금) 보고' && t.a === '11/23(월) ~ 11/27(금)' && !(await ev('document.body.innerText.includes("경영기획팀")')), JSON.stringify(t));
  }
  // S2-32 이전·다음·이번 주
  await go(`${B}/#/team/2`); await waitFor(`${q('week-label')} && ${q('team-title')}.textContent.includes('재무팀')`);
  const stepSeq = [];
  for (const [btn, expWeek, expLabel] of [['week-prev', '2026-11-20', '2026년 11월 20일(금) 보고'], ['week-next', '2026-11-27', '2026년 11월 27일(금) 보고'], ['week-next', '2026-12-04', '2026년 12월 4일(금) 보고'], ['week-current', null, '2026년 11월 27일(금) 보고']]) {
    const before = await hash();
    await ev(`${q(btn)}.click()`);
    await waitFor(`location.hash!==${JSON.stringify(before)} && ${q('week-label')} && ${q('week-label')}.textContent===${JSON.stringify(expLabel)}`);
    const hs = await hash();
    stepSeq.push(`${hs} ${await txt('week-label')} ${await txt('actual-range')} / ${await txt('plan-range')}`);
    R.check('S2-32', `${btn} → ${expWeek ?? '기본 주차'} (${expLabel}), 주소 week 변경`, (expWeek ? hs === `#/team/2?week=${expWeek}` : hs === '#/team/2') && (await txt('week-label')) === expLabel, stepSeq[stepSeq.length - 1]);
  }
  R.check('S2-32', '11-20 주: 실적 11/16(월) ~ 11/20(금) / 12-04 주: 계획 12/07(월) ~ 12/11(금)', stepSeq[0].includes('11/16(월) ~ 11/20(금) / 11/23(월) ~ 11/27(금)') && stepSeq[2].includes('11/30(월) ~ 12/04(금) / 12/07(월) ~ 12/11(금)'), stepSeq.join(' | '));
  // S2-33 날짜 선택
  for (const d of ['2026-12-30', '2027-01-02', '2027-01-01', '2026-11-29', '2026-11-30']) {
    await go(`${B}/#/team/2`); await waitFor(`${q('week-label')} && ${q('team-title')}.textContent.includes('재무팀') && location.hash==='#/team/2'`);
    await ev(`(() => { const p=${q('week-picker')}; p.value='${d}'; p.dispatchEvent(new Event('input',{bubbles:true})); p.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    const exp = { '2026-12-30': ['2027-01-01', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)'], '2027-01-02': ['2027-01-01', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)'], '2027-01-01': ['2027-01-01', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)'], '2026-11-29': ['2026-11-27', '11/23(월) ~ 11/27(금)', '11/30(월) ~ 12/04(금)'], '2026-11-30': ['2026-12-04', '11/30(월) ~ 12/04(금)', '12/07(월) ~ 12/11(금)'] }[d];
    await waitFor(`location.hash==='#/team/2?week=${exp[0]}' && ${q('week-picker')} && ${q('week-picker')}.value==='${exp[0]}'`);
    t = await team();
    R.check('S2-33', `날짜 선택 ${d} → week=${exp[0]}, 실적 ${exp[1]}, 계획 ${exp[2]}`, t.hash === `#/team/2?week=${exp[0]}` && t.a === exp[1] && t.p === exp[2], JSON.stringify(t));
  }
  // S2-34 주소 입력 후 새로고침
  await go(`${B}/#/team/2?week=2027-01-01`); await reload(); await waitFor(`${q('week-label')}`);
  t = await team();
  R.check('S2-34', '#/team/2?week=2027-01-01 새로고침 → 같은 주차(2027년 1월 1일(금) 보고), 이번 주 표시 없음', t.hash === '#/team/2?week=2027-01-01' && t.label === '2027년 1월 1일(금) 보고' && t.a === '2026/12/28(월) ~ 2027/01/01(금)' && !(await exists('week-is-current')), JSON.stringify(t));
  h = await headerState(); R.check('S2-60', '#/team/2?week=2027-01-01(새로고침): 배너(4차 헤더)', headerOk(h)); sigs.add(h.sig);
  // S2-35 / TM-07 오류
  {
    await go(`${B}/#/team/2?week=2026-11-26`); resp.length = 0; await reload(); await waitFor(`${q('week-invalid')} || ${q('week-label')}`); await sleep(300);
    const st = { hash: await hash(), err: await exists('week-invalid'), label: await txt('week-label'), errText: await txt('week-invalid'), link: await ev(`(${q('week-invalid-current')}||{}).getAttribute?.('href')`), linkText: await txt('week-invalid-current'), resp: resp.filter((r) => r.url.includes('/api/teams/2/weekly')).map((r) => r.status + ' ' + r.url.split('/api/')[1]) };
    R.check('S2-35', '#/team/2?week=2026-11-26(목) → 주소 유지, 서버 요청 report_date=2026-11-26 → 400, 한국어 오류 안내 + "이번 주로 이동"(#/team/2) (TM-07, D-01 재검증)',
      st.hash === '#/team/2?week=2026-11-26' && st.err && st.label === null && /금요일/.test(st.errText || '') && st.link === '#/team/2' && st.linkText === '이번 주로 이동' && st.resp.some((x) => x.startsWith('400 ') && x.includes('report_date=2026-11-26')), JSON.stringify(st));
    { const h0 = await headerState(); R.check('S2-35/HD-01', 'week=목요일 오류 화면에도 배너·핵심가치', headerOk(h0)); sigs.add(h0.sig); }
    await ev(`${q('week-invalid-current')}.click()`); await waitFor(`${q('week-label')} && location.hash==='#/team/2'`);
    R.check('S2-35', '오류 화면의 "이번 주로 이동" 클릭 → #/team/2, 2026년 11월 27일(금) 보고', (await hash()) === '#/team/2' && (await txt('week-label')) === '2026년 11월 27일(금) 보고', await hash());
    for (const [d, exp] of [['2026-11-28', 'week-invalid'], ['2026-11-23', 'week-invalid']]) {
      await go(`${B}/#/team/2?week=${d}`); await reload(); await waitFor(`${q('week-invalid')} || ${q('week-label')}`); await sleep(200);
      R.check('S2-35(추가)', `#/team/2?week=${d}(${d.endsWith('28') ? '토' : '월'}) → 오류 안내, 주소 유지`, (await exists(exp)) && (await hash()) === `#/team/2?week=${d}`, JSON.stringify({ h: await hash(), t: await txt('week-invalid') }));
    }
    await go(`${B}/#/team/2?week=2026-11-26`); await reload(); await waitFor(q('week-invalid'));
    shots.err_thursday = await shot('team_week_thursday');
    await go(`${B}/#/team/2?week=abc`); await reload(); await waitFor(q('week-invalid'));
    const e2 = { text: await txt('week-invalid'), link: await ev(`(${q('week-invalid-current')}||{}).getAttribute?.('href')`), linkText: await txt('week-invalid-current') };
    R.check('S2-35', '#/team/2?week=abc → 한국어 형식 오류 안내 + 이번 주로 이동(#/team/2)', /형식|올바르지/.test(e2.text || '') && e2.link === '#/team/2' && e2.linkText === '이번 주로 이동', JSON.stringify(e2));
    h = await headerState(); R.check('S2-35/HD-01', 'week=abc 오류 화면에도 배너·핵심가치', headerOk(h)); sigs.add(h.sig);
    await go(`${B}/#/team/2?week=2026-02-30`); await reload(); await waitFor(q('week-invalid'));
    R.check('S2-35', '#/team/2?week=2026-02-30(없는 날짜) → 오류 안내', await exists('week-invalid'), await txt('week-invalid'));
    await go(`${B}/#/team/99`); await reload(); await waitFor(q('team-not-found'));
    const e3 = { text: await txt('team-not-found'), link: await ev(`${q('go-home')}.getAttribute('href')`) };
    R.check('S2-35', '#/team/99 → "팀을 찾을 수 없습니다" + 첫 화면으로 링크', /팀을 찾을 수 없습니다/.test(e3.text || '') && e3.link === '#/', JSON.stringify(e3));
    h = await headerState(); R.check('S2-35/HD-01', '#/team/99 오류 화면에도 배너·핵심가치', headerOk(h)); sigs.add(h.sig);
    await go(`${B}/#/team/abc`); await reload(); await waitFor(q('team-not-found'));
    R.check('S2-35', '#/team/abc → 팀 없음 안내', await exists('team-not-found'));
  }
  // S2-50 작성 틀
  await go(`${B}/#/team/2`); await waitFor(`${q('task-new-link-actual')} && location.hash==='#/team/2'`);
  await ev(`${q('task-new-link-actual')}.click()`); await waitFor(q('task-form'));
  const tn = async () => ({ hash: await hash(), target: await txt('task-target'), groups: await ev(`[...${q('task-group')}.options].map(o=>o.value)`), gv: await ev(`${q('task-group')}.value`),
    dl: await txt('task-date-label'), author: await ev(`${q('task-author')}.value`), ro: await ev(`${q('task-author')}.readOnly`), save: await ev(`!(${q('save-draft')} && !${q('save-draft')}.disabled && ${q('save-confirm')} && !${q('save-confirm')}.disabled)`), note: await txt('task-save-notice'), title: await ev(`(${q('task-title')}||{}).tagName`), content: await ev(`(${q('task-content')}||{}).tagName`), counter: await txt('task-content-counter') });
  let f = await tn();
  R.check('S2-50', '실적 작성 → #/team/2/new?type=actual&week=2026-11-27, 대상 11/23~11/27, 그룹 자금·회계만, 완료일, 등록자 김재무 읽기 전용, 저장 활성(3단계 연결, 2단계 안내 문구 제거)',
    f.hash === '#/team/2/new?type=actual&week=2026-11-27' && f.target.includes('11/23(월) ~ 11/27(금)') && JSON.stringify(f.groups.filter(Boolean)) === '["자금","회계"]' && f.dl === '완료일' && f.author === '김재무' && f.ro && !f.save && !f.note && f.title === 'INPUT' && f.content === 'TEXTAREA' && f.counter === '0 / 300', JSON.stringify(f));
  h = await headerState(); R.check('S2-60', '#/team/2/new(클릭 이동): 배너(4차 헤더)', headerOk(h)); sigs.add(h.sig);
  shots.desktop_task_new = await shot('desktop_task_new');
  // 작성 틀에서 등록자 위조 불가(읽기 전용)·300자 카운터
  await ev(`(() => { const c=${q('task-content')}; c.value='가'.repeat(305); c.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  // 3단계 갱신: maxlength 제한 금지(TK-07 주의), 305자는 그대로 두고 카운터 305 / 300 표시, 저장 시 오류(stage3_ui에서 검증)
  R.check('S2-50(3단계 갱신)', '주요 내용 305자 입력 → 잘라내지 않고 카운터 305 / 300(초과 표시)', (await txt('task-content-counter')) === '305 / 300' && (await ev(`Array.from(${q('task-content')}.value).length`)) === 305 && (await ev(`${q('task-content')}.maxLength`)) === -1, await txt('task-content-counter'));
  // S2-53
  await go(`${B}/#/team/2/new?type=foo&week=2026-11-27`); await reload(); await waitFor(q('task-new-invalid-type'));
  R.check('S2-53', 'type=foo → 유형 오류 안내', /유형/.test((await txt('task-new-invalid-type')) || '') && !(await exists('task-form')), await txt('task-new-invalid-type'));
  // 작성 틀 week 비금요일 / 없는 팀
  await go(`${B}/#/team/2/new?type=plan&week=2026-11-26`); resp.length = 0; await reload(); await waitFor(`${q('week-invalid')} || ${q('task-form')}`); await sleep(300);
  const tnThu = { hash: await hash(), err: await exists('week-invalid'), form: await exists('task-form'), text: await txt('week-invalid'), link: await ev(`(${q('week-invalid-current')}||{}).getAttribute?.('href')`), resp: resp.filter((r) => r.url.includes('/api/teams/2/weekly')).map((r) => r.status + ' ' + r.url.split('/api/')[1]) };
  R.check('TM-07(작성)', '#/team/2/new?type=plan&week=2026-11-26(목) → 주소 유지, 서버 400, 오류 안내 + 이번 주로 이동(#/team/2), 입력 틀 없음 (D-01 재검증)',
    tnThu.hash === '#/team/2/new?type=plan&week=2026-11-26' && tnThu.err && !tnThu.form && /금요일/.test(tnThu.text || '') && tnThu.link === '#/team/2' && tnThu.resp.some((x) => x.startsWith('400 ')), JSON.stringify(tnThu));
  { const h0 = await headerState(); R.check('TM-07(작성)/HD-01', '작성 화면 목요일 오류에도 배너·핵심가치', headerOk(h0)); sigs.add(h0.sig); }
  shots.task_new_thursday = await shot('task_new_week_thursday');
  await go(`${B}/#/team/99/new?type=plan&week=2026-11-27`); await reload(); await waitFor(q('team-not-found'));
  R.check('S2-35(작성)', '#/team/99/new → 팀 없음 안내', await exists('team-not-found'));
  // S2-54 상세
  for (const id of ['1', 'abc']) {
    requests.length = 0;
    await go(`${B}/#/task/${id}`); await reload(); await waitFor(q('task-not-found'));
    R.check('S2-54(빈 DB)', `#/task/${id} → 서버 404 → "업무를 찾을 수 없습니다"`, /업무를 찾을 수 없습니다/.test((await txt('task-not-found')) || '') && requests.some((u) => u.endsWith(`/api/tasks/${id}`)), requests.filter((u) => u.includes('/api/tasks')).join(','));
  }
  // --- S2-60 모든 경로 직접 열기 + 새로고침 (fin.member)
  const routes = [
    ['#/', 'home-view'], ['#/me', 'me-view'], ['#/team/1', 'team-view'], ['#/team/2?week=2027-01-01', 'team-view'],
    ['#/team/2/new?type=plan&week=2026-11-27', 'task-form'], ['#/task/1', 'task-not-found'],
    ['#/calendar/new?calendar=cfo&date=2026-11-25', 'event-new-view'], ['#/calendar/event/1', 'event-not-found'], ['#/nope', 'not-found'],
    ['#/team/2?week=abc', 'week-invalid'], ['#/team/99', 'team-not-found'], ['#/team/2/new?type=foo&week=2026-11-27', 'task-new-invalid-type'],
  ];
  for (const [r, tid] of routes) {
    await go(`${B}/${r}`);
    const okNav = await waitFor(q(tid), 6000);
    const h1 = await headerState();
    await reload();
    const okReload = await waitFor(q(tid), 6000);
    const h2 = await headerState();
    sigs.add(h1?.sig); sigs.add(h2?.sig);
    R.check('S2-60', `${r} 주소 입력·새로고침: 화면(${tid}) + 최상단 배너(4차 헤더, 이동·새로고침 모두)`, okNav && okReload && headerOk(h1) && headerOk(h2) && (await hash()) === r, JSON.stringify({ okNav, okReload, hash: await hash(), why: header4Why(h2) }));
    R.check('S2-60/HD-06', `${r}: 왼쪽 탐색 '홈' 링크 없음, 배너 홈 링크(#/) 있음 (3.5단계 갱신)`, !h2?.homeLink && (await ev(`(${q('banner-home-link')}||{}).getAttribute?.('href')`)) === '#/', JSON.stringify({ home: h2?.homeLink, text: h2?.homeText }));
  }
  R.check('HD-04', '모든 경로에서 배너 블록 동일(서명 1종)', sigs.size === 1, JSON.stringify([...sigs]));
  // 일정 등록 틀(cfo 캘린더, 팀원) → 권한 없음 안내
  await go(`${B}/#/calendar/new?calendar=cfo&date=2026-11-25`); await waitFor(q('event-new-view'));
  R.check('CL-08', '팀원이 #/calendar/new?calendar=cfo 열면 권한 없음 안내(event-forbidden), 저장 버튼·양식 없음 (6단계 갱신)', (await exists('event-forbidden')) && !(await exists('event-save')) && !(await exists('event-form')) && /권한이 없습니다/.test(await txt('event-forbidden')), await txt('event-forbidden'));
  // 없는 경로
  await go(`${B}/#/nope`); await waitFor(q('not-found'));
  R.check('S2-60', '#/nope → "페이지를 찾을 수 없습니다" + 첫 화면 링크', /페이지를 찾을 수 없습니다/.test(await txt('not-found')) && (await ev(`${q('go-home')}.getAttribute('href')`)) === '#/');

  // --- S2-62 / S2-63 이미지
  await go(`${B}/#/`); await waitFor(q('home-view'));
  const img = await ev(`(() => { const i=${q('banner-img')}; return { src: i.getAttribute('src'), srcset: i.getAttribute('srcset'), alt: i.alt, current: i.currentSrc }; })()`);
  R.check('S2-62', '배너 img alt에 핵심가치 문구, src(/img/banner-wide.jpg)·srcset 모두 /img/ 아래 jpg(banner.png 아님)', img.alt.includes(BANNER_ALT) && img.src === '/img/banner-wide.jpg' && !/banner.png/.test(img.srcset + img.src + img.current) && img.srcset.split(',').every((s) => s.trim().startsWith('/img/')), JSON.stringify(img));
  await cdp('Network.setBlockedURLs', { urls: ['*/img/*'] });
  await reload(); await waitFor(q('home-view'));
  await sleep(300);
  const blk = await ev(`(() => { const i=${q('banner-img')}; const b=${q('banner')}.getBoundingClientRect(); const u=document.querySelector('[data-testid^="header-user"]'); const h=${q('banner-home-link')}; return { nw: i.naturalWidth, alt: i.alt, bannerH: Math.round(b.height), user: !u, home: !!h && h.getBoundingClientRect().width>0, homeView: !!${q('home-view')}, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
  R.check('S2-63/HD-09', '이미지 차단 시 alt 핵심가치 문구, 사용자 칩 없음(G6)·홈 이동(배너 링크, 3.5단계)·본문 유지, 가로 스크롤 없음', blk.nw === 0 && blk.alt.includes(BANNER_ALT) && blk.user && blk.home && blk.homeView && blk.sw <= blk.vw, JSON.stringify(blk));
  shots.img_blocked = await shot('desktop_home_img_blocked');
  await cdp('Network.setBlockedURLs', { urls: [] });
  await reload(); await waitFor(q('home-view'));

  // --- S2-61 모바일 360·320
  const mobileCheck = async (w, r, tid) => {
    await mobile(w);
    await go(`${B}/${r}`); await reload(); await waitFor(q(tid), 6000); await sleep(300);
    return ev(HEADER4_PROBE);
  };
  for (const w of [360, 320]) {
    for (const [r, tid, name] of [['#/', 'home-view', 'home'], ['#/team/2', 'team-view', 'team'], ['#/team/2/new?type=plan&week=2026-11-27', 'task-form', 'task_new'], ['#/calendar/new?calendar=team-2&date=2026-11-25', 'event-new-view', 'event_new'], ['#/me', 'me-view', 'me'], ['#/nope', 'not-found', 'nope']]) {
      const m = await mobileCheck(w, r, tid);
      R.check('S2-61', `${w}px ${r}: 가로 스크롤 없음, 배너 비율 왜곡 없이 '자유·소통·행복' 문구 온전(HD-03)`, headerOk(m), header4Why(m));
      if (w === 360) shots[`mobile_${name}`] = await shot(`mobile360_${name}`);
      if (w === 360 && r === '#/') shots.mobile_home_full = await shot('mobile360_home_full', true);
      if (w === 320 && r === '#/') shots.mobile320_home = await shot('mobile320_home');
    }
  }
  // 로그인 화면 모바일(로그아웃됨 → 마지막에)
  await desktop();
  // 배너 문구 잘림 육안 확인용(태블릿·와이드)
  for (const w of [768, 1920]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    await go(`${B}/#/`); await reload(); await waitFor(q('home-view'));
    const m = await ev('({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })');
    R.check('S2-61(참고)', `${w}px #/ 가로 스크롤 없음`, m.sw <= m.vw, JSON.stringify(m));
    shots[`w${w}_home`] = await shot(`w${w}_home`);
  }
  await desktop();

  // --- 로그인 중 중지 → 화면 이동(hashchange) 시 안내
  {
    await uiLogin('fin.member2');
    const d = new DatabaseSync(DB); d.exec('PRAGMA busy_timeout=5000');
    d.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(uids['fin.member2']);
    await ev(`${q('team-link-2')}.click()`);
    const ok = await waitFor(`${q('login-notice')} && location.hash==='#/login'`);
    R.check('S2-26(화면)', '로그인 중 중지 → 팀 링크 클릭 시 사용 중지 안내 + 계정 전환 화면', ok && /사용 중지/.test((await txt('login-notice')) || ''), await txt('login-notice'));
    d.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(uids['fin.member2']);
    d.close();
  }

  // --- S2-36 / S2-42 / S2-52 CFO
  await ev('sessionStorage.clear()');
  await uiLogin('cfo');
  await waitFor(`${q('calendar-select')} && ${q('calendar-empty')}`);
  const cfoHome = { sel: await ev(`${q('calendar-select')}.value`), adds: await ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`), note: await txt('calendar-readonly-notice'), hdr: (await ev(`document.querySelector('header.site-header').innerText`)).replace(/\s+/g, ' ').trim() };
  R.check('S2-42', 'CFO 첫 화면 기본값 재무팀, 재무팀 캘린더 날짜 등록 링크 0개(조회 전용 안내)', cfoHome.sel === 'team-2' && cfoHome.adds === 0 && /조회만/.test(cfoHome.note || ''), JSON.stringify(cfoHome));
  shots.desktop_home_cfo = await shot('desktop_home_cfo');
  // 4단계 G6 갱신: 헤더 칩 제거 → 소속·역할은 #/me(주소로만)에서 확인
  await go(`${B}/#/me`); await waitFor(q('me-view'));
  const cfoMe = { org: await txt('current-user-org'), role: await txt('current-user-role'), name: await txt('current-user-name') };
  R.check('I-02/G6', 'CFO 헤더 사용자 칩 없음, #/me에 "강씨에프오"·소속 CFO·역할 CFO', cfoHome.hdr === '' && cfoMe.name === '강씨에프오' && cfoMe.org === 'CFO' && cfoMe.role === 'CFO', JSON.stringify({ hdr: cfoHome.hdr, ...cfoMe }));
  await go(`${B}/#/`); await waitFor(`${q('calendar-select')} && ${q('calendar-empty')}`);
  await ev(`(() => { const s=${q('calendar-select')}; s.value='cfo'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await waitFor(`${q('calendar-empty')} && ${q('calendar-empty')}.textContent.includes('CFO')`);
  R.check('S2-42', 'CFO가 CFO 캘린더 선택 시 날짜 등록 링크 30개, 조회 전용 안내 숨김', (await ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`)) === 30 && (await ev(`${q('calendar-readonly-notice')}.hidden`)));
  await go(`${B}/#/team/2`); await waitFor(q('team-view'));
  R.check('S2-36', 'CFO #/team/2 조회 가능, 작성 버튼 없음, 안내 표시', (await txt('week-label')) === '2026년 11월 27일(금) 보고' && !(await exists('task-new-link-actual')) && !(await exists('task-new-link-plan')) && /CFO/.test((await txt('task-readonly-notice')) || ''), await txt('task-readonly-notice'));
  shots.desktop_team_cfo = await shot('desktop_team_cfo');
  await go(`${B}/#/team/2/new?type=actual&week=2026-11-27`); await reload(); await waitFor(`${q('task-new-forbidden')} || ${q('task-form')}`);
  const fb = await txt('task-new-forbidden');
  R.check('S2-52', 'CFO 작성 경로 직접 열기 → 권한 없음 안내, 입력 틀 없음', !!fb && /권한이 없습니다/.test(fb) && !(await exists('task-form')), fb);
  R.check('S2-52(문구)', '안내 문구가 "업무 등록 권한이 없습니다" 취지(갱신 명세 1.5·S2-52)', /업무 등록 권한이 없습니다/.test(fb || ''), fb);

  // --- S2-37 팀장
  await uiLogin('plan.leader');
  await go(`${B}/#/team/2`); await waitFor(q('team-view'));
  R.check('S2-37', 'plan.leader #/team/2 작성 버튼 보임(전 팀 작성)', (await exists('task-new-link-actual')) && (await exists('task-new-link-plan')));
  // --- S2-51 준법팀원
  await uiLogin('law.member');
  await go(`${B}/#/team/3/new?type=plan&week=2026-11-27`); await waitFor(q('task-form'));
  f = await tn();
  R.check('S2-51', 'law.member 준법팀 계획 작성: 대상 11/30~12/04, 그룹 준법 기본 선택, 예정일, 등록자 정준법', f.target.includes('11/30(월) ~ 12/04(금)') && f.gv === '준법' && JSON.stringify(f.groups.filter(Boolean)) === '["준법"]' && f.dl === '예정일' && f.author === '정준법', JSON.stringify(f));

  // --- 로그인 화면 모바일 (마지막: 로그아웃 효과)
  for (const w of [360, 320]) {
    await mobile(w);
    await go(`${B}/#/login`); await reload(); await waitFor(q('account-list'));
    const m = await ev(HEADER4_PROBE);
    R.check('S2-61', `${w}px #/login: 가로 스크롤 없음, 배너 문구 온전(HD-03)`, headerOk(m, false), header4Why(m, { loggedIn: false }));
    if (w === 360) shots.mobile_login = await shot('mobile360_login');
  }
  await desktop();

  // ================= B. FAKE_NOW별 팀 페이지·첫 화면 (W01 화면) =================
  const UIW = [
    ['S2-04', '2026-11-28T10:00:00+09:00', '2026년 11월 27일(금) 보고', '11/23(월) ~ 11/27(금)', '11/30(월) ~ 12/04(금)', '2026-11-28', '2026년 11월'],
    ['S2-05', '2026-11-29T23:59:59+09:00', '2026년 11월 27일(금) 보고', '11/23(월) ~ 11/27(금)', '11/30(월) ~ 12/04(금)', '2026-11-29', '2026년 11월'],
    ['S2-06', '2026-11-30T00:00:00+09:00', '2026년 12월 4일(금) 보고', '11/30(월) ~ 12/04(금)', '12/07(월) ~ 12/11(금)', '2026-11-30', '2026년 11월'],
    ['S2-08', '2026-11-29T15:00:00Z', '2026년 12월 4일(금) 보고', '11/30(월) ~ 12/04(금)', '12/07(월) ~ 12/11(금)', '2026-11-30', '2026년 11월'],
    ['S2-09', '2026-12-27T12:00:00+09:00', '2026년 12월 25일(금) 보고', '12/21(월) ~ 12/25(금)', '2026/12/28(월) ~ 2027/01/01(금)', '2026-12-27', '2026년 12월'],
    ['S2-13', '2027-01-02T10:00:00+09:00', '2027년 1월 1일(금) 보고', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)', '2027-01-02', '2027년 1월'],
    ['S2-15', '2027-01-04T09:00:00+09:00', '2027년 1월 8일(금) 보고', '01/04(월) ~ 01/08(금)', '01/11(월) ~ 01/15(금)', '2027-01-04', '2027년 1월'],
    ['S2-16', '2026-12-31T15:00:00Z', '2027년 1월 1일(금) 보고', '2026/12/28(월) ~ 2027/01/01(금)', '01/04(월) ~ 01/08(금)', '2027-01-01', '2027년 1월'],
  ];
  for (const [id, fake, label, a, p, today, monthT] of UIW) {
    await restart(fake, 3121);
    await ev('sessionStorage.clear()');
    await uiLogin('fin.member');
    await waitFor(`${q('calendar-title')} && ${q('calendar-empty')}`);
    const home = { title: await txt('calendar-title'), today: await ev(`[...document.querySelectorAll('td.is-today')].map(t=>t.dataset.date).join(',')`) };
    await ev(`${q('team-link-2')}.click()`);
    await waitFor(`${q('week-label')} && location.hash==='#/team/2'`);
    t = await team();
    R.check(id, `[FAKE_NOW ${fake}, 브라우저 LA] #/team/2 "${label}", 실적 ${a}, 계획 ${p}, 미등록 / 첫 화면 ${monthT}, 오늘 ${today}`,
      t.label === label && t.a === a && t.p === p && t.ae === '미등록' && t.pe === '미등록' && home.title === monthT && home.today === today, JSON.stringify({ t, home }));
  }

  // ================= C. 캘린더 월 이동 (S2-44~46) =================
  await restart('2026-12-31T10:00:00+09:00', 3122);
  await ev('sessionStorage.clear()');
  await uiLogin('fin.member');
  await waitFor(`${q('calendar-title')} && ${q('calendar-empty')}`);
  const calSeq = [];
  const calState = async () => ({ t: await txt('calendar-title'), today: await ev(`[...document.querySelectorAll('td.is-today')].map(x=>x.dataset.date).join(',')`), days: await ev(`document.querySelectorAll('[data-testid^="calendar-day-"]').length`) });
  calSeq.push(await calState());
  requests.length = 0;
  for (const [btn, expT] of [['calendar-next', '2027년 1월'], ['calendar-next', '2027년 2월'], ['calendar-prev', '2027년 1월'], ['calendar-today', '2026년 12월']]) {
    await ev(`${q(btn)}.click()`);
    await waitFor(`${q('calendar-title')}.textContent==='${expT}' && ${q('calendar-empty')} && ${q('calendar-empty')}.textContent.includes('${expT}')`);
    calSeq.push(await calState());
  }
  const evReq = requests.filter((u) => u.includes('/events?month=')).map((u) => u.split('month=')[1]);
  R.check('S2-44', '2026-12 → 다음 2027-01(31칸) → 다음 2027-02(28칸) → 이전 2027-01 → 오늘 2026-12(31일 강조)',
    calSeq.map((s) => s.t).join('|') === '2026년 12월|2027년 1월|2027년 2월|2027년 1월|2026년 12월' && calSeq[1].days === 31 && calSeq[2].days === 28 && calSeq[4].today === '2026-12-31' && calSeq[0].today === '2026-12-31' && calSeq[1].today === '' && calSeq[2].today === '', // O-7 수정 확인: 1월 그리드 앞쪽 12/31(이전 달 칸)은 강조하지 않음
    JSON.stringify(calSeq));
  R.check('S2-44/CL-05', '월 이동마다 events?month= 재요청 (2027-01, 2027-02, 2027-01, 2026-12)', evReq.join(',') === '2027-01,2027-02,2027-01,2026-12', evReq.join(','));

  await restart('2026-01-15T10:00:00+09:00', 3122);
  await ev('sessionStorage.clear()');
  await uiLogin('fin.member');
  await waitFor(`${q('calendar-title')} && ${q('calendar-empty')}`);
  requests.length = 0;
  await ev(`${q('calendar-prev')}.click()`);
  await waitFor(`${q('calendar-title')}.textContent==='2025년 12월' && ${q('calendar-empty')}.textContent.includes('2025년 12월')`);
  R.check('S2-45', '2026-01에서 이전 달 → 2025년 12월(31칸), events?month=2025-12', (await txt('calendar-title')) === '2025년 12월' && (await ev(`document.querySelectorAll('[data-testid^="calendar-day-"]').length`)) === 31 && requests.some((u) => u.endsWith('month=2025-12')), requests.filter((u) => u.includes('month=')).join(','));

  await restart('2026-12-31T15:00:00Z', 3122);
  await ev('sessionStorage.clear()');
  await uiLogin('fin.member');
  await waitFor(`${q('calendar-title')} && ${q('calendar-empty')}`);
  const s46 = await calState();
  const browserNow = await ev(`new Date().toString()`);
  R.check('S2-46', '[FAKE_NOW 2026-12-31T15:00Z, 브라우저 LA] 2027년 1월 캘린더, 1일 강조', s46.t === '2027년 1월' && s46.today === '2027-01-01', JSON.stringify({ s46, browserNow }));
  shots.desktop_home_2027 = await shot('desktop_home_20270101');
} finally {
  try { if (srv) await srv.stop(); } catch { /* */ }
  ws.close();
  chrome.kill();
}
fs.writeFileSync(path.join(OUT, 's2_ui_shots.json'), JSON.stringify(shots, null, 2));
R.save('s2_ui_results.json');
setTimeout(() => process.exit(0), 300);
