// 화면 배치 개선(4차) 독립 검증 (qa-reviewer). 3.5단계 갱신(2026-11-25): 왼쪽 '홈' 링크 삭제 → 홈 이동은 배너 링크, 작성 저장 버튼 task-save → save-draft/save-confirm. 재검증(1차): D-4 화이트보드·한 줄 칩 검사, D-2·D-3 오류 화면 새로 열기 검사, 배너 오른쪽 확대 캡처 추가. headless Chrome + CDP. 제품 코드는 수정하지 않는다.
// 2026-11-26 갱신(qa-reviewer, 6단계): #/calendar/event/1 화면 testid event-detail-placeholder → event-not-found(6단계에서 실제 상세로 바뀌어 빈 DB는 없는 일정 안내).
//
// 사용법:
//   node qa/layout_after_check.mjs                      # 자체 서버(PORT 3152, 새 DB, FAKE_NOW 2026-11-24) — 조회 + 동작(등록 1건 포함)
//   node qa/layout_after_check.mjs --base http://127.0.0.1:3000 --readonly --prefix layout_after_srv3000
//                                                       # 이미 떠 있는 서버 — 로그인·조회만(업무 생성·수정 없음)
// 출력: qa/out/<prefix>_check.json, 스크린샷 qa/out/<prefix>_<폭>_<화면>.png
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, meIsExpr, waitAsync } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const flag = (n) => args.includes(`--${n}`);
const READONLY = flag('readonly');
const PREFIX = opt('prefix', 'layout_after');
const CDP_PORT = Number(opt('cdp', '9352'));
const WEEK = '2026-11-27';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = new Results();

let srv = null; let B = opt('base', null);
if (!B) {
  const DB = path.join(OUT, `${PREFIX}_check.db`); rmDb(DB);
  srv = await startServer({ PORT: opt('port', '3152'), HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
  B = srv.base;
}
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a]));

// 측정용 업무(자체 서버에서만)
if (!READONLY) {
  const cookie = `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U['fin.member'].user_id } })).setCookies)}`;
  for (const it of [
    { kind: 'actual', group_name: '자금', title: '11월 자금수지 점검', due_date: '2026-11-25', content: '일별 입출금 대사' },
    { kind: 'actual', group_name: '회계', title: '2026년 4분기 연결재무제표 작성을 위한 해외 종속법인 내부거래 대사 및 미실현손익 제거 검토(측정용 긴 업무명)', due_date: '2026-11-26' },
    { kind: 'plan', group_name: '자금', title: '12월 자금계획 수립', due_date: '2026-12-02' },
  ]) await raw(B, 'POST', '/api/tasks', { headers: { cookie }, body: { team_id: 2, report_date: WEEK, ...it } });
}

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const PROFILE = path.join(OUT, `chrome-profile-${PREFIX}-check`);
fs.rmSync(PROFILE, { recursive: true, force: true });
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 75 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch { /* */ } if (!wsUrl) await sleep(200); }
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 120)); return r.result.value; };
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const txt = (tid) => ev(`(${q(tid)}||{}).textContent ?? null`);
const hash = () => ev('location.hash');
const setVal = (tid, v) => ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
const reqs = [];
cdp('Page.enable'); cdp('Runtime.enable'); await cdp('Network.enable');
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/')) reqs.push({ method: m.params.request.method, url: m.params.request.url }); });
const shots = [];
const shot = async (name, full = true) => {
  const p = { format: 'png' };
  if (full) { const m = await cdp('Page.getLayoutMetrics'); p.captureBeyondViewport = true; p.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 }; }
  const file = path.join(OUT, `${PREFIX}_${name}.png`); fs.writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot', p)).data, 'base64'));
  shots.push(`qa/out/${PREFIX}_${name}.png`);
};
const setVp = async (w, h, mobile = false) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
const go = async (h) => { await cdp('Page.navigate', { url: `${B}/${h}` }); await sleep(350); };
const imgsReady = `(() => { const a=${q('banner-img')}; const s=${q('banner-scene')}; return a && a.complete && (!s || s.complete || getComputedStyle(s).display==='none'); })()`;

