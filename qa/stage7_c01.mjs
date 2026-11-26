// 7단계 C01 역할별 첫 화면 (qa-reviewer). 실행: node qa/stage7_c01.mjs
// - 서버 PORT 3576, DB qa/out/s7_c01.db, FAKE_NOW 2026-11-24, CDP 9576. 팀원·팀장·CFO 각각 #/ → 2026년 11월·기본 재무팀·드롭다운 순서·'+' 노출·팀 링크 이동
import path from 'node:path';
import { Results, OUT } from './lib.mjs';
import { cleanProcessEnv, bootServer, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const A = await bootServer({ port: 3576, db: path.join(OUT, 's7_c01.db'), fakeNow: '2026-11-24T10:00:00+09:00' });
const { B, api } = A;
const br = await launchBrowser({ cdpPort: 9576, profileName: 'chrome-profile-s7c01', prefix: 's7_c01' });
const t = await br.newTab('C'); const T = domTools(t, B, A);
const loaded = `(${q('calendar-count')} || ${q('calendar-empty')})`;
try {
  await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 재무 일정', all_day: true, start_date: '2026-11-25', end_date: '2026-11-25' });
  await api('plan.member', 'POST', '/api/calendars/team-1/events', { title: 'QA7 기획 일정', all_day: true, start_date: '2026-11-25', end_date: '2026-11-25' });
  const res = [];
  for (const who of ['fin.member', 'plan.leader', 'law.leader', 'cfo']) {
    await T.uiLogin(who);
    await t.fresh(`${B}/#/`); await t.waitFor(loaded); await sleep(200);
    const r = { who, title: await T.txt('calendar-title'), sel: await T.getVal('calendar-select'), opts: await t.ev(`[...${q('calendar-select')}.options].map(o=>o.textContent)`), add: await t.ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`), ev: await t.ev(`[...document.querySelectorAll('[data-testid^="calendar-event-"]')].map(a=>a.textContent.trim())`) };
    await T.setVal('calendar-select', 'cfo'); await sleep(400); r.addCfo = await t.ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`);
    for (const id of [1, 2, 3]) { await t.fresh(`${B}/#/`); await t.waitFor(loaded); await T.click(`team-link-${id}`); r[`team${id}`] = await t.waitFor(`location.hash.startsWith('#/team/${id}') && ${q('team-view')}`); }
    res.push(r);
  }
  R.check('C01', '팀원·팀장 2·CFO: #/ → 2026년 11월, 기본 재무팀(재무 일정만), 드롭다운 CFO→기획팀→재무팀→준법팀, 좌측 팀 링크 3개로 각 주간업무 이동, + 링크는 권한대로(팀원·팀장 = 재무팀에 있음·CFO 캘린더 없음 / CFO = 재무팀 없음·CFO 있음)', res.every((r) => r.title === '2026년 11월' && r.sel === 'team-2' && DQ(r.opts) === DQ(['CFO', '기획팀', '재무팀', '준법팀']) && r.ev.some((x) => /재무 일정/.test(x)) && !r.ev.some((x) => /기획 일정/.test(x)) && r.team1 && r.team2 && r.team3 && (r.who === 'cfo' ? r.add === 0 && r.addCfo > 0 : r.add > 0 && r.addCfo === 0)), DQ(res.map((r) => ({ who: r.who, sel: r.sel, add: r.add, addCfo: r.addCfo }))));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 600));
} finally {
  R.save('s7_c01_results.json');
  await br.close(); await A.stop();
}
