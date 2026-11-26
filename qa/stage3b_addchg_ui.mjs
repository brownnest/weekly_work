// 3.5단계 추가 변경(2026-11-25 사용자 요청) 독립 검증 (qa-reviewer). 실행: node qa/stage3b_addchg_ui.mjs
// 1) 팀 현황 상단 박스 순서: [팀 주간업무] → [그룹 ▾] → [보고일] → [이번 주 배지] | 오른쪽 [이전/이번/다음 주] [날짜로 이동]
//    데스크톱(1920·1440·1280) 한 줄, 좁은 화면(390·360·320) 겹침·넘침·가로 스크롤 없음. 기획·재무·준법팀.
// 2) 그룹 선택 시 실적·계획 양쪽 필터, 주소 group 유지.
// 3) 등록자 이름만: 작성·수정 화면 읽기 전용 값, 현황 목록 실적·계획 "등록자 김재무". 그룹 배지 유지. 상세·사용자 칩은 그대로.
// - 서버 PORT 3163, DB qa/out/s3b_add.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27). CDP 9363.
// - 가상 계정만 사용. 제품 코드는 수정하지 않는다. 결과 qa/out/s3b_add_results.json, 측정 qa/out/s3b_add_measure.json, 스크린샷 qa/out/s3b_add_*.png
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, meIsExpr, waitAsync } from './lib.mjs';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!CHROME) { console.log('브라우저 없음 — 미검증'); process.exit(2); }
const R = new Results();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROFILE = path.join(OUT, 'chrome-profile-s3b-add');
fs.rmSync(PROFILE, { recursive: true, force: true });
const CDP_PORT = 9363;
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
let seqNo = 0; const pending = new Map(); const reqs = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') reqs.push({ method: m.params.request.method, url: m.params.request.url, body: m.params.request.postData });
});
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seqNo; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const hash = () => ev('decodeURIComponent(location.hash)');
const shots = {};
async function shot(name, full = false) {
  const p = { format: 'png' };
  if (full) { const m = await cdp('Page.getLayoutMetrics'); p.captureBeyondViewport = true; p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
  const r = await cdp('Page.captureScreenshot', p);
  const f = path.join(OUT, `s3b_add_${name}.png`); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); shots[name] = `qa/out/s3b_add_${name}.png`; return f;
}
await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
const go = async (url) => { await cdp('Page.navigate', { url }); await sleep(300); };
const reload = async () => { await cdp('Page.reload', { ignoreCache: true }); await sleep(450); };
const viewport = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
await viewport(1280, 900);

