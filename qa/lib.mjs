// QA 공통 유틸 (qa-reviewer 소유). 제품 코드는 import만 하지 않고 프로세스로 실행한다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(ROOT, 'qa', 'out');
fs.mkdirSync(OUT, { recursive: true });

export function rmDb(p) {
  for (const s of ['', '-wal', '-shm']) fs.rmSync(p + s, { force: true });
}

/** server/index.js를 지정 환경으로 실행하고 listening 로그를 기다린다. */
export function startServer(env, cwd = ROOT) {
  const child = spawn(process.execPath, [path.join(cwd, 'server', 'index.js')], {
    cwd,
    env: { ...process.env, ...env },
  });
  let log = '';
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('start timeout\n' + log)), 15000);
    const on = (b) => {
      log += b.toString();
      const m = log.match(/listening on http:\/\/([^:]+):(\d+)/);
      if (m) {
        clearTimeout(t);
        resolve({
          base: `http://127.0.0.1:${m[2]}`,
          get log() { return log; },
          stop: () => new Promise((r) => { child.once('exit', () => r()); child.kill(); }),
        });
      }
    };
    child.stdout.on('data', on);
    child.stderr.on('data', on);
    child.once('exit', (c) => { clearTimeout(t); reject(new Error(`exited ${c}\n${log}`)); });
  });
}

/** 저수준 HTTP 요청(GET 본문, 임의 헤더 허용). */
export function raw(base, method, p, { headers = {}, body } = {}) {
  const u = new URL(base + p);
  const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const h = { ...headers };
  if (data !== undefined) {
    if (!h['content-type']) h['content-type'] = 'application/json';
    h['content-length'] = Buffer.byteLength(data);
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (txt += c));
      res.on('end', () => {
        let json = null;
        try { json = txt ? JSON.parse(txt) : null; } catch { /* */ }
        const sc = res.headers['set-cookie'] || [];
        resolve({ status: res.status ?? res.statusCode, json, text: txt, headers: res.headers, setCookies: sc });
      });
    });
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

export function tokenFrom(setCookies) {
  for (const s of setCookies) {
    const m = s.match(/^ww_session=([^;]*)/);
    if (m && m[1]) return m[1];
  }
  return null;
}

