// 3단계 화면 독립 검증 (qa-reviewer). headless Chrome + CDP(Node 내장 WebSocket). 실행: node qa/stage3_ui.mjs
// - 3.5단계 갱신(2026-11-25, docs/stage3_spec.md 7.1): 저장 버튼 task-save → save-draft(임시저장, draft 유지 기대)·save-confirm,
//   수정 성공 후 이동 위치 상세 → 팀 현황(#/team/<id>?week=<report_date>)
// - 서버 PORT 3131, DB qa/out/s3_ui.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00. CDP 9336.
// - 브라우저 시간대 America/Los_Angeles(화면이 브라우저 시계로 날짜를 계산하면 드러나도록)
// - 스크린샷 qa/out/s3_*.png, 결과 qa/out/s3_ui_results.json
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, HEADER4_PROBE, header4Ok, header4Why, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s3');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9336;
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
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params); cdp('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); }
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
const waitFor = async (expr, ms = 7000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const exists = (tid) => ev(`!!${q(tid)}`);
const hash = () => ev('location.hash');
const shots = {};
async function shot(name, full = false) {
  const p = { format: 'png' };
  if (full) { const m = await cdp('Page.getLayoutMetrics'); p.captureBeyondViewport = true; p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
  const r = await cdp('Page.captureScreenshot', p);
  const f = path.join(OUT, `s3_${name}.png`); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); shots[name] = f; return f;
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(300); };
const reload = async () => { await cdp('Page.reload', { ignoreCache: true }); await sleep(450); };
const viewport = (w, h, mobile = false, dpr = 1) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile });
await viewport(1280, 900);

const DB = path.join(OUT, 's3_ui.db');
rmDb(DB);
const srv = await startServer({ PORT: '3131', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
const apiLogin = async (l) => `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } })).setCookies)}`;
const api = (m, p, c, body) => raw(B, m, p, { headers: { cookie: c }, body });
const dbRow = (id) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare('SELECT * FROM weekly_tasks WHERE task_id=?').get(id); } finally { d.close(); } };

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

const APP_TITLE = '원익피앤이 경영관리본부 주간업무·일정관리';
const CV_SUB = '자유, 소통, 행복이 넘치는 우리들의 업무 공간';
// 공통 헤더·배너 상태 측정 — 4차(화면 배치 개선) 기준으로 갱신(S3-90~S3-92):
// 배너 높이 약 160px(데스크톱)·콘텐츠 폭 전체·비율 왜곡 없음·배너 속 문구 온전, 핵심가치 텍스트 띠·앱 바 로고/제목 없음,
// (4단계 G6) 배너 사용자 칩 제거. 탭 제목은 현행 유지(HD-08). 판정 식은 qa/lib.mjs HEADER4_PROBE/header4Ok 공용.
const headerState = () => ev(HEADER4_PROBE);
const sigs = new Set();
async function checkHeader(id, label) {
  const h = await headerState();
  const loggedIn = !(await ev('location.hash')).startsWith('#/login');
  if (h) sigs.add(h.sig);
  const ok = header4Ok(h, { loggedIn }) && h.title.endsWith(APP_TITLE);
  R.check(id, `${label}: 동일 헤더(4차) — 배너 ${h ? h.bannerH : '?'}px·콘텐츠 폭·비율 유지·문구 온전, 띠·앱 바 로고 없음, 사용자 칩 없음(G6), 탭 제목 현행`, ok,
    ok ? `banner ${h.bannerL}~${h.bannerR} h${h.bannerH} fit ${h.fit} text ${h.text.l}~${h.text.r}` : header4Why(h, { loggedIn }) + (h && !h.title.endsWith(APP_TITLE) ? '; 탭 제목 ' + h.title : ''));
  return h;
}