const DB = path.join(OUT, 's3b_add.db');
rmDb(DB);
const srv = await startServer({ PORT: '3163', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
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
const ids = (type) => ev(`[...document.querySelectorAll('[data-testid="${type}-list"] [data-testid^="task-item-"]')].map(e=>Number(e.dataset.taskId))`);
const CUR = '2026-11-27';
const measure = {};
const r1 = (n) => Math.round(n * 10) / 10;

// 상단 박스 요소 사각형. 순서 키: 요청 순서 그대로.
const ORDER = ['title', 'groupLabel', 'group', 'label', 'badge', 'prev', 'cur', 'next', 'pickerLabel', 'picker'];
const BOX = `(() => { const $=(s)=>document.querySelector(s); const R=(e)=>{ if(!e) return null; const r=e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
  const nav=$('[data-testid="week-nav"]'); const ns=getComputedStyle(nav); const ctl=$('.week-nav__controls');
  const parts = { title: R($('[data-testid="team-title"]')), groupLabel: R($('label[for="group-filter"]')), group: R($('[data-testid="group-filter"]')),
    label: R($('[data-testid="week-label"]')), badge: R($('[data-testid="week-is-current"]')),
    prev: R($('[data-testid="week-prev"]')), cur: R($('[data-testid="week-current"]')), next: R($('[data-testid="week-next"]')),
    pickerLabel: R($('label[for="week-picker"]')), picker: R($('[data-testid="week-picker"]')) };
  const texts = { title: ($('[data-testid="team-title"]')||{}).textContent, groupLabel: ($('label[for="group-filter"]')||{}).textContent, groupSel: ($('[data-testid="group-filter"]')||{}).selectedOptions?.[0]?.textContent,
    label: ($('[data-testid="week-label"]')||{}).textContent, badge: ($('[data-testid="week-is-current"]')||{}).textContent, prev: ($('[data-testid="week-prev"]')||{}).textContent,
    cur: ($('[data-testid="week-current"]')||{}).textContent, next: ($('[data-testid="week-next"]')||{}).textContent, pickerLabel: ($('label[for="week-picker"]')||{}).textContent };
  return { vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, bsw: document.body.scrollWidth, nav: R(nav),
    navInnerR: nav.getBoundingClientRect().right - parseFloat(ns.paddingRight) - parseFloat(ns.borderRightWidth), navInnerL: nav.getBoundingClientRect().left + parseFloat(ns.paddingLeft) + parseFloat(ns.borderLeftWidth),
    controls: R(ctl), parts, texts }; })()`;
const inter = (a, b) => a && b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

try {
  // ================= 데이터 준비(API) =================
  const mk = async (o, who = 'fin.member') => (await api(who, 'POST', '/api/tasks', { team_id: 2, report_date: CUR, kind: 'actual', group_name: '자금', ...o })).json;
  const aF = await mk({ title: '실적-자금 A' });
  const aA = await mk({ group_name: '회계', title: '실적-회계 B', action: 'confirm' });
  const pF = await mk({ kind: 'plan', title: '계획-자금 C' });
  const pA = await mk({ kind: 'plan', group_name: '회계', title: '계획-회계 D', due_date: '2026-12-02', action: 'confirm' });
  const p1 = await mk({ team_id: 1, group_name: 'IR', title: '기획 IR 실적' }, 'plan.member');
  const c1 = await mk({ team_id: 3, group_name: '준법', title: '준법 점검 실적' }, 'law.member');
  R.check('준비', '가상 업무 등록(재무 4건, 기획 1건, 준법 1건)', [aF, aA, pF, pA, p1, c1].every((x) => x && x.task_id), [aF, aA, pF, pA, p1, c1].map((x) => x?.task_id ?? x?.error?.code).join(','));

  R.check('준비', 'fin.member 로그인', await uiLogin('fin.member'));

  // ================= ① 상단 박스 순서·한 줄 (데스크톱 3폭 × 3팀) =================
  for (const [w, h] of [[1920, 1080], [1440, 900], [1280, 800]]) {
    await viewport(w, h);
    for (const [tid, tname] of [[1, '기획팀'], [2, '재무팀'], [3, '준법팀']]) {
      await go(`${B}/#/team/${tid}?week=${CUR}`); await waitFor(`${q('week-nav')} && ${q('team-title')} && ${q('team-title')}.textContent.startsWith(${JSON.stringify(tname)}) && (${q('actual-section')})`); await sleep(250);
      const m = await ev(BOX); measure[`desk_${w}_team${tid}`] = m;
      const P = m.parts; const missing = ORDER.filter((k) => !P[k]);
      const xs = ORDER.map((k) => P[k] ? r1(P[k].l) : null);
      const inc = missing.length === 0 && ORDER.every((k, i) => i === 0 || P[ORDER[i - 1]].r <= P[k].l + 0.5);
      // 한 줄: 모든 요소의 세로 중심이 기준(이전 주 버튼) 세로 범위 안
      const mid = (x) => (x.t + x.b) / 2;
      const oneRow = missing.length === 0 && ORDER.every((k) => mid(P[k]) > P.prev.t && mid(P[k]) < P.prev.b);
      const rightAligned = !!m.controls && Math.abs(m.controls.r - m.navInnerR) <= 1.5 && P.badge && P.prev.l - P.badge.r > 8;
      const leftAligned = Math.abs(P.title.l - m.navInnerL) <= 1.5;
      const textsOk = m.texts.title === `${tname} 주간업무` && m.texts.groupLabel === '그룹' && m.texts.groupSel === '전체' && /^\d{4}년 \d{1,2}월 \d{1,2}일\([월화수목금토일]\) 보고$/.test(m.texts.label) && m.texts.badge === '이번 주' && m.texts.pickerLabel === '날짜로 이동';
      R.check('ADD-01', `${w} ${tname}: 왼쪽부터 제목→그룹 라벨→드롭다운→보고일→이번 주 배지→이전/이번/다음 주→날짜로 이동(x 증가), 한 줄, 조작 영역 오른쪽 끝 정렬, 제목 왼쪽 정렬, 문구, 높이 ${r1(m.nav.h)}px, 가로 스크롤 없음`,
        inc && oneRow && rightAligned && leftAligned && textsOk && m.sw <= m.vw, JSON.stringify({ h: r1(m.nav.h), xs, missing, oneRow, ctlR: m.controls && r1(m.controls.r), innerR: r1(m.navInnerR), gapBadgePrev: P.badge && P.prev && r1(P.prev.l - P.badge.r), texts: m.texts }));
      if (tid === 2) {
        const clip = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: m.nav.l, y: m.nav.t, width: m.nav.w, height: m.nav.h, scale: 1 } });
        fs.writeFileSync(path.join(OUT, `s3b_add_${w}_week_nav.png`), Buffer.from(clip.data, 'base64')); shots[`${w}_week_nav`] = `qa/out/s3b_add_${w}_week_nav.png`;
        await shot(`${w}_team2`);
      } else if (w === 1280) await shot(`1280_team${tid}`);
    }
  }
  // 이번 주가 아닌 주(배지 없음)에서도 순서 유지 (1280 재무팀, 다음 주)
  await viewport(1280, 800); await go(`${B}/#/team/2?week=2026-12-04`); await waitFor(`${q('week-nav')} && ${q('week-label')} && ${q('week-label')}.textContent.includes('12월 4일')`); await sleep(200);
  { const m = await ev(BOX); const P = m.parts; const K = ORDER.filter((k) => k !== 'badge'); const mid = (x) => (x.t + x.b) / 2;
    R.check('ADD-01', '1280 재무팀 다음 주(배지 없음): 배지 없이 같은 순서·한 줄', !P.badge && K.every((k, i) => P[k] && (i === 0 || P[K[i - 1]].r <= P[k].l + 0.5)) && K.every((k) => mid(P[k]) > P.prev.t && mid(P[k]) < P.prev.b), JSON.stringify({ h: r1(m.nav.h), xs: K.map((k) => P[k] && r1(P[k].l)) })); }

  // 좁은 화면(390·360·320) × 3팀
  for (const [w, h] of [[390, 844], [360, 760], [320, 640]]) {
    await viewport(w, h, true);
    for (const [tid, tname] of [[1, '기획팀'], [2, '재무팀'], [3, '준법팀']]) {
      await go(`${B}/#/team/${tid}?week=${CUR}`); await waitFor(`${q('week-nav')} && ${q('team-title')} && ${q('team-title')}.textContent.startsWith(${JSON.stringify(tname)}) && (${q('actual-section')})`); await sleep(250);
      const m = await ev(BOX); measure[`mobile_${w}_team${tid}`] = m;
      const keys = ORDER.filter((k) => m.parts[k]);
      const overlaps = [];
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (inter(m.parts[keys[i]], m.parts[keys[j]])) overlaps.push(`${keys[i]}×${keys[j]}`);
      const outside = keys.filter((k) => m.parts[k].l < m.nav.l - 0.5 || m.parts[k].r > m.nav.r + 0.5 || m.parts[k].r > m.vw + 0.5 || m.parts[k].t < m.nav.t - 0.5 || m.parts[k].b > m.nav.b + 0.5);
      // 읽기 순서: 위→아래, 같은 줄이면 왼쪽→오른쪽
      const before = (a, b) => (a.b <= b.t + 0.5) || (Math.abs((a.t + a.b) / 2 - (b.t + b.b) / 2) < Math.min(a.h, b.h) / 2 && a.r <= b.l + 0.5);
      const readOrder = keys.every((k, i) => i === 0 || before(m.parts[keys[i - 1]], m.parts[k]));
      R.check('ADD-02', `${w} ${tname} 모바일: 요소 겹침 없음, 박스·화면 밖 넘침 없음, 가로 스크롤 없음(${m.sw}/${m.vw}), 읽기 순서 유지, 높이 ${r1(m.nav.h)}px`,
        keys.length === ORDER.length && overlaps.length === 0 && outside.length === 0 && m.sw <= m.vw && m.bsw <= m.vw && readOrder, JSON.stringify({ overlaps, outside, readOrder, h: r1(m.nav.h), rows: keys.map((k) => `${k}@${r1(m.parts[k].t)},${r1(m.parts[k].l)}`) }));
      if (tid === 2) await shot(`${w}_team2`, true);
    }
  }

  // ================= ② 그룹 필터 양쪽 적용 (1280 재무팀) =================
  await viewport(1280, 900);
  await go(`${B}/#/team/2?week=${CUR}`); await waitFor(`${q('group-filter')} && ${q(`task-item-${aF.task_id}`)}`);
  const st = async () => ({ hash: await hash(), sel: await getVal('group-filter'), actual: await ids('actual'), plan: await ids('plan') });
  let s = await st();
  R.check('ADD-10', '재무팀 전체: 실적 2·계획 2, 주소 group 없음', s.sel === '' && same(s.actual, [aF.task_id, aA.task_id]) && same(s.plan, [pF.task_id, pA.task_id]) && !s.hash.includes('group='), JSON.stringify(s));
  const getCount = () => reqs.filter((r) => r.method === 'GET' && r.url.includes('/weekly')).length;
  const g0 = getCount();
  await setVal('group-filter', '회계'); await sleep(200); s = await st();
  R.check('ADD-10', '회계: 실적·계획 모두 회계만, 주소 group=회계(주차 유지)', s.hash === `#/team/2?week=${CUR}&group=회계` && same(s.actual, [aA.task_id]) && same(s.plan, [pA.task_id]), JSON.stringify(s));
  await shot('1280_filter_acct');
  await setVal('group-filter', '자금'); await sleep(200); s = await st();
  R.check('ADD-10', '자금: 실적·계획 모두 자금만, 주소 group=자금', s.hash === `#/team/2?week=${CUR}&group=자금` && same(s.actual, [aF.task_id]) && same(s.plan, [pF.task_id]), JSON.stringify(s));
  await shot('1280_filter_fund');
  const links = await ev(`({ prev: decodeURIComponent(${q('week-prev')}.getAttribute('href')), cur: decodeURIComponent(${q('week-current')}.getAttribute('href')), next: decodeURIComponent(${q('week-next')}.getAttribute('href')) })`);
  R.check('ADD-10', '주차 이동 링크에 group=자금 유지, 그룹 변경 시 서버 재요청 없음', links.prev.includes('group=자금') && links.cur.includes('group=자금') && links.next.includes('group=자금') && getCount() === g0, JSON.stringify({ links, weeklyGets: getCount() - g0 }));
  await reload(); await waitFor(`${q('group-filter')} && ${q(`task-item-${aF.task_id}`)}`); s = await st();
  R.check('ADD-10', '새로고침 후에도 group=자금 유지·양쪽 필터', s.sel === '자금' && same(s.actual, [aF.task_id]) && same(s.plan, [pF.task_id]) && s.hash.includes('group=자금'), JSON.stringify(s));
  await setVal('group-filter', ''); await sleep(150);

  // ================= ③ 등록자 이름만 =================
  // 목록(기존 업무): 실적·계획 모두 "등록자 김재무", 그룹 배지 유지
  await go(`${B}/#/team/2?week=${CUR}`); await waitFor(q(`task-item-${pA.task_id}`));
  const rowOf = (id) => ev(`(() => { const g=(t)=>{ const e=document.querySelector('[data-testid="'+t+'"]'); return e ? e.textContent.trim() : null; };
    return { author: g('task-author-${id}'), group: g('task-group-${id}'), date: g('task-date-${id}'), meta: (document.querySelector('[data-testid="task-item-${id}"] .task-row__meta')||{}).children ? [...document.querySelector('[data-testid="task-item-${id}"] .task-row__meta').children].map(e=>e.textContent.trim()).join(' ') : null,
      aria: (document.querySelector('[data-testid="task-link-${id}"]')||{}).getAttribute?.('aria-label'), inItem: (document.querySelector('[data-testid="task-item-${id}"]')||{}).innerText?.includes('재무팀') }; })()`);
  const ra = await rowOf(aF.task_id); const rp = await rowOf(pA.task_id);
  R.check('ADD-20', '현황 실적: "완료일 미정 · 등록자 김재무", 팀명 없음, 그룹 배지 자금', ra.author === '등록자 김재무' && ra.meta === '완료일 미정 · 등록자 김재무' && ra.group === '자금' && !ra.inItem && /등록자 김재무$/.test(ra.aria), JSON.stringify(ra));
  R.check('ADD-20', '현황 계획: "예정일 2026-12-02 · 등록자 김재무", 팀명 없음, 그룹 배지 회계', rp.author === '등록자 김재무' && rp.meta === '예정일 2026-12-02 · 등록자 김재무' && rp.group === '회계' && !rp.inItem, JSON.stringify(rp));
  const teamText = await ev(`document.querySelector('[data-testid="week-areas"], .week-areas').innerText`);
  R.check('ADD-20', '실적·계획 카드 어디에도 "김재무 · 재무팀" 표기 없음', !teamText.includes('· 재무팀'), teamText.slice(0, 300));

  // 작성 화면(실적) → 임시저장
  const created = {};
  for (const [type, action, title] of [['actual', 'draft', '추가검증 실적 임시저장'], ['actual', 'confirm', '추가검증 실적 저장'], ['plan', 'draft', '추가검증 계획 임시저장'], ['plan', 'confirm', '추가검증 계획 저장']]) {
    await go(`${B}/#/team/2/new?type=${type}&week=${CUR}`); await waitFor(q('task-form'));
    const author = await getVal('task-author');
    const ro = await ev(`${q('task-author')}.readOnly`);
    await setVal('task-group', '회계'); await setVal('task-title', title);
    if (type === 'plan') await setVal('task-date', '2026-12-03');
    const before = reqs.length;
    await ev(`${q(action === 'draft' ? 'save-draft' : 'save-confirm')}.click()`);
    const back = await waitFor(`location.hash.startsWith('#/team/2') && [...document.querySelectorAll('[data-testid^="task-title-"]')].some(e=>e.textContent===${JSON.stringify(title)})`, 8000);
    const post = reqs.slice(before).find((r) => r.method === 'POST' && r.url.endsWith('/api/tasks'));
    const id = await ev(`Number([...document.querySelectorAll('[data-testid^="task-title-"]')].find(e=>e.textContent===${JSON.stringify(title)})?.dataset.testid.replace('task-title-',''))`);
    created[`${type}_${action}`] = id;
    const row = id ? await rowOf(id) : null; const db = id ? dbRow(id) : null;
    const expMeta = type === 'actual' ? '완료일 미정 · 등록자 김재무' : '예정일 2026-12-03 · 등록자 김재무';
    R.check('ADD-21', `작성(${type === 'actual' ? '주간 실적' : '차주 계획'}) 등록자 값 "김재무"(읽기 전용) → ${action === 'draft' ? '임시저장' : '저장'} → 목록 "${expMeta}", 그룹 배지 회계, DB 상태 ${action === 'draft' ? 'draft' : 'confirmed'}·created_by 본인, 요청 본문에 등록자 없음`,
      author === '김재무' && ro && back && row && row.meta === expMeta && row.group === '회계' && !row.inItem && db && db.created_by === U['fin.member'] && db.status === (action === 'draft' ? 'draft' : 'confirmed') && post && !/created_by|display_name|김재무/.test(post.body || ''),
      JSON.stringify({ author, ro, back, hash: await hash(), row, status: db?.status, created_by: db?.created_by, body: post?.body }));
    if (action === 'confirm') await shot(`1280_after_${type}_confirm`);
  }
  await shot('1280_list_names', true);

  // 수정 화면: 원등록자 본인, 동료(fin.member2) — 실적·계획 모두 등록자 칸 이름만
  for (const who of ['fin.member', 'fin.member2']) {
    if (who !== 'fin.member') R.check('준비', `${who} 로그인`, await uiLogin(who));
    for (const [kind, id] of [['실적', created.actual_confirm], ['계획', created.plan_confirm]]) {
      await go(`${B}/#/task/${id}/edit`); await waitFor(`${q('task-form')} && ${q('task-author')}.value`);
      const f = await ev(`({ author: ${q('task-author')}.value, ro: ${q('task-author')}.readOnly, meta: (${q('task-edit-meta')}||{}).textContent })`);
      R.check('ADD-22', `${who} ${kind} 수정 화면 등록자 칸 "김재무"(읽기 전용)`, f.author === '김재무' && f.ro, JSON.stringify(f));
      if (who === 'fin.member2' && kind === '실적') await shot('1280_edit_peer');
    }
  }
  // 수정 후 임시저장(동료) → 목록 등록자 그대로 이름만
  await go(`${B}/#/task/${created.actual_confirm}/edit`); await waitFor(q('task-form'));
  await setVal('task-title', '추가검증 실적 저장(동료 수정)'); await ev(`${q('save-draft')}.click()`);
  await waitFor(`location.hash.startsWith('#/team/2') && ${q(`task-author-${created.actual_confirm}`)}`, 8000);
  const rEdit = await rowOf(created.actual_confirm);
  R.check('ADD-22', '동료 수정·임시저장 후 목록 등록자 "등록자 김재무"(원등록자 유지, 이름만)', rEdit.author === '등록자 김재무' && dbRow(created.actual_confirm).created_by === U['fin.member'], JSON.stringify(rEdit));

  // 상세·사용자 칩은 그대로
  R.check('준비', 'fin.member 재로그인', await uiLogin('fin.member'));
  for (const [kind, id] of [['실적', created.actual_confirm], ['계획', created.plan_confirm]]) {
    await go(`${B}/#/task/${id}`); await waitFor(q('task-detail-author'));
    const d = await txt('task-detail-author');
    R.check('ADD-23', `${kind} 상세 등록자 "김재무 · 재무팀" 유지`, d === '김재무 · 재무팀', d);
  }
  await shot('1280_detail');
  // 4단계 G6 갱신: 배너 사용자 칩 제거 → 칩 없음, 소속·역할은 #/me 본문에서 그대로
  const chip = await ev(`({ any: !!document.querySelector('[data-testid^="header-user"]'), text: document.querySelector('header.site-header').innerText.trim() })`);
  await go(`${B}/#/me`); await waitFor(q('me-view'));
  const meView = { name: await txt('current-user-name'), org: await txt('current-user-org'), role: await txt('current-user-role') };
  R.check('ADD-23/G6', '배너 사용자 칩 없음(G6), #/me 본문 이름·소속(재무팀)·역할 그대로', !chip.any && chip.text === '' && meView.name === '김재무' && meView.org === '재무팀' && !!meView.role, JSON.stringify({ chip, meView }));
  const me = (await api('fin.member', 'GET', '/api/me')).json;
  R.check('ADD-23', 'API /api/me 소속 데이터 그대로(재무팀)', JSON.stringify(me).includes('재무팀'), JSON.stringify(me).slice(0, 200));
} catch (err) {
  R.check('예외', '스크립트 중단', false, String(err?.stack || err));
} finally {
  fs.writeFileSync(path.join(OUT, 's3b_add_measure.json'), JSON.stringify({ measure, shots }, null, 2));
  R.save('s3b_add_results.json');
  await srv.stop();
  try { ws.close(); } catch { /* */ }
  chrome.kill();
}
