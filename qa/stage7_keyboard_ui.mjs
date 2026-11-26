// 7단계 X-09 #4 키보드만으로 주요 조작 (qa-reviewer, 선택 항목). 실행: node qa/stage7_keyboard_ui.mjs
// - 서버 PORT 3570, DB qa/out/s7_kb.db, FAKE_NOW 2026-11-24. CDP Input.dispatchKeyEvent로 Tab·Shift+Tab·Enter·Escape·문자 입력만 사용(클릭 없음)
// - 로그인(계정 선택) → 차주 계획 작성(입력·임시저장) → 상세 삭제 대화 Esc 닫힘(요청 0) → Enter 삭제 → 일정 상세 삭제 범위 대화 Esc 닫힘(요청 0)
import path from 'node:path';
import { Results, OUT, meIsExpr, waitAsync } from './lib.mjs';
import { cleanProcessEnv, bootServer, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const A = await bootServer({ port: 3570, db: path.join(OUT, 's7_kb.db'), fakeNow: '2026-11-24T10:00:00+09:00' });
const { B, U, api, qdb } = A;
const br = await launchBrowser({ cdpPort: 9570, profileName: 'chrome-profile-s7kb', prefix: 's7_kb' });
const t = await br.newTab('K'); const T = domTools(t, B, A);
const KEYS = { ArrowDown: [40, 'ArrowDown'], Tab: [9, 'Tab'], Enter: [13, 'Enter'], Escape: [27, 'Escape'], Space: [32, ' '] };
async function key(name, shift = false) {
  const [code, k] = KEYS[name];
  const base = { key: k, code: name === 'Space' ? 'Space' : name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers: shift ? 8 : 0 };
  await t.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  if (name === 'Enter') await t.cdp('Input.dispatchKeyEvent', { type: 'char', text: '\r', ...base });
  if (name === 'Space') await t.cdp('Input.dispatchKeyEvent', { type: 'char', text: ' ', ...base });
  await t.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(40);
}
const typeText = async (s) => { await t.cdp('Input.insertText', { text: s }); await sleep(40); };
/** Tab을 눌러 testid 요소에 포커스가 갈 때까지(최대 n회). 도달하면 누른 횟수, 못 하면 -1 */
async function tabTo(tid, n = 80) { for (let i = 1; i <= n; i++) { await key('Tab'); if (await t.ev(`document.activeElement?.dataset?.testid === ${JSON.stringify(tid)}`)) return i; } return -1; }
const mut = (since) => t.reqs.slice(since).filter((r) => r.method !== 'GET' && /\/api\//.test(r.url) && !/dev\/login/.test(r.url));
try {
  await t.fresh(`${B}/#/login`); await t.waitFor(q(`account-select-${U['fin.member']}`));
  const n1 = await tabTo(`account-select-${U['fin.member']}`); await key('Enter');
  R.check('X-09#4', `로그인: Tab ${n1}회로 김재무 선택 버튼 도달 → Enter → 로그인`, n1 > 0 && (await waitAsync(t.ev, meIsExpr('김재무'), 8000)), `tabs=${n1}`);
  await t.fresh(`${B}/#/team/2/new?type=plan&week=2026-11-27`); await t.waitFor(`${q('task-form')} && ${q('carry-source-select')} && !${q('carry-source-select')}.disabled`);
  const n1g = await tabTo('task-group'); await key('ArrowDown');
  const n2 = await tabTo('task-title'); await typeText('QA7 키보드 작성');
  const n3 = await tabTo('task-content'); await typeText('키보드로 입력한 내용');
  const g = await t.ev(`${q('task-group')}.value`);
  const n4 = await tabTo('save-draft'); const r0 = t.reqs.length; await key('Enter');
  await t.waitFor(`location.hash.startsWith('#/team/2')`);
  const made = qdb("SELECT * FROM weekly_tasks WHERE title='QA7 키보드 작성'")[0];
  R.check('X-09#4', `업무 작성: Tab으로 업무명(${n2})·주요 내용(${n3})·임시저장(${n4}) 이동, 문자 입력, Enter → 작성중 생성·현황 복귀(그룹 기본값 ${g})`, n2 > 0 && n3 > 0 && n4 > 0 && made?.status === 'draft' && made.content === '키보드로 입력한 내용', DQ({ made: made && made.status, m: mut(r0).length }));
  await t.fresh(`${B}/#/task/${made.task_id}`); await t.waitFor(q('task-delete'));
  const n5 = await tabTo('task-delete'); await key('Enter'); await t.waitFor(`${q('delete-dialog')}?.open`);
  const r1 = t.reqs.length; await key('Escape'); await sleep(300);
  const closed = await t.ev(`!${q('delete-dialog')}?.open`);
  R.check('X-09#4', `삭제 대화: Tab ${n5}회 → Enter로 열림 → Esc로 닫힘, 요청 0건·행 유지`, n5 > 0 && closed && mut(r1).length === 0 && !qdb('SELECT deleted_at FROM weekly_tasks WHERE task_id=?', made.task_id)[0].deleted_at, `closed=${closed}`);
  await t.ev(`${q('task-delete')}.focus()`); await key('Enter'); await t.waitFor(`${q('delete-dialog')}?.open`);
  const focusInDlg = await t.ev(`!!document.activeElement?.closest('[data-testid="delete-dialog"]')`);
  const n6 = await tabTo('delete-confirm', 10); await key('Enter'); await t.waitFor(`location.hash.startsWith('#/team/2')`); await sleep(300);
  R.check('X-09#4', `삭제 대화 열리면 포커스가 대화 안(${focusInDlg}), Tab ${n6}회로 삭제 버튼 → Enter → 삭제·현황 복귀`, focusInDlg && n6 > 0 && !!qdb('SELECT deleted_at FROM weekly_tasks WHERE task_id=?', made.task_id)[0].deleted_at, '');
  const e = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 키보드 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26', recurrence: { freq: 'weekly', end_type: 'count', count: 3 } })).json;
  await t.fresh(`${B}/#/calendar/event/${e.event_id}?date=2026-12-03`); await t.waitFor(q('event-delete'));
  const n7 = await tabTo('event-delete'); await key('Enter'); await t.waitFor(`${q('event-delete-dialog')}?.open`);
  const r2 = t.reqs.length; await key('Escape'); await sleep(300);
  const closed2 = await t.ev(`!${q('event-delete-dialog')}?.open`);
  R.check('X-09#4', `일정 삭제 범위 대화: Tab ${n7}회 → Enter로 열림 → Esc로 닫힘, 요청 0건, 회차 3개 유지`, n7 > 0 && closed2 && mut(r2).length === 0 && (await api('fin.member', 'GET', '/api/calendars/team-2/events?month=2026-12')).json.events.filter((x) => x.event_id === e.event_id).length === 2, '');
  R.check('공통', 'alert 0, 예외 0', t.dialogs.length === 0 && t.errs.length === 0, DQ(t.errs.slice(0, 2)));
} catch (err) {
  R.check('실행', '예외 없이 완료', false, String(err.stack || err).slice(0, 600));
} finally {
  R.save('s7_kb_results.json');
  await br.close(); await A.stop();
}
