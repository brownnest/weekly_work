// 5단계 화면 독립 검증 (qa-reviewer) — 업무별 코멘트. 실행: node qa/stage5_ui.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계): S5-73(화면) v7 사본 기동 후 schema_version 기대 7→8(6단계 자동 마이그레이션).
// 2026-11-25 갱신(qa-reviewer): 계약 F절(조회 정책 변경 — 모든 로그인 임직원이 업무의 코멘트 전체 조회)로 기대값 교체, S5-15(4계정·다른 팀 페이지·원등록자 이동·중지·삭제)와 S5-73(정책 변경 전 v7 DB) 화면 확인 추가.
// 기준: docs/api_contract_stage5.md D·E·F절, docs/stage5_spec.md S5-13·14·20·22·24·27·30·32·36·38·50·53·61·62, S5-11(화면), PRD 7단계 P02.
// - 서버 PORT 3185, DB qa/out/s5_ui.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00. 자정 경계 코멘트용 보조 서버 PORT 3186(같은 DB).
// - headless Chrome CDP 9385, 시간대 America/Los_Angeles(일부 UTC로 바꿔 재확인). alert/confirm/prompt 감시.
// - 소속 변경은 저장소 밖(OS 임시 폴더) 가상 명단 사본을 `npm run seed -- <사본>`(DB_PATH=qa/out/s5_ui.db)로 반영.
// - 가상 계정만. 제품 코드는 수정하지 않는다. 결과 qa/out/s5_ui_results.json·s5_ui_matrix.json, 스크린샷 qa/out/s5_ui_*.png
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, OUT, rmDb, startServer, raw, tokenFrom, Results, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
for (const k of ['DB_PATH', 'PORT', 'FAKE_NOW', 'SEED_FILE', 'AUTH_MODE', 'HOST', 'SESSION_TTL_HOURS', 'COOKIE_SECURE']) delete process.env[k];
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APPDB = path.join(ROOT, 'data', 'app.db');
const appDbStat = () => { try { const s = fs.statSync(APPDB); return `${s.size}:${s.mtimeMs}`; } catch { return 'none'; } };
const appDbBefore = appDbStat();
const PROFILE = path.join(OUT, 'chrome-profile-s5');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9385;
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
let seqNo = 0; const pending = new Map(); const reqs = []; const dialogs = []; const consoleErr = []; const apiResp = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Network.loadingFinished') { const x = apiResp.find((a) => a.requestId === m.params.requestId); if (x) x.done = true; }
  if (m.method === 'Network.responseReceived' && /\/api\//.test(m.params.response.url)) apiResp.push({ requestId: m.params.requestId, url: m.params.response.url, status: m.params.response.status });
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
  if (m.method === 'Runtime.exceptionThrown') consoleErr.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const exists = (tid) => ev(`!!${q(tid)}`);
const shots = {};
async function shot(name, full = false) {
  const p = { format: 'png' };
  if (full) { const m = await cdp('Page.getLayoutMetrics'); p.captureBeyondViewport = true; p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
  const r = await cdp('Page.captureScreenshot', p);
  const f = path.join(OUT, `s5_ui_${name}.png`); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); shots[name] = `qa/out/s5_ui_${name}.png`; return f;
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(250); };
const fresh = async (url) => { await cdp('Page.navigate', { url: 'about:blank' }); await sleep(80); apiResp.length = 0; await go(url); };
const viewport = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
await viewport(1280, 900);

const DB = path.join(OUT, 's5_ui.db');
rmDb(DB);
const FN = '2026-11-24T10:00:00+09:00';
const SENV = { HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev' };
const srv = await startServer({ ...SENV, PORT: '3185', FAKE_NOW: FN });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const L = (a) => a.email.split('@')[0];
const U = Object.fromEntries(acc.map((a) => [L(a), a.user_id]));
const NAME = Object.fromEntries(acc.map((a) => [L(a), a.display_name]));
const cookies = {};
const apiLogin = async (l, force = false) => { if (force) delete cookies[l]; return (cookies[l] ??= `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } })).setCookies)}`); };
const api = async (who, m, p, body) => raw(B, m, p, { headers: { cookie: await apiLogin(who) }, body });
const qdb = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const RD = '2026-11-27';
const mkTask = async (who, o) => { const r = await api(who, 'POST', '/api/tasks', { team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', ...o }); if (r.status !== 201) throw new Error('mk ' + r.status + r.text); return r.json; };
const mkC = async (who, tid, body) => { const r = await api(who, 'POST', `/api/tasks/${tid}/comments`, { body }); if (r.status !== 201) throw new Error('mkC ' + r.status + r.text); return r.json; };
async function uiLogin(local) {
  await fresh(`${B}/#/login`);
  if (!(await waitFor(q(`account-select-${U[local]}`)))) { await cdp('Page.reload'); await sleep(400); await waitFor(q(`account-select-${U[local]}`)); }
  await ev(`${q(`account-select-${U[local]}`)}.click()`);
  return waitAsync(ev, meIsExpr(NAME[local]), 8000);
}
const setVal = (tid, v) => ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
const getVal = (tid) => ev(`(${q(tid)}||{}).value ?? null`);
const loaded = `(${q('comment-list')} || ${q('comment-empty')} || ${q('comment-load-error')})`;
const openTask = async (id) => { await fresh(`${B}/#/task/${id}`); return waitFor(`${q('task-detail')} && ${loaded}`); };
const DOM = `(() => { const s=${q('comment-section')}; if(!s) return null; const items=[...s.querySelectorAll('[data-testid^="comment-item-"]')];
  return { ids: items.map(i=>Number(i.dataset.commentId)), heading: (${q('comment-heading')}||{}).textContent, scope: (${q('comment-scope-note')}||{}).hidden ? null : (${q('comment-scope-note')}||{}).textContent,
    empty: (${q('comment-empty')}||{}).textContent ?? null, input: !!${q('comment-input')} && ${q('comment-input')}.offsetParent !== null, submit: (${q('comment-submit')}||{}).textContent ?? null,
    authors: items.map(i=>(i.querySelector('[data-testid^="comment-author-"]')||{}).textContent), dates: items.map(i=>(i.querySelector('[data-testid^="comment-date-"]')||{}).textContent),
    edits: items.filter(i=>i.querySelector('[data-testid^="comment-edit-"]')).map(i=>Number(i.dataset.commentId)), dels: items.filter(i=>i.querySelector('[data-testid^="comment-delete-"]')).map(i=>Number(i.dataset.commentId)),
    html: document.body.innerHTML }; })()`;
async function apiBodies() {
  const out = [];
  for (let i = 0; i < 30 && apiResp.some((a) => !a.done); i++) await sleep(50);
  for (const a of apiResp) { try { const b = await cdp('Network.getResponseBody', { requestId: a.requestId }); out.push(a.url + '\n' + b.body); } catch { /* */ } }
  return out.join('\n');
}
const TEAM = { 'fin.member': 2, 'fin.member2': 2, 'gildong.fin': 2, 'fin.leader': 2, 'plan.member': 1, 'gildong.plan': 1, 'plan.leader': 1, 'law.member': 3, 'law.leader': 3, cfo: null, 'stopped.member': 2 };
const ROLE = { 'fin.leader': 'leader', 'plan.leader': 'leader', 'law.leader': 'leader', cfo: 'cfo' };
const roleOf = (l) => ROLE[l] || 'member';
// F절: 범위 안내는 모든 역할 공통 문구(또는 없음). 구현 문구를 기대값으로 고정해 역할별 차이를 잡는다.
const COMMON_NOTE = '이 업무의 모든 코멘트가 표시됩니다.';
const NOTES = { member: COMMON_NOTE, leader: COMMON_NOTE, cfo: COMMON_NOTE };
// eslint-disable-next-line no-unused-vars
function canSee(viewer, author, creator, team = TEAM) { return ACTIVE.includes(viewer); }
const ACTIVE = ['fin.member', 'fin.member2', 'gildong.fin', 'fin.leader', 'plan.member', 'gildong.plan', 'plan.leader', 'law.member', 'law.leader', 'cfo'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const TMPD = fs.mkdtempSync(path.join(os.tmpdir(), 'ww_s5ui_'));
const ROSTER = fs.readFileSync(path.join(ROOT, 'data', 'virtual_employees.md'), 'utf8');
function npmSeed(edit) {
  let file = null;
  if (edit) { file = path.join(TMPD, `roster_${Date.now()}.md`); fs.writeFileSync(file, edit(ROSTER)); }
  const env = { ...process.env, DB_PATH: DB };
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'seed', ...(file ? ['--', file] : [])], { cwd: ROOT, env, encoding: 'utf8', shell: process.platform === 'win32' });
  return r.status;
}
const moveLaw = (t) => t.replace('| 정준법 | law.member@example.com | 준법팀 | 팀원 | 사용 |', '| 정준법 | law.member@example.com | 기획팀 | 팀원 | 사용 |');
const activateStopped = (t) => t.replace('| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 중지 |', '| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 사용 |');
const matrix = [];

try {
  // ================= 세트 K (API) =================
  const T1 = await mkTask('fin.member', { title: 'K-T1 재무 계획(확정)', action: 'confirm' });
  const T2 = await mkTask('plan.member', { kind: 'actual', title: 'K-T2 박기획이 재무팀 페이지에 등록' });
  const T3 = await mkTask('fin.leader', { title: 'K-T3 재무팀장 계획' });
  const T4 = await mkTask('law.member', { team_id: 3, group_name: '준법', title: 'K-T4 준법 계획' });
  const T5 = await mkTask('fin.member2', { kind: 'actual', title: 'K-T5 오재무 실적' });
  const K = { T1: { t: T1, creator: 'fin.member', team: 2, plan: ['fin.member', 'fin.member2', 'plan.member', 'fin.leader', 'plan.leader', 'law.leader', 'cfo'], p: 'c' },
    T2: { t: T2, creator: 'plan.member', team: 2, plan: ['plan.member', 'gildong.plan', 'fin.member', 'fin.leader', 'plan.leader', 'cfo'], p: 'd' },
    T3: { t: T3, creator: 'fin.leader', team: 2, plan: ['fin.leader', 'fin.member', 'plan.leader'], p: 'e' },
    T4: { t: T4, creator: 'law.member', team: 3, plan: ['law.member', 'law.leader', 'plan.leader', 'fin.member', 'cfo'], p: 'f' },
    T5: { t: T5, creator: 'fin.member2', team: 2, plan: [], p: 'g' } };
  const CM = {};
  for (const [tk, k] of Object.entries(K)) { k.comments = []; for (let i = 0; i < k.plan.length; i++) { const lab = `${k.p}${i + 1}`; const c = await mkC(k.plan[i], k.t.task_id, `QA5MARK-${lab}-${k.plan[i]} 화면 코멘트`); CM[lab] = { id: c.comment_id, author: k.plan[i] }; k.comments.push(lab); } }
  R.check('준비', '세트 K(T1~T5, 코멘트 21건) API 준비, T1 확정', Object.keys(CM).length === 21 && T1.status === 'confirmed', `T=${[T1, T2, T3, T4, T5].map((t) => t.task_id)}`);
  const expIds = (v, tk, team = TEAM) => K[tk].comments.filter((l) => canSee(v, CM[l].author, K[tk].creator, team)).map((l) => CM[l].id);
  const labOf = Object.fromEntries(Object.entries(CM).map(([l, c]) => [c.id, l]));

  // ================= S5-13 전수: 10계정 × T1~T5 상세 화면 + 팀 현황 '코멘트 N' =================
  async function uiMatrix(tag, team = TEAM, accounts = ACTIVE, tasks = ['T1', 'T2', 'T3', 'T4', 'T5']) {
    const bad = [];
    for (const v of accounts) {
      if (!(await uiLogin(v))) { bad.push(`${v} 로그인 실패`); continue; }
      for (const tk of tasks) {
        const tid = K[tk].t.task_id;
        const ok0 = await openTask(tid);
        const d = await ev(DOM);
        const bodies = await apiBodies();
        const ar = await raw(B, 'GET', `/api/tasks/${tid}/comments`, { headers: { cookie: await apiLogin(v) } });
        const apiIds = (ar.json?.comments || []).map((c) => c.comment_id);
        const exp = expIds(v, tk, team);
        const hidden = K[tk].comments.filter((l) => !exp.includes(CM[l].id));
        const domLeak = hidden.filter((l) => d?.html.includes(`QA5MARK-${l}-`));
        const netLeak = hidden.filter((l) => bodies.includes(`QA5MARK-${l}-`));
        const own = exp.filter((id) => CM[labOf[id]].author === v);
        const authorsOk = d && d.authors.every((a, i) => a === NAME[CM[labOf[d.ids[i]]].author]);
        const ok = ok0 && d && same(d.ids, exp) && same(apiIds, exp) && d.heading === `코멘트 (${exp.length})` && d.scope === NOTES[roleOf(v)]
          && (exp.length ? d.empty === null : d.empty === '표시할 코멘트가 없습니다') && d.input && d.submit === '등록' && same(d.edits, own) && same(d.dels, own)
          && domLeak.length === 0 && netLeak.length === 0 && authorsOk && d.dates.every((x) => x === '2026-11-24') && bodies.includes(`/api/tasks/${tid}/comments`);
        matrix.push({ tag, viewer: v, task: tk, expected: exp, dom: d?.ids, api: apiIds, heading: d?.heading, scope: d?.scope, edits: d?.edits, domLeak, netLeak, ok });
        if (!ok) bad.push(`${v}/${tk} exp=${exp} dom=${d?.ids} api=${apiIds} h=${d?.heading} scope=${d?.scope?.slice(0, 12)} edits=${d?.edits} empty=${d?.empty} leak=${domLeak}/${netLeak} authors=${authorsOk} dates=${d?.dates}`);
        if (tag === 'K' && ((v === 'fin.member2' && tk === 'T1') || (v === 'fin.leader' && tk === 'T1') || (v === 'plan.leader' && tk === 'T2') || (v === 'cfo' && tk === 'T1'))) await shot(`detail_${v.replace('.', '_')}_${tk}`, true);
      }
      // 팀 현황(재무팀·준법팀) 코멘트 N
      for (const tm of [2, 3]) {
        await fresh(`${B}/#/team/${tm}?week=${RD}`);
        await waitFor(`document.querySelector('[data-testid^="task-status-"]')`);
        for (const tk of tasks.filter((t) => K[t].team === tm)) {
          const tid = K[tk].t.task_id; const n = expIds(v, tk, team).length;
          const t = await txt(`task-comment-count-${tid}`);
          const okc = n > 0 ? t === `코멘트 ${n}` : t === null;
          if (!okc) bad.push(`${v} 팀${tm} ${tk} '코멘트 N' 기대 ${n} 실제 ${t}`);
          matrix.push({ tag, viewer: v, task: tk, list: t, expectedCount: n, ok: okc });
        }
        if (tag === 'K' && tm === 2 && (v === 'law.member' || v === 'fin.member2' || v === 'cfo')) await shot(`team2_${v.replace('.', '_')}`);
      }
    }
    return bad;
  }
  let bad = await uiMatrix('K');
  R.check('S5-13/S5-53', '전수 10계정×T1~T5 상세: comment-item 목록 = API 응답 = 기대(모두 전체), 제목 "코멘트 (N)", 공통 범위 안내, 본인 것에만 수정·삭제, 작성자 이름만, 등록일 YYYY-MM-DD, DOM·네트워크 응답에 숨긴 코멘트 없음 + 팀 현황 "코멘트 N"(0이면 표시 없음)', bad.length === 0, bad.slice(0, 6).join(' ; ') || `${ACTIVE.length * 5}칸 + 목록 일치`);
  const m = (v, tk) => matrix.find((x) => x.tag === 'K' && x.viewer === v && x.task === tk && x.dom);
  R.check('S5-13', '대표(화면): fin.member2·fin.leader T1 c1~c7 / plan.leader·fin.leader T2 d1~d6 / law.leader·plan.leader T4 f1~f5', m('fin.member2', 'T1').dom.length === 7 && m('fin.leader', 'T1').dom.length === 7 && m('plan.leader', 'T2').dom.length === 6 && m('fin.leader', 'T2').dom.length === 6 && m('law.leader', 'T4').dom.length === 5 && m('plan.leader', 'T4').dom.length === 5, '');
  const scopeNotes = [...new Set(matrix.filter((x) => x.dom).map((x) => x.scope))];
  R.check('S5-13/D(변경)', '범위 안내 문구가 모든 역할에서 같음(1종), 옛 역할별 문구(본인 코멘트·우리 팀 등) 없음', scopeNotes.length === 1 && !scopeNotes.some((t) => /본인 코멘트|우리 팀|본인이 등록/.test(t || '')), JSON.stringify(scopeNotes));
  // ===== S5-15 (5단계 완료 조건 핵심): 원등록자·같은 팀 동료·다른 팀 팀장·CFO =====
  const S15 = ['fin.member', 'fin.member2', 'plan.leader', 'cfo'];
  const listOf = (tag, v, tk) => matrix.find((x) => x.tag === tag && x.viewer === v && x.task === tk && 'list' in x)?.list;
  const s15 = S15.map((v) => ({ v, t1: m(v, 'T1').dom, t2: m(v, 'T2').dom, h1: m(v, 'T1').heading, h2: m(v, 'T2').heading, l1: listOf('K', v, 'T1'), l2: listOf('K', v, 'T2'), e1: m(v, 'T1').edits }));
  R.check('S5-15(화면)', '4계정 상세 T1 목록 c1~c7·T2(다른 팀 페이지 등록) d1~d6 동일, 제목 코멘트 (7)/(6), 재무팀 현황 "코멘트 7"/"코멘트 6", 수정·삭제 버튼은 본인 코멘트에만', s15.every((x) => same(x.t1, s15[0].t1) && x.t1.length === 7 && same(x.t2, s15[0].t2) && x.t2.length === 6 && x.h1 === '코멘트 (7)' && x.h2 === '코멘트 (6)' && x.l1 === '코멘트 7' && x.l2 === '코멘트 6' && same(x.e1, [CM[K.T1.comments.find((l) => CM[l].author === x.v)].id])), JSON.stringify(s15.map((x) => [x.v, x.t1.length, x.t2.length, x.l1, x.l2, x.e1])));
  for (const v of S15) { await uiLogin(v); await openTask(T1.task_id); await shot(`s5_15_${v.replace('.', '_')}_T1`, true); }
  await openTask(T2.task_id); await shot('s5_15_cfo_T2_other_team_page', true);
  await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-comment-count-${T1.task_id}`)); await shot('s5_15_cfo_team2');
  // 작성자 이름·등록일(T1, 4계정 공통)
  {
    await uiLogin('plan.leader'); await openTask(T1.task_id);
    const dd = await ev(DOM);
    R.check('S5-15(화면)', 'plan.leader가 보는 T1: 작성자 이름 7명(작성 순) 김재무·오재무·박기획·이재무장·최기획장·한준법장·강씨에프오, 등록일 모두 2026-11-24, 수정·삭제는 본인 c5에만', same(dd.authors, K.T1.plan.map((l) => NAME[l])) && dd.dates.every((x) => x === '2026-11-24') && same(dd.edits, [CM.c5.id]) && same(dd.dels, [CM.c5.id]), JSON.stringify({ a: dd.authors, e: dd.edits }));
  }

  // S5-14(변경) law.member T5 (0건)
  await uiLogin('law.member');
  await openTask(T5.task_id);
  let d = await ev(DOM);
  await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-status-${T5.task_id}`));
  const t5cnt = await txt(`task-comment-count-${T5.task_id}`);
  R.check('S5-14(변경)', 'law.member T5(0건): "표시할 코멘트가 없습니다", 제목 "코멘트 (0)", 입력란·등록 버튼 보임, 현황에 코멘트 N 없음', d.empty === '표시할 코멘트가 없습니다' && d.heading === '코멘트 (0)' && d.input && d.submit === '등록' && t5cnt === null, JSON.stringify({ e: d.empty, h: d.heading, t5cnt }));
  await openTask(T5.task_id);
  await shot('s5_14_law_member_T5_empty');

  // ================= S5-20 작성 (세 역할, 화면) =================
  const s20 = [];
  for (const v of ['fin.member', 'plan.leader', 'cfo']) {
    await uiLogin(v); await openTask(T5.task_id);
    const before = (await ev(DOM)).ids.length;
    const n0 = reqs.length;
    await setVal('comment-input', `S5-20 ${NAME[v]} 화면 등록`);
    await ev(`${q('comment-submit')}.click()`);
    await waitFor(`${q('comment-status')} && !${q('comment-status')}.hidden`);
    d = await ev(DOM);
    const posted = reqs.slice(n0).filter((x) => x.method === 'POST' && /\/comments$/.test(x.url));
    const newId = d.ids.at(-1);
    s20.push({ v, okc: d.ids.length === before + 1 && d.authors.at(-1) === NAME[v] && d.dates.at(-1) === '2026-11-24' && (await getVal('comment-input')) === '' && d.edits.includes(newId) && d.dels.includes(newId) && posted.length === 1 && !/created_by|display_name|created_at/.test(posted[0].body || '') && d.heading === `코멘트 (${before + 1})`, status: await txt('comment-status'), body: posted[0]?.body });
  }
  await shot('s5_20_cfo_after_submit', true);
  R.check('S5-20/P02', 'fin.member·plan.leader·cfo 화면 등록: 작성자 이름·등록일 자동 표시, 입력란 비움, 목록·제목 갱신, 본인 것에 수정·삭제, 요청 본문은 body만', s20.every((x) => x.okc), JSON.stringify(s20));

  // ================= S5-22 카운터·경계 (화면) =================
  await uiLogin('fin.member'); await openTask(T5.task_id);
  await setVal('comment-input', '😀'.repeat(1000));
  const c1000 = await txt('comment-counter');
  await setVal('comment-input', `  ${'가'.repeat(1001)}  `);
  const c1001 = await txt('comment-counter');
  let n0 = reqs.length;
  await ev(`${q('comment-submit')}.click()`); await sleep(300);
  const err1001 = await ev(`(${q('comment-form-error')}||{}).hidden === false ? ${q('comment-form-error')}.textContent : null`);
  const post1001 = reqs.slice(n0).filter((x) => x.method === 'POST').length;
  const kept = (await getVal('comment-input')).length;
  await setVal('comment-input', ' \n  ');
  n0 = reqs.length; await ev(`${q('comment-submit')}.click()`); await sleep(250);
  const errBlank = await ev(`(${q('comment-form-error')}||{}).hidden === false ? ${q('comment-form-error')}.textContent : null`);
  const postBlank = reqs.slice(n0).filter((x) => x.method === 'POST').length;
  R.check('S5-22/D', '카운터 코드 포인트 기준(이모지 1000개 → "1000 / 1000", 1001자 → "1001 / 1000"), 1001자·공백만 등록 시 화면 오류·요청 없음·입력 보존', c1000 === '1000 / 1000' && c1001 === '1001 / 1000' && !!err1001 && post1001 === 0 && kept === 1005 && !!errBlank && postBlank === 0, JSON.stringify({ c1000, c1001, err1001, post1001, kept, errBlank }));
  await shot('s5_22_counter_over');
  // 서버 400을 화면이 보여주는지(제어 문자: 화면 검사에 없음)
  await setVal('comment-input', '벨\u0007문자');
  n0 = reqs.length; await ev(`${q('comment-submit')}.click()`);
  await waitFor(`${q('comment-form-error')} && !${q('comment-form-error')}.hidden`);
  const errCtl = await ev(`${q('comment-form-error')}.textContent`);
  R.check('S5-22/D', '제어 문자(\\u0007) 본문 → 서버 400 fields.body 문구를 화면 오류로 표시, 입력 보존', /제어 문자/.test(errCtl) && (await getVal('comment-input')) === '벨\u0007문자', errCtl);
  await setVal('comment-input', '');

  // ================= S5-27 XSS·줄바꿈 =================
  const xss = '<script>alert(1)</script>\n<b>굵게</b> <img src=x onerror=alert(2)>\n셋째 줄';
  await setVal('comment-input', xss);
  await ev(`${q('comment-submit')}.click()`);
  await waitFor(`${q('comment-status')} && !${q('comment-status')}.hidden`); await sleep(300);
  d = await ev(DOM);
  const xid = d.ids.at(-1);
  const xb = await ev(`(() => { const b=${q(`comment-body-${xid}`)}; return { text: b.textContent, kids: b.children.length, ws: getComputedStyle(b).whiteSpace, lines: b.innerText.split('\\n').length, imgs: document.querySelectorAll('img[src="x"]').length }; })()`);
  R.check('S5-27', '<script>·<b>·<img onerror> 본문이 글자 그대로 표시(자식 요소 0, img 미생성, 대화상자 없음), 줄바꿈 보존(pre-wrap, 3줄)', xb.text === xss && xb.kids === 0 && xb.imgs === 0 && /pre-wrap|pre-line/.test(xb.ws) && xb.lines === 3 && dialogs.length === 0, JSON.stringify(xb));
  await shot('s5_27_xss_literal');

  // ================= S5-24 확정 업무 녹색 유지 =================
  await uiLogin('fin.member2'); await openTask(T1.task_id);
  const dotOf = (sel) => ev(`(() => { const d=document.querySelector(${JSON.stringify(sel)}); if(!d) return null; const c=getComputedStyle(d.querySelector('.task-status__dot')||d).backgroundColor.match(/\\d+/g).map(Number); return { label: (d.querySelector('.task-status__label')||d).textContent, status: d.dataset.status, green: c[1] > c[0] + 30 && c[1] > c[2] }; })()`);
  const dBefore = await dotOf('[data-testid="task-detail-status-badge"]');
  const vBefore = qdb('SELECT version, status FROM weekly_tasks WHERE task_id=?', T1.task_id)[0];
  await setVal('comment-input', 'S5-24 오재무 확정 업무에 코멘트');
  await ev(`${q('comment-submit')}.click()`);
  await waitFor(`${q('comment-status')} && !${q('comment-status')}.hidden`);
  const dAfter = await dotOf('[data-testid="task-detail-status-badge"]');
  await openTask(T1.task_id);
  const dReload = await dotOf('[data-testid="task-detail-status-badge"]');
  await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-status-${T1.task_id}`));
  const dList = await dotOf(`[data-testid="task-status-${T1.task_id}"]`);
  const listCnt = await txt(`task-comment-count-${T1.task_id}`);
  const vAfter = qdb('SELECT version, status FROM weekly_tasks WHERE task_id=?', T1.task_id)[0];
  R.check('S5-24/P02', '확정 T1에 fin.member2가 화면 코멘트 → 상세(즉시·새로고침)·목록 모두 녹색 확정 유지, DB status·version 불변, 목록 "코멘트 8"(F절: 전체 7+1)', [dBefore, dAfter, dReload, dList].every((x) => x?.green && x.status === 'confirmed') && same(vBefore, vAfter) && listCnt === '코멘트 8', JSON.stringify({ dBefore, dAfter, dReload, dList, vBefore, vAfter, listCnt }));
  await shot('s5_24_team2_confirmed_green');

  // ================= S5-30 수정(화면), S5-36 409 =================
  await openTask(T1.task_id);
  await ev(`${q(`comment-edit-${CM.c2.id}`)}.click()`);
  await waitFor(q(`comment-edit-input-${CM.c2.id}`));
  const pre = await getVal(`comment-edit-input-${CM.c2.id}`);
  await setVal(`comment-edit-input-${CM.c2.id}`, 'c2 화면 수정본\n둘째 줄');
  await ev(`${q(`comment-edit-save-${CM.c2.id}`)}.click()`);
  await waitFor(q(`comment-edited-${CM.c2.id}`));
  const ed = { body: await txt(`comment-body-${CM.c2.id}`), edited: await txt(`comment-edited-${CM.c2.id}`), date: await txt(`comment-date-${CM.c2.id}`), v: qdb('SELECT version FROM task_comments WHERE comment_id=?', CM.c2.id)[0].version };
  R.check('S5-30', 'fin.member2 c2 화면 수정 → 본문 갱신, "· 수정됨", 등록일 2026-11-24 그대로, DB version 2', pre.startsWith('QA5MARK-c2') && ed.body === 'c2 화면 수정본\n둘째 줄' && ed.edited === '· 수정됨' && ed.date === '2026-11-24' && ed.v === 2, JSON.stringify(ed));
  // 409: 화면에서 편집 열고 → 다른 탭(API, 같은 사용자)이 먼저 저장 → 화면 저장
  await ev(`${q(`comment-edit-${CM.c2.id}`)}.click()`);
  await waitFor(q(`comment-edit-input-${CM.c2.id}`));
  await setVal(`comment-edit-input-${CM.c2.id}`, '탭 B 입력(보존돼야 함)');
  const tabA = await api('fin.member2', 'PATCH', `/api/comments/${CM.c2.id}`, { body: '탭 A가 먼저 저장', version: 2 });
  await ev(`${q(`comment-edit-save-${CM.c2.id}`)}.click()`);
  await waitFor(`${q(`comment-edit-error-${CM.c2.id}`)} && !${q(`comment-edit-error-${CM.c2.id}`)}.hidden`);
  const cf = { msg: await txt(`comment-edit-error-${CM.c2.id}`), input: await getVal(`comment-edit-input-${CM.c2.id}`), latest: await txt(`comment-conflict-latest-${CM.c2.id}`), db: qdb('SELECT body, version FROM task_comments WHERE comment_id=?', CM.c2.id)[0],
    loadBtn: await ev(`[...${q(`comment-item-${CM.c2.id}`)}.querySelectorAll('button')].map(b=>b.textContent)`) };
  await shot('s5_36_conflict');
  R.check('S5-36', '409: 입력 보존, 안내 문구, 최신 본문(탭 A) 표시, DB는 탭 A 값 유지', tabA.status === 200 && cf.input === '탭 B 입력(보존돼야 함)' && /먼저 수정/.test(cf.msg) && cf.latest === '탭 A가 먼저 저장' && cf.db.body === '탭 A가 먼저 저장', JSON.stringify(cf));
  R.check('S5-36/D', `409 안내에 '최신 불러오기' 버튼 존재(D5-01)`, cf.loadBtn.some((b) => /최신 불러오기/.test(b)), `버튼: ${JSON.stringify(cf.loadBtn)}`);
  // [재검증 D5-01] 버튼 전 재저장 → 다시 409·DB 불변·입력 보존 / '최신 불러오기' → 입력란=최신 본문 / 다시 저장 → version 4
  const c2id = CM.c2.id;
  const nPatch = () => reqs.filter((x) => x.method === 'PATCH' && x.url.endsWith(`/api/comments/${c2id}`)).length;
  const p0 = nPatch();
  await ev(`${q(`comment-edit-save-${c2id}`)}.click()`);
  for (let i = 0; i < 60 && nPatch() === p0; i++) await sleep(50);
  await sleep(400);
  await waitFor(`${q(`comment-edit-error-${c2id}`)} && !${q(`comment-edit-error-${c2id}`)}.hidden`);
  const re409 = { patches: nPatch() - p0, db: qdb('SELECT body, version FROM task_comments WHERE comment_id=?', c2id)[0], input: await getVal(`comment-edit-input-${c2id}`), msg: await txt(`comment-edit-error-${c2id}`), btn: await exists(`comment-reload-latest-${c2id}`) };
  R.check('S5-36 재검증', "버튼 누르기 전 다시 저장 → PATCH 1회가 다시 409(version 유지), DB(탭 A·version 3) 불변, 입력 보존, 안내·'최신 불러오기' 버튼 표시", re409.patches === 1 && re409.db.body === '탭 A가 먼저 저장' && re409.db.version === 3 && re409.input === '탭 B 입력(보존돼야 함)' && /먼저 수정/.test(re409.msg) && re409.btn, JSON.stringify(re409));
  await ev(`${q(`comment-reload-latest-${c2id}`)}.click()`);
  await waitFor(`${q(`comment-edit-input-${c2id}`)} && ${q(`comment-edit-input-${c2id}`)}.value === '탭 A가 먼저 저장'`);
  const afterLoad = { input: await getVal(`comment-edit-input-${c2id}`), errHidden: await ev(`!${q(`comment-edit-error-${c2id}`)} || ${q(`comment-edit-error-${c2id}`)}.hidden`), db: qdb('SELECT version FROM task_comments WHERE comment_id=?', c2id)[0].version };
  await shot('s5_36_after_reload_latest');
  R.check('S5-36 재검증', "'최신 불러오기' 클릭 → 입력란 = 최신 본문(탭 A), 안내 사라짐, 이 조작만으로는 저장 안 됨(DB version 3)", afterLoad.input === '탭 A가 먼저 저장' && afterLoad.errHidden && afterLoad.db === 3, JSON.stringify(afterLoad));
  await setVal(`comment-edit-input-${c2id}`, '탭 B 입력(보존돼야 함)');
  await ev(`${q(`comment-edit-save-${c2id}`)}.click()`);
  await waitFor(`!${q(`comment-edit-input-${c2id}`)}`);
  const after409 = qdb('SELECT body, version FROM task_comments WHERE comment_id=?', c2id)[0];
  R.check('S5-36', "최신 불러오기 후 다시 저장 → 최신 version(3) 기준 저장 성공, version 4", after409.body === '탭 B 입력(보존돼야 함)' && after409.version === 4, JSON.stringify(after409));

  // ================= S5-32 팀장 화면: 남의 c2에 수정·삭제 없음 =================
  await uiLogin('fin.leader'); await openTask(T1.task_id);
  d = await ev(DOM);
  R.check('S5-32', 'fin.leader T1 화면: c2 등 남의 코멘트에 수정·삭제 버튼 없음, 본인 c4에만 있음', !(await exists(`comment-edit-${CM.c2.id}`)) && !(await exists(`comment-delete-${CM.c2.id}`)) && same(d.edits, [CM.c4.id]) && same(d.dels, [CM.c4.id]), JSON.stringify({ edits: d.edits }));

  // ================= S5-38 삭제(화면 안 확인 대화) =================
  await uiLogin('fin.member2'); await openTask(T1.task_id);
  const dlgBefore = dialogs.length;
  await ev(`${q(`comment-delete-${CM.c2.id}`)}.click()`);
  await waitFor(`${q('comment-delete-dialog')} && ${q('comment-delete-dialog')}.open`);
  await shot('s5_38_delete_dialog');
  const dlgInfo = await ev(`({ open: ${q('comment-delete-dialog')}.open, title: document.getElementById('comment-delete-title').textContent, preview: ${q('comment-delete-preview')}.textContent })`);
  await ev(`${q('comment-delete-confirm')}.click()`);
  await waitFor(`!${q(`comment-item-${CM.c2.id}`)} && ${loaded}`);
  d = await ev(DOM);
  const cntFm = (await raw(B, 'GET', `/api/tasks/${T1.task_id}`, { headers: { cookie: await apiLogin('fin.member') } })).json.comment_count;
  R.check('S5-38', '화면 안 확인 대화(dialog) → 확인 → c2 사라짐, 브라우저 confirm 없음, DB deleted_by·deleted_at, 원등록자 count 8→7', dlgInfo.open && /삭제할까요/.test(dlgInfo.title) && dialogs.length === dlgBefore && !d.ids.includes(CM.c2.id) && !!qdb('SELECT deleted_at FROM task_comments WHERE comment_id=?', CM.c2.id)[0].deleted_at && cntFm === 7, JSON.stringify({ dlgInfo, ids: d.ids, cntFm, heading: d.heading }));

  {
    const after = [];
    for (const v of ['fin.member', 'fin.member2', 'plan.leader', 'cfo']) {
      await uiLogin(v); await openTask(T1.task_id);
      const dd = await ev(DOM);
      await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-comment-count-${T1.task_id}`));
      const lc = await txt(`task-comment-count-${T1.task_id}`);
      const ar = await raw(B, 'GET', `/api/tasks/${T1.task_id}/comments`, { headers: { cookie: await apiLogin(v) } });
      after.push({ v, n: dd.ids.length, has: dd.ids.includes(CM.c2.id), h: dd.heading, lc, api: ar.json.visible_count, ids: dd.ids });
      if (v === 'plan.leader') { await openTask(T1.task_id); await shot('s5_15_after_delete_plan_leader_T1', true); }
    }
    R.check('S5-15/S5-38(화면)', 'fin.member2가 c2 삭제 후 4계정(원등록자·동료·다른 팀 팀장·CFO) 상세에서 c2 사라짐, 목록 7건 동일, 제목 코멘트 (7), 현황 "코멘트 7", API visible_count 7', after.every((x) => !x.has && x.n === 7 && same(x.ids, after[0].ids) && x.h === '코멘트 (7)' && x.lc === '코멘트 7' && x.api === 7), JSON.stringify(after.map(({ ids, ...r }) => r)));
  }

  // ================= S5-61·62 자정 경계 + 브라우저 시간대 =================
  {
    const ck = await apiLogin('fin.member');
    const s59 = await startServer({ ...SENV, PORT: '3186', FAKE_NOW: '2026-11-25T23:59:59+09:00' });
    const a = (await raw(s59.base, 'POST', `/api/tasks/${T3.task_id}/comments`, { headers: { cookie: ck }, body: { body: '자정 직전 23:59:59' } })).json;
    await s59.stop();
    const s00 = await startServer({ ...SENV, PORT: '3186', FAKE_NOW: '2026-11-26T00:00:00+09:00' });
    const b = (await raw(s00.base, 'POST', `/api/tasks/${T3.task_id}/comments`, { headers: { cookie: ck }, body: { body: '자정 00:00:00' } })).json;
    const e = (await raw(s00.base, 'PATCH', `/api/comments/${a.comment_id}`, { headers: { cookie: ck }, body: { body: '자정 직전 코멘트를 11/26에 수정', version: 1 } })).json;
    await s00.stop();
    const res = {};
    await uiLogin('fin.member');
    for (const tz of ['America/Los_Angeles', 'UTC', 'Asia/Seoul']) {
      await cdp('Emulation.setTimezoneOverride', { timezoneId: tz });
      await openTask(T3.task_id);
      res[tz] = [await txt(`comment-date-${a.comment_id}`), await txt(`comment-date-${b.comment_id}`), await txt(`comment-edited-${a.comment_id}`), await txt(`comment-edited-${b.comment_id}`)];
      if (tz === 'America/Los_Angeles') await shot('s5_61_kst_boundary_LA');
    }
    await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
    R.check('S5-60/61', `KST 23:59:59 → "2026-11-25", 00:00:00 → "2026-11-26"을 브라우저 시간대 LA·UTC·서울 모두 같게 표시(서버 created_date: ${a.created_date}/${b.created_date})`, Object.values(res).every((x) => x[0] === '2026-11-25' && x[1] === '2026-11-26') && a.created_date === '2026-11-25' && b.created_date === '2026-11-26', JSON.stringify(res));
    R.check('S5-62', '11/25 코멘트를 KST 11/26에 수정 → 화면 등록일 2026-11-25 유지 + "· 수정됨", 수정 안 한 코멘트엔 표시 없음', Object.values(res).every((x) => x[2] === '· 수정됨' && x[3] === null) && e.created_date === '2026-11-25', JSON.stringify(res));
  }

  // ================= S5-11 화면: 소속 변경 후 재로그인 없이 =================
  {
    await uiLogin('plan.leader'); await openTask(T4.task_id);
    const pre = (await ev(DOM)).ids;
    const sc = npmSeed(moveLaw);
    await openTask(T4.task_id); // 같은 브라우저 세션(재로그인 없음), 새로 열기
    const post = await ev(DOM);
    await fresh(`${B}/#/team/3?week=${RD}`); await waitFor(q(`task-status-${T4.task_id}`));
    const lc = await txt(`task-comment-count-${T4.task_id}`);
    await shot('s5_11_moved_plan_leader_team3');
    await openTask(T4.task_id); await shot('s5_11_moved_plan_leader_T4', true);
    const f15 = ['f1', 'f2', 'f3', 'f4', 'f5'].map((l) => CM[l].id);
    R.check('S5-11(화면, 변경)', `정준법 기획팀 이동(npm run seed -- 사본) → 재로그인 없이 plan.leader T4 상세 이동 전·후 모두 f1~f5 전체, 준법팀 현황 "코멘트 5", 공통 안내`, sc === 0 && same(pre, f15) && same(post.ids, f15) && post.heading === '코멘트 (5)' && lc === '코멘트 5' && post.scope === COMMON_NOTE, JSON.stringify({ pre, post: post.ids, lc }));
    const MOVED = { ...TEAM, 'law.member': 1 };
    bad = await uiMatrix('moved', MOVED, ['law.leader', 'law.member', 'fin.leader', 'plan.member'], ['T4']);
    R.check('S5-11(화면)', '이동 후 law.leader·law.member·fin.leader·plan.member 모두 T4 f1~f5 전체(화면 = API = 기대)', bad.length === 0, bad.join(' ; ') || 'ok');
    await uiLogin('law.leader'); await openTask(T4.task_id); await shot('s5_11_moved_law_leader_T4', true);
    const sc2 = npmSeed(null);
    bad = await uiMatrix('restored', TEAM, ['law.leader', 'plan.leader'], ['T4']);
    R.check('S5-12(화면)', '기본 명단 원복 → law.leader·plan.leader T4 전체(화면)', sc2 === 0 && bad.length === 0, bad.join(' ; ') || 'ok');
  }

  // ================= S5-15 확장: T1 원등록자(fin.member) 소속 변경·중지 후 (화면) =================
  {
    const moveFm = (t) => t.replace('| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 사용 |', '| 김재무 | fin.member@example.com | 기획팀 | 팀원 | 사용 |');
    const stopFm = (t) => t.replace('| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 사용 |', '| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 중지 |');
    const base = (await raw(B, 'GET', `/api/tasks/${T1.task_id}/comments`, { headers: { cookie: await apiLogin('cfo') } })).json.comments.map((c) => c.comment_id);
    const view = async (accts, tag) => {
      const out = [];
      for (const v of accts) {
        const okL = await uiLogin(v);
        await openTask(T1.task_id); const dd = await ev(DOM);
        await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-status-${T1.task_id}`));
        const lc = await txt(`task-comment-count-${T1.task_id}`);
        out.push({ v, okL, ids: dd?.ids, h: dd?.heading, lc, author0: dd?.authors?.[0] });
        if (v === 'plan.leader') { await openTask(T1.task_id); await shot(`s5_15_${tag}_plan_leader_T1`, true); }
      }
      return out;
    };
    const same4 = (o) => o.every((x) => x.okL && same(x.ids, base) && x.h === `코멘트 (${base.length})` && x.lc === `코멘트 ${base.length}`);
    const s1 = npmSeed(moveFm);
    const mv = await view(['fin.member', 'fin.member2', 'plan.leader', 'cfo'], 'creator_moved');
    const meTeam = (await raw(B, 'GET', '/api/me', { headers: { cookie: await apiLogin('fin.member', true) } })).json?.org_label;
    R.check('S5-15(화면, 원등록자 이동)', `T1 원등록자 김재무를 기획팀으로 이동(명단 사본) → 4계정 상세·재무팀 현황 모두 ${base.length}건 동일(이동 전과 같음), 원등록자 소속 ${meTeam}`, s1 === 0 && meTeam === '기획팀' && same4(mv), JSON.stringify(mv.map(({ ids, ...r }) => ({ ...r, n: ids?.length }))));
    const s2 = npmSeed(stopFm);
    const st = await view(['fin.member2', 'plan.leader', 'cfo'], 'creator_stopped');
    const fmLogin = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U['fin.member'] } });
    R.check('S5-15(화면, 원등록자 중지)/S5-41', `T1 원등록자 김재무 중지 → 동료·다른 팀 팀장·CFO 상세·현황 모두 ${base.length}건 동일, 작성자 이름 "김재무" 유지, 김재무 로그인 403`, s2 === 0 && same4(st) && st.every((x) => x.author0 === '김재무') && fmLogin.status === 403, JSON.stringify({ st: st.map(({ ids, ...r }) => ({ ...r, n: ids?.length })), login: fmLogin.status }));
    const s3 = npmSeed(null);
    delete cookies['fin.member'];
    const rs = await view(['fin.member', 'plan.leader'], 'creator_restored');
    R.check('S5-15(화면, 원복)', '기본 명단 원복 → fin.member·plan.leader 다시 같은 목록·건수', s3 === 0 && same4(rs), JSON.stringify(rs.map(({ ids, ...r }) => ({ ...r, n: ids?.length }))));
  }

  // ================= S5-73 정책 변경 전 구현이 만든 v7 DB (화면) =================
  {
    const SRC = path.join(OUT, 's5_policy_v7src', 's5_ui.db');
    const OLD = path.join(OUT, 's5_policy_oldv7_ui.db');
    if (!fs.existsSync(SRC)) R.check('S5-73(화면)', '정책 변경 전 v7 DB 원본 존재', false, '원본 없음 — 미검증');
    else {
      rmDb(OLD);
      for (const sfx of ['', '-wal', '-shm']) if (fs.existsSync(SRC + sfx)) fs.copyFileSync(SRC + sfx, OLD + sfx);
      const od = (sql, ...a) => { const x = new DatabaseSync(OLD, { readOnly: true }); try { return x.prepare(sql).all(...a); } finally { x.close(); } };
      // 코멘트가 가장 많은 업무, 그 업무의 삭제되지 않은 코멘트
      const top = od('SELECT c.task_id, t.team_id, t.report_date, COUNT(*) n FROM task_comments c JOIN weekly_tasks t ON t.task_id=c.task_id AND t.deleted_at IS NULL WHERE c.deleted_at IS NULL GROUP BY c.task_id ORDER BY n DESC LIMIT 1')[0];
      const exp = od('SELECT comment_id FROM task_comments WHERE task_id=? AND deleted_at IS NULL ORDER BY created_at, comment_id', top.task_id).map((x) => x.comment_id);
      const o = await startServer({ ...SENV, DB_PATH: OLD, PORT: '3188', FAKE_NOW: FN });
      const oa = (await raw(o.base, 'GET', '/api/dev/accounts')).json;
      const res = [];
      try {
        for (const v of ['fin.member', 'fin.member2', 'plan.leader', 'cfo', 'gildong.plan']) {
          const a = oa.find((x) => x.email === `${v}@example.com`);
          await fresh(`${o.base}/#/login`); await waitFor(q(`account-select-${a.user_id}`));
          await ev(`${q(`account-select-${a.user_id}`)}.click()`);
          await waitAsync(ev, meIsExpr(a.display_name), 8000);
          await fresh(`${o.base}/#/task/${top.task_id}`); await waitFor(`${q('task-detail')} && ${loaded}`);
          const dd = await ev(DOM);
          await fresh(`${o.base}/#/team/${top.team_id}?week=${top.report_date}`); await waitFor(q(`task-status-${top.task_id}`));
          const lc = await txt(`task-comment-count-${top.task_id}`);
          res.push({ v, ids: dd?.ids, h: dd?.heading, lc });
          if (v === 'fin.member2') { await fresh(`${o.base}/#/task/${top.task_id}`); await waitFor(`${q('task-detail')} && ${loaded}`); await shot('s5_73_oldv7_fin_member2', true); }
        }
      } finally { await o.stop(); }
      const ver = od("SELECT value FROM schema_meta WHERE key='schema_version'")[0].value;
      R.check('S5-73(화면)', `정책 변경 전 v7 DB 사본(schema ${ver}) 기동 → 코멘트 ${exp.length}건 업무(task ${top.task_id})를 5계정이 상세·현황에서 모두 전체로 봄(DB 삭제 안 된 코멘트 = 상세 목록, 코멘트 (N), 현황 코멘트 N)`, ver === '8' && res.every((x) => same(x.ids, exp) && x.h === `코멘트 (${exp.length})` && x.lc === `코멘트 ${exp.length}`), JSON.stringify(res.map(({ ids, ...r }) => ({ ...r, n: ids?.length }))));
    }
  }

  // ================= S5-25 중지 계정(화면) =================
  {
    await fresh(`${B}/#/login`); await waitFor(q(`account-select-${U['stopped.member']}`));
    await ev(`${q(`account-select-${U['stopped.member']}`)}.click()`); await sleep(800);
    const me = await ev(`fetch('/api/me').then(r=>r.status)`);
    const loginErr = await ev(`document.querySelector('[role="alert"]')?.textContent || ''`);
    R.check('S5-25(화면)', '중지 계정 로그인 버튼 → 로그인되지 않음(/api/me 401), 중지 안내', me === 401 && /중지/.test(loginErr), `me=${me} msg=${loginErr.slice(0, 80)}`);
    const a1 = npmSeed(activateStopped);
    const okLogin = await uiLogin('stopped.member');
    await openTask(T1.task_id);
    const a2 = npmSeed(null);
    await setVal('comment-input', '중지 후 화면 등록 시도');
    const n1 = qdb('SELECT COUNT(*) n FROM task_comments')[0].n;
    await ev(`${q('comment-submit')}.click()`);
    await waitFor(`location.hash.startsWith('#/login')`, 6000);
    const h = await ev('location.hash');
    const n2 = qdb('SELECT COUNT(*) n FROM task_comments')[0].n;
    R.check('S5-25(화면)', '사용 반영 후 로그인 → 상세 연 상태에서 중지 반영 → 등록 클릭 → 로그인 화면으로, 코멘트 생성 안 됨', a1 === 0 && okLogin && a2 === 0 && h.startsWith('#/login') && n1 === n2, `hash=${h} n=${n1}->${n2}`);
  }

  // ================= S5-50 업무 삭제 후 상세 =================
  {
    await uiLogin('fin.member');
    const t5 = qdb('SELECT version FROM weekly_tasks WHERE task_id=?', T5.task_id)[0];
    const dr = await api('fin.member', 'DELETE', `/api/tasks/${T5.task_id}?version=${t5.version}`);
    await fresh(`${B}/#/task/${T5.task_id}`);
    const nf = await waitFor(q('task-not-found'));
    const hasSection = await exists('comment-section');
    await shot('s5_50_deleted_task');
    await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-status-${T1.task_id}`));
    const inList = await exists(`task-status-${T5.task_id}`);
    R.check('S5-50(화면)', 'T5 삭제 후 #/task/T5 → 기존 "없는 업무" 화면(코멘트 영역 없음), 재무팀 현황에 T5 없음', dr.status === 204 && nf && !hasSection && !inList, `del=${dr.status} nf=${nf} section=${hasSection} inList=${inList}`);
    // 상세를 연 상태에서 다른 곳이 업무 삭제 → 등록 시 안내
    const T6 = await mkTask('fin.member', { title: 'S5-50 열어 둔 채 삭제' });
    await openTask(T6.task_id);
    await api('fin.member', 'DELETE', `/api/tasks/${T6.task_id}?version=1`);
    await setVal('comment-input', '삭제된 업무에 등록 시도');
    await ev(`${q('comment-submit')}.click()`);
    await waitFor(`${q('comment-form-error')} && !${q('comment-form-error')}.hidden`);
    const m404 = await txt('comment-form-error');
    R.check('S5-50(화면)', '상세를 연 채 업무가 삭제된 뒤 등록 → 화면 오류 "업무가 삭제되어…", 입력 보존', /삭제/.test(m404) && (await getVal('comment-input')) === '삭제된 업무에 등록 시도', m404);
  }

  // ================= 모바일 390 =================
  {
    await viewport(390, 844, true);
    await uiLogin('fin.member');
    await mkC('fin.member', T1.task_id, '모바일 확인용 긴 코멘트 '.repeat(12) + 'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789');
    await openTask(T1.task_id);
    const own = (await ev(DOM)).edits[0];
    await ev(`${q('comment-section')}.scrollIntoView()`);
    const lay = async () => ev(`(() => { const vw=document.documentElement.clientWidth; const s=${q('comment-section')}; const sr=s.getBoundingClientRect();
      const boxes=[...s.querySelectorAll('.comment__head > *, .comment__actions > *, .comment-form__foot > *, button, textarea')].filter(e=>e.offsetParent).map(e=>({t:e.dataset.testid||e.className,r:e.getBoundingClientRect()}));
      const ov=[]; for(let i=0;i<boxes.length;i++) for(let j=i+1;j<boxes.length;j++){ const a=boxes[i].r,b=boxes[j].r; if(a.width&&b.width&&a.left<b.right-0.5&&b.left<a.right-0.5&&a.top<b.bottom-0.5&&b.top<a.bottom-0.5 && !(a.left>=b.left&&a.right<=b.right&&a.top>=b.top&&a.bottom<=b.bottom) && !(b.left>=a.left&&b.right<=a.right&&b.top>=a.top&&b.bottom<=a.bottom)) ov.push(boxes[i].t+' x '+boxes[j].t); }
      const out=[...s.querySelectorAll('*')].filter(e=>e.offsetParent && (e.getBoundingClientRect().right>vw+0.5 || e.getBoundingClientRect().left< -0.5)).map(e=>e.dataset.testid||e.tagName);
      return { vw, sw: document.documentElement.scrollWidth, secL: sr.left, secR: sr.right, ov, out: out.slice(0,5) }; })()`);
    const l1 = await lay();
    await shot('s5_mobile390_detail', true);
    await ev(`${q(`comment-edit-${own}`)}.click()`); await waitFor(q(`comment-edit-input-${own}`));
    const l2 = await lay();
    await shot('s5_mobile390_editing', true);
    await ev(`${q(`comment-edit-cancel-${own}`)}.click()`);
    await ev(`${q(`comment-delete-${own}`)}.click()`); await waitFor(`${q('comment-delete-dialog')} && ${q('comment-delete-dialog')}.open`);
    const l3 = await ev(`(() => { const r=${q('comment-delete-dialog')}.getBoundingClientRect(); return { l: r.left, r: r.right, vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth }; })()`);
    await shot('s5_mobile390_delete_dialog');
    await ev(`${q('comment-delete-cancel')}.click()`);
    await fresh(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-comment-count-${T1.task_id}`));
    const l4 = await ev(`(() => { const c=${q(`task-comment-count-${T1.task_id}`)}.getBoundingClientRect(); return { vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, r: c.right }; })()`);
    await shot('s5_mobile390_team2', true);
    R.check('모바일 390', '390px: 상세 코멘트(목록·긴 본문·편집 중)·삭제 대화·팀 현황 "코멘트 N" 가로 스크롤 없음, 요소 겹침·화면 밖 없음', [l1, l2].every((x) => x.sw <= x.vw && x.ov.length === 0 && x.out.length === 0) && l3.l >= 0 && l3.r <= l3.vw && l3.sw <= l3.vw && l4.sw <= l4.vw && l4.r <= l4.vw, JSON.stringify({ l1, l2, l3, l4 }));
    await viewport(1280, 900);
  }

  R.check('공통', '전체 실행 중 alert/confirm/prompt 0건', dialogs.length === 0, JSON.stringify(dialogs));
  R.check('공통', '페이지 스크립트 예외 0건', consoleErr.length === 0, consoleErr.slice(0, 3).join(' | '));
} catch (e) {
  R.check('실행', '스크립트 예외 없이 완료', false, e.stack);
  try { await shot('error_state', true); } catch { /* */ }
} finally {
  await srv.stop();
  try { ws.close(); } catch { /* */ }
  chrome.kill();
  fs.rmSync(TMPD, { recursive: true, force: true });
  R.check('안전', 'data/app.db 변경 없음, 명단 사본(저장소 밖) 삭제', appDbStat() === appDbBefore && !fs.existsSync(TMPD), `${appDbBefore} → ${appDbStat()}`);
  fs.writeFileSync(path.join(OUT, 's5_ui_matrix.json'), JSON.stringify(matrix, null, 1));
  fs.writeFileSync(path.join(OUT, 's5_ui_shots.json'), JSON.stringify(shots, null, 1));
  R.save('s5_ui_results.json');
  setTimeout(() => process.exit(0), 300);
}