export class Results {
  constructor() { this.items = []; }
  check(id, name, cond, detail = '') {
    const pass = !!cond;
    this.items.push({ id, name, pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${name}${detail ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
    return pass;
  }
  save(file) {
    fs.writeFileSync(path.join(OUT, file), JSON.stringify(this.items, null, 2));
    const f = this.items.filter((i) => !i.pass).length;
    console.log(`== ${this.items.length - f} pass / ${f} fail`);
  }
}

export const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 4차(화면 배치 개선) 공통 헤더 검사 ----------
// banner-wide.jpg(2560×160) 안 '자유 소통 행복' + 부제 잉크 영역(원본 좌표). qa/layout_after_check.mjs가 canvas로 측정한 값.
export const BANNER_INK = { natW: 2560, natH: 160, l: 68, r: 476, t: 40, b: 148 };
export const BANNER_ALT = '자유 소통 행복 — 자유, 소통, 행복이 넘치는 우리들의 업무 공간';
/** 브라우저에서 평가할 헤더 상태 식(Runtime.evaluate). HD-01~HD-09 기준. */
export const HEADER4_PROBE = `(() => {
  const INK = ${JSON.stringify(BANNER_INK)};
  const $ = (s) => document.querySelector(s);
  const b = $('[data-testid="banner"]'), img = $('[data-testid="banner-img"]'), scene = $('[data-testid="banner-scene"]');
  if (!b || !img) return null;
  const r1 = (n) => Math.round(n * 10) / 10;
  const br = b.getBoundingClientRect(), ir = img.getBoundingClientRect(), cs = getComputedStyle(img);
  const vw = document.documentElement.clientWidth;
  const nw = img.naturalWidth || INK.natW, nh = img.naturalHeight || INK.natH;
  let sx, sy, ox = 0, oy = 0;
  if (cs.objectFit === 'fill') { sx = ir.width / nw; sy = ir.height / nh; }
  else {
    const s = cs.objectFit === 'contain' ? Math.min(ir.width / nw, ir.height / nh) : cs.objectFit === 'cover' ? Math.max(ir.width / nw, ir.height / nh) : 1;
    sx = sy = s;
    const [px, py] = cs.objectPosition.split(' ');
    ox = px.endsWith('%') ? parseFloat(px) / 100 * (ir.width - nw * s) : parseFloat(px);
    oy = py.endsWith('%') ? parseFloat(py) / 100 * (ir.height - nh * s) : parseFloat(py);
  }
  const tL = ir.left + ox + INK.l * sx, tR = ir.left + ox + INK.r * sx, tT = ir.top + oy + INK.t * sy, tB = ir.top + oy + INK.b * sy;
  // 4단계 G6: 배너 사용자 칩 제거. 남으면 안 되는 요소·문구와 '빈 자리'(배너 이미지가 배너 폭을 다 채우는지)를 함께 잰다.
  const chip = $('[data-testid="header-user-link"]') || $('[data-testid="header-user-none"]') || $('[data-testid^="header-user"]');
  const cr = chip ? chip.getBoundingClientRect() : null;
  const hdr = $('header.site-header');
  const sr = scene && getComputedStyle(scene).display !== 'none' ? scene.getBoundingClientRect() : null;
  const kids = [...b.querySelectorAll('*')].filter((e) => e.offsetWidth > 0 && e.offsetHeight > 0 && !e.closest('[data-testid="banner-home-link"]'));
  const home = $('[data-testid="home-link"]');
  const main = $('#main'); const mr = main.getBoundingClientRect(); const ms = getComputedStyle(main);
  const firstVisible = [...document.body.children].find((e) => e.offsetHeight > 0 && getComputedStyle(e).position !== 'absolute');
  return {
    vw, sw: document.documentElement.scrollWidth, title: document.title,
    bannerDocTop: r1(br.top + scrollY), bannerH: r1(br.height), bannerL: r1(br.left), bannerR: r1(br.right),
    contentL: r1(mr.left + parseFloat(ms.paddingLeft)), contentR: r1(mr.right - parseFloat(ms.paddingRight)),
    imgLoaded: img.complete && img.naturalWidth > 0, imgSrc: img.currentSrc.replace(location.origin, ''), srcAttr: img.getAttribute('src'), srcset: img.getAttribute('srcset') || '',
    alt: img.alt, fit: cs.objectFit, distortion: r1(Math.abs(sx / sy - 1) * 1000) / 1000,
    text: { l: r1(tL), r: r1(tR), t: r1(tT), b: r1(tB) }, textInside: tL >= br.left - 0.5 && tR <= br.right + 0.5 && tT >= br.top - 0.5 && tB <= br.bottom + 0.5, textCutPx: r1(Math.max(0, tR - br.right)),
    sceneSrc: scene ? scene.getAttribute('src') : null,
    legacy: { coreValues: !!$('[data-testid="core-values-header"], .core-values'), brandLogo: !!$('[data-testid="brand-logo"], .app-bar__logo'), appBar: !!$('.app-bar'), brandCompany: !!$('[data-testid="brand-company"]'), bannerBg: !!$('.banner__bg'), wonikLogoImg: [...document.images].some((i) => /wonik-logo/.test(i.src)), headerCvText: /자유|소통|행복/.test(($('header') || {}).innerText || ''), temp: /임시|확인 필요/.test(($('header') || {}).innerText || '') },
    chipText: chip ? chip.innerText.replace(/\s+/g, ' ').trim() : null, chipLoggedIn: !!$('[data-testid="header-user-link"]'), chipAny: !!chip,
    headerText: hdr ? hdr.innerText.replace(/\s+/g, ' ').trim() : null, bannerExtra: kids.map((e) => e.tagName + '.' + e.className).slice(0, 5),
    imgFillGap: r1(Math.max(Math.abs(ir.left - br.left), Math.abs(br.right - ir.right))), sceneRightGap: sr ? r1(br.right - sr.right) : null,
    chipInBanner: !!cr && cr.top >= br.top - 0.5 && cr.bottom <= br.bottom + 0.5 && cr.left >= br.left - 0.5 && cr.right <= br.right + 0.5,
    chipOverText: !!cr && cr.left < tR && tL < cr.right && cr.top < tB && tT < cr.bottom,
    homeLink: !!home, homeText: home ? home.textContent.trim() : null, homeHref: home ? home.getAttribute('href') : null,
    firstIsHeader: !!firstVisible && firstVisible.classList.contains('site-header'),
    sig: [img.getAttribute('src'), scene ? scene.getAttribute('src') : '', b.className].join('|'),
  };
})()`;
/** 4차 헤더 판정(4단계 G6 갱신: 로그인 여부와 관계없이 사용자 칩·문구 없음, 빈 자리 없음). loggedIn 인자는 호환용. '홈' 링크는 별도로 검사한다. */
export function header4Ok(h, { loggedIn = true } = {}) {
  if (!h) return false;
  const deskH = h.vw >= 1280 ? Math.abs(h.bannerH - 160) <= 1 : h.bannerH <= 160.5;
  return h.bannerDocTop < 1 && h.imgLoaded && h.imgSrc.startsWith('/img/') && !/banner\.png/.test(h.imgSrc + h.srcset + h.srcAttr)
    && h.alt.includes(BANNER_ALT) && h.fit !== 'fill' && h.distortion === 0 && h.textInside && deskH
    && Math.abs(h.bannerL - h.contentL) <= 1 && Math.abs(h.bannerR - h.contentR) <= 1
    && !Object.values(h.legacy).some(Boolean) && h.firstIsHeader && h.sw <= h.vw
    // 4단계 G6: 로그인 전후 모두 사용자 칩·문구 없음, 배너 안 다른 요소 없음, 이미지가 배너 폭을 채움(빈 자리 없음)
    && !h.chipAny && h.headerText === '' && h.bannerExtra.length === 0 && h.imgFillGap <= 1 && (h.sceneRightGap === null || Math.abs(h.sceneRightGap) <= 1);
}
/** 판정 실패 시 원인 요약 */
export function header4Why(h, opts) {
  if (!h) return '헤더 없음';
  const w = [];
  if (!(h.bannerDocTop < 1)) w.push(`배너 top ${h.bannerDocTop}`);
  if (!h.imgLoaded) w.push('이미지 미로드');
  if (!h.alt.includes(BANNER_ALT)) w.push('alt');
  if (h.fit === 'fill' || h.distortion) w.push(`비율 왜곡 fit=${h.fit} d=${h.distortion}`);
  if (!h.textInside) w.push(`문구 잘림 ${h.textCutPx}px(문구 ${h.text.l}~${h.text.r}, 배너 ${h.bannerL}~${h.bannerR})`);
  if (h.vw >= 1280 ? Math.abs(h.bannerH - 160) > 1 : h.bannerH > 160.5) w.push(`배너 높이 ${h.bannerH}`);
  if (Math.abs(h.bannerL - h.contentL) > 1 || Math.abs(h.bannerR - h.contentR) > 1) w.push(`배너 ${h.bannerL}~${h.bannerR} vs 콘텐츠 ${h.contentL}~${h.contentR}`);
  const lg = Object.entries(h.legacy).filter(([, v]) => v).map(([k]) => k); if (lg.length) w.push(`잔존 ${lg.join(',')}`);
  if (!h.firstIsHeader) w.push('최상단이 헤더 아님');
  if (h.sw > h.vw) w.push(`가로 스크롤 ${h.sw}>${h.vw}`);
  if (h.chipAny) w.push(`사용자 칩 잔존 ${h.chipText}`);
  if (h.headerText !== '') w.push(`헤더 문구 ${h.headerText}`);
  if (h.bannerExtra.length) w.push(`배너 안 추가 요소 ${h.bannerExtra.join(',')}`);
  if (h.imgFillGap > 1 || (h.sceneRightGap !== null && Math.abs(h.sceneRightGap) > 1)) w.push(`빈 자리 imgGap=${h.imgFillGap} sceneGap=${h.sceneRightGap}`);
  return w.join('; ') || 'OK';
}

// ---------- 4단계 G6: 사용자 칩 제거 후 로그인 완료 판정 ----------
/** 브라우저에서 평가: /api/me가 기대 이름을 돌려주고 #/login을 벗어났으면 true. waitFor(expr)에 넣어 쓴다. */
export const meIsExpr = (displayName) => `(async () => { if (location.hash.startsWith('#/login')) return false; const r = await fetch('/api/me', { credentials: 'same-origin' }); if (!r.ok) return false; const j = await r.json(); return (j.display_name ?? j.user?.display_name) === ${JSON.stringify(displayName)}; })()`;
/** 브라우저에서 평가: /api/me 상태 코드 */
export const meStatusExpr = `fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.status)`;
/** 비동기 식(meIsExpr 등)을 ev로 반복 평가해 참이 될 때까지 기다린다(waitFor의 '!!(식)'은 Promise를 참으로 보므로 따로 둔다). */
export async function waitAsync(ev, expr, ms = 8000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try { if (await ev(expr)) return true; } catch { /* */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
