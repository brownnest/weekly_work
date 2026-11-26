// 4단계 화면 독립 검증 (qa-reviewer) — 이월 방식 변경(계약 G1·G2·G5·G6) 반영. 실행: node qa/stage4_ui.mjs
// 기준: docs/api_contract_stage4.md E·G절, docs/stage4_spec.md S4-14·20·21·50~67, PRD 7단계 W03~W05·U02.
// - 서버 PORT 3175, DB qa/out/s4_ui.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00. headless Chrome CDP 9375.
// - 가상 계정만. 제품 코드는 수정하지 않는다. 결과 qa/out/s4_ui_results.json, 스크린샷 qa/out/s4_ui_*.png
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, HEADER4_PROBE, header4Ok, header4Why, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s4');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9375;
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
  if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
  if (m.method === 'Runtime.exceptionThrown') consoleErr.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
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
  const f = path.join(OUT, `s4_ui_${name}.png`); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); shots[name] = `qa/out/s4_ui_${name}.png`; return f;
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(300); };
const viewport = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
await viewport(1280, 900);

const DB = path.join(OUT, 's4_ui.db');
rmDb(DB);
const srv = await startServer({ PORT: '3175', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
const NAME = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.display_name]));
const cookies = {};
const apiLogin = async (l) => (cookies[l] ??= `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } })).setCookies)}`);
const api = async (who, m, p, body) => raw(B, m, p, { headers: { cookie: await apiLogin(who) }, body });
const qdb = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const row = (id) => qdb('SELECT * FROM weekly_tasks WHERE task_id=?', id)[0];
const total = () => qdb('SELECT COUNT(*) n FROM weekly_tasks')[0].n;
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const mk = async (who, o) => { const r = await api(who, 'POST', '/api/tasks', { team_id: 2, kind: 'plan', group_name: '자금', ...o }); if (r.status !== 201) throw new Error('mk ' + r.status + r.text); return r.json; };
async function uiLogin(local) {
  await go(`${B}/#/login`);
  if (!(await waitFor(q(`account-select-${U[local]}`)))) { await cdp('Page.reload'); await sleep(400); await waitFor(q(`account-select-${U[local]}`)); }
  await ev('sessionStorage.clear()');
  await ev(`${q(`account-select-${U[local]}`)}.click()`);
  return waitAsync(ev, meIsExpr(NAME[local]), 8000);
}
const setVal = (tid, v) => ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
const getVal = (tid) => ev(`(${q(tid)}||{}).value ?? null`);
const opts = () => ev(`[...${q('carry-source-select')}.options].map(o=>[o.value,o.textContent])`);
const formReady = `${q('task-form')} && ${q('carry-source-select')} && !${q('carry-source-select')}.disabled && /건|없습니다|못했습니다/.test((${q('carry-source-status')}||{}).textContent||'')`;
// 같은 주소로 이동하면 hashchange가 없어 이전 폼이 남으므로 about:blank를 거쳐 새로 연다
const openNew = async (team, week, type = 'plan') => { await cdp('Page.navigate', { url: 'about:blank' }); await sleep(120); await go(`${B}/#/team/${team}/new?type=${type}&week=${week}`); return type === 'plan' ? waitFor(formReady) : waitFor(q('task-form')); };
const posts = (since) => reqs.slice(since).filter((r) => r.method === 'POST' && /\/api\/tasks$/.test(new URL(r.url).pathname));
const R20 = '2026-11-20';
const NOCHIP = `!document.querySelector('[data-testid^="header-user"]') && document.querySelector('header.site-header').innerText.trim() === ''`;
async function headerCheck(id, where) {
  const h = await ev(HEADER4_PROBE);
  R.check(id, `${where}: 배너 사용자 칩 없음·빈 자리 없음(배너 이미지 폭 = 배너 폭, 배너 안 다른 요소 없음), 배너 문구 온전·가로 스크롤 없음`, header4Ok(h), header4Why(h) + (h ? ` | imgGap=${h.imgFillGap} sceneGap=${h.sceneRightGap} extra=${h.bannerExtra}` : ''));
  return h;
}
const dot = (sel) => ev(`(() => { const d=document.querySelector(${JSON.stringify(sel)}); if(!d) return null; const c=getComputedStyle(d.querySelector('.task-status__dot')||d).backgroundColor.match(/\\d+/g).map(Number); return { label: (d.querySelector('.task-status__label')||d).textContent, status: d.dataset.status, rgb: c, green: c[1] > c[0] + 30 && c[1] > c[2], gray: Math.max(...c.slice(0,3)) - Math.min(...c.slice(0,3)) < 25 }; })()`);