// ---- 배너 원본 이미지 안 문구 영역(잉크 픽셀) 경계: canvas로 직접 측정 ----
await setVp(1280, 800); await go('#/login'); await waitFor(`${q('account-list')} && ${imgsReady}`);
const INK = await ev(`(async () => {
  const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const im = await load('/img/banner-wide.jpg'); const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, Math.min(1400, c.width), c.height).data; const W = Math.min(1400, c.width);
  let l = 1e9, r = -1, t = 1e9, b = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < W; x++) { const k = (y * W + x) * 4, R = d[k], G = d[k+1], B = d[k+2];
    const blue = B > 170 && R < 110 && B - R > 90; const green = G > 140 && R < 160 && B < 120 && G - B > 50; const orange = R > 200 && G > 110 && G < 200 && B < 130 && R - B > 100; const dark = R + G + B < 200;
    if (blue || green || orange || dark) { if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; } }
  return { natW: c.width, natH: c.height, l, r, t, b };
})()`);
R.check('측정', `banner-wide.jpg 문구 잉크 영역(원본 좌표) = x ${INK.l}~${INK.r}, y ${INK.t}~${INK.b} / ${INK.natW}x${INK.natH}`, INK.r > 0, JSON.stringify(INK));
// 배너 장면 속 (지금은 지워진) 기둥 사인 자리·화이트보드(장면 1x 좌표, banner-scene@2x 육안 확인값 ÷2)
const SIGN = { l: 352, r: 422, t: 0, b: 53 }; const BOARD = { l: 452, r: 556, t: 0, b: 160 };

