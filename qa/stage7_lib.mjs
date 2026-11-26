// 7단계 QA 공통 도구 (qa-reviewer 소유). qa/lib.mjs 위에 다중 탭 CDP·계정 API·DB 조회를 얹는다.
// - 같은 브라우저 컨텍스트의 탭들은 쿠키를 공유한다(X-02 '다른 탭에서 계정 전환' 재현용).
// - 제품 코드는 import하지 않고 프로세스·HTTP로만 다룬다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, meIsExpr, waitAsync } from './lib.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const DQ = (x) => JSON.stringify(x);
export const CLEAN_KEYS = ['DB_PATH', 'PORT', 'FAKE_NOW', 'SEED_FILE', 'AUTH_MODE', 'HOST', 'SESSION_TTL_HOURS', 'COOKIE_SECURE', 'TZ'];
export function cleanProcessEnv() { for (const k of CLEAN_KEYS) delete process.env[k]; }

/** 임시 DB로 서버를 띄우고 가상 계정 API 도구를 돌려준다. */
export async function bootServer({ port, db, fakeNow, extra = {}, keepDb = false }) {
  if (!keepDb) rmDb(db);
  const env = { HOST: '127.0.0.1', DB_PATH: db, AUTH_MODE: 'dev', PORT: String(port), ...extra };
  if (fakeNow) env.FAKE_NOW = fakeNow;
  const srv = await startServer(env);
  return attachApi(srv.base, db, srv);
}

export async function attachApi(B, db, srv = null) {
  const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
  const L = (a) => a.email.split('@')[0];
  const U = Object.fromEntries(acc.map((a) => [L(a), a.user_id]));
  const NAME = Object.fromEntries(acc.map((a) => [L(a), a.display_name]));
  const cookies = {};
  const login = async (l, force = false) => {
    if (force) delete cookies[l];
    if (!cookies[l]) {
      const r = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } });
      const t = tokenFrom(r.setCookies);
      cookies[l] = t ? `ww_session=${t}` : null;
      if (!t) return r;
    }
    return cookies[l];
  };
  const api = async (who, m, p, body) => raw(B, m, p, { headers: who ? { cookie: await login(who) } : {}, body });
  const qdb = (sql, ...a) => { if (!db) return []; const d = new DatabaseSync(db, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
  return { B, db, srv, acc, U, NAME, cookies, login, api, qdb, stop: () => (srv ? srv.stop() : Promise.resolve()) };
}

/** 헤드리스 Chrome을 띄워 여러 탭(같은 쿠키 저장소)을 다룬다. */
export async function launchBrowser({ cdpPort, profileName, prefix, tz = 'America/Los_Angeles' }) {
  // QA_BROWSER=edge 이면 Edge(X-09 #3 대표 확인), 기본은 Chrome
  const LIST = process.env.QA_BROWSER === 'edge' ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'] : ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  const CHROME = LIST.find((p) => fs.existsSync(p));
  console.log('browser:', CHROME);
  if (!CHROME) throw new Error('브라우저 없음');
  const PROFILE = path.join(OUT, profileName);
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try { wsUrl = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(200); }
  }
  if (!wsUrl) throw new Error('CDP 연결 실패');
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map(); const sessions = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.sessionId && sessions.has(m.sessionId)) sessions.get(m.sessionId)._event(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = ++seq; pending.set(id, (m) => (m.error ? rej(new Error(method + ' ' + JSON.stringify(m.error))) : res(m.result)));
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
  const shots = {};
  async function newTab(label = 'tab') {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const t = {
      label, targetId, sessionId, reqs: [], dialogs: [], errs: [], bad: [],
      _event(m) {
        const p = m.params || {};
        if (m.method === 'Network.requestWillBeSent') t.reqs.push({ method: p.request.method, url: p.request.url, body: p.request.postData, id: p.requestId });
        if (m.method === 'Network.responseReceived' && p.response.status >= 400) t.bad.push({ status: p.response.status, url: p.response.url });
        if (m.method === 'Page.javascriptDialogOpening') { t.dialogs.push(p); send('Page.handleJavaScriptDialog', { accept: false }, sessionId).catch(() => {}); }
        if (m.method === 'Runtime.exceptionThrown') t.errs.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text);
      },
    };
    sessions.set(sessionId, t);
    t.cdp = (method, params) => send(method, params, sessionId);
    t.ev = async (expr, tries = 4) => { let r; try { r = await t.cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); } catch (e) { if (tries > 0 && /navigated or closed|context/.test(e.message)) { await sleep(300); return t.ev(expr, tries - 1); } throw e; } if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text) + ' :: ' + expr.slice(0, 160)); return r.result.value; };
    t.waitFor = async (expr, ms = 8000) => { const s = Date.now(); while (Date.now() - s < ms) { try { if (await t.ev(`!!(${expr})`)) return true; } catch { /* */ } await sleep(80); } return false; };
    t.go = async (url) => { await t.cdp('Page.navigate', { url }); await sleep(250); };
    t.fresh = async (url) => { await t.cdp('Page.navigate', { url: 'about:blank' }); await sleep(80); await t.go(url); };
    t.reload = async () => { await t.cdp('Page.reload', {}); await sleep(400); };
    t.viewport = async (w, h, mobile = false) => { await t.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await t.cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile }); };
    t.shot = async (name) => { const r = await t.cdp('Page.captureScreenshot', { format: 'png' }); const f = `${prefix}_${name}.png`; fs.writeFileSync(path.join(OUT, f), Buffer.from(r.data, 'base64')); shots[name] = `qa/out/${f}`; return shots[name]; };
    t.bringToFront = () => t.cdp('Page.bringToFront', {});
    await t.cdp('Page.enable'); await t.cdp('Runtime.enable'); await t.cdp('Network.enable');
    await t.cdp('Emulation.setTimezoneOverride', { timezoneId: tz });
    await t.viewport(1280, 900);
    return t;
  }
  return { newTab, shots, close: async () => { try { await send('Browser.close'); } catch { /* */ } try { proc.kill(); } catch { /* */ } } };
}

