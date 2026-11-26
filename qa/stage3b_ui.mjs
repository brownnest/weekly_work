// 3.5단계 화면 독립 검증 (qa-reviewer). headless Chrome + CDP(Node 내장 WebSocket). 실행: node qa/stage3b_ui.mjs
// 기준: docs/api_contract_stage3b.md E절(+ 보충: 작성 화면은 필터 그룹 기본 선택·성공 후 같은 group 복귀, 수정 취소는 상세로 group 유지),
//       docs/stage3_spec.md 7절 S3B-01~32, PRD 7단계 W06~W08·U03·U02(사이드바).
// - 서버 PORT 3161, DB qa/out/s3b_ui.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27). CDP 9361.
// - 브라우저 시간대 America/Los_Angeles(브라우저 시계로 날짜를 계산하면 드러나도록)
// - 스크린샷 qa/out/s3b_*.png, 결과 qa/out/s3b_ui_results.json, 측정 qa/out/s3b_ui_measure.json
// - 가상 계정만 사용. 제품 코드는 수정하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s3b');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9361;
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
let seqNo = 0; const pending = new Map(); const reqs = []; const dialogs = [];
let tamper = null; // { taskId } 이면 GET /api/tasks/:id 응답의 can_confirm을 true로 바꿔 화면 힌트만 위조(서버 이중 검사 확인용)
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
  if (m.method === 'Fetch.requestPaused') onPaused(m.params).catch((err) => console.error('fetch intercept', err));
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
async function onPaused(p) {
  if (tamper && p.request.method === 'GET' && p.responseStatusCode === 200) {
    const b = await cdp('Fetch.getResponseBody', { requestId: p.requestId });
    const txt = b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body;
    const j = JSON.parse(txt); j.can_confirm = true;
    await cdp('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: p.responseHeaders, body: Buffer.from(JSON.stringify(j)).toString('base64') });
    tamper.hits = (tamper.hits || 0) + 1;
    return;
  }
  await cdp('Fetch.continueRequest', { requestId: p.requestId });
}
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const exists = (tid) => ev(`!!${q(tid)}`);
const hash = () => ev('decodeURIComponent(location.hash)');
const shots = {};
async function shot(name, full = false) {
  const p = { format: 'png' };
  if (full) { const m = await cdp('Page.getLayoutMetrics'); p.captureBeyondViewport = true; p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
  const r = await cdp('Page.captureScreenshot', p);
  const f = path.join(OUT, `s3b_${name}.png`); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); shots[name] = path.relative(path.dirname(OUT), f).replace(/\\/g, '/'); return f;
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(300); };
const reload = async () => { await cdp('Page.reload', { ignoreCache: true }); await sleep(450); };
const viewport = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
await viewport(1280, 900);

const DB = path.join(OUT, 's3b_ui.db');
rmDb(DB);
const srv = await startServer({ PORT: '3161', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
const cookies = {};
const apiLogin = async (l) => (cookies[l] ??= `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } })).setCookies)}`);
const api = async (who, m, p, body) => raw(B, m, p, { headers: { cookie: await apiLogin(who) }, body });
const dbRow = (id) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare('SELECT * FROM weekly_tasks WHERE task_id=?').get(id); } finally { d.close(); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function uiLogin(local) {
  await go(`${B}/#/login`);
  if (!(await waitFor(q(`account-select-${U[local]}`)))) { await reload(); await waitFor(q(`account-select-${U[local]}`)); }
  await ev(`sessionStorage.clear()`);
  await ev(`${q(`account-select-${U[local]}`)}.click()`);
  // 4단계 G6: 사용자 칩 제거 → /api/me 이름과 #/login 이탈로 로그인 완료 판정
  return waitAsync(ev, meIsExpr(acc.find((a) => a.user_id === U[local]).display_name), 8000);
}
const setVal = (tid, v) => ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
const getVal = (tid) => ev(`(${q(tid)}||{}).value ?? null`);
const reqCount = (method, sub) => reqs.filter((r) => r.method === method && r.url.includes(sub)).length;
const GRAY = 'rgb(156, 163, 175)'; const GREEN = 'rgb(22, 163, 74)';
const itemState = (id) => ev(`(() => { const s=document.querySelector('[data-testid="task-status-${id}"]'); if(!s) return null; const d=s.querySelector('.task-status__dot');
  return { status: s.dataset.status, label: s.textContent.trim(), dot: d && getComputedStyle(d).backgroundColor, title: (document.querySelector('[data-testid="task-title-${id}"]')||{}).textContent }; })()`);
const ids = (type) => ev(`[...document.querySelectorAll('[data-testid="${type}-list"] [data-testid^="task-item-"]')].map(e=>Number(e.dataset.taskId))`);
const cardState = async () => ({ hash: await hash(), sel: await getVal('group-filter'), actual: await ids('actual'), plan: await ids('plan'),
  aEmpty: await txt('actual-empty'), pEmpty: await txt('plan-empty'), aFE: await txt('actual-filter-empty'), pFE: await txt('plan-filter-empty') });
const setGroup = (g) => setVal('group-filter', g);

const CUR = '2026-11-27'; const NEXT = '2026-12-04'; const PREV = '2026-11-20'; const PAST = '2026-11-13';
const measure = {};
try {
  // ================= 데이터 준비(API, fin.member) =================
  const mk = async (o, who = 'fin.member') => (await api(who, 'POST', '/api/tasks', { team_id: 2, report_date: CUR, kind: 'actual', group_name: '자금', ...o })).json;
  const aF = await mk({ title: '실적-자금 A' });
  const aA = await mk({ group_name: '회계', title: '실적-회계 B', action: 'confirm' });
  const pF = await mk({ kind: 'plan', title: '계획-자금 C' });
  const pA = await mk({ kind: 'plan', group_name: '회계', title: '계획-회계 D', action: 'confirm' });
  const e1 = await mk({ report_date: PREV, title: '지난주 자금 E' });
  const T = await mk({ report_date: PAST, group_name: '회계', title: '과거 회계 실적 T', due_date: '2026-11-12', content: '원래 내용' });
  const F = await mk({ report_date: PAST, title: '과거 자금 F' });
  const TP = await mk({ report_date: PAST, kind: 'plan', group_name: '회계', title: '과거 회계 계획 TP', due_date: '2026-11-18' });
  R.check('준비', '가상 업무 8건 등록', [aF, aA, pF, pA, e1, T, F, TP].every((x) => x && x.task_id), [aF, aA, pF, pA, e1, T, F, TP].map((x) => x?.task_id).join(','));

  // ================= ① W06 그룹 필터 (fin.member, 1280) =================
  R.check('준비', 'fin.member 로그인', await uiLogin('fin.member'));
  await go(`${B}/#/team/2?week=${CUR}`); await waitFor(`${q('group-filter')} && ${q(`task-item-${aF.task_id}`)}`);
  const opts = await ev(`(() => { const s=${q('group-filter')}; const lab=document.querySelector('label[for="group-filter"]'); return { opts: [...s.options].map(o=>o.textContent), vals: [...s.options].map(o=>o.value), label: lab && lab.textContent.trim() }; })()`);
  let cs = await cardState();
  R.check('S3B-01/W06', '재무팀 그룹 드롭다운: 라벨 "그룹", 선택지 전체·자금·회계, 기본 전체, 실적·계획 모두 표시', opts.label === '그룹' && same(opts.opts, ['전체', '자금', '회계']) && cs.sel === ''
    && same(cs.actual, [aF.task_id, aA.task_id]) && same(cs.plan, [pF.task_id, pA.task_id]), JSON.stringify({ opts, cs }));
  await shot('1280_filter_all');
  await setGroup('회계'); await sleep(200); cs = await cardState();
  const hrefs = await ev(`[...document.querySelectorAll('[data-testid^="task-link-"]')].map(a=>decodeURIComponent(a.getAttribute('href')))`);
  R.check('S3B-01/W06', "'회계': 실적·계획 두 카드 모두 회계만, 주소 group=회계(주차 유지), 항목 링크에 ?group=회계", cs.hash === `#/team/2?week=${CUR}&group=회계` && same(cs.actual, [aA.task_id]) && same(cs.plan, [pA.task_id])
    && hrefs.length === 2 && hrefs.every((h) => /^#\/task\/\d+\?group=회계$/.test(h)), JSON.stringify({ cs, hrefs }));
  await shot('1280_filter_acct');
  await setGroup('자금'); await sleep(200); cs = await cardState();
  R.check('S3B-01/W06', "'자금': 두 카드 모두 자금만, 주소 group=자금", cs.hash === `#/team/2?week=${CUR}&group=자금` && same(cs.actual, [aF.task_id]) && same(cs.plan, [pF.task_id]), JSON.stringify(cs));
  await shot('1280_filter_fund');
  await setGroup(''); await sleep(200); cs = await cardState();
  R.check('S3B-01/W06', "'전체': 모두 보임, 주소에 group 없음", cs.hash === `#/team/2?week=${CUR}` && cs.actual.length === 2 && cs.plan.length === 2, JSON.stringify(cs));
  const wkReqs0 = reqCount('GET', '/api/teams/2/weekly');
  await setGroup('회계'); await sleep(200);
  R.check('정보', '그룹 변경은 화면 필터(서버 재조회 없음)', reqCount('GET', '/api/teams/2/weekly') === wkReqs0, `${reqCount('GET', '/api/teams/2/weekly') - wkReqs0}회`);
  // S3B-02 주차 이동 시 유지
  await ev(`${q('week-next')}.click()`); await waitFor(`${q('week-picker')}.value === '${NEXT}' && ${q('actual-section')}`); cs = await cardState();
  R.check('S3B-02/W06', `다음 주(${NEXT}) 이동: 그룹 회계 유지, 업무 없는 카드 "미등록"`, cs.hash === `#/team/2?week=${NEXT}&group=회계` && cs.sel === '회계' && cs.aEmpty === '미등록' && cs.pEmpty === '미등록', JSON.stringify(cs));
  await shot('1280_next_week_acct');
  await ev(`${q('week-prev')}.click()`); await waitFor(`${q('week-picker')}.value === '${CUR}' && ${q('actual-section')}`);
  await ev(`${q('week-prev')}.click()`); await waitFor(`${q('week-picker')}.value === '${PREV}' && ${q('actual-section')}`); cs = await cardState();
  R.check('S3B-02/W06', `이전 주 ×2(${PREV}): 그룹 회계 유지, 자금만 있는 실적 카드 "해당 그룹의 업무가 없습니다", 빈 계획 카드 "미등록"`,
    cs.hash === `#/team/2?week=${PREV}&group=회계` && cs.sel === '회계' && cs.aFE === '해당 그룹의 업무가 없습니다' && cs.actual.length === 0 && cs.pEmpty === '미등록', JSON.stringify(cs));
  await shot('1280_prev_week_filter_empty');
  await setVal('week-picker', '2026-11-11'); await waitFor(`${q('week-picker')}.value === '${PAST}' && ${q('actual-section')}`); cs = await cardState();
  R.check('S3B-02/W06', `날짜 선택(2026-11-11 수) → ${PAST} 보고, 그룹 회계 유지, 회계 업무만`, cs.hash === `#/team/2?week=${PAST}&group=회계` && cs.sel === '회계' && same(cs.actual, [T.task_id]) && same(cs.plan, [TP.task_id]), JSON.stringify(cs));
  await ev(`${q('week-current')}.click()`); await waitFor(`${q('week-picker')}.value === '${CUR}' && ${q('actual-section')}`); cs = await cardState();
  R.check('S3B-02/W06', '이번 주 버튼 → 기본 주차, 그룹 회계 유지', /^#\/team\/2\?(week=2026-11-27&)?group=회계$/.test(cs.hash) && cs.sel === '회계' && same(cs.actual, [aA.task_id]), JSON.stringify(cs));
  // S3B-03 다른 팀 이동
  await ev(`${q('team-link-1')}.click()`); await waitFor(`(${q('team-title')}||{}).textContent?.includes('기획팀') && ${q('group-filter')}`);
  const planOpts = await ev(`[...${q('group-filter')}.options].map(o=>o.textContent)`);
  R.check('S3B-03/W06', '사이드바 기획팀 이동 → 주소 #/team/1(group 없음), 그룹 전체, 선택지 전체·IR·기획', (await hash()) === '#/team/1' && (await getVal('group-filter')) === '' && same(planOpts, ['전체', 'IR', '기획']), JSON.stringify({ h: await hash(), planOpts }));
  await shot('1280_plan_team_all');
  await go(`${B}/#/team/3`); await waitFor(`(${q('team-title')}||{}).textContent?.includes('준법팀') && ${q('group-filter')}`);
  R.check('S3B-03', '준법팀 선택지 전체·준법, 기본 전체', same(await ev(`[...${q('group-filter')}.options].map(o=>o.textContent)`), ['전체', '준법']) && (await getVal('group-filter')) === '');
  for (const bad of ['IR', '없는값']) {
    await go(`${B}/#/team/2?week=${CUR}&group=${encodeURIComponent(bad)}`); await waitFor(`${q('group-filter')} && ${q(`task-item-${aF.task_id}`)}`); await sleep(150); cs = await cardState();
    R.check('S3B-03', `재무팀 주소 group=${bad} → 전체로 표시(모든 업무), 주소에서 group 제거`, cs.sel === '' && cs.actual.length === 2 && cs.plan.length === 2 && cs.hash === `#/team/2?week=${CUR}`, JSON.stringify(cs));
  }

  // ================= ② W07 원등록자 과거 주차 수정 (fin.member, 1280) =================
  const LIST = `#/team/2?week=${PAST}&group=회계`;
  await go(`${B}/${LIST}`); await waitFor(q(`task-link-${T.task_id}`));
  await ev(`${q(`task-link-${T.task_id}`)}.click()`); await waitFor(q('task-detail'));
  const dh = { hash: await hash(), back: await ev(`decodeURIComponent(${q('task-back-team')}.getAttribute('href'))`), edit: await ev(`decodeURIComponent(${q('task-edit')}.getAttribute('href'))`) };
  R.check('E절', '목록 → 상세 #/task/:id?group=회계, 팀 화면으로·수정 링크도 group 유지', dh.hash === `#/task/${T.task_id}?group=회계` && dh.back === LIST && dh.edit === `#/task/${T.task_id}/edit?group=회계`, JSON.stringify(dh));
  await ev(`${q('task-edit')}.click()`); await waitFor(q('task-form'));
  const ef = await ev(`(() => { const a=${q('task-form-actions')}; const order=[...a.querySelectorAll('a,button')].map(b=>b.textContent.trim());
    return { hash: decodeURIComponent(location.hash), order, help: (${q('save-confirm-help')}||{}).textContent, owner: !!${q('confirm-owner-only')}, cancel: decodeURIComponent(${q('task-form-cancel')}.getAttribute('href')), headCancel: decodeURIComponent(${q('task-cancel')}.getAttribute('href')), status: (${q('task-edit-status-badge')}||{}).textContent }; })()`);
  R.check('S3B-10/E절', '원등록자 수정 화면: 버튼 취소·임시저장·저장 순, 저장 옆 "저장하면 확정됩니다", 원등록자 안내 없음, 취소·상세로 링크 = 상세(group 유지)',
    ef.hash === `#/task/${T.task_id}/edit?group=회계` && same(ef.order, ['취소', '임시저장', '저장']) && ef.help === '저장하면 확정됩니다' && !ef.owner && ef.cancel === `#/task/${T.task_id}?group=회계` && ef.headCancel === ef.cancel, JSON.stringify(ef));
  await shot('1280_edit_owner');
  // S3B-16 취소
  await setVal('task-title', '취소할 변경');
  let patches = reqCount('PATCH', '/api/tasks/'); let before = dbRow(T.task_id);
  await ev(`${q('task-form-cancel')}.click()`); await waitFor(q('task-detail'));
  R.check('S3B-16', '내용 변경 후 취소 → 상세(#/task/:id?group=회계), PATCH 없음, 서버 값 그대로', (await hash()) === `#/task/${T.task_id}?group=회계` && reqCount('PATCH', '/api/tasks/') === patches && same(dbRow(T.task_id), before), await hash());
  // S3B-10 임시저장
  await ev(`${q('task-edit')}.click()`); await waitFor(q('task-form'));
  await setVal('task-title', '과거 회계 실적 T(임시저장 수정)');
  let wk0 = reqCount('GET', '/api/teams/2/weekly'); patches = reqCount('PATCH', `/api/tasks/${T.task_id}`);
  await ev(`${q('save-draft')}.click()`);
  let back = await waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(LIST)} && ${q(`task-status-${T.task_id}`)}`, 8000);
  let st = await itemState(T.task_id);
  const pb = JSON.parse(reqs.filter((r) => r.method === 'PATCH').pop()?.body || '{}');
  R.check('S3B-10/W07', `임시저장 → ${LIST} 복귀, 바뀐 업무명이 회색 원·작성중, PATCH action=draft 1회, 목록 서버 재조회`, back && st?.status === 'draft' && st.label === '작성중' && st.dot === GRAY && st.title === '과거 회계 실적 T(임시저장 수정)'
    && pb.action === 'draft' && reqCount('PATCH', `/api/tasks/${T.task_id}`) - patches === 1 && reqCount('GET', '/api/teams/2/weekly') > wk0 && (await getVal('group-filter')) === '회계', JSON.stringify({ h: await hash(), st, pb }));
  await shot('1280_after_draft');
  // S3B-11 변경 없이 저장
  const v0 = dbRow(T.task_id).version;
  await ev(`${q(`task-link-${T.task_id}`)}.click()`); await waitFor(q('task-edit')); await ev(`${q('task-edit')}.click()`); await waitFor(q('save-confirm'));
  wk0 = reqCount('GET', '/api/teams/2/weekly');
  await ev(`${q('save-confirm')}.click()`);
  back = await waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(LIST)} && ${q(`task-status-${T.task_id}`)} && ${q(`task-status-${T.task_id}`)}.dataset.status === 'confirmed'`, 8000);
  st = await itemState(T.task_id);
  let row = dbRow(T.task_id);
  R.check('S3B-11/W07', `변경 없이 저장 → 같은 현황(${LIST}) 복귀, 녹색 원·확정, DB confirmed·confirmed_by 김재무·version +1`, back && st.label === '확정' && st.dot === GREEN && reqCount('GET', '/api/teams/2/weekly') > wk0
    && row.status === 'confirmed' && row.confirmed_by === U['fin.member'] && !!row.confirmed_at && row.version === v0 + 1, JSON.stringify({ h: await hash(), st, v: row.version, v0 }));
  await shot('1280_after_confirm');
  await reload(); await waitFor(q(`task-status-${T.task_id}`)); st = await itemState(T.task_id);
  const g = (await api('fin.member', 'GET', `/api/tasks/${T.task_id}`)).json;
  R.check('S3B-11/W07', '새로고침 후에도 녹색·확정, 그룹 회계 유지, 서버 status confirmed', st.status === 'confirmed' && st.dot === GREEN && (await hash()) === LIST && (await getVal('group-filter')) === '회계' && g.status === 'confirmed', JSON.stringify(st));
  await ev(`${q(`task-link-${T.task_id}`)}.click()`); await waitFor(q('task-detail-confirmer'));
  const dc = { status: await txt('task-detail-status'), who: await txt('task-detail-confirmer'), at: await txt('task-detail-confirmed-at'), dot: await ev(`getComputedStyle(document.querySelector('[data-testid="task-detail-status-badge"] .task-status__dot')).backgroundColor`) };
  R.check('S3B-11/W07', '상세: 녹색 원·확정, 확정자 김재무 · 재무팀, 확정 시각(YYYY-MM-DD HH:MM)', dc.status.includes('확정') && dc.dot === GREEN && dc.who === '김재무 · 재무팀' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dc.at), JSON.stringify(dc));
  await shot('1280_detail_confirmed');
  // 차주 계획 항목 한 번(내용 변경 + 저장)
  await go(`${B}/${LIST}`); await waitFor(q(`task-link-${TP.task_id}`));
  await ev(`${q(`task-link-${TP.task_id}`)}.click()`); await waitFor(q('task-edit')); await ev(`${q('task-edit')}.click()`); await waitFor(q('save-confirm'));
  const pdl = await txt('task-date-label');
  await setVal('task-content', '계획 내용 추가'); await ev(`${q('save-confirm')}.click()`);
  back = await waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(LIST)} && (${q(`task-status-${TP.task_id}`)}||{dataset:{}}).dataset.status === 'confirmed'`, 8000);
  st = await itemState(TP.task_id); row = dbRow(TP.task_id);
  R.check('W07', '차주 계획 항목(예정일 라벨): 내용 변경 후 저장 → 같은 현황 복귀, 계획 카드에서 녹색·확정, DB 반영', back && pdl === '예정일' && st.dot === GREEN && row.status === 'confirmed' && row.content === '계획 내용 추가' && (await ids('plan')).includes(TP.task_id), JSON.stringify({ st, pdl }));
  // 직접 수정 URL(group 없음) → 업무의 팀·주차로 복귀
  await go(`${B}/#/task/${T.task_id}/edit`); await reload(); await waitFor(q('save-draft'));
  await ev(`${q('save-draft')}.click()`); // 원등록자: 확정 업무를 변경 없이 임시저장 → 작성중(S3B-12)
  back = await waitFor(`location.hash === '#/team/2?week=${PAST}' && ${q(`task-status-${T.task_id}`)}`, 8000);
  st = await itemState(T.task_id); row = dbRow(T.task_id);
  R.check('S3B-12/E절', `직접 연 수정 주소(#/task/:id/edit)에서 변경 없이 임시저장 → #/team/2?week=${PAST}(그룹 없음=전체) 복귀, 작성중(회색), confirmed_by/at null`,
    back && st.status === 'draft' && st.dot === GRAY && row.status === 'draft' && row.confirmed_by === null && row.confirmed_at === null && (await getVal('group-filter')) === '', JSON.stringify({ h: await hash(), st }));
  // S3B-14 화면 검사 400(요청 없음)
  await go(`${B}/#/task/${T.task_id}/edit?group=회계`); await waitFor(q('save-confirm'));
  await setVal('task-title', ''); await setVal('task-content', '보존할 내용');
  patches = reqCount('PATCH', '/api/tasks/'); before = dbRow(T.task_id);
  await ev(`${q('save-confirm')}.click()`); await sleep(400);
  R.check('S3B-14/W07', '업무명 비우고 저장 → 수정 화면 유지, 업무명 아래 오류, 입력값 그대로, 요청 없음, DB 그대로', !(await ev(`${q('field-error-title')}.hidden`)) && /업무명/.test(await txt('field-error-title'))
    && (await getVal('task-content')) === '보존할 내용' && (await hash()) === `#/task/${T.task_id}/edit?group=회계` && reqCount('PATCH', '/api/tasks/') === patches && same(dbRow(T.task_id), before), await txt('field-error-title'));
  await setVal('task-title', '제목 있음'); await setVal('task-content', '가'.repeat(301));
  await ev(`${q('save-draft')}.click()`); await sleep(400);
  R.check('S3B-14/W07', '주요 내용 301자 임시저장 → 오류(300자 이하), 입력값 그대로, 요청 없음', /300자/.test(await txt('field-error-content')) && Array.from(await getVal('task-content')).length === 301 && reqCount('PATCH', '/api/tasks/') === patches && (await hash()).endsWith('/edit?group=회계'));
  // 서버 400(개발자 도구로 다른 팀 그룹 주입)
  await setVal('task-content', '서버 오류에도 보존');
  await ev(`(() => { const s=${q('task-group')}; const o=document.createElement('option'); o.value='IR'; o.textContent='IR'; s.append(o); })()`);
  await setVal('task-group', 'IR'); await setVal('task-title', '서버 400 보존 제목');
  await ev(`${q('save-confirm')}.click()`); await waitFor(`!${q('field-error-group_name')}.hidden`);
  const s400 = { err: await txt('field-error-group_name'), title: await getVal('task-title'), content: await getVal('task-content'), hash: await hash(), n: reqCount('PATCH', '/api/tasks/') - patches };
  R.check('S3B-14/W07', '서버 400(group_name) → 수정 화면 유지, 그룹구분 아래 오류, 업무명·내용 그대로, DB 상태·version 그대로', s400.n === 1 && !!s400.err && s400.title === '서버 400 보존 제목' && s400.content === '서버 오류에도 보존'
    && s400.hash === `#/task/${T.task_id}/edit?group=회계` && same(dbRow(T.task_id), before), JSON.stringify(s400));
  await shot('1280_edit_400');
  // 409
  await go(`${B}/#/task/${T.task_id}/edit?group=회계`); await reload(); await waitFor(q('save-confirm'));
  const cur = dbRow(T.task_id);
  const ar = await api('fin.member2', 'PATCH', `/api/tasks/${T.task_id}`, { version: cur.version, title: '다른 사용자가 먼저 바꾼 제목', action: 'draft' });
  await setVal('task-title', '내가 입력 중인 제목'); await setVal('task-content', '내 입력 내용');
  await ev(`${q('save-confirm')}.click()`); await waitFor(`!${q('version-conflict')}.hidden`);
  const c409 = { box: await txt('version-conflict'), title: await getVal('task-title'), content: await getVal('task-content'), hash: await hash() };
  R.check('W07/E절', '409 → "다른 사용자가 먼저 수정했습니다" + 최신 내용 불러오기, 입력값 그대로, 수정 화면 유지', ar.status === 200 && /다른 사용자가 먼저 수정했습니다/.test(c409.box) && (await exists('version-conflict-reload'))
    && c409.title === '내가 입력 중인 제목' && c409.content === '내 입력 내용' && c409.hash === `#/task/${T.task_id}/edit?group=회계`, JSON.stringify(c409));
  await shot('1280_edit_409');
  await ev(`${q('version-conflict-reload')}.click()`); await waitFor(`${q('task-title')}.value === '다른 사용자가 먼저 바꾼 제목'`);
  R.check('W07/E절', '최신 내용 불러오기를 눌렀을 때만 최신 값으로 덮어씀', (await getVal('task-title')) === '다른 사용자가 먼저 바꾼 제목');
  await ev(`${q('save-confirm')}.click()`);
  back = await waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(LIST)} && (${q(`task-status-${T.task_id}`)}||{dataset:{}}).dataset.status === 'confirmed'`, 8000);
  R.check('W07', '불러온 뒤 저장 → 현황 복귀·확정(원등록자 확정, 동료 수정분 위에서)', back && dbRow(T.task_id).confirmed_by === U['fin.member'] && dbRow(T.task_id).created_by === U['fin.member'], await hash());

  // 새 작성 화면(보충 결정): 필터 그룹 기본 선택, 성공 후 같은 group 복귀
  await go(`${B}/#/team/2?week=${CUR}&group=회계`); await waitFor(q('task-new-link-actual'));
  const nh = await ev(`decodeURIComponent(${q('task-new-link-actual')}.getAttribute('href'))`);
  await ev(`${q('task-new-link-actual')}.click()`); await waitFor(q('task-form'));
  const nf = { href: nh, group: await getVal('task-group'), draft: await exists('save-draft'), confirm: await exists('save-confirm'), help: await txt('save-confirm-help'), owner: await exists('confirm-owner-only'), cancel: await ev(`decodeURIComponent(${q('task-form-cancel')}.getAttribute('href'))`) };
  R.check('보충/S3B-15', '작성 화면(group=회계에서 진입): 그룹구분 회계 기본 선택, 임시저장·저장 모두 + 안내, 취소 → 같은 group 현황', nf.href === `#/team/2/new?type=actual&week=${CUR}&group=회계` && nf.group === '회계' && nf.draft && nf.confirm && nf.help === '저장하면 확정됩니다' && !nf.owner && nf.cancel === `#/team/2?week=${CUR}&group=회계`, JSON.stringify(nf));
  await shot('1280_new_group_default');
  await setVal('task-title', '새 작성 저장 확정 G');
  await ev(`${q('save-confirm')}.click()`);
  back = await waitFor(`decodeURIComponent(location.hash) === '#/team/2?week=${CUR}&group=회계' && [...document.querySelectorAll('[data-testid^="task-title-"]')].some(e=>e.textContent==='새 작성 저장 확정 G')`, 8000);
  const gid = await ev(`[...document.querySelectorAll('[data-testid^="task-title-"]')].find(e=>e.textContent==='새 작성 저장 확정 G').closest('[data-task-id]').dataset.taskId`);
  st = await itemState(gid); row = dbRow(Number(gid));
  R.check('보충/S3B-15', '저장 → 같은 group(회계) 현황 복귀, 새 항목 녹색·확정, DB confirmed_by 김재무', back && st.dot === GREEN && row.status === 'confirmed' && row.confirmed_by === U['fin.member'] && row.group_name === '회계', JSON.stringify({ h: await hash(), st }));
  await go(`${B}/#/team/2/new?type=plan&week=${CUR}`); await waitFor(q('task-form'));
  R.check('보충', 'group 없이 연 작성 화면: 재무팀은 그룹 미선택(기본 그룹 없음)', (await getVal('task-group')) === '');
  await setVal('task-group', '자금'); await setVal('task-title', '새 작성 임시저장 H'); await ev(`${q('save-draft')}.click()`);
  back = await waitFor(`location.hash === '#/team/2?week=${CUR}' && [...document.querySelectorAll('[data-testid^="task-title-"]')].some(e=>e.textContent==='새 작성 임시저장 H')`, 8000);
  const hid = await ev(`[...document.querySelectorAll('[data-testid^="task-title-"]')].find(e=>e.textContent==='새 작성 임시저장 H').closest('[data-task-id]').dataset.taskId`);
  st = await itemState(hid);
  R.check('S3B-15', '작성 화면 임시저장 → group 없는 현황 복귀, 회색·작성중', back && st.dot === GRAY && dbRow(Number(hid)).status === 'draft', JSON.stringify(st));

  // ================= ③ W08 동료 계정 =================
  // 원등록자 확정 상태로 맞춤
  let t0 = dbRow(T.task_id);
  if (t0.status !== 'confirmed') await api('fin.member', 'PATCH', `/api/tasks/${T.task_id}`, { version: t0.version, action: 'confirm' });
  for (const [who, viaList] of [['plan.member', true], ['fin.member2', false], ['fin.leader', false]]) {
    R.check('준비', `${who} 로그인`, await uiLogin(who));
    if (viaList) {
      await go(`${B}/${LIST}`); await waitFor(q(`task-link-${T.task_id}`));
      await ev(`${q(`task-link-${T.task_id}`)}.click()`); await waitFor(q('task-edit')); await ev(`${q('task-edit')}.click()`);
    } else { await go(`${B}/#/task/${T.task_id}/edit`); await reload(); }
    await waitFor(q('save-draft'));
    const pf = await ev(`(() => { const a=${q('task-form-actions')}; return { order: [...a.querySelectorAll('a,button')].map(b=>b.textContent.trim()), owner: (${q('confirm-owner-only')}||{}).textContent, confirm: !!${q('save-confirm')}, help: !!${q('save-confirm-help')}, author: ${q('task-author')}.value }; })()`);
    R.check('S3B-20/W08', `${who} 수정 화면: 저장 버튼 없음, "원등록자만 확정할 수 있습니다", 취소·임시저장만, 등록자 칸 김재무(이름만, 2026-11-25 갱신)`, !pf.confirm && !pf.help && pf.owner === '원등록자만 확정할 수 있습니다' && same(pf.order, ['취소', '임시저장']) && pf.author === '김재무', JSON.stringify(pf));
    if (who === 'plan.member') await shot('1280_edit_peer_plan_member');
    if (who === 'fin.leader') await shot('1280_edit_peer_fin_leader');
    before = dbRow(T.task_id);
    const ac = await api(who, 'PATCH', `/api/tasks/${T.task_id}`, { version: before.version, title: `${who} 확정 시도`, action: 'confirm' });
    R.check('S3B-23/W08', `${who} API action confirm → 403 CONFIRM_FORBIDDEN, 내용·상태·version 그대로`, ac.status === 403 && ac.json?.error?.code === 'CONFIRM_FORBIDDEN' && same(dbRow(T.task_id), before), `${ac.status} ${ac.text.slice(0, 150)}`);
    await setVal('task-title', `${who}가 수정한 제목`);
    await ev(`${q('save-draft')}.click()`);
    const dest = viaList ? LIST : `#/team/2?week=${PAST}`;
    back = await waitFor(`decodeURIComponent(location.hash) === ${JSON.stringify(dest)} && (${q(`task-status-${T.task_id}`)}||{dataset:{}}).dataset.status === 'draft'`, 8000);
    st = await itemState(T.task_id); row = dbRow(T.task_id);
    R.check('S3B-21/W08', `${who} 변경 후 임시저장 → ${dest} 복귀, 회색·작성중, created_by 김재무 유지, updated_by ${who}, confirmed_by/at 비움`,
      back && st.dot === GRAY && st.title === `${who}가 수정한 제목` && row.status === 'draft' && row.created_by === U['fin.member'] && row.updated_by === U[who] && row.confirmed_by === null && row.confirmed_at === null, JSON.stringify({ h: await hash(), st }));
    if (who === 'plan.member') await shot('1280_after_peer_draft');
    // 다음 동료를 위해 원등록자가 다시 확정
    t0 = dbRow(T.task_id);
    const rc = await api('fin.member', 'PATCH', `/api/tasks/${T.task_id}`, { version: t0.version, action: 'confirm' });
    R.check('준비', `원등록자 재확정(${who} 다음)`, rc.status === 200 && rc.json.status === 'confirmed');
  }
  // 화면 힌트를 위조해도 서버가 거부하고 입력 보존(403)
  R.check('준비', 'plan.member 재로그인', await uiLogin('plan.member'));
  tamper = { taskId: T.task_id };
  await cdp('Fetch.enable', { patterns: [{ urlPattern: `*/api/tasks/${T.task_id}`, requestStage: 'Response' }] });
  await go(`${B}/#/task/${T.task_id}/edit?group=회계`); await reload(); await waitFor(q('task-form'));
  const tamperedBtn = await exists('save-confirm');
  before = dbRow(T.task_id);
  await setVal('task-title', '위조 확정 시도 입력'); await setVal('task-content', '위조 확정 내용');
  if (tamperedBtn) { await ev(`${q('save-confirm')}.click()`); await waitFor(`!${q('task-form-error')}.hidden`); }
  const t403 = { btn: tamperedBtn, hits: tamper.hits, err: await txt('task-form-error'), title: await getVal('task-title'), content: await getVal('task-content'), hash: await hash() };
  R.check('E절/W08', '화면 can_confirm 위조로 저장 버튼을 띄워 눌러도 서버 403 → "원등록자만 확정할 수 있습니다" 오류, 입력값 그대로, 수정 화면 유지, DB 그대로',
    t403.btn && /원등록자만 확정할 수 있습니다/.test(t403.err || '') && t403.title === '위조 확정 시도 입력' && t403.content === '위조 확정 내용' && t403.hash === `#/task/${T.task_id}/edit?group=회계` && same(dbRow(T.task_id), before), JSON.stringify(t403));
  await shot('1280_edit_403_tampered');
  await cdp('Fetch.disable'); tamper = null;
  // CFO
  R.check('준비', 'cfo 로그인', await uiLogin('cfo'));
  await go(`${B}/#/task/${T.task_id}/edit`); await reload(); await waitFor(q('task-edit-forbidden'));
  R.check('S3B-25', 'CFO 수정 주소 → 권한 없음 안내, 저장·임시저장 버튼 없음', !(await exists('save-draft')) && !(await exists('save-confirm')) && !(await exists('task-form')));
  before = dbRow(T.task_id);
  const cf = await api('cfo', 'PATCH', `/api/tasks/${T.task_id}`, { version: before.version, action: 'confirm' });
  R.check('S3B-25', 'CFO API confirm → 403 FORBIDDEN, DB 그대로', cf.status === 403 && cf.json?.error?.code === 'FORBIDDEN' && same(dbRow(T.task_id), before), `${cf.status} ${cf.text.slice(0, 120)}`);

  // ================= ④ U03 상단 박스·U02 사이드바 =================
  R.check('준비', 'fin.member 재로그인', await uiLogin('fin.member'));
  const BOX = `(() => { const $=(s)=>document.querySelector(s); const R=(e)=>{ if(!e) return null; const r=e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    const nav=$('[data-testid="week-nav"]');
    const parts = { title: R($('[data-testid="team-title"]')), label: R($('[data-testid="week-label"]')), prev: R($('[data-testid="week-prev"]')), cur: R($('[data-testid="week-current"]')), next: R($('[data-testid="week-next"]')),
      pickerLabel: R($('label[for="week-picker"]')), picker: R($('[data-testid="week-picker"]')), groupLabel: R($('label[for="group-filter"]')), group: R($('[data-testid="group-filter"]')) };
    return { vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, bsw: document.body.scrollWidth, nav: R(nav), parts,
      helpText: document.body.innerText.includes('고른 날짜가 속한 주의 금요일 보고를 엽니다'), helpEl: !!$('[data-testid="week-picker-help"]'),
      pickerTitle: ($('[data-testid="week-picker"]')||{}).title || null }; })()`;
  const inter = (a, b) => a && b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  for (const [w, h] of [[1920, 1080], [1440, 900], [1280, 800]]) {
    await viewport(w, h); await go(`${B}/#/team/2?week=${CUR}`); await waitFor(`${q('week-nav')} && ${q(`task-item-${aF.task_id}`)}`); await sleep(300);
    const m = await ev(BOX); measure[`desk_${w}`] = m;
    const P = m.parts; const mid = (x) => (x.t + x.b) / 2;
    const sameRow = P.group && P.prev && P.picker && mid(P.group) > P.prev.t && mid(P.group) < P.prev.b && mid(P.picker) > P.prev.t && mid(P.picker) < P.prev.b;
    R.check('S3B-30/U03', `${w}: 상단 박스 높이 ${Math.round(m.nav.h * 10) / 10}px < 123.2, 안내 문구 없음, 그룹 필터가 주차 버튼·날짜 선택과 같은 줄`, m.nav.h < 123.2 && !m.helpText && !m.helpEl && sameRow, JSON.stringify({ h: m.nav.h, help: m.helpText, title: m.pickerTitle, prev: P.prev, group: P.group, picker: P.picker }));
    const clip = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: m.nav.l, y: m.nav.t, width: m.nav.w, height: m.nav.h, scale: 1 } });
    fs.writeFileSync(path.join(OUT, `s3b_${w}_week_nav.png`), Buffer.from(clip.data, 'base64')); shots[`${w}_week_nav`] = `qa/out/s3b_${w}_week_nav.png`;
    if (w === 1920) await shot('1920_team');
  }
  for (const [w, h] of [[390, 844], [360, 760], [320, 640]]) {
    await viewport(w, h, true); await go(`${B}/#/team/2?week=${CUR}&group=회계`); await waitFor(`${q('week-nav')} && ${q(`task-item-${aA.task_id}`)}`); await sleep(300);
    const m = await ev(BOX); measure[`mobile_${w}`] = m;
    const keys = Object.keys(m.parts).filter((k) => m.parts[k]);
    const overlaps = [];
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (inter(m.parts[keys[i]], m.parts[keys[j]])) overlaps.push(`${keys[i]}×${keys[j]}`);
    const outside = keys.filter((k) => m.parts[k].l < -0.5 || m.parts[k].r > m.vw + 0.5 || m.parts[k].r > m.nav.r + 0.5);
    const id = w === 320 ? '추가(320)' : 'S3B-31/U03';
    R.check(id, `${w} 모바일: 상단 박스 요소(제목·보고일·이전/이번/다음 주·날짜 선택·그룹 필터·라벨) 사각형 겹침 없음, 박스·화면 밖으로 넘침 없음, 가로 스크롤 없음(${m.sw}/${m.vw}), 박스 높이 ${Math.round(m.nav.h * 10) / 10}px`,
      overlaps.length === 0 && outside.length === 0 && m.sw <= m.vw && m.bsw <= m.vw && !m.helpText, JSON.stringify({ overlaps, outside, parts: m.parts }));
    await shot(`${w}_team`, true);
  }
  // 사이드바(U02 2026-11-25, S3B-32)
  await viewport(1280, 800);
  const SIDE = `(() => { const n=document.querySelector('[data-testid="team-nav"]'); if(!n) return null; const cs=getComputedStyle(n);
    const box=(e)=>{ const s=getComputedStyle(e); return { bg: s.backgroundColor, bgImg: s.backgroundImage, bw: [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].join(' '), shadow: s.boxShadow }; };
    const links=[...n.querySelectorAll('a')].map(a=>({ t: a.textContent.trim(), h: a.getAttribute('href'), active: a.classList.contains('is-active') && a.getAttribute('aria-current')==='page', bg: getComputedStyle(a).backgroundColor }));
    return { links, text: n.innerText.replace(/\\s+/g,' ').trim(), headings: n.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]').length, nav: box(n), inner: [...n.querySelectorAll('ul,li')].map(box),
      homeLink: !!document.querySelector('[data-testid="home-link"]'), navInCard: !!n.closest('.card'), bannerHome: (document.querySelector('[data-testid="banner-home-link"]')||{}).getAttribute?.('href') ?? null }; })()`;
  const flat = (b) => (b.bg === 'rgba(0, 0, 0, 0)' || b.bg === 'transparent') && b.bgImg === 'none' && b.bw === '0px 0px 0px 0px' && b.shadow === 'none';
  for (const [r, tid, active, nm] of [[`#/team/2?week=${CUR}`, 'team-view', '재무팀', 'team'], [`#/team/2/new?type=plan&week=${CUR}`, 'task-form', '재무팀', 'new'], [`#/task/${T.task_id}`, 'task-detail', '재무팀', 'detail'],
    [`#/task/${T.task_id}/edit`, 'task-form', '재무팀', 'edit'], ['#/me', 'me-view', null, 'me'], ['#/nope', 'not-found', null, 'notfound'], ['#/', 'home-view', null, 'home'], ['#/team/1', 'team-view', '기획팀', 'team1']]) {
    await go(`${B}/${r}`); await reload(); const ok = await waitFor(`${q(tid)} && ${q('team-nav')}`, 8000); await sleep(150);
    const s = await ev(SIDE);
    const act = s ? s.links.filter((l) => l.active).map((l) => l.t) : [];
    const actBg = s ? s.links.find((l) => l.active)?.bg : null; const offBg = s ? s.links.find((l) => !l.active)?.bg : null;
    R.check('S3B-32/U02', `${r}: 사이드바 = 기획팀·재무팀·준법팀 링크 3개만(#/team/1·2·3), '홈'·'팀' 제목 없음, 배경·테두리·그림자 없음, 강조 ${active ?? '없음'}`,
      ok && !!s && same(s.links.map((l) => [l.t, l.h]), [['기획팀', '#/team/1'], ['재무팀', '#/team/2'], ['준법팀', '#/team/3']]) && s.text === '기획팀 재무팀 준법팀' && s.headings === 0 && !s.homeLink
      && flat(s.nav) && s.inner.every(flat) && !s.navInCard && same(act, active ? [active] : []) && (!active || actBg !== offBg), JSON.stringify({ ok, s, act }));
    if (nm === 'team' || nm === 'edit') await shot(`1280_sidebar_${nm}`);
  }
  await go(`${B}/#/team/2?week=${CUR}`); await waitFor(q('banner-home-link'));
  await ev(`${q('banner-home-link')}.click()`); await waitFor(q('home-view'));
  R.check('S3B-32/U02', '배너 클릭 → #/ 첫 화면(홈 이동 수단)', ['#/', ''].includes(await hash()) && (await exists('home-view')));
  R.check('정보', '브라우저 기본 alert/confirm 대화 0', dialogs.length === 0, JSON.stringify(dialogs));
} catch (e) {
  R.check('실행', '스크립트 예외 없음', false, e.stack);
  try { await shot('error_state'); } catch { /* */ }
} finally {
  fs.writeFileSync(path.join(OUT, 's3b_ui_measure.json'), JSON.stringify({ measure, shots }, null, 2));
  try { await cdp('Browser.close'); } catch { /* */ }
  chrome.kill();
  await srv.stop();
  R.save('s3b_ui_results.json');
}