const PROBE = `(() => {
  const r2 = (n) => Math.round(n * 10) / 10;
  const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); if (!r.width && !r.height) return null; return { l: r2(r.left), r: r2(r.right), t: r2(r.top + scrollY), b: r2(r.bottom + scrollY), w: r2(r.width), h: r2(r.height) }; };
  const $ = (s) => document.querySelector(s);
  const vw = document.documentElement.clientWidth;
  const banner = $('[data-testid="banner"]'), img = $('[data-testid="banner-img"]'), scene = $('[data-testid="banner-scene"]');
  const chip = $('[data-testid="header-user-link"]') || $('[data-testid="header-user-none"]') || $('[data-testid^="header-user"]'); // 4단계 G6: 없어야 함
  const main = $('#main'); const ms = getComputedStyle(main);
  const pos = (cs, el, boxW, boxH, natW, natH) => { // object-fit cover/contain/none 렌더 위치 계산
    const fit = cs.objectFit; let s = 1; if (fit === 'cover') s = Math.max(boxW / natW, boxH / natH); else if (fit === 'contain') s = Math.min(boxW / natW, boxH / natH); else if (fit === 'fill') return { fit, sx: boxW / natW, sy: boxH / natH, ox: 0, oy: 0 };
    const [px, py] = cs.objectPosition.split(' ').map((v, i) => v.endsWith('%') ? (parseFloat(v) / 100) * ((i ? boxH : boxW) - (i ? natH : natW) * s) : parseFloat(v));
    return { fit, sx: s, sy: s, ox: px, oy: py };
  };
  const out = { vw, sw: document.documentElement.scrollWidth, hScroll: document.documentElement.scrollWidth > vw || document.body.scrollWidth > vw, title: document.title, hash: location.hash };
  const bR = R(banner), iR = R(img), sR = scene && getComputedStyle(scene).display !== 'none' ? R(scene) : null;
  out.banner = bR; out.img = iR && { ...iR, src: img.currentSrc.replace(location.origin, ''), nat: img.naturalWidth + 'x' + img.naturalHeight, fit: getComputedStyle(img).objectFit, op: getComputedStyle(img).objectPosition, alt: img.alt };
  if (iR) { const p = pos(getComputedStyle(img), img, iR.w, iR.h, img.naturalWidth, img.naturalHeight); out.imgRender = { ...p, ratioDistort: r2(Math.abs(p.sx / p.sy - 1) * 1000) / 1000 }; }
  out.scene = sR && { ...sR, nat: scene.naturalWidth + 'x' + scene.naturalHeight, fit: getComputedStyle(scene).objectFit, op: getComputedStyle(scene).objectPosition, mask: getComputedStyle(scene).maskImage || getComputedStyle(scene).webkitMaskImage };
  if (sR) { const p = pos(getComputedStyle(scene), scene, sR.w, sR.h, scene.naturalWidth, scene.naturalHeight); out.sceneRender = { ...p, ratioDistort: r2(Math.abs(p.sx / p.sy - 1) * 1000) / 1000 }; }
  out.chip = R(chip); out.chipText = chip ? chip.innerText.replace(/\\s+/g, ' ').trim() : null;
  const padL = parseFloat(ms.paddingLeft), padR = parseFloat(ms.paddingRight); const mR = R(main);
  out.content = mR && { l: r2(mR.l + padL), r: r2(mR.r - padR), gapL: r2(mR.l + padL), gapR: r2(vw - mR.r + padR), gapLPct: r2((mR.l + padL) / vw * 100), gapRPct: r2((vw - mR.r + padR) / vw * 100) };
  out.homeLink = R($('[data-testid="home-link"]')); out.homeLinkText = ($('[data-testid="home-link"]') || {}).textContent || null;
  out.teamNav = R($('[data-testid="team-nav"]'));
  out.actual = R($('[data-testid="actual-section"]')); out.plan = R($('[data-testid="plan-section"]')); out.weekNav = R($('[data-testid="week-nav"]'));
  out.legacy = { coreValues: !!$('[data-testid="core-values-header"], .core-values'), brandLogo: !!$('[data-testid="brand-logo"], .app-bar__logo, .app-bar img'), appBar: !!$('.app-bar'), brandCompany: !!$('[data-testid="brand-company"]'), bannerBg: !!$('.banner__bg'), wonikLogoImg: [...document.images].some((i) => /wonik-logo/.test(i.src)), headerCvText: /자유|소통|행복/.test(document.querySelector('header')?.innerText || '') };
  // 헤더 아래 첫 본문 요소까지 거리(빈 줄 여부)
  const first = [...main.querySelectorAll('.card, section, nav, form')].filter((e) => e.offsetHeight > 0).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
  out.firstTop = first ? r2(first.getBoundingClientRect().top + scrollY) : null;
  return out;
})()`;

const inter = (a, b) => a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const analyze = (m) => {
  const a = { ...m };
  if (m.img && m.imgRender) {
    const p = m.imgRender; const x0 = m.img.l + p.ox, y0 = m.img.t + p.oy;
    a.text = { l: Math.round((x0 + INK.l * p.sx) * 10) / 10, r: Math.round((x0 + INK.r * p.sx) * 10) / 10, t: Math.round((y0 + INK.t * p.sy) * 10) / 10, b: Math.round((y0 + INK.b * p.sy) * 10) / 10 };
    a.textInside = a.text.l >= m.banner.l - 0.5 && a.text.r <= m.banner.r + 0.5 && a.text.t >= m.banner.t - 0.5 && a.text.b <= m.banner.b + 0.5;
    a.textCutPx = Math.max(0, Math.round((a.text.r - m.banner.r) * 10) / 10);
  }
  if (m.scene && m.sceneRender) {
    const p = m.sceneRender; const x0 = m.scene.l + p.ox, y0 = m.scene.t + p.oy;
    const map = (z) => ({ l: Math.max(m.scene.l, x0 + z.l * p.sx), r: Math.min(m.scene.r, x0 + z.r * p.sx), t: y0 + z.t * p.sy, b: y0 + z.b * p.sy });
    a.sign = map(SIGN); a.board = map(BOARD);
    a.signFullyShown = a.sign.l >= m.scene.l + 64 - 0.5 && a.sign.r <= m.scene.r;
    a.chipOverSign = inter(m.chip, a.sign); a.chipOverBoard = inter(m.chip, a.board);
    a.sceneOverText = a.text ? m.scene.l < a.text.r : null; // 마스크로 흐려지는 시작점이 문구 오른쪽보다 왼쪽인지
    a.sharpW = Math.round((m.scene.w - 64) * 10) / 10; // 마스크 페이드 64px 제외
  }
  a.chipOverText = a.text ? inter(m.chip, a.text) : null;
  a.cardsRatio = m.actual && m.plan ? Math.round(m.actual.w / m.plan.w * 1000) / 1000 : null;
  a.sideBySide = m.actual && m.plan ? Math.abs(m.actual.t - m.plan.t) < 2 : null;
  a.weekAlign = m.actual && m.plan && m.weekNav ? { dL: Math.round((m.weekNav.l - m.actual.l) * 10) / 10, dR: Math.round((m.plan.r - m.weekNav.r) * 10) / 10 } : null;
  a.bannerVsContent = m.banner && m.content ? { dL: Math.round((m.banner.l - m.content.l) * 10) / 10, dR: Math.round((m.content.r - m.banner.r) * 10) / 10 } : null;
  return a;
};
const results = { prefix: PREFIX, base: B, readonly: READONLY, ink: INK, probes: {}, actions: {} };
const probe = async (key) => { const m = analyze(await ev(PROBE)); results.probes[key] = m; return m; };