// ---------- DOM 도구(탭 단위) ----------
export const q = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
export function domTools(t, B, A) {
  const txt = (tid) => t.ev(`(${q(tid)}||{}).textContent ?? null`);
  const exists = (tid) => t.ev(`!!${q(tid)}`);
  const visible = (tid) => t.ev(`(() => { const e=${q(tid)}; return !!e && !e.hidden && e.offsetParent !== null; })()`);
  const click = (tid) => t.ev(`${q(tid)}.click()`);
  const hash = () => t.ev('location.hash');
  const setVal = (tid, v) => t.ev(`(() => { const e=${q(tid)}; const proto = e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return e.value; })()`);
  const getVal = (tid) => t.ev(`(${q(tid)}||{}).value ?? null`);
  const setChecked = (tid, v) => t.ev(`(() => { const e=${q(tid)}; if (e.checked !== ${v}) e.click(); return e.checked; })()`);
  async function uiLogin(local) {
    await t.fresh(`${B}/#/login`);
    if (!(await t.waitFor(q(`account-select-${A.U[local]}`)))) { await t.reload(); await t.waitFor(q(`account-select-${A.U[local]}`)); }
    await t.ev(`${q(`account-select-${A.U[local]}`)}.click()`);
    return waitAsync(t.ev, meIsExpr(A.NAME[local]), 8000);
  }
  /** 같은 탭에서 about:blank를 거치지 않고 #/login으로 이동해 계정 전환(사용자가 주소창에 입력하는 것과 같음) */
  async function switchInTab(local) {
    await t.ev(`location.hash = '#/login'`);
    await t.waitFor(q(`account-select-${A.U[local]}`));
    await t.ev(`${q(`account-select-${A.U[local]}`)}.click()`);
    return waitAsync(t.ev, meIsExpr(A.NAME[local]), 8000);
  }
  const dot = (tid) => t.ev(`(() => { const d=${q(tid)}; if(!d) return null; const c=getComputedStyle(d.querySelector('.task-status__dot')||d).backgroundColor.match(/\\d+/g).map(Number); return { label: (d.querySelector('.task-status__label')||d).textContent, status: d.dataset.status, green: c[1] > c[0] + 30 && c[1] > c[2], gray: Math.max(...c.slice(0,3)) - Math.min(...c.slice(0,3)) < 25 }; })()`);
  return { txt, exists, visible, click, hash, setVal, getVal, setChecked, uiLogin, switchInTab, dot };
}

export const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
