// 7단계 W02 신규: 모바일 360px 작성·수정 화면에서 카운터·버튼 겹침 없음 + 300자 '저장' 확정 (qa-reviewer). 실행: node qa/stage7_mobile_form.mjs
// - 서버 PORT 3575, DB qa/out/s7_mobile.db, FAKE_NOW 2026-11-24, CDP 9575, 360×760 모바일 에뮬레이션
import path from 'node:path';
import { Results, OUT } from './lib.mjs';
import { cleanProcessEnv, bootServer, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const A = await bootServer({ port: 3575, db: path.join(OUT, 's7_mobile.db'), fakeNow: '2026-11-24T10:00:00+09:00' });
const { B, qdb } = A;
const br = await launchBrowser({ cdpPort: 9575, profileName: 'chrome-profile-s7mob', prefix: 's7_mobile' });
const t = await br.newTab('M'); const T = domTools(t, B, A);
const RECTS = (tids) => t.ev(`(() => { const out = {}; for (const id of ${JSON.stringify(tids)}) { const e = document.querySelector('[data-testid="'+id+'"]'); if (e && e.offsetParent !== null) { const r = e.getBoundingClientRect(); out[id] = { l: r.left, r: r.right, t: r.top, b: r.bottom }; } } return { out, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
const overlaps = (o) => { const k = Object.keys(o); const res = []; for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) { const a = o[k[i]], b = o[k[j]]; if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) res.push(`${k[i]}×${k[j]}`); } return res; };
try {
  R.check('준비', '김재무 로그인', await T.uiLogin('fin.member'));
  await t.viewport(360, 760, true);
  await t.fresh(`${B}/#/team/2/new?type=plan&week=2026-11-27`); await t.waitFor(`${q('task-form')} && ${q('carry-source-select')} && !${q('carry-source-select')}.disabled`);
  await T.setVal('task-group', '회계'); await T.setVal('task-title', 'QA7 모바일 300자'); await T.setVal('task-content', '한'.repeat(300));
  const m1 = await RECTS(['task-content', 'task-content-counter', 'save-draft', 'save-confirm', 'task-form-cancel', 'carry-source-select', 'task-author']);
  const cnt = await T.txt('task-content-counter');
  await t.shot('360_new_300');
  R.check('W02/360', `360px 작성 화면: 카운터(${cnt})·임시저장·저장·취소·입력 칸 겹침 없음, 가로 스크롤 없음`, overlaps(m1.out).length === 0 && m1.sw <= m1.vw && Object.keys(m1.out).length === 7 && /300\s*\/\s*300/.test(cnt || ''), DQ({ ov: overlaps(m1.out), sw: m1.sw, vw: m1.vw, n: Object.keys(m1.out) }));
  await T.click('save-confirm'); await t.waitFor(`location.hash.startsWith('#/team/2')`); await sleep(300);
  const r = qdb("SELECT * FROM weekly_tasks WHERE title='QA7 모바일 300자'")[0];
  const d = await T.dot(`task-status-${r?.task_id}`);
  R.check('W02/360', '300자 저장 → 확정(녹색), 확정자 김재무', r?.status === 'confirmed' && [...r.content].length === 300 && d?.green, DQ({ s: r?.status, d }));
  await t.fresh(`${B}/#/task/${r.task_id}/edit`); await t.waitFor(q('save-confirm'));
  const m2 = await RECTS(['task-content', 'task-content-counter', 'save-draft', 'save-confirm', 'task-form-cancel', 'task-edit-status', 'task-edit-meta']);
  await t.shot('360_edit');
  R.check('W02/360', '360px 수정 화면: 카운터·버튼·상태 줄 겹침 없음, 가로 스크롤 없음', overlaps(m2.out).length === 0 && m2.sw <= m2.vw, DQ({ ov: overlaps(m2.out), sw: m2.sw }));
  await t.fresh(`${B}/#/calendar/new?calendar=team-2&date=2026-11-30`); await t.waitFor(q('event-form'));
  const m3 = await RECTS(['event-title', 'event-description', 'event-description-counter', 'event-save', 'event-cancel', 'event-recurrence-freq']);
  R.check('W02/C02/360', '360px 일정 등록 화면: 입력·카운터·저장·취소 겹침 없음, 가로 스크롤 없음', overlaps(m3.out).length === 0 && m3.sw <= m3.vw, DQ({ ov: overlaps(m3.out), sw: m3.sw }));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 600));
} finally {
  R.save('s7_mobile_results.json');
  await br.close(); await A.stop();
}