const H = (n) => '가'.repeat(n);
const RD = '2026-11-27';
let taskId = null;
try {
  // ================= 1280: 로그인 화면 헤더 =================
  await go(`${B}/#/login`); await reload(); await waitFor(q('account-list'));
  R.check('HD-08', 'index.html 초기 탭 제목 = 앱 제목(로그인 화면은 접두 포함 가능)', (await ev('document.title')).endsWith(APP_TITLE), await ev('document.title'));
  await checkHeader('S3-90/U02', '1280 #/login');
  await shot('1280_login');

  // ================= 등록 흐름 (fin.member) =================
  R.check('준비', 'fin.member 로그인', await uiLogin('fin.member'));
  await go(`${B}/#/team/2?week=${RD}`); await waitFor(`${q('actual-empty')} && ${q('plan-empty')}`);
  R.check('TK-50', '빈 목록 "미등록"', (await txt('actual-empty')) === '미등록' && (await txt('plan-empty')) === '미등록');
  await ev(`${q('task-new-link-actual')}.click()`);
  await waitFor(q('task-form'));
  const f = await ev(`(() => ({ hash: location.hash, groups: [...${q('task-group')}.options].map(o=>o.value).filter(Boolean), sel: ${q('task-group')}.value,
    reqMarks: [...document.querySelectorAll('.form-row')].filter(r=>r.querySelector('.req')).map(r=>r.querySelector('label').textContent.replace(/\\s*\\*\\s*/,'').trim()),
    author: ${q('task-author')}.value, ro: ${q('task-author')}.readOnly, dl: ${q('task-date-label')}.textContent, dateType: ${q('task-date')}.type,
    counter: ${q('task-content-counter')}.textContent, maxLen: ${q('task-content')}.maxLength, titleMax: ${q('task-title')}.maxLength, titleTag: ${q('task-title')}.tagName }))()`);
  R.check('S3-01/W02', '작성 화면: 그룹 자금·회계만, 필수(그룹구분·업무명), 등록자 김재무 읽기 전용, 완료일 날짜 선택기, 카운터 0/300, maxlength 없음',
    f.hash === `#/team/2/new?type=actual&week=${RD}` && JSON.stringify(f.groups) === '["자금","회계"]' && JSON.stringify(f.reqMarks) === '["그룹구분","업무명"]' && f.author === '김재무' && f.ro && f.dl === '완료일' && f.dateType === 'date' && f.counter.replace(/\s/g, '') === '0/300' && f.maxLen === -1 && f.titleMax === -1 && f.titleTag === 'INPUT', JSON.stringify(f));
  await checkHeader('S3-90/U02', '1280 #/team/2/new');
  // 카운터 경계
  await setVal('task-content', H(299) + '😀');
  R.check('S3-08', '한글 299자+😀 입력 → 카운터 300/300, 값 보존(입력 제한 없음)', (await txt('task-content-counter')).replace(/\s/g, '') === '300/300' && (await getVal('task-content')).endsWith('😀'), await txt('task-content-counter'));
  await setVal('task-content', H(290) + '\r\n'.repeat(10));
  R.check('S3-07', '한글 290자+줄바꿈 10 → 카운터 300/300', (await txt('task-content-counter')).replace(/\s/g, '') === '300/300', await txt('task-content-counter'));
  await setVal('task-content', H(300).normalize('NFD'));
  R.check('Q3-03', 'NFD 한글 300자 → 카운터 300/300(NFC 기준)', (await txt('task-content-counter')).replace(/\s/g, '') === '300/300', await txt('task-content-counter'));
  await setVal('task-content', H(301));
  const c301 = await txt('task-content-counter');
  // 업무명 빈 값 + 301자 → 화면 오류, 요청 없음
  await setVal('task-group', '자금'); await setVal('task-title', '');
  let posts = reqCount('POST', '/api/tasks');
  await ev(`${q('save-draft')}.click()`); await sleep(400);
  R.check('S3-12', '업무명 빈 값·301자 저장 → 필드 아래 한국어 오류(업무명·주요 내용), 요청 없음, 이동 없음', !(await ev(`${q('field-error-title')}.hidden`)) && /업무명/.test(await txt('field-error-title')) && /300자 이하/.test(await txt('field-error-content')) && reqCount('POST', '/api/tasks') === posts && (await hash()).startsWith('#/team/2/new'), `${c301} | ${await txt('field-error-title')} | ${await txt('field-error-content')}`);
  // 서버 검증 오류(개발자 도구로 다른 팀 그룹 주입)
  await ev(`(() => { const s=${q('task-group')}; const o=document.createElement('option'); o.value='IR'; o.textContent='IR'; s.append(o); })()`);
  await setVal('task-group', 'IR'); await setVal('task-title', '서버 오류 확인'); await setVal('task-content', '유지할 내용');
  posts = reqCount('POST', '/api/tasks');
  await ev(`${q('save-draft')}.click()`);
  await waitFor(`!${q('field-error-group_name')}.hidden`);
  const se = { err: await txt('field-error-group_name'), title: await getVal('task-title'), content: await getVal('task-content'), hash: await hash(), posted: reqCount('POST', '/api/tasks') - posts };
  R.check('S3-12/TK-53', '서버 400(group_name) → 그룹구분 아래 한국어 오류, 입력값 유지, 이동 없음', se.posted === 1 && /재무팀의 그룹/.test(se.err || '') && se.title === '서버 오류 확인' && se.content === '유지할 내용' && se.hash.startsWith('#/team/2/new'), JSON.stringify(se));
  await shot('1280_task_new_server_error');
  // 정상 저장
  await setVal('task-group', '자금'); await setVal('task-title', '11월 자금수지 점검'); await setVal('task-date', '2026-11-26'); await setVal('task-content', '첫 줄\n둘째 줄');
  posts = reqCount('POST', '/api/tasks');
  await ev(`${q('save-draft')}.click()`); // 3.5단계: '저장'(draft 기대) → '임시저장'
  const moved = await waitFor(`location.hash==='#/team/2?week=${RD}' && document.querySelector('[data-testid^="task-item-"]')`, 8000);
  const postBody = reqs.filter((r) => r.method === 'POST' && r.url.endsWith('/api/tasks')).pop()?.body || '';
  R.check('S3-02', '임시저장 → 팀 페이지(week=2026-11-27)로 이동, 요청 본문에 등록자·이름·이메일 없음', moved && reqCount('POST', '/api/tasks') - posts === 1 && !/created_by|display_name|email|status/.test(postBody), `${await hash()} | ${postBody}`);
  taskId = await ev(`document.querySelector('[data-testid^="task-item-"]').dataset.taskId`);
  const li = await ev(`(() => { const id=${JSON.stringify(taskId)}; const g=(t)=>(document.querySelector('[data-testid="'+t+'-'+id+'"]')||{}).textContent; const dot=document.querySelector('[data-testid="task-status-'+id+'"] .task-status__dot');
    return { inActual: !!document.querySelector('[data-testid="actual-list"] [data-testid="task-item-'+id+'"]'), status: g('task-status'), dataStatus: document.querySelector('[data-testid="task-status-'+id+'"]').dataset.status, dot: dot && getComputedStyle(dot).backgroundColor, group: g('task-group'), title: g('task-title'), date: g('task-date'), author: g('task-author') }; })()`);
  R.check('S3-02/TK-50', '목록: 주간 실적 영역, 회색 원·작성중, 자금, 업무명, 완료일 2026-11-26, 등록자 김재무', li.inActual && li.status.includes('작성중') && li.dataStatus === 'draft' && li.dot === 'rgb(156, 163, 175)' && li.group === '자금' && li.title === '11월 자금수지 점검' && li.date.includes('2026-11-26') && li.author.includes('김재무'), JSON.stringify(li));
  await checkHeader('S3-90/U02', '1280 #/team/2 목록');
  await shot('1280_team_list');

  // ================= 상세 =================
  await ev(`${q(`task-link-${taskId}`)}.click()`); await waitFor(q('task-detail'));
  const d1 = await ev(`(() => { const g=(t)=>(document.querySelector('[data-testid="'+t+'"]')||{}).textContent; return { hash: location.hash, team: g('task-detail-team'), week: g('task-detail-week'), kind: g('task-detail-kind'), group: g('task-detail-group'), name: g('task-detail-name'), date: g('task-detail-date'), content: (document.querySelector('[data-testid="task-detail-content"] .pre-wrap')||{}).innerText, status: g('task-detail-status'), author: g('task-detail-author'), created: g('task-detail-created-at'), updater: !!document.querySelector('[data-testid="task-detail-updater"]'), edit: !!document.querySelector('[data-testid="task-edit"]'), del: !!document.querySelector('[data-testid="task-delete"]') }; })()`);
  R.check('S3-51/TK-51', '상세: 팀·주차·구분·그룹·업무명·완료일·내용(줄바꿈)·작성중·원등록자 김재무·등록 시각, 수정자 없음, 수정·삭제 버튼', d1.hash === `#/task/${taskId}` && d1.team === '재무팀' && d1.week === '2026년 11월 27일(금) 보고' && d1.kind === '주간 실적' && d1.group === '자금' && d1.name === '11월 자금수지 점검' && d1.date === '2026-11-26' && d1.content === '첫 줄\n둘째 줄' && d1.status.includes('작성중') && d1.author === '김재무 · 재무팀' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d1.created) && !d1.updater && d1.edit && d1.del, JSON.stringify(d1));
  await checkHeader('S3-90/U02', '1280 #/task/:id');
  await shot('1280_task_detail');
  // 새로고침으로 직접 열기
  await reload(); await waitFor(q('task-detail'));
  await checkHeader('U02', '1280 #/task/:id 새로고침');

  // ================= 다른 계정(plan.member)이 수정 =================
  R.check('준비', 'plan.member 로그인', await uiLogin('plan.member'));
  await go(`${B}/#/task/${taskId}`); await waitFor(q('task-edit'));
  await ev(`${q('task-edit')}.click()`); await waitFor(q('task-form'));
  const ef = await ev(`(() => ({ hash: location.hash, groups: [...${q('task-group')}.options].map(o=>o.value).filter(Boolean), sel: ${q('task-group')}.value, title: ${q('task-title')}.value, author: ${q('task-author')}.value, meta: ${q('task-edit-meta')}.textContent, dl: ${q('task-date-label')}.textContent }))()`);
  R.check('S3-30', '수정 화면(기획팀원): 업무 팀(재무팀) 그룹, 기존 값, 등록자 칸 = 원등록자 이름만 김재무(2026-11-25 갱신), 메타 줄 원등록자 김재무 · 재무팀', ef.hash === `#/task/${taskId}/edit` && JSON.stringify(ef.groups) === '["자금","회계"]' && ef.sel === '자금' && ef.title === '11월 자금수지 점검' && ef.author === '김재무' && ef.meta.startsWith('원등록자 김재무 · 재무팀') && ef.dl === '완료일', JSON.stringify(ef));
  await checkHeader('S3-90/U02', '1280 #/task/:id/edit');
  await shot('1280_task_edit');
  await setVal('task-title', '박기획이 수정한 제목'); await setVal('task-content', '수정한\n내용');
  let patches = reqCount('PATCH', `/api/tasks/${taskId}`);
  await ev(`${q('save-draft')}.click()`);
  const back2 = await waitFor(`location.hash==='#/team/2?week=${RD}' && ${q(`task-item-${taskId}`)}`, 8000); // 3.5단계: 수정 성공 → 현황
  R.check('S3B-10(3.5 갱신)', '동료 수정 임시저장 → 업무의 팀·보고 주차 현황(#/team/2?week=2026-11-27)으로 복귀', back2, await hash());
  await go(`${B}/#/task/${taskId}`); await waitFor(q('task-detail-updater'));
  const d2 = await ev(`(() => { const g=(t)=>(document.querySelector('[data-testid="'+t+'"]')||{}).textContent; return { name: g('task-detail-name'), author: g('task-detail-author'), updater: g('task-detail-updater'), updAt: g('task-detail-updated-at') }; })()`);
  const pbody = reqs.filter((r) => r.method === 'PATCH').pop()?.body || '';
  R.check('S3-30/U01', '수정 임시저장 후 상세: 원등록자 김재무 · 재무팀 유지, 최종 수정자 박기획 · 기획팀, 수정 시각', reqCount('PATCH', `/api/tasks/${taskId}`) - patches === 1 && d2.name === '박기획이 수정한 제목' && d2.author === '김재무 · 재무팀' && d2.updater === '박기획 · 기획팀' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d2.updAt), JSON.stringify(d2));
  R.check('TK-12', 'PATCH 본문에 version 포함, 등록자·팀·주차·구분 미포함', /"version":1/.test(pbody) && !/created_by|team_id|report_date|kind|display_name/.test(pbody), pbody);
  await go(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-author-${taskId}`));
  R.check('S3-30', '목록 등록자는 여전히 김재무(이름만, 2026-11-25 갱신: \"등록자 김재무\")', (await txt(`task-author-${taskId}`)).trim() === '등록자 김재무' && (await txt(`task-title-${taskId}`)) === '박기획이 수정한 제목');

  // ================= 409 충돌 (plan.member 편집 중 fin.member가 API로 먼저 수정) =================
  await go(`${B}/#/task/${taskId}/edit`); await waitFor(q('task-form'));
  const finC = await apiLogin('fin.member');
  const cur = (await api('GET', `/api/tasks/${taskId}`, finC)).json;
  const ar = await api('PATCH', `/api/tasks/${taskId}`, finC, { version: cur.version, title: 'A가 먼저 저장한 제목', content: 'A 변경분' });
  await setVal('task-title', 'B가 입력 중인 제목');
  await ev(`${q('save-draft')}.click()`);
  await waitFor(`!${q('version-conflict')}.hidden`);
  const cf = { box: await txt('version-conflict'), title: await getVal('task-title'), hash: await hash() };
  R.check('S3-50/TK-33', '409 → "다른 사용자가 먼저 수정했습니다" 안내, 입력값은 덮어쓰지 않고 유지(안내 먼저)', ar.status === 200 && /다른 사용자가 먼저 수정했습니다/.test(cf.box || '') && cf.title === 'B가 입력 중인 제목' && cf.hash === `#/task/${taskId}/edit`, JSON.stringify(cf));
  await shot('1280_version_conflict');
  await ev(`${q('version-conflict-reload')}.click()`);
  await waitFor(`${q('task-title')}.value==='A가 먼저 저장한 제목'`);
  R.check('S3-50/TK-33', '다시 불러오기 → 최신 내용(A 변경분) 표시', (await getVal('task-title')) === 'A가 먼저 저장한 제목' && (await getVal('task-content')) === 'A 변경분' && (await ev(`${q('version-conflict')}.hidden`)));
  await setVal('task-title', 'B가 최신 기준으로 다시 수정');
  await ev(`${q('save-draft')}.click()`);
  await waitFor(`location.hash==='#/team/2?week=${RD}' && ${q(`task-item-${taskId}`)}`, 8000);
  const row3 = dbRow(Number(taskId));
  R.check('S3-51', '재저장 → 200, v4, updated_by 박기획, created_by 김재무', row3.version === 4 && row3.updated_by === U['plan.member'] && row3.created_by === U['fin.member'] && row3.title === 'B가 최신 기준으로 다시 수정', JSON.stringify({ v: row3.version, ub: row3.updated_by, cb: row3.created_by }));

  // ================= 삭제 대화 (fin.leader) =================
  const planTask = (await api('POST', '/api/tasks', finC, { team_id: 2, report_date: RD, kind: 'plan', group_name: '회계', title: '삭제 대상 계획', due_date: '2026-12-02' })).json;
  const keepTask = (await api('POST', '/api/tasks', finC, { team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: '남아야 할 계획' })).json;
  R.check('준비', 'fin.leader 로그인', await uiLogin('fin.leader'));
  await ev(`window.__confirmCalls=0; window.confirm=()=>{window.__confirmCalls++; return true;};`);
  await go(`${B}/#/task/${planTask.task_id}`); await waitFor(q('task-delete'));
  await ev(`window.__confirmCalls=0; window.confirm=()=>{window.__confirmCalls++; return true;};`);
  await ev(`${q('task-delete')}.click()`); await waitFor(`${q('delete-dialog')} && ${q('delete-dialog')}.open`);
  const dd = await ev(`(() => { const g=(t)=>(document.querySelector('[data-testid="'+t+'"]')||{}).textContent; const d=${q('delete-dialog')}; return { tag: d.tagName, open: d.open, modal: d.matches(':modal'), team: g('delete-target-team'), week: g('delete-target-week'), kind: g('delete-target-kind'), title: g('delete-target-title'), author: g('delete-target-author'), scope: g('delete-scope'), confirmCalls: window.__confirmCalls }; })()`);
  R.check('S3-40/TK-41·42', '화면 안 확인 대화(<dialog> 모달, confirm 미사용): 재무팀·2026년 11월 27일(금) 보고·차주 계획·업무명·등록자 김재무 · 재무팀·범위 "이 항목 1건, 코멘트 포함"', dd.tag === 'DIALOG' && dd.open && dd.modal && dd.team === '재무팀' && dd.week === '2026년 11월 27일(금) 보고' && dd.kind === '차주 계획' && dd.title === '삭제 대상 계획' && dd.author === '김재무 · 재무팀' && dd.scope.includes('이 항목 1건, 코멘트 포함') && dd.confirmCalls === 0 && dialogs.length === 0, JSON.stringify(dd));
  await checkHeader('S3-90/U02', '1280 삭제 확인 대화 열린 상태');
  await shot('1280_delete_dialog');
  let dels = reqCount('DELETE', '/api/tasks/');
  await ev(`${q('delete-cancel')}.click()`); await sleep(500);
  R.check('S3-41/TK-43', '취소 → DELETE 요청 없음, 대화 닫힘, 상세 유지, 항목 그대로', reqCount('DELETE', '/api/tasks/') === dels && !(await exists('delete-dialog')) && (await hash()) === `#/task/${planTask.task_id}` && (await exists('task-detail')) && dbRow(planTask.task_id).deleted_at === null);
  await ev(`${q('task-delete')}.click()`); await waitFor(`${q('delete-dialog')} && ${q('delete-dialog')}.open`);
  await ev(`${q('delete-confirm')}.click()`);
  await waitFor(`location.hash==='#/team/2?week=${RD}' && ${q(`task-item-${keepTask.task_id}`)}`, 8000);
  const afterDel = { hash: await hash(), gone: !(await exists(`task-item-${planTask.task_id}`)), keep: await exists(`task-item-${keepTask.task_id}`), flash: await txt('flash'), delReq: reqCount('DELETE', `/api/tasks/${planTask.task_id}?version=1`) };
  const drow = dbRow(planTask.task_id);
  R.check('S3-35/S3-42', '확인 → DELETE ?version=1 1건, 팀 페이지(해당 주차) 이동, 목록에서 제외, 다른 항목 유지', afterDel.delReq === 1 && afterDel.gone && afterDel.keep && afterDel.hash === `#/team/2?week=${RD}`, JSON.stringify(afterDel));
  R.check('S3-42', 'DB: deleted_by=fin.leader, deleted_at 기록, created_by 김재무 유지', drow.deleted_by === U['fin.leader'] && !!drow.deleted_at && drow.created_by === U['fin.member'], JSON.stringify({ db: drow.deleted_by, da: drow.deleted_at }));
  await go(`${B}/#/task/${planTask.task_id}`); await waitFor(q('task-not-found'));
  R.check('TK-14', '삭제된 항목 상세 주소 → "업무를 찾을 수 없습니다"', /업무를 찾을 수 없습니다/.test(await txt('task-not-found')));
  await checkHeader('U02', '1280 삭제 항목 상세(오류 화면)');

  // ================= XSS·줄바꿈 =================
  const xss = (await api('POST', '/api/tasks', finC, { team_id: 2, report_date: RD, kind: 'actual', group_name: '회계', title: '<img src=x onerror="window.__xss=1">제목<b>B</b>', content: '첫째 줄\n둘째 줄\n셋째 줄 <b>굵게</b><script>window.__xss=2</script><img src=x onerror="window.__xss=3">' })).json;
  await go(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-title-${xss.task_id}`)); await sleep(300);
  const xl = await ev(`(() => ({ t: ${q(`task-title-${xss.task_id}`)}.textContent, inj: document.querySelectorAll('main img, main b, main script').length, xss: window.__xss ?? null }))()`);
  R.check('S3-72/TK-52', '목록: 업무명 태그 글자 그대로, 요소 생성·실행 없음', xl.t === '<img src=x onerror="window.__xss=1">제목<b>B</b>' && xl.inj === 0 && xl.xss === null, JSON.stringify(xl));
  await go(`${B}/#/task/${xss.task_id}`); await waitFor(q('task-detail-content')); await sleep(300);
  const xd = await ev(`(() => { const c=document.querySelector('[data-testid="task-detail-content"] .pre-wrap'); return { lines: c.innerText.split('\\n'), ws: getComputedStyle(c).whiteSpace, inj: document.querySelectorAll('main img, main b, main script').length, xss: window.__xss ?? null, h1: ${q('task-detail-title')}.textContent }; })()`);
  R.check('S3-72', '상세: 줄바꿈 3줄 유지(pre-wrap), 태그 글자 그대로, 실행·서식 없음', xd.lines.length === 3 && xd.lines[2] === '셋째 줄 <b>굵게</b><script>window.__xss=2</script><img src=x onerror="window.__xss=3">' && xd.ws === 'pre-wrap' && xd.inj === 0 && xd.xss === null, JSON.stringify(xd));
  await shot('1280_xss_detail');
  // 삭제 대화에도 이스케이프
  await ev(`${q('task-delete')}.click()`); await waitFor(`${q('delete-dialog')} && ${q('delete-dialog')}.open`);
  R.check('S3-72', '삭제 대화 업무명도 텍스트로 표시', (await txt('delete-target-title')) === xss.title && (await ev(`document.querySelectorAll('dialog img, dialog b').length`)) === 0);
  await ev(`${q('delete-cancel')}.click()`); await sleep(200);

  // ================= CFO =================
  R.check('준비', 'cfo 로그인', await uiLogin('cfo'));
  await go(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-item-${taskId}`));
  const ct = { newA: await exists('task-new-link-actual'), newP: await exists('task-new-link-plan'), notice: await txt('task-readonly-notice') };
  R.check('S3-60', 'CFO 팀 페이지: 목록 보임, 작성 버튼 없음, 읽기 전용 안내', !ct.newA && !ct.newP && !!ct.notice, JSON.stringify(ct));
  await shot('1280_cfo_team');
  await go(`${B}/#/task/${taskId}`); await waitFor(q('task-detail'));
  R.check('S3-60', 'CFO 상세: 내용 보임, 수정·삭제 버튼 없음', !(await exists('task-edit')) && !(await exists('task-delete')) && (await txt('task-detail-author')) === '김재무 · 재무팀');
  let patchesBefore = reqCount('PATCH', '/api/tasks/'); let postsBefore = reqCount('POST', '/api/tasks');
  await go(`${B}/#/team/2/new?type=plan&week=${RD}`); await reload(); await waitFor(q('task-new-forbidden'));
  R.check('S3-63/P03', 'CFO 작성 경로 직접 열기(새로고침) → 권한 없음 안내, 양식·저장 버튼 없음', /권한이 없습니다/.test(await txt('task-new-forbidden')) && !(await exists('task-form')) && !(await exists('save-draft')) && !(await exists('save-confirm')));
  await checkHeader('U02', '1280 CFO 작성 권한 없음 화면');
  await shot('1280_cfo_new_forbidden');
  await go(`${B}/#/task/${taskId}/edit`); await reload(); await waitFor(q('task-edit-forbidden'));
  R.check('S3-63', 'CFO 수정 경로 직접 열기 → 권한 없음 안내, 양식 없음, 변경 요청 없음', /권한이 없습니다/.test(await txt('task-edit-forbidden')) && !(await exists('task-form')) && reqCount('PATCH', '/api/tasks/') === patchesBefore && reqCount('POST', '/api/tasks') === postsBefore);

  // ================= U02: 모든 경로 1280·1920 =================
  R.check('준비', 'fin.member 재로그인', await uiLogin('fin.member'));
  const routes = [['#/', 'home-view'], ['#/me', 'me-view'], ['#/team/2', 'team-view'], [`#/team/2/new?type=plan&week=${RD}`, 'task-form'], [`#/task/${taskId}`, 'task-detail'], [`#/task/${taskId}/edit`, 'task-form'], ['#/calendar/new?calendar=team-2&date=2026-11-25', 'event-new-view'], ['#/nope', 'not-found']];
  for (const [w, hgt] of [[1280, 900], [1920, 1080]]) {
    await viewport(w, hgt);
    if ((await ev(`fetch('/api/me').then(r=>r.status)`)) !== 200 || (await hash()).startsWith('#/login')) await uiLogin('fin.member');
    for (const [r, tid] of routes) {
      await go(`${B}/${r}`); await reload(); const okv = await waitFor(q(tid), 8000); await sleep(150);
      R.check('U02', `${w} ${r} 화면(${tid}) 실제 표시`, okv && (await hash()) === r, await hash());
      await checkHeader(w === 1280 ? 'U02' : 'S3-90/U02', `${w} ${r} 주소 입력·새로고침`);
    }
    await go(`${B}/#/task/${taskId}`); await waitFor(q('task-delete'));
    await ev(`${q('task-delete')}.click()`); await waitFor(`${q('delete-dialog')} && ${q('delete-dialog')}.open`);
    await checkHeader('S3-90', `${w} 삭제 대화`);
    if (w === 1920) await shot('1920_delete_dialog');
    await ev(`${q('delete-cancel')}.click()`); await sleep(150);
    if (w === 1920) {
      await go(`${B}/#/team/2?week=${RD}`); await waitFor(q(`task-item-${taskId}`)); await shot('1920_team');
      await go(`${B}/#/login`); await reload(); await waitFor(q('account-list')); await checkHeader('S3-90/U02', '1920 #/login'); await shot('1920_login');
    }
  }
  // ================= 360 모바일 =================
  await viewport(360, 760, true);
  await uiLogin('fin.member');
  for (const [r, tid, nm] of [['#/team/2', 'team-view', 'team'], [`#/task/${taskId}`, 'task-detail', 'task_detail'], [`#/team/2/new?type=plan&week=${RD}`, 'task-form', 'task_new'], [`#/task/${taskId}/edit`, 'task-form', 'task_edit'], ['#/', 'home-view', 'home'], ['#/login', 'account-list', 'login']]) {
    await go(`${B}/${r}`); await reload(); const okv = await waitFor(q(tid), 8000); await sleep(200);
    R.check('S3-91', `360 ${r} 화면(${tid}) 실제 표시`, okv && (await hash()) === r, await hash());
    const h = await checkHeader('S3-91/U02', `360 ${r}`);
    const m = { sw: h?.sw, vw: h?.vw, cut: h?.textCutPx };
    R.check('S3-91/HD-03', `360 ${r}: 가로 스크롤 없음, 배너 비율 왜곡 없이 문구 온전(높이 ≤160), 배너 = 콘텐츠 폭`, !!h && h.sw <= h.vw && h.textInside && h.distortion === 0 && h.bannerH <= 160.5 && Math.abs(h.bannerL - h.contentL) <= 1, JSON.stringify({ ...m, bannerW: h?.bannerR - h?.bannerL, bannerH: h?.bannerH }));
    await shot(`360_${nm}`, true);
  }
  await uiLogin('fin.member');
  await go(`${B}/#/task/${taskId}`); await waitFor(q('task-delete'));
  await ev(`${q('task-delete')}.click()`); await waitFor(`${q('delete-dialog')} && ${q('delete-dialog')}.open`);
  const dm = await ev(`(() => { const r=${q('delete-dialog')}.getBoundingClientRect(); return { l: r.left, r: r.right, vw: innerWidth, sw: document.documentElement.scrollWidth }; })()`);
  R.check('S3-91', '360 삭제 대화가 화면 안에 들어옴, 가로 스크롤 없음', dm.l >= 0 && dm.r <= dm.vw && dm.sw <= dm.vw, JSON.stringify(dm));
  await shot('360_delete_dialog');
  await ev(`${q('delete-cancel')}.click()`);

  // ================= 배너 원본 크기 캡처(눈으로 확인용) =================
  await viewport(1920, 1080, false, 2);
  await go(`${B}/#/login`); await reload(); await waitFor(q('account-list')); await sleep(300);
  const ir = await ev(`(() => { const r=${q('banner-img')}.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: ${q('banner-img')}.currentSrc }; })()`);
  const bc = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: ir.x, y: ir.y, width: ir.w, height: ir.h, scale: 1 } });
  fs.writeFileSync(path.join(OUT, 's3_banner_1920_dpr2.png'), Buffer.from(bc.data, 'base64')); shots.banner_1920_dpr2 = path.join(OUT, 's3_banner_1920_dpr2.png');
  // (4차) 앱 바 로고 삭제로 앱 바 캡처 대신 배너 오른쪽(사용자 칩·원익피앤이 사인) 캡처
  const hb = await ev(`(() => { const b=${q('banner')}.getBoundingClientRect(); return { x: Math.max(b.left, b.right - 700), y: b.top, w: Math.min(b.width, 700), h: b.height }; })()`);
  const ab = await cdp('Page.captureScreenshot', { format: 'png', clip: { ...{ x: hb.x, y: hb.y, width: hb.w, height: hb.h }, scale: 1 } });
  fs.writeFileSync(path.join(OUT, 's3_banner_right_chip.png'), Buffer.from(ab.data, 'base64')); shots.banner_right_chip = path.join(OUT, 's3_banner_right_chip.png');
  R.check('정보', `배너 캡처(DPR2, 1920) currentSrc=${ir.src.replace(B, '')}, ${Math.round(ir.w)}x${Math.round(ir.h)}`, true);
  await viewport(1280, 900);

  R.check('HD-04', `모든 경로·폭에서 배너 블록 동일(서명 ${sigs.size}종, 4차)`, sigs.size === 1, sigs.size > 1 ? [...sigs].map((s) => s.length).join(',') : '');
  R.check('정보', '브라우저 기본 alert/confirm 대화 발생 0', dialogs.length === 0, JSON.stringify(dialogs));
} catch (e) {
  R.check('실행', '스크립트 예외 없음', false, e.stack);
  try { await shot('error_state'); } catch { /* */ }
} finally {
  fs.writeFileSync(path.join(OUT, 's3_ui_shots.json'), JSON.stringify(shots, null, 2));
  try { await cdp('Browser.close'); } catch { /* */ }
  chrome.kill();
  await srv.stop();
  R.save('s3_ui_results.json');
}
