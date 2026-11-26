// 화면 배치 측정 (qa-reviewer). 배치 개선 전·후를 같은 방식으로 비교하기 위한 스크립트. 제품 코드는 수정하지 않는다.
//
// 사용법:
//   node qa/layout_measure.mjs [--port 3150] [--prefix layout_before] [--start] [--db qa/out/<prefix>.db] [--seed]
//                              [--login fin.member] [--hash "#/team/2?week=2026-11-27"] [--cdp 9350]
//   --start : 이 스크립트가 서버를 직접 띄우고 끝나면 종료한다(AUTH_MODE=dev, HOST=127.0.0.1,
//             FAKE_NOW=2026-11-24T10:00:00+09:00, DB_PATH=--db 값 또는 qa/out/<prefix>.db). 빈 DB면 서버가 dev 시드한다.
//             생략하면 이미 떠 있는 http://127.0.0.1:<port> 서버를 측정한다.
//   --seed  : 재무팀(team 2) 2026-11-27 보고 주차에 실적·계획이 없으면 측정용 가상 업무 3건(긴 업무명 1건 포함)을 API로 등록.
//   --fresh : --start와 함께 쓰면 DB 파일을 지우고 새로 시작.
// 출력: qa/out/<prefix>.json, qa/out/<prefix>_<폭>.png(전체 페이지)
// 측정 폭: 1920×1080, 1440×900, 1280×800, 390×844(mobile 에뮬레이션). 모두 deviceScaleFactor 1, 스크롤바 숨김.
// 선택자는 data-testid 우선, 없으면 클래스·구조로 대체한다(배치 변경 후에도 재사용 가능하도록).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { OUT, ROOT, rmDb, startServer, raw, tokenFrom } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def; };
const flag = (name) => args.includes(`--${name}`);
const PORT = opt('port', '3150');
const PREFIX = opt('prefix', 'layout_before');
const LOGIN = opt('login', 'fin.member');
const HASH = opt('hash', '#/team/2?week=2026-11-27');
const CDP_PORT = Number(opt('cdp', '9350'));
const DB = path.resolve(ROOT, opt('db', path.join('qa', 'out', `${PREFIX}.db`)));
const VIEWPORTS = [
  { w: 1920, h: 1080, mobile: false },
  { w: 1440, h: 900, mobile: false },
  { w: 1280, h: 800, mobile: false },
  { w: 390, h: 844, mobile: true },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv = null;
let B = `http://127.0.0.1:${PORT}`;
if (flag('start')) {
  if (flag('fresh')) rmDb(DB);
  srv = await startServer({ PORT, HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
  B = srv.base;
}
const cleanup = async () => { try { chrome?.kill(); } catch { /* */ } if (srv) await srv.stop(); };

let chrome = null;
try {
  const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
  if (!Array.isArray(acc)) throw new Error('dev 계정 목록을 받지 못함(AUTH_MODE=dev 서버인지 확인)');
  const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
  if (!U[LOGIN]) throw new Error(`계정 ${LOGIN} 없음`);
  const token = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[LOGIN] } })).setCookies);
  const cookie = `ww_session=${token}`;

  const seeded = [];
  if (flag('seed')) {
    const wk = (await raw(B, 'GET', '/api/teams/2/weekly?report_date=2026-11-27', { headers: { cookie } })).json;
    const have = (wk?.actual?.items?.length ?? 0) + (wk?.plan?.items?.length ?? 0);
    if (!have) {
      const items = [
        { kind: 'actual', group_name: '자금', title: '11월 자금수지 점검', due_date: '2026-11-25', content: '일별 입출금 대사\n잔액 확인' },
        { kind: 'actual', group_name: '회계', title: '2026년 4분기 연결재무제표 작성을 위한 해외 종속법인 내부거래 대사 및 미실현손익 제거 검토(측정용 긴 업무명)', due_date: '2026-11-26', content: '해외 3개 법인 내부거래 잔액 대사' },
        { kind: 'plan', group_name: '자금', title: '12월 자금계획 수립', due_date: '2026-12-02', content: '월간 자금계획 초안' },
      ];
      for (const it of items) {
        const r = await raw(B, 'POST', '/api/tasks', { headers: { cookie }, body: { team_id: 2, report_date: '2026-11-27', ...it } });
        seeded.push({ kind: it.kind, title: it.title, status: r.status, task_id: r.json?.task_id ?? r.json?.task?.task_id ?? null, err: r.status >= 300 ? r.text.slice(0, 200) : undefined });
      }
    } else seeded.push({ skipped: `기존 업무 ${have}건 있음` });
  }

  const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
  if (!CHROME) throw new Error('브라우저 없음');
  const PROFILE = path.join(OUT, `chrome-profile-${PREFIX}`);
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 75 && !wsUrl; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch { /* */ }
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) throw new Error('CDP 연결 실패');
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Network.setCookie', { name: 'ww_session', value: token, url: B, path: '/' });

  const READY = `document.querySelector('[data-testid="actual-section"]') && document.querySelector('[data-testid="plan-section"]') && document.querySelector('[data-testid="banner-img"]')?.complete && fetch('/api/me') && !document.querySelector('[data-testid^="header-user"]')`; // 4단계 G6: 사용자 칩 없음

  const MEASURE = `(() => {
    const r2 = (n) => n == null ? null : Math.round(n * 10) / 10;
    const $ = (s) => document.querySelector(s);
    const rect = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { left: r2(r.left + scrollX), right: r2(r.right + scrollX), top: r2(r.top + scrollY), bottom: r2(r.bottom + scrollY), width: r2(r.width), height: r2(r.height) }; };
    const vw = document.documentElement.clientWidth;
    const pct = (n) => n == null ? null : Math.round(n / vw * 1000) / 10;
    const banner = $('[data-testid="banner"]') || $('.banner');
    const img = $('[data-testid="banner-img"]') || $('.banner__img');
    const cv = $('[data-testid="core-values-header"]') || $('.core-values');
    const homeLink = $('[data-testid="home-link"]');
    const appBar = $('.app-bar') || (homeLink && homeLink.parentElement);
    const user = $('[data-testid="header-user"]');
    const logo = $('[data-testid="brand-logo"]') || $('.app-bar__logo');
    const main = $('#main') || $('main');
    const nav = $('[data-testid="team-nav"]');
    const act = $('[data-testid="actual-section"]');
    const plan = $('[data-testid="plan-section"]');
    const prev = $('[data-testid="week-prev"]');
    const picker = $('[data-testid="week-picker"]');
    // 보고 주차 선택 영역: 이전 주 버튼과 날짜 선택을 함께 담는 가장 가까운 공통 조상
    let weekNav = $('.week-nav');
    if (prev && picker && (!weekNav || !weekNav.contains(prev) || !weekNav.contains(picker))) { let p = prev.parentElement; while (p && !p.contains(picker)) p = p.parentElement; weekNav = p; }
    const pickerWrap = picker ? (picker.closest('.week-nav__picker') || picker.parentElement) : null;
    // 본문 첫 카드: main 안에서 가장 위에 있는 보이는 .card(또는 section)
    const cards = main ? [...main.querySelectorAll('.card, section, nav')].filter((e) => e.offsetHeight > 0) : [];
    const firstCard = cards.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0] || null;
    const bR = rect(banner), iR = rect(img), mR = rect(main), fR = rect(firstCard);
    const ms = main ? getComputedStyle(main) : null;
    const padL = ms ? parseFloat(ms.paddingLeft) : 0, padR = ms ? parseFloat(ms.paddingRight) : 0;
    const aR = rect(act), pR = rect(plan), wR = rect(weekNav);
    return {
      viewport: { w: innerWidth, h: innerHeight, clientWidth: vw, scrollWidth: document.documentElement.scrollWidth, pageHeight: document.documentElement.scrollHeight },
      hScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth || document.body.scrollWidth > document.documentElement.clientWidth,
      banner: bR,
      bannerImg: iR && { ...iR, natural: img.naturalWidth + 'x' + img.naturalHeight, src: img.currentSrc.replace(location.origin, ''), objectFit: getComputedStyle(img).objectFit },
      coreValues: rect(cv),
      appBar: rect(appBar),
      appBarParts: { logo: rect(logo), title: rect(homeLink), user: rect(user) },
      bannerTopToFirstCardTop: bR && fR ? r2(fR.top - bR.top) : null,
      firstCard: fR && { ...fR, el: firstCard.tagName.toLowerCase() + (firstCard.dataset.testid ? '[' + firstCard.dataset.testid + ']' : '') + '.' + [...firstCard.classList].join('.') },
      container: mR && {
        ...mR, maxWidth: ms.maxWidth, paddingLeft: padL, paddingRight: padR,
        marginLeftPx: r2(mR.left), marginRightPx: r2(vw - mR.right), marginLeftPct: pct(mR.left), marginRightPct: pct(vw - mR.right),
        contentLeftPx: r2(mR.left + padL), contentRightGapPx: r2(vw - mR.right + padR), contentLeftPct: pct(mR.left + padL), contentRightGapPct: pct(vw - mR.right + padR),
        contentWidth: r2(mR.width - padL - padR), contentWidthPct: pct(mR.width - padL - padR),
      },
      teamNav: rect(nav),
      actualCard: aR, planCard: pR,
      cardsSideBySide: aR && pR ? Math.abs(aR.top - pR.top) < 2 : null,
      weekNav: wR && { ...wR, el: weekNav.className || weekNav.tagName },
      weekPicker: { input: rect(picker), group: rect(pickerWrap), prevBtn: rect(prev) },
      alignment: aR && pR && wR ? {
        weekNavLeft: wR.left, weekNavRight: wR.right,
        cardsOuterLeft: Math.min(aR.left, pR.left), cardsOuterRight: Math.max(aR.right, pR.right),
        diffLeft: r2(wR.left - Math.min(aR.left, pR.left)), diffRight: r2(Math.max(aR.right, pR.right) - wR.right),
      } : null,
    };
  })()`;

  const results = [];
  for (const v of VIEWPORTS) {
    await cdp('Emulation.setDeviceMetricsOverride', { width: v.w, height: v.h, deviceScaleFactor: 1, mobile: v.mobile });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: v.mobile });
    await cdp('Page.navigate', { url: `${B}/${HASH}` });
    await sleep(400);
    let ok = await waitFor(READY, 10000);
    if (!ok) { await cdp('Page.reload', { ignoreCache: true }); ok = await waitFor(READY, 10000); }
    await sleep(300); // 폰트·이미지 반영 후 측정
    const m = ok ? await ev(MEASURE) : { error: '팀 화면 준비 실패', hash: await ev('location.hash'), body: await ev('document.body.innerText.slice(0,300)') };
    const lm = await cdp('Page.getLayoutMetrics');
    const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: lm.cssContentSize.width, height: lm.cssContentSize.height, scale: 1 } });
    const file = path.join(OUT, `${PREFIX}_${v.w}.png`);
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    results.push({ label: `${v.w}x${v.h}${v.mobile ? ' mobile' : ''}`, screenshot: path.relative(ROOT, file).replace(/\\/g, '/'), ...m });
    const s = m.error ? m.error : `banner h=${m.banner?.height} img=${m.bannerImg?.width}x${m.bannerImg?.height} cv h=${m.coreValues?.height} appbar h=${m.appBar?.height} top→card=${m.bannerTopToFirstCardTop} margin L/R=${m.container?.marginLeftPx}/${m.container?.marginRightPx}px(${m.container?.marginLeftPct}%) nav w=${m.teamNav?.width} actual w=${m.actualCard?.width} plan w=${m.planCard?.width} weekNav ${m.weekNav?.left}~${m.weekNav?.right} cards ${m.alignment?.cardsOuterLeft}~${m.alignment?.cardsOuterRight} hScroll=${m.hScroll}`;
    console.log(`[${v.w}x${v.h}] ${s}`);
  }

  const out = { prefix: PREFIX, measuredAt: new Date().toISOString(), base: B, login: LOGIN, hash: HASH, db: srv ? path.relative(ROOT, DB) : null, seeded, viewports: results };
  fs.writeFileSync(path.join(OUT, `${PREFIX}.json`), JSON.stringify(out, null, 2));
  console.log(`saved qa/out/${PREFIX}.json`);
  ws.close();
} catch (e) {
  console.error('측정 실패:', e.message);
  process.exitCode = 1;
} finally {
  await cleanup();
}