const uiLogin = async (local) => { // (G6 갱신)
  await go('#/login'); await waitFor(q('account-list'));
  await ev(`${q(`account-select-${U[local].user_id}`)}.click()`);
  // 4단계 G6: 사용자 칩 제거 → /api/me 이름으로 로그인 완료 판정
  return (await waitFor(q('home-view'), 8000)) && waitAsync(ev, meIsExpr(U[local].display_name), 8000);
};

try {
  // ================= 1. 로그인 화면(미로그인) =================
  for (const [w, h, mob] of [[1920, 1080], [1280, 800], [390, 844, true], [320, 640, true]]) {
    await cdp('Network.clearBrowserCookies'); await setVp(w, h, mob); await go('#/login'); await waitFor(`${q('account-list')} && ${imgsReady}`); await sleep(200);
    const m = await probe(`login_${w}`); await shot(`${w}_login`);
    R.check('S2-60/64', `${w} #/login: 배너 최상단·문구 온전·띠/로고 없음·가로 스크롤 없음`, m.banner?.t < 1 && m.textInside && !m.hScroll && !Object.values(m.legacy).some(Boolean), `banner ${m.banner?.w}x${m.banner?.h} text ${m.text?.l}~${m.text?.r} (cut ${m.textCutPx}) legacy ${JSON.stringify(m.legacy)}`);
  }

  // ================= 2. 로그인 후 화면 — 폭별 =================
  await setVp(1280, 800); R.check('준비', 'fin.member UI 로그인', await uiLogin('fin.member'));
  const TEAM = `#/team/2?week=${WEEK}`;
  const WIDTHS = [[2560, 1440], [1920, 1080], [1440, 900], [1280, 800], [1024, 768], [768, 1024, true], [390, 844, true], [360, 740, true], [320, 640, true], [280, 600, true]];
  for (const [w, h, mob] of WIDTHS) {
    await setVp(w, h, mob); await go(TEAM); await waitFor(`${q('actual-section')} && ${q('plan-section')} && ${imgsReady}`); await sleep(250);
    const m = await probe(`team_${w}`); await shot(`${w}_team`);
    const desk = w >= 1280;
    R.check('HD-05/S2-64', `${w} 팀: 배너 높이 ${desk ? '160' : '≤160'}px(${m.banner?.h}), 비율 왜곡 없음(fit ${m.img?.fit}, ${m.imgRender?.ratioDistort}), 문구 온전(오른쪽 끝 ${m.text?.r} ≤ 배너 ${m.banner?.r}, 잘림 ${m.textCutPx}px)`,
      (desk ? Math.abs(m.banner.h - 160) <= 1 : m.banner.h <= 160) && m.img.fit !== 'fill' && m.imgRender.ratioDistort === 0 && (!m.sceneRender || m.sceneRender.ratioDistort === 0) && m.textInside);
    R.check('HD-05', `${w} 팀: 배너가 콘텐츠 영역 왼쪽~오른쪽 끝(차이 L ${m.bannerVsContent?.dL} R ${m.bannerVsContent?.dR})`, Math.abs(m.bannerVsContent.dL) <= 1 && Math.abs(m.bannerVsContent.dR) <= 1);
    // 4단계 G6 갱신: 배너 사용자 칩 제거 → 칩 없음, 배너 이미지가 배너 폭을 다 채움(빈 자리 없음), 장면은 오른쪽 끝에 붙음
    const gapImg = m.img && m.banner ? Math.max(Math.abs(m.img.l - m.banner.l), Math.abs(m.banner.r - m.img.r)) : 99;
    const gapScene = m.scene && m.banner ? Math.abs(m.banner.r - m.scene.r) : 0;
    R.check('HD-02/06/G6', `${w} 팀: 핵심가치 띠·앱 바 로고·제목 없음, 사용자 칩 없음(G6), '홈' 링크 없음(3.5단계)`, !Object.values(m.legacy).some(Boolean) && !m.chip && !m.homeLink, `chip=${m.chipText}`);
    R.check('G6', `${w} 팀: 칩 자리 빈 공간 없음 — 배너 이미지 좌우 끝 차이 ${gapImg}px, 장면 오른쪽 끝 차이 ${gapScene}px${m.sign ? `, 원익피앤이 사인 전체 보임 ${m.signFullyShown}` : ', 장면 숨김'}`,
      gapImg <= 1 && gapScene <= 1); // 사인 전체 보임은 기존처럼 정보로만 표시
    if (desk) {
      R.check('S2-67/TM-08', `${w} 팀: 좌우 여백 ${m.content.gapLPct}%/${m.content.gapRPct}%(3~5%), 팀 메뉴 ${m.teamNav.w}px(176), 카드 1:1(${m.cardsRatio}), 주차 영역 끝 차이 L ${m.weekAlign.dL} R ${m.weekAlign.dR}`,
        m.content.gapLPct >= 3 && m.content.gapLPct <= 5 && m.content.gapRPct >= 3 && m.content.gapRPct <= 5 && Math.abs(m.teamNav.w - 176) <= 1 && Math.abs(m.cardsRatio - 1) < 0.005 && m.sideBySide && Math.abs(m.weekAlign.dL) <= 1 && Math.abs(m.weekAlign.dR) <= 1);
    } else if (w <= 720) {
      R.check('S2-67/S2-61', `${w} 팀: 카드 한 열(실적 위·계획 아래), 겹침 없음, 가로 스크롤 없음`, !m.sideBySide && m.actual.b <= m.plan.t && !m.hScroll && m.actual.r <= m.vw && m.plan.r <= m.vw, `sw ${m.sw} vw ${m.vw}`);
    } else {
      R.check('추가', `${w} 팀: 가로 스크롤 없음, 카드 겹침 없음`, !m.hScroll && (m.sideBySide ? m.actual.r <= m.plan.l : m.actual.b <= m.plan.t));
    }
  }

  // ================= 3. 다른 화면 배치(첫 화면·상세·작성·내 정보) =================
  for (const [w, h, mob] of [[1920, 1080], [1280, 800], [390, 844, true]]) {
    await setVp(w, h, mob);
    for (let [r, tid, nm] of [['#/', 'home-view', 'home'], ['#/task/1', 'task-detail', 'detail'], [`#/team/2/new?type=plan&week=${WEEK}`, 'task-form', 'new'], ['#/me', 'me-view', 'me'], ['#/calendar/new?calendar=team-2&date=2026-11-25', 'event-new-view', 'calnew'], ['#/calendar/event/1', 'event-not-found', 'calevent'], ['#/nope', 'not-found', 'notfound']]) {
      if (READONLY && nm === 'detail') { // 운영 서버: 실재하는 첫 업무 상세(조회만)
        const wk = await ev(`fetch('/api/teams/2/weekly?report_date=${WEEK}').then(r=>r.json())`);
        const id = wk?.actual?.items?.[0]?.task_id ?? wk?.plan?.items?.[0]?.task_id; if (!id) continue; r = `#/task/${id}`;
      }
      await go(r); const ok = await waitFor(`${q(tid)} && ${imgsReady}`); await sleep(250);
      const m = await probe(`${nm}_${w}`); await shot(`${w}_${nm}`);
      R.check('U02', `${w} ${r}: 같은 헤더(배너 ${m.banner?.w}x${m.banner?.h}, 문구 온전), 띠·로고 없음, 사용자 칩 없음(G6), 가로 스크롤 없음, 첫 본문 top ${m.firstTop}`,
        ok && m.textInside && !Object.values(m.legacy).some(Boolean) && !m.chip && !m.hScroll && Math.abs(m.bannerVsContent.dL) <= 1);
      R.check('HD-06/S2-60', `${w} ${r}: 왼쪽 탐색 '홈' 링크 없음(3.5단계)`, !m.homeLink, m.homeLinkText);
    }
  }

  // ================= 3b. 재검증(1차) D-2·D-3: 오류 화면을 새로 열었을 때(about:blank → 주소 직접 입력) 왼쪽 탐색·사용자 칩 =================
  for (const [w, h, mob] of [[1280, 700], [390, 844, true]]) {
    await setVp(w, h, mob);
    for (const r of ['#/me', '#/task/999', '#/team/99', '#/team/2?week=abc', `#/team/2/new?type=foo&week=${WEEK}`]) {
      await cdp('Page.navigate', { url: 'about:blank' }); await sleep(200);
      await cdp('Page.navigate', { url: `${B}/${r}` }); await sleep(2500);
      const e = await ev(`(() => { const c=${q('header-user')}; const n=${q('header-user-name')}; const hl=${q('home-link')}; const tn=${q('team-nav')};
        return { chip: c ? c.innerText.replace(/\\s+/g,' ').trim() : null, name: n ? n.textContent : null, home: !!hl && hl.getBoundingClientRect().width > 0, homeText: hl ? hl.textContent.trim() : null,
          teams: tn ? [...tn.querySelectorAll('a')].map(a => a.textContent.trim()).join('|') : null, body: (document.querySelector('#main')||{}).innerText?.replace(/\\s+/g,' ').slice(0,90),
          sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
      results.probes[`err_${w}_${r}`] = e;
      await shot(`${w}_err_${r.replace(/[^a-z0-9]/gi, '_')}`, false);
      R.check('S2-60/HD-06(D-2)', `${w} ${r} 새로 열기: 왼쪽 탐색 팀 링크만(${e.teams}), '홈' 링크 없음(3.5단계)`, !e.home && e.teams === '기획팀|재무팀|준법팀', e.body);
      R.check('S2-60/HD-06(D-3)/G6', `${w} ${r} 새로 열기: 사용자 칩 없음(G6, "${e.chip}")`, e.chip === null && e.name === null);
      R.check('추가', `${w} ${r} 새로 열기: 가로 스크롤 없음(${e.sw}/${e.vw})`, e.sw <= e.vw);
    }
  }

  // ================= 3c. 배너 오른쪽(칩·사인·화이트보드) 2배 확대 캡처 =================
  for (const [w, x0] of [[1920, 1280], [1280, 660], [2560, 1900]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 2, mobile: false }); await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
    await go(TEAM); await waitFor(`${q('actual-section')} && ${imgsReady}`); await sleep(400);
    const c = { l: x0 + 30 }; // 4단계 G6: 칩이 없어 고정 위치부터 캡처
    const x = Math.max(0, Math.min(x0, Math.floor(c.l) - 30));
    const z = await cdp('Page.captureScreenshot', { format: 'png', clip: { x, y: 0, width: w - x, height: 170, scale: 1 } });
    fs.writeFileSync(path.join(OUT, `${PREFIX}_${w}_banner_right_zoom.png`), Buffer.from(z.data, 'base64')); shots.push(`qa/out/${PREFIX}_${w}_banner_right_zoom.png`);
  }

  // ================= 4. HD-09 배너 로드 실패 =================
  await setVp(1280, 800); await cdp('Network.setBlockedURLs', { urls: ['*banner-wide*', '*banner-scene*'] }); await cdp('Network.setCacheDisabled', { cacheDisabled: true }); await cdp('Network.clearBrowserCache');
  await cdp('Page.navigate', { url: 'about:blank' }); await sleep(300); await go(TEAM); await waitFor(`${q('actual-section')}`); await sleep(400);
  const fb = await ev(`(() => { const i=${q('banner-img')}; const b=${q('banner')}.getBoundingClientRect(); const u=document.querySelector('[data-testid^="header-user"]'); const h=${q('banner-home-link')}.getBoundingClientRect(); return { broken: i.complete && i.naturalWidth===0, alt: i.alt, bannerH: b.height, userVisible: !u, homeVisible: h.width>0, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
  await shot('1280_team_banner_blocked', false);
  R.check('HD-09/S2-63', '배너 파일 차단: alt 핵심가치 문구, 사용자 칩 없음(G6)·배너 홈 링크(3.5단계)·본문 유지, 가로 스크롤 없음', fb.broken && fb.alt.includes('자유 소통 행복 — 자유, 소통, 행복이 넘치는 우리들의 업무 공간') && fb.userVisible && fb.homeVisible && fb.sw <= fb.vw, JSON.stringify(fb));
  await cdp('Network.setBlockedURLs', { urls: [] }); await cdp('Network.setCacheDisabled', { cacheDisabled: false });
  // 재검증(1차): 차단 상태로 읽은 문서를 버리고 새로 연다(이후 해시 이동은 같은 문서라 깨진 배너가 남아 캡처에 섞였음)
  await cdp('Page.navigate', { url: 'about:blank' }); await sleep(200);

  // ================= 5. 동작 =================
  for (const [w, h, mob] of [[1280, 800], [390, 844, true]]) {
    await setVp(w, h, mob);
    const L = `${w}`;
    await go(TEAM); await waitFor(`${q('actual-section')}`);
    // 4단계 G6: 사용자 칩이 없어 #/me는 주소로 연다
    await go('#/me'); await waitFor(q('me-view'));
    R.check('HD-06/S2-66/G6', `${L} 주소 #/me → 내 정보 화면`, (await hash()) === '#/me');
    await ev(`${q('switch-account-button')}.click()`); await waitFor(q('account-list'));
    const other = w === 1280 ? 'cfo' : 'plan.leader';
    await ev(`${q(`account-select-${U[other].user_id}`)}.click()`);
    const sw = (await waitFor(q('home-view'))) && (await waitAsync(ev, meIsExpr(U[other].display_name)));
    const chipT = await ev(`document.querySelector('header.site-header').innerText.replace(/\\s+/g,' ').trim()`);
    R.check('HD-06/G6', `${L} 계정 전환(${other}) 후 /api/me = ${U[other].display_name}, 헤더 사용자 칩 없음("${chipT}")`, sw && chipT === '');
    if (w === 1280) await shot('1280_home_after_switch_cfo', false);
    R.check('준비', `${L} fin.member로 복귀`, await uiLogin('fin.member'));

    await go(TEAM); await waitFor(q('team-nav'));
    await ev(`document.querySelector('[data-testid="team-nav"] a[href^="#/team/1"]').click()`); await waitFor(`(${q('team-title')}||{}).textContent?.includes('기획팀')`);
    R.check('S2-66', `${L} 팀 메뉴 '기획팀' 클릭 → #/team/1`, (await hash()).startsWith('#/team/1'), await hash());
    R.check('S2-66', `${L} 왼쪽 탐색에 '홈' 링크 없음(3.5단계, 홈은 배너로)`, !(await ev(`!!${q('home-link')}`)));
    await go(TEAM); await waitFor(q('team-view'));
    await ev(`${q('banner-home-link')}.click()`); await waitFor(q('home-view'));
    R.check('추가', `${L} 배너 클릭 → #/ 첫 화면`, ['#/', ''].includes(await hash()) && !!(await ev(q('home-view'))), await hash());
    await go(`#/task/1`); if (!READONLY) { await waitFor(q('task-detail')); await ev(`${q('banner-home-link')}.click()`); await waitFor(q('home-view')); R.check('S2-66', `${L} 상세(#/task/1)에서 배너 클릭 → #/ (3.5단계)`, (await hash()) === '#/'); }

    // 주차 이동
    await go(TEAM); await waitFor(`${q('week-label')} && ${q('actual-section')}`);
    const lbl = () => ev(`${q('week-picker')}.value`);
    await ev(`${q('week-prev')}.click()`); await waitFor(`${q('week-picker')}.value === '2026-11-20'`);
    const a1 = await lbl(); const h1 = await hash();
    await ev(`${q('week-next')}.click()`); await waitFor(`${q('week-picker')}.value === '2026-11-27'`);
    await ev(`${q('week-next')}.click()`); await waitFor(`${q('week-picker')}.value === '2026-12-04'`);
    const a2 = await lbl();
    await ev(`${q('week-current')}.click()`); await waitFor(`${q('week-picker')}.value === '2026-11-27'`);
    const a3 = await lbl();
    await setVal('week-picker', '2026-12-09'); await waitFor(`${q('week-picker')}.value === '2026-12-11' && location.hash.includes('2026-12-11')`);
    const a4 = await lbl(); const lab4 = await txt('week-label');
    R.check('추가', `${L} 이전 주→${a1}(${h1}), 다음 주×2→${a2}, 이번 주→${a3}, 날짜 2026-12-09 선택→${a4} "${lab4}"`, a1 === '2026-11-20' && h1.includes('2026-11-20') && a2 === '2026-12-04' && a3 === '2026-11-27' && a4 === '2026-12-11');
  }

  // 등록 버튼 → 작성 → 저장 1건(자체 서버만)
  if (!READONLY) {
    await setVp(1280, 800); await go(TEAM); await waitFor(q('plan-section'));
    await ev(`${q('task-new-link-plan')}.click()`); await waitFor(q('task-form'));
    const h0 = await hash();
    await setVal('task-group', '회계'); await setVal('task-title', '레이아웃 검증용 계획 1건'); await setVal('task-date', '2026-12-03'); await setVal('task-content', '검증용 가상 업무');
    const posts0 = reqs.filter((r) => r.method === 'POST' && r.url.endsWith('/api/tasks')).length;
    await ev(`${q('save-draft')}.click()`); // 3.5단계: 임시저장
    const saved = await waitFor(`location.hash.startsWith('#/team/2') && ${q('plan-section')} && ${q('plan-section')}.innerText.includes('레이아웃 검증용 계획 1건')`, 8000);
    await shot('1280_team_after_save', false);
    R.check('추가', `등록 버튼 → ${h0} → 저장 → ${await hash()} 차주 계획에 표시, POST 1회`, h0 === `#/team/2/new?type=plan&week=${WEEK}` && saved && reqs.filter((r) => r.method === 'POST' && r.url.endsWith('/api/tasks')).length === posts0 + 1);
  }
} catch (e) {
  R.check('실행', '스크립트 예외 없음', false, String(e.stack || e));
} finally {
  results.checks = R.items; results.shots = shots;
  fs.writeFileSync(path.join(OUT, `${PREFIX}_check.json`), JSON.stringify(results, null, 2));
  R.save(`${PREFIX}_check_results.json`);
  try { ws.close(); } catch { /* */ }
  chrome.kill();
  if (srv) await srv.stop();
}