try {
  // ================= 데이터 세트 D (API) =================
  const P1 = await mk('fin.member', { report_date: '2026-11-13', title: '자금수지 점검', content: 'P1 주요 내용\n둘째 줄', due_date: '2026-11-19' });
  const A1 = (await api('fin.member', 'POST', `/api/tasks/${P1.task_id}/to-actual`)).json;
  const B1 = await mk('fin.member', { report_date: R20, kind: 'actual', group_name: '회계', title: '결산 준비', content: 'B1 내용' });
  const P2 = await mk('fin.member', { report_date: R20, title: '이번 주 계획 P2' });
  const A0 = await mk('fin.member', { report_date: '2026-11-13', kind: 'actual', title: '두 주 전 실적 A0' });
  const P0 = await mk('fin.member', { report_date: '2026-11-06', title: '두 주 전 계획 P0' });
  const PL = await mk('fin.leader', { report_date: '2026-11-13', title: '팀장 계획 PL' });
  const PX = await mk('fin.member', { team_id: 1, group_name: 'IR', report_date: '2026-11-13', title: '기획팀 계획 PX' });
  const PD = await mk('fin.member', { report_date: '2026-11-13', title: '삭제 계획 PD' }); await api('fin.member', 'DELETE', `/api/tasks/${PD.task_id}?version=1`);
  const CD = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-13', kind: 'plan', group_name: '자금', title: 'Drop된 이월 CD', carry_from_task_id: P0.task_id })).json;
  await api('fin.member', 'PATCH', `/api/tasks/${CD.task_id}`, { version: 1, is_dropped: true });
  const GF = await mk('gildong.fin', { report_date: '2026-11-13', title: '홍길동(재무) 계획' });
  const GP = await mk('gildong.plan', { report_date: '2026-11-13', title: '홍길동(기획) 재무팀 계획' });
  R.check('준비', '데이터 세트 D(API) 준비', [P1, A1, B1, P2, A0, P0, PL, PX, CD, GF, GP].every((x) => x?.task_id), [P1, A1, B1, P2, A0, P0, PL, PX, CD, GF, GP].map((x) => x?.task_id).join(','));

  R.check('준비', 'fin.member UI 로그인(#/login, /api/me로 확인)', await uiLogin('fin.member'));

  // ================= S4-50 직접 입력 기본값·드롭다운 =================
  R.check('S4-50', '11/20 보고 차주 계획 작성 화면 열림(후보 로드 완료)', await openNew(2, R20));
  let o = await opts();
  R.check('S4-50/G1', `드롭다운 '이월할 전주 업무' 첫 항목 '직접 입력'(기본 선택)`, o[0]?.[1] === '직접 입력' && o[0][0] === '' && (await getVal('carry-source-select')) === '' && (await ev(`document.querySelector('label[for="carry-source"]').textContent`)) === '이월할 전주 업무', JSON.stringify(o));
  R.check('S4-53/R4-16', '후보 표기·순서: 자금수지 점검 (계획·자금) → 자금수지 점검 (실적·자금) → 결산 준비 (실적·회계)', JSON.stringify(o.slice(1).map((x) => [Number(x[0]), x[1]])) === JSON.stringify([[P1.task_id, '자금수지 점검 (계획·자금)'], [A1.task_id, '자금수지 점검 (실적·자금)'], [B1.task_id, '결산 준비 (실적·회계)']]), JSON.stringify(o));
  const ids = o.map((x) => Number(x[0]));
  R.check('S4-53/G2', '후보 제외: 이번 주 계획 P2·두 주 전 A0·P0·팀장 PL·기획팀 PX·삭제 PD·Drop CD·홍길동(재무)·홍길동(기획)', ![P2, A0, P0, PL, PX, PD, CD, GF, GP].some((x) => ids.includes(x.task_id)), ids.join(','));
  R.check('S4-67', '작성 폼 등록자 = 김재무(읽기 전용)', (await getVal('task-author')) === '김재무' && (await ev(`${q('task-author')}.readOnly`)), await getVal('task-author'));
  const lay = await ev(`(() => { const c=${q('carry-source-row')}.getBoundingClientRect(); const t=${q('task-title')}.closest('.form-row').getBoundingClientRect(); return { cB: c.bottom, tT: t.top }; })()`);
  R.check('G1', "'이월할 전주 업무' 줄이 업무명 줄 바로 위", lay.cB <= lay.tT + 0.5, JSON.stringify(lay));
  R.check('G1', '상태 문구 "이월할 수 있는 전주 업무 3건"', /3건/.test(await txt('carry-source-status')), await txt('carry-source-status'));
  await shot('1280_new_plan_dropdown');
  await headerCheck('S4-67/G6', '1280 차주 계획 작성');

  // ================= S4-52 선택 = 미리 채우기, 그룹·예정일 유지 =================
  await setVal('task-group', '회계'); await setVal('task-date', '2026-11-26');
  await setVal('carry-source-select', String(P1.task_id));
  let f = { g: await getVal('task-group'), d: await getVal('task-date'), t: await getVal('task-title'), c: await getVal('task-content') };
  R.check('S4-52/G1', '후보 P1 선택 → 업무명·주요 내용만 P1 값, 그룹 회계·예정일 11/26 유지', f.t === '자금수지 점검' && f.c === 'P1 주요 내용\n둘째 줄' && f.g === '회계' && f.d === '2026-11-26', JSON.stringify(f));
  await setVal('task-title', '자금수지 점검(수정)');
  await setVal('carry-source-select', '');
  R.check('G1', "'직접 입력'으로 되돌리면 입력값 유지", (await getVal('task-title')) === '자금수지 점검(수정)', await getVal('task-title'));
  await setVal('carry-source-select', String(P1.task_id)); await setVal('task-title', '자금수지 점검(수정)');
  await shot('1280_new_plan_selected');

  // ================= S4-57 취소 시 미생성 =================
  let n0 = total();
  await ev(`${q('task-form-cancel')}.click()`); await waitFor(`location.hash.startsWith('#/team/2')`);
  R.check('S4-57', `후보 선택 후 '취소' → 팀 현황 복귀, 업무 수 불변(${n0})`, (await hash()).startsWith('#/team/2') && total() === n0, await hash());
  await openNew(2, R20); await setVal('carry-source-select', String(P1.task_id));
  await ev(`document.querySelector('[data-testid="team-nav"] a[href^="#/team/1"]').click()`); await waitFor(`location.hash.startsWith('#/team/1')`); await sleep(300);
  const cc = (await api('fin.member', 'GET', `/api/tasks/carry-candidates?team_id=2&report_date=${R20}`)).json;
  R.check('S4-57', '선택 후 사이드바로 다른 팀 이동 → 생성 없음, P1 existing_carry null', total() === n0 && cc.items.find((x) => x.task_id === P1.task_id)?.existing_carry === null, '');

  // ================= S4-52 임시저장 → 목록 이월 배지·회색, 상세 출처 링크 =================
  await openNew(2, R20);
  await setVal('task-group', '회계'); await setVal('task-date', '2026-11-26');
  await setVal('carry-source-select', String(P1.task_id)); await setVal('task-title', '자금수지 점검(수정)');
  let r0 = reqs.length; n0 = total();
  await ev(`${q('save-draft')}.click()`);
  await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`);
  await sleep(300);
  let ps = posts(r0); let body = ps[0]?.body ? JSON.parse(ps[0].body) : {};
  const C = qdb("SELECT * FROM weekly_tasks WHERE source_task_id=? AND source_action='carry' AND deleted_at IS NULL", P1.task_id)[0];
  R.check('S4-52/G3', '임시저장 요청 1건: carry_from_task_id=P1, kind plan, report_date 11/20, 그룹 회계·예정일 11/26·수정 제목, 등록자 필드 미전송', ps.length === 1 && body.carry_from_task_id === P1.task_id && body.kind === 'plan' && body.report_date === R20 && body.group_name === '회계' && body.due_date === '2026-11-26' && body.title === '자금수지 점검(수정)' && body.action === 'draft' && !('created_by' in body) && !('display_name' in body), JSON.stringify(body));
  R.check('S4-52', `생성 1건(draft, carry, source P1, created_by 김재무), 현황 복귀(${await hash()})`, total() === n0 + 1 && C && C.status === 'draft' && C.created_by === U['fin.member'] && C.carry_key === P1.task_id && (await hash()).startsWith(`#/team/2?week=${R20}`), JSON.stringify(C && { id: C.task_id, s: C.status }));
  let li = await ev(`(() => { const e=${q(`task-item-${C.task_id}`)}; return e ? { text: e.innerText.replace(/\\s+/g,' '), badge: (${q(`task-source-badge-${C.task_id}`)}||{}).textContent } : null; })()`);
  let d1 = await dot(`[data-testid="task-status-${C.task_id}"]`);
  R.check('S4-52/E절', `목록에 '이월' 배지 + 회색 원 · 작성중 + 등록자 김재무`, li?.badge === '이월' && d1?.label === '작성중' && d1.gray && !d1.green && /등록자 김재무/.test(li.text), JSON.stringify({ li, d1 }));
  await shot('1280_list_carry_draft');
  // 상세
  await go(`${B}/#/task/${C.task_id}`); await waitFor(q('task-detail'));
  const det = await ev(`(() => ({ src: (${q('task-source')}||{}).innerText, link: (${q('task-source-link')}||{}).getAttribute?.('href'), carryBtn: [...document.querySelectorAll('#main button, #main a.btn')].filter(b => /이월/.test(b.textContent)).map(b=>b.textContent), toActual: !!${q('task-to-actual')}, testidCarry: !!document.querySelector('[data-testid*="carry"]') }))()`);
  R.check('S4-52/E절', `상세 출처 줄 "이월 출처: 11/13 보고 차주 계획 · 자금수지 점검" + 원본 링크 #/task/${P1.task_id}`, /이월 출처: 11\/13 보고 차주 계획 · 자금수지 점검/.test(det.src || '') && det.link === `#/task/${P1.task_id}`, JSON.stringify(det));
  R.check('S4-64/G1', '상세에 이월 버튼·이월 대화 없음, 실적 생성 버튼은 있음(plan)', det.carryBtn.length === 0 && !det.testidCarry && det.toActual, JSON.stringify(det));
  await shot('1280_detail_carry');
  await headerCheck('S4-67/G6', '1280 상세');
  // 수정 화면: Drop 체크박스(이월 항목) → 저장(확정) → 녹색
  await go(`${B}/#/task/${C.task_id}/edit`); await waitFor(q('task-form'));
  R.check('E절/G5', '이월 항목 수정 화면에 Drop(업무 중단) 체크박스, 출처 변경 드롭다운 없음, 등록자 김재무', (await exists('drop-checkbox')) && !(await exists('carry-source-select')) && (await getVal('task-author')) === '김재무', '');
  await headerCheck('S4-67/G6', '1280 수정');
  await ev(`${q('save-confirm')}.click()`); await waitFor(`location.hash.startsWith('#/task/${C.task_id}') && !location.hash.includes('/edit') || location.hash.startsWith('#/team/2')`); await sleep(400);
  R.check('S4-52/G7', '이월 계획 원등록자 저장 → confirmed(확정자 김재무)', row(C.task_id).status === 'confirmed' && row(C.task_id).confirmed_by === U['fin.member'], row(C.task_id).status);
  await go(`${B}/#/team/2?week=${R20}`); await waitFor(q(`task-item-${C.task_id}`));
  d1 = await dot(`[data-testid="task-status-${C.task_id}"]`);
  R.check('S4-52/E절', "목록 '이월' 배지 + 녹색 원 · 확정", d1?.label === '확정' && d1.green, JSON.stringify(d1));
  await shot('1280_list_carry_confirmed');

  // ================= S4-58 (이미 이월됨) + 저장 비활성 =================
  await openNew(2, R20);
  o = await opts();
  R.check('S4-58/R4-16', "후보 P1·A1에 '(이미 이월됨)', B1에는 없음", o.find((x) => Number(x[0]) === P1.task_id)?.[1].endsWith('(이미 이월됨)') && o.find((x) => Number(x[0]) === A1.task_id)?.[1].endsWith('(이미 이월됨)') && !o.find((x) => Number(x[0]) === B1.task_id)?.[1].includes('이미'), JSON.stringify(o));
  await setVal('carry-source-select', String(A1.task_id));
  const ex = await ev(`(() => ({ notice: ${q('carry-existing-notice')}.hidden ? null : ${q('carry-existing-notice')}.innerText, href: (${q('carry-existing-link')}||{}).getAttribute?.('href'), d: ${q('save-draft')}.disabled, c: ${q('save-confirm')}.disabled }))()`);
  R.check('S4-58/G2', `A1 선택 → "이미 이월한 계획이 있습니다 → 링크(#/task/${C.task_id})", 임시저장·저장 비활성`, /이미 이월한 계획이 있습니다/.test(ex.notice || '') && ex.href === `#/task/${C.task_id}` && ex.d && ex.c, JSON.stringify(ex));
  await shot('1280_new_already_carried');
  r0 = reqs.length; n0 = total();
  await ev(`(() => { const f=${q('task-form')}; for (let i=0;i<5;i++) { ${q('save-confirm')}.click(); f.requestSubmit(${q('save-draft')}); f.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: ${q('save-confirm')} })); } })()`);
  await sleep(800);
  R.check('S4-58', '비활성 상태에서 클릭·requestSubmit·submit 이벤트 강제 15회 → 요청 0건, 생성 없음', posts(r0).length === 0 && total() === n0, `posts=${posts(r0).length}`);
  await setVal('carry-source-select', String(B1.task_id));
  R.check('S4-59', 'B1(다른 계보)로 바꾸면 안내 숨김·버튼 활성, 그룹 유지', (await ev(`${q('carry-existing-notice')}.hidden && !${q('save-draft')}.disabled && !${q('save-confirm')}.disabled`)) && (await getVal('task-title')) === '결산 준비', await getVal('task-title'));

  // 화면이 모르는 사이 생긴 이월(낡은 후보) → 저장 시 409 처리
  {
    const Ps = await mk('fin.member', { report_date: '2026-11-13', title: '낡은 후보 업무' });
    await openNew(2, R20); await setVal('carry-source-select', String(Ps.task_id)); await setVal('task-group', '자금');
    const other = await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: R20, kind: 'plan', group_name: '자금', title: '다른 탭에서 먼저 이월', carry_from_task_id: Ps.task_id });
    r0 = reqs.length; n0 = total();
    await ev(`${q('save-confirm')}.click()`);
    await waitFor(`${q('task-form-error')} && !${q('task-form-error')}.hidden`);
    const e = await ev(`(() => ({ msg: ${q('task-form-error')}.innerText, link: (${q('duplicate-existing-link')}||{}).getAttribute?.('href'), d: ${q('save-draft')}.disabled, c: ${q('save-confirm')}.disabled, title: ${q('task-title')}.value, hash: location.hash }))()`);
    R.check('S4-58/E절', '다른 탭에서 먼저 이월된 후보로 저장 → 409 안내 "이미 이월한 계획이 있습니다" + 기존 항목 링크, 입력 유지, 버튼 비활성, 생성 없음', other.status === 201 && /이미 이월한 계획이 있습니다/.test(e.msg) && e.link === `#/task/${other.json.task_id}` && e.d && e.c && e.title === '낡은 후보 업무' && total() === n0 && posts(r0).length === 1, JSON.stringify(e));
    await shot('1280_new_duplicate_409');
  }

  // ================= S4-50 직접 입력(같은 제목) — carry_from 미전송 =================
  await openNew(2, R20);
  await setVal('task-title', '자금수지 점검'); await setVal('task-group', '자금');
  r0 = reqs.length; n0 = total();
  await ev(`${q('save-draft')}.click()`); await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(300);
  ps = posts(r0); body = ps[0]?.body ? JSON.parse(ps[0].body) : {};
  const S50 = qdb('SELECT * FROM weekly_tasks ORDER BY task_id DESC LIMIT 1')[0];
  R.check('S4-50/G1', "직접 입력(P1과 같은 제목, P1은 이미 이월됨) 임시저장 → 요청에 carry_from_task_id 없음, 201, source 없음", ps.length === 1 && !('carry_from_task_id' in body) && total() === n0 + 1 && S50.source_action === null && S50.title === '자금수지 점검', JSON.stringify(body));
  await go(`${B}/#/task/${S50.task_id}`); await waitFor(q('task-detail'));
  R.check('S4-50', '직접 입력 상세: 출처 줄 없음', !(await exists('task-source')), '');
  await go(`${B}/#/task/${S50.task_id}/edit`); await waitFor(q('task-form'));
  R.check('S4-50/S4-23', '직접 입력 수정 화면: Drop 체크박스 없음', !(await exists('drop-checkbox')), '');
  // 두 번째 같은 제목 직접 입력 저장도 허용
  await openNew(2, R20); await setVal('task-title', '자금수지 점검'); await setVal('task-group', '자금');
  n0 = total(); await ev(`${q('save-confirm')}.click()`); await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(300);
  R.check('G1', '같은 제목 직접 입력 저장 재차 → 생성(제한 없음)', total() === n0 + 1, '');

  // ================= 후보 조회 실패 → 직접 입력으로 계속 작성(spec 6절) =================
  await cdp('Network.setBlockedURLs', { urls: ['*carry-candidates*'] });
  await cdp('Page.navigate', { url: 'about:blank' }); await sleep(120); await go(`${B}/#/team/2/new?type=plan&week=${R20}`);
  await waitFor(`${q('carry-source-error')}`);
  { const e = await ev(`(() => ({ err: (${q('carry-source-error')}||{}).textContent, retry: !!${q('carry-source-retry')}, opts: [...${q('carry-source-select')}.options].map(o=>o.textContent), dis: ${q('carry-source-select')}.disabled }))()`);
    await setVal('task-group', '자금'); await setVal('task-title', '후보 조회 실패 중 직접 입력');
    await cdp('Network.setBlockedURLs', { urls: [] });
    n0 = total(); r0 = reqs.length; await ev(`${q('save-draft')}.click()`); await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(300);
    R.check('6절', '후보 조회 실패 시 안내·다시 불러오기 버튼, 드롭다운 [직접 입력] 활성, 직접 입력 임시저장 성공(carry_from 미전송)', /불러오지 못했습니다/.test(e.err || '') && e.retry && JSON.stringify(e.opts) === '["직접 입력"]' && !e.dis && total() === n0 + 1 && !('carry_from_task_id' in JSON.parse(posts(r0)[0]?.body || '{}')), JSON.stringify(e)); }

  // ================= S4-62 실적 작성 화면에는 드롭다운 없음 =================
  await openNew(2, R20, 'actual');
  R.check('S4-62/G1', '주간 실적 작성 화면(type=actual)에 이월 드롭다운 없음', (await exists('task-form')) && !(await exists('carry-source-select')) && !(await exists('carry-source-row')), '');

  // ================= S4-55 기획팀 화면 후보 = PX =================
  await openNew(1, R20); o = await opts();
  R.check('S4-55', '기획팀 작성 화면 후보 = [직접 입력, 기획팀 계획 PX (계획·IR)]', JSON.stringify(o.map((x) => x[1])) === JSON.stringify(['직접 입력', '기획팀 계획 PX (계획·IR)']), JSON.stringify(o));

  // ================= S4-60 이월 계획 삭제 → 다시 이월 가능 =================
  await api('fin.member', 'DELETE', `/api/tasks/${C.task_id}?version=${row(C.task_id).version}`);
  await openNew(2, R20); o = await opts();
  R.check('S4-60', "C 삭제 후 P1·A1 '(이미 이월됨)' 사라짐", !o.some((x) => x[1].includes('이미 이월됨') && [P1.task_id, A1.task_id].includes(Number(x[0]))), JSON.stringify(o));
  await setVal('carry-source-select', String(A1.task_id)); await setVal('task-group', '자금'); n0 = total();
  await ev(`${q('save-confirm')}.click()`); await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(300);
  const C2 = qdb("SELECT * FROM weekly_tasks WHERE carry_key=? AND report_date=? AND source_action='carry' AND deleted_at IS NULL", P1.task_id, R20);
  R.check('S4-60', 'A1로 재이월 저장 → 새 항목 1건(confirmed, carry_key P1)', total() === n0 + 1 && C2.length === 1 && C2[0].status === 'confirmed' && C2[0].task_id !== C.task_id, JSON.stringify(C2.map((x) => x.task_id)));

  // ================= S4-65③ 저장 버튼 연타 (22회, 매회 새 원본) =================
  {
    const N = Number(process.env.S4_UI_REPEAT || 22); const st = { ok: 0, fail: [] };
    for (let i = 0; i < N; i++) {
      const Rw = addDays('2027-02-05', 7 * i);
      const P = await mk('fin.member', { report_date: addDays(Rw, -7), title: `연타 원본 ${i}` });
      if (!(await openNew(2, Rw))) { st.fail.push({ i, why: 'form' }); continue; }
      await setVal('carry-source-select', String(P.task_id)); await setVal('task-group', '자금');
      r0 = reqs.length;
      const which = i % 3;
      await ev(`(() => { const f=${q('task-form')}; const c=${q('save-confirm')}, d=${q('save-draft')};
        for (let k=0;k<6;k++) { if (${which}===0) c.click(); else if (${which}===1) { c.click(); d.click(); } else f.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: c })); } })()`);
      const busy = await ev(`(${q('save-confirm')}||{}).disabled === true || !location.hash.includes('/new')`);
      await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(150);
      const n = qdb("SELECT COUNT(*) n FROM weekly_tasks WHERE carry_key=? AND report_date=? AND source_action='carry' AND deleted_at IS NULL", P.task_id, Rw)[0].n;
      const pc = posts(r0).length;
      if (n === 1 && pc === 1 && busy) st.ok++; else st.fail.push({ i, n, pc, busy });
    }
    R.check('S4-65③/W04', `저장 버튼 연타(클릭 6회·저장+임시저장 교대·submit 이벤트 6회) ${N}회: 매회 요청 1건·생성 1건, 요청 중 버튼 비활성`, st.ok === N, JSON.stringify(st).slice(0, 300));
  }

  // ================= 타인 업무 제외 (홍길동 동명이인) =================
  R.check('준비', 'gildong.fin(홍길동, 재무팀) 로그인', await uiLogin('gildong.fin'));
  await openNew(2, R20); o = await opts();
  R.check('타인 제외/동명이인', '홍길동(재무) 화면 후보 = 본인 계획만(홍길동(기획)·김재무 업무 없음), 등록자 홍길동', JSON.stringify(o.map((x) => Number(x[0]))) === JSON.stringify([0, GF.task_id]) && (await getVal('task-author')) === '홍길동', JSON.stringify(o));
  R.check('준비', 'fin.member2(오재무, 재무팀 업무 없음) 로그인', await uiLogin('fin.member2'));
  await openNew(2, R20); o = await opts();
  R.check('S4-51', '후보 0건: 드롭다운 [직접 입력]만 + "이월할 전주 업무가 없습니다. 직접 입력해 주세요."', o.length === 1 && o[0][1] === '직접 입력' && (await exists('carry-source-empty')), JSON.stringify(o) + ' ' + (await txt('carry-source-status')));
  await setVal('task-title', '오재무 직접 입력'); await setVal('task-group', '자금'); n0 = total(); r0 = reqs.length;
  await ev(`${q('save-confirm')}.click()`); await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-list')}`); await sleep(300);
  const M2 = qdb('SELECT * FROM weekly_tasks ORDER BY task_id DESC LIMIT 1')[0];
  R.check('S4-51', '후보 0건 상태에서 직접 입력 저장 → 생성(confirmed), carry_from 미전송', total() === n0 + 1 && M2.status === 'confirmed' && M2.created_by === U['fin.member2'] && !('carry_from_task_id' in JSON.parse(posts(r0)[0]?.body || '{}')), '');
  await shot('1280_list_after_direct_member2');

  // ================= 실적 생성·Drop·W03 유지 =================
  R.check('준비', 'fin.member 재로그인', await uiLogin('fin.member'));
  {
    const Pa = await mk('fin.member', { report_date: '2026-11-27', title: '실적 생성 원본', content: '계획 내용' });
    await go(`${B}/#/task/${Pa.task_id}`); await waitFor(q('task-to-actual'));
    R.check('S4-14', "plan 상세에 '실적 생성' 버튼, '이월' 버튼 없음", (await exists('task-to-actual')) && !(await ev(`[...document.querySelectorAll('#main button')].some(b=>b.textContent.trim()==='이월')`)), '');
    await ev(`${q('task-to-actual')}.click()`); await waitFor(q('derive-dialog'));
    const dl = await ev(`${q('derive-dialog')}.innerText`);
    R.check('S4-14', '화면 안 확인 대화(브라우저 confirm 아님): 재무팀·12월 4일(금) 보고 주간 실적·업무명·안내문', /재무팀/.test(dl) && /12월 4일\(금\) 보고 주간 실적/.test(dl) && /실적 생성 원본/.test(dl) && /원본은 그대로/.test(dl) && dialogs.length === 0, dl.replace(/\s+/g, ' ').slice(0, 200));
    await shot('1280_derive_dialog');
    await ev(`${q('derive-confirm')}.click()`); await waitFor(`/#\\/task\\/\\d+\\/edit/.test(location.hash)`);
    const nid = Number((await hash()).match(/task\/(\d+)\/edit/)?.[1]);
    R.check('S4-14/W04', '확인 → 새 실적 항목 수정 화면, 저장 버튼 보임, actual(12/04)', row(nid)?.kind === 'actual' && row(nid).report_date === '2026-12-04' && (await exists('save-confirm')), await hash());
    // Drop: 이월 항목만, 'Drop · 확정'
    const Pd = await mk('fin.member', { report_date: '2026-11-20', title: 'Drop 원본' });
    const Cd = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'Drop 대상 이월', carry_from_task_id: Pd.task_id })).json;
    await go(`${B}/#/task/${Pa.task_id}/edit`); await waitFor(q('task-form'));
    R.check('S4-23', '이월 아닌 계획 수정 화면에 Drop 체크박스 없음', !(await exists('drop-checkbox')), '');
    await go(`${B}/#/task/${Cd.task_id}/edit`); await waitFor(q('drop-checkbox'));
    await ev(`${q('drop-checkbox')}.click()`); await ev(`${q('save-confirm')}.click()`); await sleep(800);
    R.check('S4-26/W05', 'Drop 선택 + 저장 → is_dropped 1 + confirmed', row(Cd.task_id).is_dropped === 1 && row(Cd.task_id).status === 'confirmed', JSON.stringify({ d: row(Cd.task_id).is_dropped, s: row(Cd.task_id).status }));
    await go(`${B}/#/team/2?week=2026-11-27`); await waitFor(q(`task-item-${Cd.task_id}`));
    const it = await ev(`(() => { const e=${q(`task-item-${Cd.task_id}`)}; return { text: e.innerText.replace(/\\s+/g,' '), drop: !!${q(`task-drop-badge-${Cd.task_id}`)}, src: (${q(`task-source-badge-${Cd.task_id}`)}||{}).textContent }; })()`);
    const dd = await dot(`[data-testid="task-status-${Cd.task_id}"]`);
    R.check('S4-21/R4-10', "목록: 'Drop' 배지 · 녹색 원 · 확정 함께 표시 + '이월' 배지", it.drop && /Drop\s*·\s*확정/.test(it.text) && dd.green && dd.label === '확정' && it.src === '이월', JSON.stringify({ it, dd }));
    await shot('1280_list_drop_confirmed');
    await go(`${B}/#/task/${Cd.task_id}`); await waitFor(q('task-detail'));
    R.check('S4-22', 'Drop된 이월 항목 상세: 실적 생성 버튼 없음, Drop 안내', !(await exists('task-to-actual')) && (await exists('task-derive-dropped')) && (await exists('task-detail-drop-badge')), await txt('task-derive-dropped'));
    // Drop된 항목은 다음 주(12/04) 작성 화면 후보에 없음
    await openNew(2, '2026-12-04'); o = await opts();
    R.check('S4-22/R4-07', 'Drop된 이월 계획은 12/04 보고 작성 화면 후보에 없음', !o.some((x) => Number(x[0]) === Cd.task_id), JSON.stringify(o));
    // W03 S4-32: 편집 중 다른 사람이 수정 → 저장 409 안내, 입력 보존
    const Pw = await mk('fin.member', { report_date: '2026-11-27', title: 'W03 업무' });
    await go(`${B}/#/task/${Pw.task_id}/edit`); await waitFor(q('task-form'));
    await setVal('task-content', '내가 쓰던 내용');
    await api('fin.leader', 'PATCH', `/api/tasks/${Pw.task_id}`, { version: 1, title: '팀장이 바꾼 제목' });
    await ev(`${q('save-confirm')}.click()`); await waitFor(`${q('task-form-error')} && !${q('task-form-error')}.hidden || document.querySelector('[data-testid*="conflict"]')`); await sleep(300);
    const cf = await ev(`(() => ({ msg: (document.querySelector('[data-testid="task-form-error"]:not([hidden])') || document.querySelector('[data-testid*="conflict"]') || {}).innerText, content: ${q('task-content')}?.value }))()`);
    R.check('S4-32/W03', '버전 충돌 저장 → 확정 안 됨, 한국어 안내, 입력 보존', row(Pw.task_id).status === 'draft' && /다른|변경|충돌|최신/.test(cf.msg || '') && cf.content === '내가 쓰던 내용', JSON.stringify(cf).slice(0, 200));
    await shot('1280_w03_conflict');
  }

  // ================= S4-64 /carry 404 (브라우저 요청) =================
  R.check('S4-64', '브라우저에서 POST /api/tasks/:id/carry → 404', (await ev(`fetch('/api/tasks/${P1.task_id}/carry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(r => r.status)`)) === 404, '');

  // ================= S4-67 화면별 헤더(데스크톱) =================
  for (const [r, tid] of [['#/', 'home-view'], [`#/team/2?week=${R20}`, 'team-view'], ['#/me', 'me-view'], ['#/task/999999', 'task-not-found'], ['#/nope', 'not-found']]) {
    await go(`${B}/${r}`); await waitFor(q(tid)); await sleep(200);
    await headerCheck('S4-67/G6', `1280 ${r}`);
  }
  {
    const b = await ev(`(() => { const r=${q('banner')}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const z = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: b.x, y: b.y, width: b.w, height: b.h, scale: 1 } });
    fs.writeFileSync(path.join(OUT, 's4_ui_1280_banner_rect.png'), Buffer.from(z.data, 'base64')); shots['1280_banner_rect'] = 'qa/out/s4_ui_1280_banner_rect.png';
    R.check('G6', `배너 사각형 ${Math.round(b.w)}x${Math.round(b.h)} 캡처(빈 자리 육안 확인용)`, b.h > 150 && b.w > 1000, JSON.stringify(b));
  }
  const nav = await ev(`[...document.querySelectorAll('[data-testid="team-nav"] a')].map(a=>a.getAttribute('href'))`);
  R.check('S4-67/G6', '사이드바 링크 3개(기획·재무·준법)만, 화면에 #/login·#/me 링크 없음', nav.length === 3 && nav.every((h) => /^#\/team\/[123]/.test(h)) && !(await ev(`!!document.querySelector('a[href="#/login"], a[href="#/me"]')`)), JSON.stringify(nav));

  // ================= S4-67 #/login 직접 이동으로 계정 전환 =================
  {
    const oldCookie = (await cdp('Network.getCookies', { urls: [B] })).cookies.find((c) => c.name === 'ww_session')?.value;
    await go(`${B}/#/login`); await waitFor(q('account-list'));
    const meAt = await ev(`fetch('/api/me').then(r=>r.status)`);
    R.check('S4-67/G6', '로그인 상태에서 #/login 직접 이동 → 계정 선택 화면 열림, 진입만으로 로그아웃 안 함(/api/me 200)', (await exists('login-view')) && meAt === 200 && (await hash()) === '#/login', `me=${meAt}`);
    await headerCheck('S4-67/G6', '1280 #/login(로그인 상태)');
    await shot('1280_login_while_logged_in');
    await ev(`${q(`account-select-${U['fin.leader']}`)}.click()`);
    const sw = await waitAsync(ev, meIsExpr('이재무장'));
    const oldR = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${oldCookie}` } });
    R.check('S4-67/G6', 'fin.leader 선택 → 세션 교체(/api/me 이재무장), 이전 세션 토큰은 401', sw && oldR.status === 401, `old=${oldR.status}`);
    await go(`${B}/#/me`); await waitFor(q('me-view'));
    R.check('S4-67', '#/me(주소로만) 현재 사용자 이재무장', (await txt('current-user-name')) === '이재무장', await txt('current-user-name'));
    await openNew(2, R20);
    R.check('S4-67', '전환 후 작성 폼 등록자 = 이재무장', (await getVal('task-author')) === '이재무장', await getVal('task-author'));
    o = await opts();
    R.check('S4-54', 'fin.leader 작성 화면 후보 = 본인 PL만(팀원 업무 없음)', JSON.stringify(o.map((x) => Number(x[0]))) === JSON.stringify([0, PL.task_id]), JSON.stringify(o));
  }

  // ================= 모바일 390 / 360 =================
  for (const [w, h] of [[390, 844], [360, 740]]) {
    await viewport(w, h, true);
    await openNew(2, R20); await setVal('carry-source-select', String(PL.task_id)); await sleep(200);
    const m = await ev(`(() => { const vw=document.documentElement.clientWidth; const rows=[...document.querySelectorAll('[data-testid="task-form"] .form-row, [data-testid="task-form-actions"]')].map(e=>e.getBoundingClientRect());
      const ctl=[...document.querySelectorAll('[data-testid="task-form"] input, [data-testid="task-form"] select, [data-testid="task-form"] textarea, [data-testid="task-form"] button, [data-testid="task-form"] a, [data-testid^="carry-source-"]')].filter(e=>e.offsetWidth>0).map(e=>({ t: e.dataset.testid||e.id||e.tagName, r: e.getBoundingClientRect() }));
      const ov=[]; for (let i=0;i<rows.length;i++) for (let j=i+1;j<rows.length;j++){ const a=rows[i], b=rows[j]; if (a.left<b.right-0.5&&b.left<a.right-0.5&&a.top<b.bottom-0.5&&b.top<a.bottom-0.5) ov.push([i,j]); }
      const out=ctl.filter(c=>c.r.right>vw+0.5||c.r.left<-0.5).map(c=>c.t);
      const sel=${q('carry-source-select')}.getBoundingClientRect();
      return { vw, sw: document.documentElement.scrollWidth, ov, out, selW: Math.round(sel.width), selR: Math.round(sel.right) }; })()`);
    R.check('모바일', `${w}px 차주 계획 작성(후보 선택 상태): 가로 스크롤 없음, 폼 줄 겹침 없음, 컨트롤 화면 안(드롭다운 ${m.selW}px)`, m.sw <= m.vw && m.ov.length === 0 && m.out.length === 0, JSON.stringify(m));
    await shot(`${w}_new_plan`, true);
    await headerCheck('S4-67/G6', `${w} 작성`);
    for (const [r, tid] of [[`#/team/2?week=${R20}`, 'team-view'], ['#/', 'home-view'], ['#/me', 'me-view'], ['#/login', 'login-view']]) {
      await go(`${B}/${r}`); await waitFor(q(tid)); await sleep(250);
      const hh = await headerCheck('S4-67/G6', `${w} ${r}`);
      if (r.startsWith('#/team')) await shot(`${w}_team`);
    }
  }
  await viewport(1280, 900);

  R.check('공통', '브라우저 alert/confirm/prompt 대화 0건(전 과정)', dialogs.length === 0, JSON.stringify(dialogs));
  R.check('공통', '페이지 스크립트 예외 0건', consoleErr.length === 0, consoleErr.slice(0, 3).join(' | '));
} catch (err) {
  R.check('예외', '스크립트 중단', false, String(err?.stack || err));
} finally {
  fs.writeFileSync(path.join(OUT, 's4_ui_shots.json'), JSON.stringify(shots, null, 2));
  R.save('s4_ui_results.json');
  try { ws.close(); } catch { /* */ }
  chrome.kill();
  await srv.stop();
}
