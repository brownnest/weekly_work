// 6단계 화면 독립 검증 (qa-reviewer) — 월간 일정과 반복 회차. 실행: node qa/stage6_ui.mjs
// 기준: docs/api_contract_stage6.md D절 + F절(F9·F10·F12·F13), docs/stage6_spec.md S6-01·02·10~12·18·19·30~35·40·45·50·51·60~62·65·66·75·92, PRD 7단계 C01~C04·P01·P03·U01·U02.
// - 서버 PORT 3210, DB qa/out/s6_ui.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(현재 월 2026-11)
// - headless Chrome CDP 9395, 시간대 America/Los_Angeles(S6-19, 일부 UTC·Asia/Seoul로 바꿔 재확인). alert/confirm/prompt 감시(0건이어야 함).
// - 데이터 준비는 API, 판정은 화면(DOM) + 서버 상태(API·DB). 가상 계정만. 제품 코드는 수정하지 않는다.
// - 결과 qa/out/s6_ui_results.json, 버튼 노출 대조 qa/out/s6_ui_matrix.json, 스크린샷 qa/out/s6_ui_*.png
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, HEADER4_PROBE, header4Ok, header4Why, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
for (const k of ['DB_PATH', 'PORT', 'FAKE_NOW', 'SEED_FILE', 'AUTH_MODE', 'HOST', 'SESSION_TTL_HOURS', 'COOKIE_SECURE']) delete process.env[k];
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s6');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9395;
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
async function connect() {
  for (let i = 0; i < 75; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); const p = list.find((t) => t.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch { /* */ }
    await sleep(200);
  }
  throw new Error('CDP 연결 실패');
}
const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seqNo = 0; const pending = new Map(); const reqs = []; const dialogs = []; const consoleErr = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent' && /\/api\//.test(m.params.request.url)) reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
  if (m.method === 'Runtime.exceptionThrown') consoleErr.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const exists = (tid) => ev(`!!${q(tid)}`);
const visible = (tid) => ev(`(() => { const e=${q(tid)}; return !!e && !e.hidden && e.offsetParent !== null; })()`);
const click = (tid) => ev(`${q(tid)}.click()`);
const hash = () => ev('location.hash');
const shots = {};
async function shot(name) { const r = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, `s6_ui_${name}.png`), Buffer.from(r.data, 'base64')); shots[name] = `qa/out/s6_ui_${name}.png`; }
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(250); };
const fresh = async (url) => { await cdp('Page.navigate', { url: 'about:blank' }); await sleep(80); await go(url); };
const viewport = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
await viewport(1280, 900);

const DB = path.join(OUT, 's6_ui.db');
rmDb(DB);
const FN = '2026-11-24T10:00:00+09:00';
const srv = await startServer({ HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', PORT: '3210', FAKE_NOW: FN });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const L = (a) => a.email.split('@')[0];
const U = Object.fromEntries(acc.map((a) => [L(a), a.user_id]));
const NAME = Object.fromEntries(acc.map((a) => [L(a), a.display_name]));
const cookies = {};
const apiLogin = async (l) => (cookies[l] ??= `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } })).setCookies)}`);
const api = async (who, m, p, body) => raw(B, m, p, { headers: { cookie: await apiLogin(who) }, body });
const qdb = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const mk = async (who, cal, body) => { const r = await api(who, 'POST', `/api/calendars/${cal}/events`, body); if (r.status !== 201) throw new Error('mk ' + r.status + r.text); return r.json; };
const getEv = async (id, date) => (await api('fin.member', 'GET', `/api/events/${id}${date ? `?date=${date}` : ''}`)).json;
const ver = async (id) => (await getEv(id)).version;
const occPatch = async (who, id, date, f) => { const r = await api(who, 'PATCH', `/api/events/${id}`, { version: await ver(id), scope: 'occurrence', occurrence_date: date, ...f }); if (r.status !== 200) throw new Error('occPatch ' + r.text); return r.json; };
const occDel = async (who, id, date) => { const r = await api(who, 'DELETE', `/api/events/${id}?version=${await ver(id)}&scope=occurrence&date=${date}`); if (r.status !== 204) throw new Error('occDel ' + r.text); };
const monthApi = async (cal, m) => (await api('fin.member', 'GET', `/api/calendars/${cal}/events?month=${m}`)).json.events;
const excRows = (id) => qdb('SELECT * FROM calendar_event_exceptions WHERE event_id=? AND deleted_at IS NULL ORDER BY occurrence_date', id);
async function uiLogin(local) {
  await fresh(`${B}/#/login`);
  if (!(await waitFor(q(`account-select-${U[local]}`)))) { await cdp('Page.reload'); await sleep(400); await waitFor(q(`account-select-${U[local]}`)); }
  await ev(`${q(`account-select-${U[local]}`)}.click()`);
  return waitAsync(ev, meIsExpr(NAME[local]), 8000);
}
const setVal = (tid, v) => ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
const setChecked = (tid, v) => ev(`(() => { const e=${q(tid)}; if (e.checked !== ${v}) e.click(); return e.checked; })()`);
const getVal = (tid) => ev(`(${q(tid)}||{}).value ?? null`);
const loadedCal = `(${q('calendar-count')} || ${q('calendar-empty')} || ${q('calendar-error')})`;
const openHome = async (cal, m) => { await fresh(`${B}/#/?calendar=${cal}&month=${m}`); return waitFor(loadedCal); };
const cell = (date) => ev(`(() => { const td=${q(`calendar-day-${date}`)}; if(!td) return null; return [...td.querySelectorAll('a[data-testid^="calendar-event-"]')].map(a=>({ tid:a.dataset.testid, text:a.textContent, href:a.getAttribute('href'), aria:a.getAttribute('aria-label'), html:a.innerHTML })); })()`);
const allLinks = () => ev(`[...document.querySelectorAll('a[data-testid^="calendar-event-"]')].map(a=>a.dataset.testid)`);
const addCount = () => ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`);
const openDetail = async (id, date) => { await fresh(`${B}/#/calendar/event/${id}${date ? `?date=${date}` : ''}`); return waitFor(`${q('event-detail')} || ${q('event-not-found')}`); };
const dlgOpen = (tid) => ev(`(() => { const d=${q(tid)}; return !!d && d.open === true; })()`);
const DQ = (x) => JSON.stringify(x);
const SERIES_E = { title: '주간 자금 회의', all_day: false, start_date: '2026-11-27', start_time: '10:00', end_date: '2026-11-27', end_time: '11:00', location: '본관 3층', attendees: ['김재무', '오재무'] };
async function setE(ops = ['12-04', '12-11', '12-18', '12-25'], title = SERIES_E.title) {
  const e = await mk('fin.member', 'team-2', { ...SERIES_E, title, recurrence: { freq: 'weekly', end_type: 'until', until: '2026-12-31', count: null } });
  const id = e.event_id;
  if (ops.includes('12-04')) await occPatch('plan.member', id, '2026-12-04', { start_time: '14:00', end_time: '15:00' });
  if (ops.includes('12-11')) await occPatch('fin.member2', id, '2026-12-11', { title: '자금 회의(연기)' });
  if (ops.includes('12-18')) await occDel('fin.leader', id, '2026-12-18');
  if (ops.includes('12-25')) await occPatch('fin.member', id, '2026-12-25', { start_date: '2027-01-05', end_date: '2027-01-05' });
  return id;
}
const matrix = [];

try {
  // ================= 준비 =================
  const t1 = await mk('fin.member', 'team-2', { title: 'QA6 주간 점검', all_day: false, start_date: '2026-11-20', start_time: '10:00', end_date: '2026-11-20', end_time: '11:00' });
  const t2 = await mk('fin.member', 'team-2', { title: 'QA6 종일 행사', all_day: true, start_date: '2026-11-20', end_date: '2026-11-20' });
  const t3 = await mk('plan.member', 'team-1', { title: 'QA6 기획 일정', all_day: true, start_date: '2026-11-20', end_date: '2026-11-20' });
  const cfoEv = await mk('cfo', 'cfo', { title: 'QA6 CFO 회의', all_day: false, start_date: '2026-11-23', start_time: '09:00', end_date: '2026-11-23', end_time: '10:00', recurrence: { freq: 'weekly', end_type: 'never' } });
  const law = await mk('law.member', 'team-3', { title: 'QA6 준법 일정', all_day: true, start_date: '2026-11-25', end_date: '2026-11-25' });

  // ================= C01 / S6-01·02 =================
  R.check('준비', '김재무 화면 로그인', await uiLogin('fin.member'));
  await fresh(`${B}/#/`); await waitFor(loadedCal);
  const opts = await ev(`[...${q('calendar-select')}.options].map(o=>o.value+':'+o.textContent)`);
  const c20 = await cell('2026-11-20');
  R.check('C01/S6-01', `첫 화면: 2026년 11월, 드롭다운 기본 재무팀·첫 항목 CFO(순서 CFO→기획→재무→준법), 재무팀 일정만(시간 '10:00 제목', 종일 '제목'), 기획팀 일정 없음`, (await txt('calendar-title')) === '2026년 11월' && (await getVal('calendar-select')) === 'team-2' && DQ(opts) === DQ(['cfo:CFO', 'team-1:기획팀', 'team-2:재무팀', 'team-3:준법팀']) && c20?.length === 2 && c20[0].text.trim() === 'QA6 종일 행사' && /^10:00\s*QA6 주간 점검$/.test(c20[1].text.trim()) && !c20.some((x) => /기획 일정/.test(x.text)), DQ({ opts, c20: c20?.map((x) => x.text) }));
  R.check('F13', `회차 testid = calendar-event-<id>-<occ>-<칸 날짜>`, c20?.some((x) => x.tid === `calendar-event-${t1.event_id}-2026-11-20-2026-11-20`) && c20?.some((x) => x.href === `#/calendar/event/${t1.event_id}?date=2026-11-20`), DQ(c20?.map((x) => x.tid)));
  const nav = await ev(`[...${q('team-nav')}.querySelectorAll('a')].map(a=>a.textContent+'>'+a.getAttribute('href'))`);
  await click('team-link-1'); const navOk = await waitFor(`location.hash.startsWith('#/team/1') && ${q('team-view')}`);
  R.check('C01', '좌측 팀 링크 3개(기획팀·재무팀·준법팀) → 클릭 시 그 팀 주간업무', DQ(nav) === DQ(['기획팀>#/team/1', '재무팀>#/team/2', '준법팀>#/team/3']) && navOk, DQ(nav));
  R.check('준비', '박기획 로그인', await uiLogin('plan.member'));
  await fresh(`${B}/#/`); await waitFor(loadedCal);
  reqs.length = 0;
  await setVal('calendar-select', 'cfo'); await waitFor(`location.hash.includes('calendar=cfo') && ${loadedCal}`);
  await sleep(300);
  const cfoCell = await cell('2026-11-23'); const cfoNotice = await txt('calendar-readonly-notice'); const cfoAdd = await addCount();
  await setVal('calendar-select', 'team-1'); await waitFor(`location.hash.includes('calendar=team-1')`); await sleep(400);
  const t1Cell = await cell('2026-11-20');
  await setVal('calendar-select', 'team-3'); await waitFor(`location.hash.includes('calendar=team-3')`); await sleep(400);
  const t3Cell = await cell('2026-11-25');
  R.check('S6-02/P03', '박기획 드롭다운 CFO → CFO 일정·조회 전용 안내·등록 링크 0개, 기획팀 → 기획팀 일정만, 준법팀 → 준법팀 일정만', cfoCell?.length === 1 && /QA6 CFO 회의/.test(cfoCell[0].text) && /조회만/.test(cfoNotice || '') && cfoAdd === 0 && t1Cell?.length === 1 && /기획 일정/.test(t1Cell[0].text) && t3Cell?.length === 1 && /준법 일정/.test(t3Cell[0].text), DQ({ cfoCell, cfoNotice, cfoAdd, t1Cell: t1Cell?.map((x) => x.text) }));
  const nReq = reqs.length;
  await click('calendar-next'); await waitFor(`${q('calendar-title')}.textContent==='2026년 12월'`); await sleep(300);
  const h1 = await hash(); const newReq = reqs.slice(nReq).map((x) => x.url.replace(B, ''));
  await click('calendar-prev'); await click('calendar-prev'); await waitFor(`${q('calendar-title')}.textContent==='2026년 10월'`);
  await click('calendar-today'); await waitFor(`${q('calendar-title')}.textContent==='2026년 11월'`);
  R.check('S6-02', '다음 달 → 주소 month=2026-12·서버 재조회, 이전 달 2번 → 10월, 오늘 → FAKE_NOW 월(11월)', h1 === '#/?calendar=team-3&month=2026-12' && newReq.some((u) => u.includes('/api/calendars/team-3/events?month=2026-12')) && (await hash()) === '#/?calendar=team-3&month=2026-11', DQ({ h1, newReq }));
  await click('team-link-2'); await waitFor(q('team-view')); await go(`${B}/#/`); await waitFor(loadedCal);
  R.check('S6-02', '같은 탭에서 팀 화면 갔다가 첫 화면(#/) 오면 고른 캘린더(준법팀) 유지', (await getVal('calendar-select')) === 'team-3', await getVal('calendar-select'));

  // ================= C02 / S6-10·11 =================
  R.check('준비', '김재무 로그인', await uiLogin('fin.member'));
  await openHome('team-2', '2026-11');
  await click('calendar-add-2026-11-30');
  await waitFor(q('event-form'));
  const nf = { hash: await hash(), cal: await getVal('event-calendar'), sd: await getVal('event-start-date'), ed: await getVal('event-end-date'), st: await getVal('event-start-time'), et: await getVal('event-end-time'), reg: await getVal('event-registrant'), ro: await ev(`${q('event-registrant')}.readOnly`), calOpts: await ev(`[...${q('event-calendar')}.options].map(o=>o.value)`) };
  R.check('S6-10/C02', '11/30 칸 + → #/calendar/new?calendar=team-2&date=2026-11-30, 캘린더 재무팀·시작/종료 2026-11-30·09:00~10:00, 등록자 김재무 읽기 전용, 캘린더 선택지 = 팀 3개(CFO 없음)', nf.hash === '#/calendar/new?calendar=team-2&date=2026-11-30' && nf.cal === 'team-2' && nf.sd === '2026-11-30' && nf.ed === '2026-11-30' && nf.st === '09:00' && nf.et === '10:00' && nf.reg === '김재무' && nf.ro && DQ(nf.calOpts) === DQ(['team-1', 'team-2', 'team-3']), DQ(nf));
  await setChecked('event-all-day', true);
  const timeHidden = await ev(`${q('event-start-time-wrap')}.hidden && ${q('event-end-time-wrap')}.hidden`);
  await setVal('event-title', '분기 결산 점검'); await setVal('event-end-date', '2026-12-02');
  await setVal('event-attendees', '홍길동, 김철수\n홍길동,  , 이영희');
  const prev = await ev(`[...${q('event-attendees-preview')}.querySelectorAll('.chip')].map(c=>c.textContent)`);
  const pageTxt = await ev('document.body.innerText');
  R.check('S6-11/C02', '종일 체크 시 시각 숨김, 참석자 미리보기 = 홍길동·김철수·이영희(빈 값·중복 제거), 초대·알림 발송 UI 없음(안내: 알림 가지 않음)', timeHidden && DQ(prev) === DQ(['홍길동', '김철수', '이영희']) && !/초대|알림 보내|알림 발송|참석 응답/.test(pageTxt) && /알림은 가지 않습니다/.test(pageTxt) && !(await ev(`!!document.querySelector('input[type=email]')`)), DQ(prev));
  reqs.length = 0;
  await click('event-save');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-11' && ${loadedCal}`); await sleep(300);
  const post = reqs.find((x) => x.method === 'POST' && /\/events$/.test(x.url));
  const pb = post ? JSON.parse(post.body) : {};
  const created = (await monthApi('team-2', '2026-11')).find((e) => e.title === '분기 결산 점검');
  const c30 = await cell('2026-11-30');
  R.check('S6-11/C02', '저장 → #/?calendar=team-2&month=2026-11, 11/30 칸 표시. 요청 본문 attendees 정리됨·등록자/이름 필드 없음', !!created && (await hash()) === '#/?calendar=team-2&month=2026-11' && c30?.some((x) => x.tid === `calendar-event-${created.event_id}-2026-11-30-2026-11-30`) && DQ(pb.attendees) === DQ(['홍길동', '김철수', '이영희']) && pb.all_day === true && !('created_by' in pb) && !('display_name' in pb) && !('registrant' in pb), DQ({ pb, c30: c30?.map((x) => x.tid) }));
  await click('calendar-next'); await waitFor(`${q('calendar-title')}.textContent==='2026년 12월'`); await waitFor(loadedCal); await sleep(300);
  const d1 = await cell('2026-12-01'); const d2 = await cell('2026-12-02'); const d3 = await cell('2026-12-03');
  R.check('S6-11/M1/F13', '다음 달 12/01·12/02 칸에 같은 회차(testid ...-2026-11-30-2026-12-01/02), 12/03 없음', d1?.some((x) => x.tid === `calendar-event-${created.event_id}-2026-11-30-2026-12-01`) && d2?.some((x) => x.tid === `calendar-event-${created.event_id}-2026-11-30-2026-12-02`) && !(d3 || []).some((x) => x.tid.startsWith(`calendar-event-${created.event_id}-`)), DQ({ d1, d2 }));
  await shot('c02_dec');

  // ================= S6-12 / U01: 다른 직원 상세 수정 =================
  R.check('준비', '오재무 로그인', await uiLogin('fin.member2'));
  await openDetail(created.event_id, '2026-11-30');
  const det = { title: await txt('event-detail-title'), when: await txt('event-detail-when'), att: await ev(`[...${q('event-detail-attendees')}.querySelectorAll('li')].map(l=>l.textContent)`), reg: await txt('event-detail-registrant'), rec: await txt('event-detail-recurrence'), upd: await txt('event-detail-updated'), edit: await exists('event-edit'), del: await exists('event-delete') };
  R.check('C02/S6-12', '상세: 제목·일시(11/30~12/02 종일 3일)·참석자 3명·반복 없음·등록자 김재무·수정 이력 없음·수정/삭제 버튼', det.title === '분기 결산 점검' && /11월 30일/.test(det.when) && /12월 2일/.test(det.when) && /종일/.test(det.when) && DQ(det.att) === DQ(['홍길동', '김철수', '이영희']) && /^김재무/.test(det.reg) && det.rec === '반복 없음' && /수정 이력 없음/.test(det.upd) && det.edit && det.del, DQ(det));
  await click('event-edit');
  await waitFor(q('event-form'));
  const eh = await hash(); const regE = await getVal('event-registrant');
  await setVal('event-location', '본관 2층'); await setVal('event-description', '1행\n2행 <b>굵게</b>\n3행');
  await click('event-save');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-11'`);
  await openDetail(created.event_id, '2026-11-30');
  await cdp('Page.reload'); await sleep(400); await waitFor(q('event-detail'));
  const det2 = { loc: await txt('event-detail-location'), desc: await ev(`${q('event-detail-description')}.innerText`), descHtml: await ev(`${q('event-detail-description')}.innerHTML`), reg: await txt('event-detail-registrant'), upd: await txt('event-detail-updated') };
  R.check('S6-12/U01/C02', '반복 없는 일정 수정은 범위 대화 없이 수정 화면(등록자 칸 = 원본 김재무) → 저장 → 새로고침 후 장소·설명 유지, 줄바꿈 보존·<b> 문자 그대로, 등록자 김재무·최종 수정 오재무', /scope=series/.test(eh) && regE === '김재무' && det2.loc === '본관 2층' && det2.desc === '1행\n2행 <b>굵게</b>\n3행' && !/<b>/.test(det2.descHtml) && /^김재무/.test(det2.reg) && /^오재무/.test(det2.upd), DQ({ eh, regE, det2 }));

  // ================= 400 입력 보존(서버 전용 검증) + F12 빈 칸 클릭 =================
  R.check('준비', '김재무 로그인', await uiLogin('fin.member'));
  await openHome('team-2', '2026-11');
  const rect = await ev(`(() => { const r=${q('calendar-day-2026-11-17')}.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.bottom-6}; })()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  R.check('F12', '날짜 칸 빈 영역 클릭(+ 아님) → 그 날짜 등록 화면', await waitFor(`location.hash === '#/calendar/new?calendar=team-2&date=2026-11-17' && ${q('event-form')}`), await hash());
  await setVal('event-title', 'QA6 서버 검증'); await setVal('event-description', '보존될 설명');
  await setVal('event-recurrence-freq', 'daily'); await setVal('event-recurrence-end', 'until'); await setVal('event-recurrence-until', '2032-01-01');
  reqs.length = 0;
  await click('event-save');
  await waitFor(q('event-error-recurrence'));
  const e400 = { err: await txt('event-error-recurrence'), title: await getVal('event-title'), desc: await getVal('event-description'), until: await getVal('event-recurrence-until'), sent: reqs.some((x) => x.method === 'POST'), hash: await hash() };
  R.check('S6-13/D절', '서버 전용 검증(반복 종료일 5년 초과) 400 → 반복 행 아래 한국어 오류(event-error-recurrence), 화면 유지·입력 보존', e400.sent && /5년/.test(e400.err || '') && e400.title === 'QA6 서버 검증' && e400.desc === '보존될 설명' && e400.until === '2032-01-01' && e400.hash.startsWith('#/calendar/new'), DQ(e400));
  await setVal('event-recurrence-freq', 'none'); await setVal('event-title', '가'.repeat(101));
  await click('event-save'); await waitFor(q('event-error-title'));
  R.check('S6-13', '제목 101자 → 제목 아래 오류, 입력 보존', /100자/.test((await txt('event-error-title')) || '') && (await getVal('event-title')).length === 101, await txt('event-error-title'));
  await setVal('event-description', '다'.repeat(1000));
  R.check('D절', '설명 1000자 카운터 "1000 / 1000"', /1000\s*\/\s*1000/.test(await txt('event-description-counter')), await txt('event-description-counter'));
  await click('event-cancel'); await waitFor(`location.hash.startsWith('#/?calendar=team-2')`);
  R.check('D절', '취소 → 캘린더(저장 없음)', (await monthApi('team-2', '2026-11')).every((e) => e.title !== 'QA6 서버 검증' && e.title !== '가'.repeat(101)), await hash());

  // ================= XSS (S6-18) =================
  const xss = await mk('fin.member', 'team-2', { title: '<img src=x onerror="window.__xss=1">QA6', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26', description: '<b>굵게</b>\n<script>window.__xss2=1</script>', attendees: ['<i>이탤릭</i>'], location: '<u>밑줄</u>' });
  await openHome('team-2', '2026-11'); await sleep(200);
  const xc = await cell('2026-11-26');
  await openDetail(xss.event_id, '2026-11-26');
  const xd = await ev(`({ t: ${q('event-detail-title')}.textContent, html: ${q('event-detail')}.innerHTML, imgs: document.querySelectorAll('#main img').length, b: ${q('event-detail')}.querySelectorAll('b,i,u,script').length, x: window.__xss, x2: window.__xss2, att: ${q('event-detail-attendees')}.textContent, loc: ${q('event-detail-location')}.textContent })`);
  R.check('S6-18', '제목·설명·참석자·장소의 HTML이 칸·상세 모두 글자 그대로(요소 생성·스크립트 실행 없음)', xc?.length === 1 && xc[0].text.includes('<img src=x') && !/<img/i.test(xc[0].html) && xd.t.includes('<img src=x') && xd.b === 0 && xd.x === undefined && xd.x2 === undefined && xd.att.includes('<i>이탤릭</i>') && xd.loc === '<u>밑줄</u>', DQ({ xc: xc?.map((x) => x.text), xd: { ...xd, html: undefined } }));

  // ================= 반복 표시·S6-19 시간대 =================
  const E1 = await setE();
  const m2 = await mk('fin.member', 'team-2', { title: 'QA6 자정 넘김', all_day: false, start_date: '2026-11-30', start_time: '23:00', end_date: '2026-12-01', end_time: '01:00' });
  const m3 = await mk('fin.member', 'team-2', { title: 'QA6 자정 종료', all_day: false, start_date: '2026-11-30', start_time: '22:00', end_date: '2026-12-01', end_time: '00:00' });
  const tzRes = {};
  for (const tz of ['America/Los_Angeles', 'UTC', 'Asia/Seoul']) {
    await cdp('Emulation.setTimezoneOverride', { timezoneId: tz });
    await openHome('team-2', '2026-12'); await sleep(200);
    const dec = { c04: await cell('2026-12-04'), c11: await cell('2026-12-11'), c18: await cell('2026-12-18'), c25: await cell('2026-12-25'), c01: await cell('2026-12-01'), today: await ev(`document.querySelectorAll('[aria-current="date"]').length`) };
    await openHome('team-2', '2026-11'); await sleep(200);
    const nov = { c27: await cell('2026-11-27'), c30: await cell('2026-11-30'), todayCell: await ev(`(document.querySelector('[aria-current="date"]')||{}).dataset?.date ?? null`) };
    tzRes[tz] = { dec, nov };
  }
  await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  const LA = tzRes['America/Los_Angeles'];
  const onlyE = (arr) => (arr || []).filter((x) => x.tid.includes(`calendar-event-${E1}-`));
  R.check('C03/D절', '세트 E 12월 화면: 12/04 "↻ 14:00 주간 자금 회의", 12/11 "자금 회의(연기)", 12/18 없음, 12/25 없음(1/5로 이동), 반복 회차 접근성 이름에 "반복"', /↻\s*14:00\s*주간 자금 회의/.test(onlyE(LA.dec.c04)[0]?.text || '') && /자금 회의\(연기\)/.test(onlyE(LA.dec.c11)[0]?.text || '') && onlyE(LA.dec.c18).length === 0 && onlyE(LA.dec.c25).length === 0 && onlyE(LA.dec.c04).every((x) => /반복/.test(x.aria)) && /개별 수정/.test(onlyE(LA.dec.c04)[0]?.aria || ''), DQ({ c04: onlyE(LA.dec.c04), c11: onlyE(LA.dec.c11)?.map((x) => x.text) }));
  const m2Nov = (LA.nov.c30 || []).some((x) => x.tid.startsWith(`calendar-event-${m2.event_id}-`)); const m2Dec = (LA.dec.c01 || []).some((x) => x.tid === `calendar-event-${m2.event_id}-2026-11-30-2026-12-01`);
  const m3Nov = (LA.nov.c30 || []).some((x) => x.tid.startsWith(`calendar-event-${m3.event_id}-`)); const m3Dec = (LA.dec.c01 || []).some((x) => x.tid.startsWith(`calendar-event-${m3.event_id}-`));
  R.check('M2/M3/F5 화면', '23:00~익일 01:00 → 11/30·12/01 칸 모두, 22:00~익일 00:00 → 11/30 칸만(12/01 칸 없음)', m2Nov && m2Dec && m3Nov && !m3Dec, DQ({ m2Nov, m2Dec, m3Nov, m3Dec }));
  const sig = (t) => DQ([t.dec.c04?.map((x) => x.tid + x.text), t.dec.c01?.map((x) => x.tid), t.nov.c30?.map((x) => x.tid), t.nov.todayCell]);
  R.check('S6-19', '브라우저 시간대 LA·UTC·Asia/Seoul에서 칸 배치·시각 문자열·오늘 칸(2026-11-24) 동일', sig(tzRes.UTC) === sig(LA) && sig(tzRes['Asia/Seoul']) === sig(LA) && LA.nov.todayCell === '2026-11-24', sig(LA));
  await openHome('team-2', '2027-01'); await sleep(200);
  const j05 = await cell('2027-01-05');
  R.check('S6-32/F13', '2027-01 화면 1/05 칸에 옮긴 회차(testid calendar-event-<id>-2026-12-25-2027-01-05, 링크 ?date=2026-12-25)', j05?.some((x) => x.tid === `calendar-event-${E1}-2026-12-25-2027-01-05` && x.href === `#/calendar/event/${E1}?date=2026-12-25`), DQ(j05));
  await ev(`${q(`calendar-event-${E1}-2026-12-25-2027-01-05`)}.click()`);
  await waitFor(q('event-detail'));
  const dx = { h: await hash(), exc: await txt('event-detail-exception'), when: await txt('event-detail-when'), occ: await txt('event-detail-occurrence'), rec: await txt('event-detail-recurrence'), reg: await txt('event-detail-registrant') };
  R.check('S6-32/D절', '옮긴 회차 클릭 → 상세(?date=2026-12-25): "이 회차는 개별 수정됨"(일시), 일시 2027-01-05, 회차 12월 25일, 반복 설명 = 서버 label, 등록자 김재무', dx.h === `#/calendar/event/${E1}?date=2026-12-25` && /이 회차는 개별 수정됨/.test(dx.exc || '') && /일시/.test(dx.exc || '') && /2027년 1월 5일/.test(dx.when) && /12월 25일/.test(dx.occ || '') && dx.rec === (await getEv(E1)).recurrence.label && /^김재무/.test(dx.reg), DQ(dx));

  // ================= C03 / S6-30·31·35 화면 =================
  const E2 = await setE([], '주간 자금 회의 E2');
  R.check('준비', '박기획 로그인', await uiLogin('plan.member'));
  await openDetail(E2, '2026-12-04');
  const v0 = await ver(E2);
  await click('event-edit');
  const sd1 = await waitFor(`${q('event-scope-dialog')} && ${q('event-scope-dialog')}.open`);
  const sdTxt = await txt('event-scope-dialog');
  await click('event-scope-cancel'); await sleep(200);
  const afterCancel = { dlg: await exists('event-scope-dialog'), h: await hash(), v: await ver(E2) };
  await click('event-delete'); await waitFor(`${q('event-delete-dialog')}?.open`);
  await ev(`${q('event-delete-dialog')}.dispatchEvent(new Event('cancel', { cancelable: true }))`); await sleep(150);
  const afterEsc = { dlg: await exists('event-delete-dialog'), v: await ver(E2) };
  R.check('S6-35', '수정 → 화면 안 범위 대화(이 일정만/반복 일정 전체, 12월 4일 표시) → 취소: 대화 닫힘·이동 없음·version 그대로. 삭제 대화 Esc 취소도 같음', sd1 && /이 일정만/.test(sdTxt) && /반복 일정 전체/.test(sdTxt) && /12월 4일/.test(sdTxt) && !afterCancel.dlg && afterCancel.h === `#/calendar/event/${E2}?date=2026-12-04` && afterCancel.v === v0 && !afterEsc.dlg && afterEsc.v === v0, DQ({ sdTxt, afterCancel, afterEsc }));
  await click('event-edit'); await waitFor(`${q('event-scope-dialog')}?.open`);
  await click('event-scope-occurrence');
  await waitFor(`${q('event-form')} && location.hash.includes('/edit')`);
  const oe = { h: await hash(), recRow: await exists('event-recurrence-row'), note: await txt('event-edit-scope-note'), sd: await getVal('event-start-date'), st: await getVal('event-start-time'), reg: await getVal('event-registrant') };
  await setVal('event-start-time', '14:00'); await setVal('event-end-time', '15:00');
  await click('event-save');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12' && ${loadedCal}`); await sleep(200);
  const c04 = (await cell('2026-12-04')).filter((x) => x.tid.startsWith(`calendar-event-${E2}-`)); const c11b = (await cell('2026-12-11')).filter((x) => x.tid.startsWith(`calendar-event-${E2}-`));
  R.check('S6-30/C03', '이 일정만 → 수정 화면(#…/edit?date=2026-12-04&scope=occurrence, 반복 영역 없음, "이 회차만 바뀝니다", 회차 값, 등록자 김재무) → 14:00 저장 → 12월 캘린더, 12/04만 14:00·12/11은 10:00', oe.h === `#/calendar/event/${E2}/edit?date=2026-12-04&scope=occurrence` && !oe.recRow && /이 회차만 바뀝니다/.test(oe.note || '') && oe.sd === '2026-12-04' && oe.st === '10:00' && oe.reg === '김재무' && /14:00/.test(c04[0]?.text || '') && /10:00/.test(c11b[0]?.text || ''), DQ({ oe, c04: c04.map((x) => x.text), c11: c11b.map((x) => x.text) }));
  await openDetail(E2, '2026-12-04');
  const od = { exc: await txt('event-detail-exception'), reg: await txt('event-detail-registrant'), ou: await txt('event-detail-occurrence-updated'), upd: await txt('event-detail-updated') };
  R.check('S6-30/U01', '12/04 상세: "이 회차는 개별 수정됨", 등록자 김재무, 이 회차 수정 박기획, 최종 수정 박기획', /이 회차는 개별 수정됨/.test(od.exc || '') && /^김재무/.test(od.reg) && /^박기획/.test(od.ou || '') && /^박기획/.test(od.upd), DQ(od));
  R.check('준비', '이재무장 로그인', await uiLogin('fin.leader'));
  await openDetail(E2, '2026-12-18');
  await click('event-delete'); await waitFor(`${q('event-delete-dialog')}?.open`);
  const dd = { txt: await txt('event-delete-dialog'), occChecked: await ev(`${q('event-delete-scope-occurrence')}.checked`), target: await txt('event-delete-target-title') };
  await click('event-delete-confirm');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12' && ${loadedCal}`); await sleep(200);
  const decE2 = (await allLinks()).filter((t) => t.startsWith(`calendar-event-${E2}-`)).map((t) => t.split('-').slice(3, 6).join('-'));
  R.check('S6-31/C03', '12/18 삭제 → 화면 안 확인 대화(대상 제목·"이 일정만" 기본 선택·12월 18일 표시·반복 일정 전체 선택지) → 12월 캘린더에서 12/18만 사라지고 12/04·12/11·12/25 유지', /12월 18일/.test(dd.txt) && /반복 일정 전체/.test(dd.txt) && dd.occChecked && dd.target === '주간 자금 회의 E2' && DQ(decE2) === DQ(['2026-12-04', '2026-12-11', '2026-12-25']), DQ({ dd, decE2 }));
  // 월 이동 후 유지
  await click('calendar-next'); await waitFor(`${q('calendar-title')}.textContent==='2027년 1월'`); await click('calendar-prev'); await waitFor(`${q('calendar-title')}.textContent==='2026년 12월'`); await waitFor(loadedCal); await sleep(300);
  const decE2b = (await allLinks()).filter((t) => t.startsWith(`calendar-event-${E2}-`)).map((t) => t.split('-').slice(3, 6).join('-'));
  R.check('C03', '1월 갔다가 12월로 돌아와도 개별 수정(12/04 14:00)·삭제(12/18) 유지', DQ(decE2b) === DQ(decE2) && /14:00/.test((await cell('2026-12-04')).find((x) => x.tid.startsWith(`calendar-event-${E2}-`))?.text || ''), DQ(decE2b));
  // S6-32: 회차 이동 → F9 옮긴 회차 월로
  R.check('준비', '김재무 로그인', await uiLogin('fin.member'));
  await fresh(`${B}/#/calendar/event/${E2}/edit?date=2026-12-25&scope=occurrence`); await waitFor(q('event-form'));
  await setVal('event-start-date', '2027-01-05'); await sleep(50);
  const endFollow = await getVal('event-end-date');
  await click('event-save');
  const f9a = await waitFor(`location.hash === '#/?calendar=team-2&month=2027-01'`);
  await waitFor(loadedCal); await sleep(200);
  R.check('S6-32/F9', '회차를 2027-01-05로 옮겨 저장 → 옮긴 회차의 월(2027-01) 캘린더, 1/05 칸 표시(종료 날짜 자동 추종)', f9a && endFollow === '2027-01-05' && !!(await exists(`calendar-event-${E2}-2026-12-25-2027-01-05`)), DQ({ h: await hash(), endFollow }));

  // ================= S6-40 / S6-45 / F9 전체 수정 =================
  const E3 = await setE();
  R.check('준비', '한준법장 로그인', await uiLogin('law.leader'));
  await openDetail(E3, '2026-12-11');
  await click('event-edit'); await waitFor(`${q('event-scope-dialog')}?.open`); await click('event-scope-series');
  await waitFor(`${q('event-form')} && location.hash.includes('scope=series')`);
  const se = { h: await hash(), note: await txt('event-edit-scope-note'), title: await getVal('event-title'), sd: await getVal('event-start-date'), st: await getVal('event-start-time'), freq: await getVal('event-recurrence-freq'), end: await getVal('event-recurrence-end'), until: await getVal('event-recurrence-until'), cal: await getVal('event-calendar'), calRO: await ev(`${q('event-calendar')}.readOnly`), reg: await getVal('event-registrant') };
  R.check('S6-45/D절', '전체 수정 화면: 시리즈 값(제목 주간 자금 회의, 시작일 = 첫 회차 11-27, 10:00, 매주·종료일 12-31), 안내 "개별 수정한 회차는 유지됩니다…사라집니다", 캘린더 읽기 전용, 등록자 김재무', se.h === `#/calendar/event/${E3}/edit?date=2026-12-11&scope=series` && /개별 수정한 회차는 유지됩니다/.test(se.note || '') && /사라집니다/.test(se.note || '') && se.title === '주간 자금 회의' && se.sd === '2026-11-27' && se.st === '10:00' && se.freq === 'weekly' && se.end === 'until' && se.until === '2026-12-31' && se.calRO && se.reg === '김재무', DQ(se));
  await setVal('event-title', '주간 자금·회계 회의'); await setVal('event-start-time', '09:00'); await setVal('event-end-time', '10:00'); await setVal('event-location', '본관 5층');
  await click('event-save');
  const f9b = await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12'`, 8000);
  await waitFor(loadedCal); await sleep(300);
  const sx = async (d) => (await cell(d) || []).filter((x) => x.tid.startsWith(`calendar-event-${E3}-`)).map((x) => x.text.replace(/\s+/g, ' ').trim());
  const s40 = { d04: await sx('2026-12-04'), d11: await sx('2026-12-11'), d18: await sx('2026-12-18'), d25: await sx('2026-12-25') };
  R.check('S6-40/F9 (완료 조건, 화면)', '전체 수정 저장(F10 대화 없음) → 수정을 시작한 회차(12-11)의 월 12월로 이동, 12/04 "14:00 주간 자금·회계 회의"(시간 유지·제목 새 값), 12/11 "09:00 자금 회의(연기)"(제목 유지·시간 새 값), 12/18·12/25 없음', f9b && !(await exists('event-exceptions-dialog')) && DQ(s40.d04) === DQ(['↻ 14:00 주간 자금·회계 회의']) && DQ(s40.d11) === DQ(['↻ 09:00 자금 회의(연기)']) && !s40.d18.length && !s40.d25.length, DQ({ h: await hash(), s40 }));
  await openHome('team-2', '2027-01'); await sleep(200);
  const s40j = await sx('2027-01-05');
  await openHome('team-2', '2026-11'); await sleep(200);
  const s40n = await sx('2026-11-27');
  R.check('S6-40 (화면)', '1월 1/05 "10:00 주간 자금·회계 회의"(옮긴 회차 시간 유지), 11/27 "09:00 주간 자금·회계 회의"', DQ(s40j) === DQ(['↻ 10:00 주간 자금·회계 회의']) && DQ(s40n) === DQ(['↻ 09:00 주간 자금·회계 회의']), DQ({ s40j, s40n }));
  // F9: date 없는 전체 수정 → 시리즈 시작 월
  await fresh(`${B}/#/calendar/event/${E3}/edit?scope=series`); await waitFor(q('event-form'));
  await setVal('event-location', '본관 8층'); await click('event-save');
  R.check('F9', '?date 없이 연 전체 수정 저장 → 시리즈 시작 월(2026-11)', await waitFor(`location.hash === '#/?calendar=team-2&month=2026-11'`), await hash());
  // F10 경고 대화
  await fresh(`${B}/#/calendar/event/${E3}/edit?date=2026-12-04&scope=series`); await waitFor(q('event-form'));
  await setVal('event-recurrence-until', '2026-12-11'); await setVal('event-title', '규칙 변경 시도');
  const vF = await ver(E3); const exBefore = excRows(E3).length;
  await click('event-save');
  const fd = await waitFor(`${q('event-exceptions-dialog')}?.open`);
  const fdt = { h: await txt('event-exceptions-dialog'), list: await ev(`[...(${q('event-exceptions-list')}||{querySelectorAll:()=>[]}).querySelectorAll('li')].map(l=>l.textContent)`) };
  await click('event-exceptions-cancel'); await sleep(200);
  const fc = { dlg: await exists('event-exceptions-dialog'), title: await getVal('event-title'), until: await getVal('event-recurrence-until'), h: await hash(), v: await ver(E3), ex: excRows(E3).length };
  R.check('F10 (화면)', '종료일을 12-11로 바꿔 저장 → 화면 안 대화 "개별 변경한 회차 2건이 사라집니다. 계속할까요?"(12/18 개별 삭제·12/25 개별 수정 목록) → 취소: 입력 보존·저장 안 됨', fd && /개별 변경한 회차 2건이 사라집니다\. 계속할까요\?/.test(fdt.h) && fdt.list.length === 2 && fdt.list.some((x) => /12월 18일/.test(x) && /삭제/.test(x)) && fdt.list.some((x) => /12월 25일/.test(x) && /수정/.test(x)) && !fc.dlg && fc.title === '규칙 변경 시도' && fc.until === '2026-12-11' && fc.h.includes('/edit') && fc.v === vF && fc.ex === exBefore, DQ({ fdt, fc }));
  await click('event-save'); await waitFor(`${q('event-exceptions-dialog')}?.open`); await click('event-exceptions-confirm');
  const fok = await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12'`);
  const sentFlag = reqs.filter((x) => x.method === 'PATCH' && x.url.includes(`/api/events/${E3}`)).map((x) => JSON.parse(x.body).confirm_remove_exceptions).slice(-2);
  R.check('F10 (화면)', '다시 저장 → 대화 → 계속 저장: 첫 요청은 플래그 없음(또는 false), 같은 본문 + confirm_remove_exceptions true 재전송 → 저장, 12/18·12/25 예외 제외', fok && sentFlag.length === 2 && sentFlag[0] !== true && sentFlag[1] === true && excRows(E3).length === 2 && (await getEv(E3)).title === '규칙 변경 시도', DQ({ sentFlag, ex: excRows(E3).map((x) => x.occurrence_date) }));

  // ================= C04 / S6-50·51 =================
  const E4 = await setE();
  R.check('준비', '박기획 로그인', await uiLogin('plan.member'));
  await openDetail(E4, '2026-12-11');
  await click('event-delete'); await waitFor(`${q('event-delete-dialog')}?.open`);
  await click('event-delete-scope-series'); await click('event-delete-confirm');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12' && ${loadedCal}`); await sleep(200);
  const left = [];
  for (const m of ['2026-11', '2026-12', '2027-01']) { await openHome('team-2', m); await sleep(150); left.push(...(await allLinks()).filter((t) => t.startsWith(`calendar-event-${E4}-`))); }
  await openDetail(E4, '2026-12-04');
  R.check('C04/S6-50 (화면)', '반복 일정 전체 삭제(대화에서 범위 선택) → 11·12·1월 화면에 회차 0(1/5 옮긴 회차 포함), 상세 주소는 "일정을 찾을 수 없습니다" + 첫 화면 링크', left.length === 0 && (await exists('event-not-found')) && (await ev(`${q('go-home')}.getAttribute('href')`)) === '#/' && qdb('SELECT deleted_by FROM calendar_events WHERE event_id=?', E4)[0].deleted_by === U['plan.member'], DQ(left));
  const single = await mk('fin.member', 'team-2', { title: 'QA6 단건', all_day: true, start_date: '2026-11-19', end_date: '2026-11-19' });
  await openDetail(single.event_id, '2026-11-19');
  await click('event-delete'); await waitFor(`${q('event-delete-dialog')}?.open`);
  const sdlg = { scope: await exists('event-delete-scope'), note: await txt('event-delete-scope-note') };
  await click('event-delete-confirm');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-11' && ${loadedCal}`); await sleep(200);
  R.check('S6-51/S6-60 (화면)', '박기획이 김재무 등록 반복 없는 일정 삭제: 대화에 범위 선택 없이 확인만 → 11월 목록에서 제외', !sdlg.scope && /1건/.test(sdlg.note || '') && !(await allLinks()).some((t) => t.startsWith(`calendar-event-${single.event_id}-`)), DQ(sdlg));
  // S6-60: 박기획이 재무팀 일정 화면에서 수정
  await openDetail(t1.event_id, '2026-11-20'); await click('event-edit'); await waitFor(q('event-form'));
  await setVal('event-title', 'QA6 주간 점검(박기획 수정)'); await click('event-save');
  await waitFor(`location.hash === '#/?calendar=team-2&month=2026-11'`);
  const t1d = await getEv(t1.event_id);
  R.check('S6-60/P01/U01 (화면)', '기획팀원이 재무팀 일정 수정 → 성공, 등록자 김재무 유지·수정자 박기획', t1d.title === 'QA6 주간 점검(박기획 수정)' && t1d.created_by.display_name === '김재무' && t1d.updated_by.display_name === '박기획', DQ([t1d.created_by, t1d.updated_by]));

  // ================= 409 충돌 (S6-75) =================
  R.check('준비', '김재무 로그인', await uiLogin('fin.member'));
  const E5 = await setE([], '충돌 시험');
  await fresh(`${B}/#/calendar/event/${E5}/edit?date=2026-12-04&scope=series`); await waitFor(q('event-form'));
  await api('fin.member2', 'PATCH', `/api/events/${E5}`, { version: await ver(E5), title: '오재무가 먼저 저장' });
  await setVal('event-title', '김재무 입력값'); await setVal('event-description', '김재무 설명');
  await click('event-save');
  await waitFor(`!${q('event-conflict')}.hidden`);
  const c1 = { txt: await txt('event-conflict'), title: await getVal('event-title'), h: await hash() };
  await sleep(1500);
  const c2 = { title: await getVal('event-title'), desc: await getVal('event-description') };
  await click('event-reload-latest'); await waitFor(`${q('event-title')}.value === '오재무가 먼저 저장'`);
  const c3 = { title: await getVal('event-title'), hidden: await ev(`${q('event-conflict')}.hidden`) };
  await setVal('event-location', '충돌 후 저장'); await click('event-save');
  const c4 = await waitFor(`location.hash === '#/?calendar=team-2&month=2026-12'`);
  R.check('S6-75 (화면)', '전체 수정 409 → "다른 사용자가 먼저 수정했습니다" + 최신 불러오기, 입력 보존(1.5초 후에도 자동 갱신 없음) → 최신 불러오기 누르면 서버 값으로 바뀌고 안내 닫힘 → 다시 저장 성공', /다른 사용자가 먼저 수정했습니다/.test(c1.txt || '') && /오재무/.test(c1.txt || '') && c1.title === '김재무 입력값' && c2.title === '김재무 입력값' && c2.desc === '김재무 설명' && c3.title === '오재무가 먼저 저장' && c3.hidden && c4 && (await getEv(E5)).location === '충돌 후 저장', DQ({ c1, c2, c3 }));
  await fresh(`${B}/#/calendar/event/${E5}/edit?date=2026-12-11&scope=occurrence`); await waitFor(q('event-form'));
  await occPatch('fin.member2', E5, '2026-12-04', { title: '다른 회차 수정' });
  await setVal('event-title', '회차 입력값'); await click('event-save');
  await waitFor(`!${q('event-conflict')}.hidden`);
  const oc1 = await getVal('event-title');
  await click('event-reload-latest'); await waitFor(`${q('event-conflict')}.hidden`);
  const oc2 = await getVal('event-title');
  R.check('S6-76 (화면)', '회차 수정도 다른 회차 변경으로 409 → 입력 보존 → 최신 불러오기 시 그 회차 값(12/11)으로', oc1 === '회차 입력값' && oc2 === (await getEv(E5, '2026-12-11')).occurrence.title && oc2 !== '회차 입력값', DQ({ oc1, oc2 }));
  // no-op
  const vN = await ver(E5);
  await fresh(`${B}/#/calendar/event/${E5}/edit?date=2026-12-18&scope=series`); await waitFor(q('event-form'));
  await click('event-save'); await waitFor(`location.hash.startsWith('#/?calendar=team-2')`);
  R.check('S6-77 (화면)', '수정 화면에서 바꾸지 않고 저장 → 이동, version 그대로(no-op)', (await ver(E5)) === vN, `${vN}`);

  // ================= 권한 화면 (S6-61·62·65·66, 버튼 노출 = 서버 권한) =================
  const bad = [];
  for (const who of ['fin.member', 'plan.leader', 'cfo']) {
    R.check('준비', `${who} 로그인`, await uiLogin(who));
    const cl = (await api(who, 'GET', '/api/calendars')).json.calendars;
    const fx = { cfo: [cfoEv.event_id, '2026-11-23'], 'team-1': [t3.event_id, '2026-11-20'], 'team-2': [t2.event_id, '2026-11-20'], 'team-3': [law.event_id, '2026-11-25'] };
    for (const c of cl) {
      await openHome(c.calendar_id, '2026-11'); await sleep(150);
      const add = await addCount(); const notice = await visible('calendar-readonly-notice'); const ntxt = await txt('calendar-readonly-notice');
      await openDetail(...fx[c.calendar_id]);
      const ed = await exists('event-edit'); const de = await exists('event-delete'); const ro = await exists('event-readonly-notice');
      const ok = c.can_edit ? add > 0 && !notice && ed && de && !ro : add === 0 && notice && /조회만/.test(ntxt) && !ed && !de && ro;
      matrix.push({ who, cal: c.calendar_id, can_edit: c.can_edit, add, notice, edit: ed, del: de });
      if (!ok) bad.push(`${who}/${c.calendar_id}(can_edit ${c.can_edit}): add=${add} notice=${notice} edit=${ed} del=${de}`);
    }
  }
  R.check('S6-61/S6-62/P01/P03 (화면)', '팀원·팀장·CFO × 4캘린더: 등록 링크·수정·삭제 버튼 노출 = 서버 can_edit, 권한 없으면 "조회만" 안내', bad.length === 0, bad.join(' ; '));
  // CFO 화면
  await fresh(`${B}/#/calendar/new?calendar=team-2&date=2026-11-30`); await waitFor(`${q('event-forbidden')} || ${q('event-form')}`);
  const cf1 = { forb: await exists('event-forbidden'), form: await exists('event-form'), save: await exists('event-save'), alt: await ev(`(${q('event-forbidden-alt')}||{}).getAttribute?.('href') ?? null`) };
  await fresh(`${B}/#/calendar/new`); await waitFor(q('event-form'));
  const cf2 = await ev(`[...${q('event-calendar')}.options].map(o=>o.value)`);
  await fresh(`${B}/#/calendar/event/${t2.event_id}/edit?scope=series`); await waitFor(`${q('event-forbidden')} || ${q('event-form')}`);
  const cf3 = { forb: await exists('event-forbidden'), form: await exists('event-form') };
  R.check('S6-66/S6-61 (화면)', 'CFO: #/calendar/new?calendar=team-2 → 권한 없음 안내·양식/저장 없음(CFO 일정 등록 링크 제공), #/calendar/new → 드롭다운 CFO만, 팀 일정 수정 주소 직접 → event-forbidden', cf1.forb && !cf1.form && !cf1.save && /calendar=cfo/.test(cf1.alt || '') && DQ(cf2) === DQ(['cfo']) && cf3.forb && !cf3.form, DQ({ cf1, cf2, cf3 }));
  // CFO가 CFO 일정 등록(화면)
  await openHome('cfo', '2026-11'); await click('calendar-add-2026-11-26'); await waitFor(q('event-form'));
  await setVal('event-title', 'QA6 CFO 화면 등록'); await click('event-save');
  await waitFor(`location.hash === '#/?calendar=cfo&month=2026-11'`); await sleep(200);
  R.check('P03 (화면)', 'CFO가 CFO 캘린더 날짜 칸 + → 등록 저장 → CFO 캘린더에 표시', (await monthApi('cfo', '2026-11')).some((e) => e.title === 'QA6 CFO 화면 등록' && e.created_by.display_name === '강씨에프오'), '');
  R.check('준비', '김재무 로그인', await uiLogin('fin.member'));
  await fresh(`${B}/#/calendar/new?calendar=cfo&date=2026-11-30`); await waitFor(`${q('event-forbidden')} || ${q('event-form')}`);
  const fm1 = { forb: await exists('event-forbidden'), form: await exists('event-form'), txt: await txt('event-forbidden') };
  await fresh(`${B}/#/calendar/event/${cfoEv.event_id}/edit?date=2026-11-23&scope=occurrence`); await waitFor(`${q('event-forbidden')} || ${q('event-form')}`);
  const fm2 = { forb: await exists('event-forbidden'), form: await exists('event-form') };
  await fresh(`${B}/#/calendar/new`); await waitFor(q('event-form'));
  const fm3 = await ev(`[...${q('event-calendar')}.options].map(o=>o.value)`);
  R.check('S6-65/P03 (화면)', '팀원: #/calendar/new?calendar=cfo → CFO 권한 없음 안내·양식 없음, CFO 일정 회차 수정 주소 → event-forbidden, #/calendar/new 드롭다운에 CFO 없음', fm1.forb && !fm1.form && /CFO/.test(fm1.txt || '') && fm2.forb && !fm2.form && !fm3.includes('cfo') && fm3.length === 3, DQ({ fm1, fm2, fm3 }));
  // 없는 일정·회차
  await openDetail(999999); const nf1 = await exists('event-not-found');
  await openDetail(E3, '2026-12-05'); const nf2 = { nf: await exists('event-not-found'), t: await txt('event-not-found') };
  R.check('D절', '없는 일정·없는 회차 상세 → 안내 + 첫 화면 링크(회차는 "이 회차를 찾을 수 없습니다")', nf1 && nf2.nf && /회차를 찾을 수 없습니다/.test(nf2.t || ''), DQ(nf2));
  // +N건
  for (let i = 0; i < 5; i++) await mk('fin.member', 'team-2', { title: `QA6 많은 일정 ${i}`, all_day: false, start_date: '2026-11-10', start_time: `0${i}:00`, end_date: '2026-11-10', end_time: `0${i}:30` });
  await openHome('team-2', '2026-11'); await sleep(200);
  const more = { t: await txt('calendar-more-2026-11-10'), n: (await cell('2026-11-10')).length };
  await click('calendar-more-2026-11-10'); await sleep(100);
  const exp = await ev(`${q('calendar-day-2026-11-10')}.classList.contains('is-expanded')`);
  R.check('D절', '한 칸 5건 → "+2건" 버튼, 누르면 칸 펼침(모든 회차 DOM에 있음)', more.t === '+2건' && more.n === 5 && exp, DQ(more));

  // ================= U02·S6-92: 새 화면 공통 헤더·사이드바·직접 열기·모바일 =================
  const routes = [[`#/?calendar=team-2&month=2026-12`, 'calendar-view'], ['#/calendar/new?calendar=team-2&date=2026-12-10', 'event-form'], [`#/calendar/event/${E3}?date=2026-12-04`, 'event-detail'], [`#/calendar/event/${E3}/edit?date=2026-12-04&scope=series`, 'event-form'], [`#/calendar/event/${E3}/edit?date=2026-12-04&scope=occurrence`, 'event-form']];
  const hb = [];
  for (const [w, h, mob] of [[1280, 900, false], [1920, 1080, false], [360, 800, true]]) {
    await viewport(w, h, mob);
    for (const [r, tid] of routes) {
      await fresh(`${B}/${r}`); const okNav = await waitFor(q(tid));
      await cdp('Page.reload'); await sleep(300); const okReload = await waitFor(q(tid)); await sleep(150);
      const hd = await ev(HEADER4_PROBE);
      const side = await ev(`(() => { const n=${q('team-nav')}; if(!n) return null; return { links: [...n.querySelectorAll('a')].map(a=>a.textContent), home: !!document.querySelector('[data-testid="home-link"]'), bg: getComputedStyle(n).backgroundColor, border: getComputedStyle(n).borderTopWidth, shadow: getComputedStyle(n).boxShadow }; })()`);
      const sw = await ev('document.documentElement.scrollWidth'); const vw = await ev('document.documentElement.clientWidth');
      const userTxt = await ev(`/김재무 · 재무팀|팀원|로그인 사용자/.test((document.querySelector('header')||{}).innerText||'')`);
      const ok = okNav && okReload && header4Ok(hd) && side && DQ(side.links) === DQ(['기획팀', '재무팀', '준법팀']) && !side.home && sw <= vw && !userTxt;
      if (!ok) hb.push(`${w} ${r}: nav=${okNav} reload=${okReload} hdr=${header4Why(hd)} side=${DQ(side)} sw=${sw}/${vw}`);
      if (w === 360 && r.startsWith('#/?')) await shot('mobile_home');
      if (w === 360 && r.includes('scope=series')) await shot('mobile_edit');
    }
  }
  await viewport(1280, 900);
  R.check('U02/S6-92', `일정 화면 5종(첫 화면·등록·상세·전체 수정·회차 수정) × 1280·1920·360px: 주소 입력·새로고침 모두 화면 표시, 최상단 배너(4차 헤더 규칙: 높이·비율·문구·alt·사용자 표시 없음), 사이드바 기획팀/재무팀/준법팀만·홈 링크 없음, 가로 스크롤 없음`, hb.length === 0, hb.slice(0, 4).join(' ; '));
  // 사이드바 배경·테두리 없음은 HEADER4와 별도: 첫 화면에서 확인
  await fresh(`${B}/#/?calendar=team-2&month=2026-12`); await waitFor(q('team-nav'));
  const sideStyle = await ev(`(() => { const n=${q('team-nav')}; const cs=getComputedStyle(n); return { bg: cs.backgroundColor, bw: cs.borderTopWidth+cs.borderRightWidth, sh: cs.boxShadow }; })()`);
  R.check('U02', '사이드바 흰 배경·테두리·그림자 없음', /rgba\(0, 0, 0, 0\)|transparent/.test(sideStyle.bg) && /^0px0px$/.test(sideStyle.bw) && sideStyle.sh === 'none', DQ(sideStyle));
  await shot('desktop_dec');
} catch (e) {
  R.check('실행', '스크립트 예외 없이 완료', false, e.stack);
} finally {
  R.check('D절', `브라우저 alert/confirm/prompt 발생 0건, 페이지 스크립트 예외 0건`, dialogs.length === 0 && consoleErr.length === 0, DQ({ dialogs: dialogs.map((d) => d.type + ':' + d.message), consoleErr: consoleErr.slice(0, 3) }));
  try { ws.close(); } catch { /* */ }
  chrome.kill();
  await srv.stop();
  fs.writeFileSync(path.join(OUT, 's6_ui_matrix.json'), JSON.stringify({ matrix, shots }, null, 1));
  R.save('s6_ui_results.json');
}
