// 7단계 통합 흐름 독립 검증 (qa-reviewer) — X-01 업무 수명주기, X-02 캘린더+업무·다른 탭 계정 전환, X-10 금요일 보고 열람,
// 그리고 7단계 변경 재검증(삭제 후 뒤로 가기, favicon 404 없음). 실행: node qa/stage7_flow_ui.mjs
// - 서버 PORT 3510, DB qa/out/s7_flow.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 11/27)
// - headless Chrome CDP 9510, 브라우저 시간대 America/Los_Angeles. 탭 A·B는 같은 쿠키 저장소를 공유한다.
// - 데이터 준비 일부는 API, 판정은 화면(DOM) + 서버 응답 + DB. 가상 계정만. 제품 코드는 수정하지 않는다.
// - 결과 qa/out/s7_flow_results.json, 스크린샷 qa/out/s7_flow_*.png
import path from 'node:path';
import { Results, OUT } from './lib.mjs';
import { cleanProcessEnv, bootServer, launchBrowser, domTools, q, sleep, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const FN = '2026-11-24T10:00:00+09:00';
const A = await bootServer({ port: 3510, db: path.join(OUT, 's7_flow.db'), fakeNow: FN });
const { B, U, api, qdb } = A;
const br = await launchBrowser({ cdpPort: 9510, profileName: 'chrome-profile-s7flow', prefix: 's7_flow' });
const tA = await br.newTab('A');
const T = domTools(tA, B, A);
const row = (id) => qdb('SELECT * FROM weekly_tasks WHERE task_id=?', id)[0];
const total = () => qdb('SELECT COUNT(*) n FROM weekly_tasks')[0].n;
const posts = (t, since, re = /\/api\/tasks$/) => t.reqs.slice(since).filter((r) => r.method !== 'GET' && re.test(new URL(r.url).pathname));
const K300 = '가나다라마바사아자차'.repeat(30);
const loadedTeam = `${q('team-view')} && (${q('plan-list')} || ${q('plan-empty')} || ${q('plan-filter-empty')})`;
const loadedCal = `(${q('calendar-count')} || ${q('calendar-empty')} || ${q('calendar-error')})`;
const comments = async (who, id) => { const r = await api(who, 'GET', `/api/tasks/${id}/comments`); return { s: r.status, n: r.json?.comments?.length, vc: r.json?.visible_count, ids: (r.json?.comments || []).map((c) => c.comment_id) }; };
const listItem = (tab, id) => tab.ev(`(() => { const e=${q(`task-item-${id}`)}; if(!e) return null; return { text: e.innerText.replace(/\\s+/g,' '), cc: (${q(`task-comment-count-${id}`)}||{}).textContent ?? null, badge: (${q(`task-source-badge-${id}`)}||{}).textContent ?? null, drop: !!${q(`task-drop-badge-${id}`)} }; })()`);

try {
  // =====================================================================
  // X-01 업무 수명주기 (W02~W07, U01, P02)
  // =====================================================================
  R.check('X-01 준비', '김재무 화면 로그인(#/login → /api/me)', await T.uiLogin('fin.member'));
  // #1 김재무 11/27 보고 차주 계획 300자 저장(확정)
  await tA.fresh(`${B}/#/team/2/new?type=plan&week=2026-11-27`); await tA.waitFor(`${q('task-form')} && ${q('carry-source-select')} && !${q('carry-source-select')}.disabled`);
  const grpOpts = await tA.ev(`[...${q('task-group')}.options].map(o=>o.value).filter(Boolean)`);
  await T.setVal('task-group', '자금'); await T.setVal('task-title', '자금수지 점검'); await T.setVal('task-date', '2026-12-02');
  await T.setVal('task-content', K300 + '가');
  let r0 = tA.reqs.length;
  await T.click('save-confirm'); await sleep(500);
  const e301 = { posts: posts(tA, r0).length, err: await tA.ev(`(${q('field-error-content')}||${q('task-form-error')}||{}).textContent ?? ''`), counter: await T.txt('task-content-counter') };
  R.check('X-01#1/W02', '301자 입력 후 저장 → 화면 오류, 요청 0건', e301.posts === 0 && /300/.test(e301.err), DQ(e301));
  await T.setVal('task-content', K300);
  const counter = await T.txt('task-content-counter');
  r0 = tA.reqs.length;
  await T.click('save-confirm');
  await tA.waitFor(`location.hash.startsWith('#/team/2') && ${loadedTeam}`);
  const P = qdb("SELECT * FROM weekly_tasks WHERE title='자금수지 점검' AND kind='plan' AND deleted_at IS NULL")[0];
  const pb = posts(tA, r0)[0]?.body ? JSON.parse(posts(tA, r0)[0].body) : {};
  let d = await T.dot(`task-status-${P?.task_id}`);
  R.check('X-01#1/W02/W07', `그룹 선택지 자금·회계만, 300자 '저장' → 현황(11/27) 복귀, 녹색·확정, 확정자 김재무, 카운터 300/300, 요청에 등록자 필드 없음`, DQ(grpOpts) === DQ(['자금', '회계']) && P && [...P.content].length === 300 && P.status === 'confirmed' && P.confirmed_by === U['fin.member'] && P.created_by === U['fin.member'] && d?.green && d.label === '확정' && (await T.hash()).startsWith('#/team/2?week=2026-11-27') && /300\s*\/\s*300/.test(counter || '') && pb.action === 'confirm' && !('created_by' in pb), DQ({ grpOpts, counter, d, h: await T.hash(), st: P?.status }));
  const api301 = await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'QA7 301', content: K300 + '가' });
  R.check('X-01#1/W02', 'API 직접 301자 → 400 fields.content "(현재 301자)"', api301.status === 400 && /현재 301자/.test(api301.json?.error?.fields?.content || ''), api301.text.slice(0, 200));
  await tA.reload(); await tA.waitFor(loadedTeam); d = await T.dot(`task-status-${P.task_id}`);
  R.check('X-01#14', '#1 후 새로고침 → 같은 상태(녹색)', d?.green, DQ(d));
  await tA.shot('x01_1_confirmed');

  // #2·#3 이재무장 수정 화면 → 저장 없음·안내 → 내용 변경 임시저장
  R.check('X-01 준비', '이재무장 로그인', await T.uiLogin('fin.leader'));
  await tA.fresh(`${B}/#/task/${P.task_id}/edit`); await tA.waitFor(q('task-form'));
  const ed2 = { save: await T.exists('save-confirm'), only: await T.txt('confirm-owner-only'), author: await T.getVal('task-author') };
  R.check('X-01#2/W08', "이재무장 수정 화면: '저장' 없음, '원등록자만 확정할 수 있습니다', 등록자 김재무", !ed2.save && /원등록자만 확정할 수 있습니다/.test(ed2.only || '') && ed2.author === '김재무', DQ(ed2));
  await T.setVal('task-content', K300.slice(0, 290) + '팀장수정');
  await T.click('save-draft'); await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-11-27') && ${loadedTeam}`);
  let p = row(P.task_id); d = await T.dot(`task-status-${P.task_id}`);
  R.check('X-01#3/W03/U01', '임시저장 → 현황 복귀, 회색·작성중, 원등록자 김재무, 수정자 이재무장, 확정자 비움', p.status === 'draft' && p.created_by === U['fin.member'] && p.updated_by === U['fin.leader'] && p.confirmed_by === null && d?.gray && d.label === '작성중', DQ({ s: p.status, cb: p.created_by, ub: p.updated_by, d }));
  await tA.reload(); await tA.waitFor(loadedTeam); d = await T.dot(`task-status-${P.task_id}`);
  R.check('X-01#14', '#3 후 새로고침 → 회색 유지', d?.gray && d.label === '작성중', DQ(d));
  // #4 이재무장 API confirm → 403
  let vBefore = row(P.task_id).version;
  let rc = await api('fin.leader', 'PATCH', `/api/tasks/${P.task_id}`, { version: vBefore, action: 'confirm' });
  const rcWrong = await api('fin.leader', 'PATCH', `/api/tasks/${P.task_id}`, { version: vBefore + 5, action: 'confirm', content: 'x' });
  R.check('X-01#4/W03/W08', '이재무장 API confirm(맞는·틀린 version) → 403 CONFIRM_FORBIDDEN, 행 불변', rc.status === 403 && rc.json?.error?.code === 'CONFIRM_FORBIDDEN' && rcWrong.status === 403 && rcWrong.json?.error?.code === 'CONFIRM_FORBIDDEN' && row(P.task_id).version === vBefore && row(P.task_id).status === 'draft', `${rc.status} ${rc.json?.error?.code} / ${rcWrong.status} ${rcWrong.json?.error?.code}`);
  const rcPlan = await api('plan.leader', 'PATCH', `/api/tasks/${P.task_id}`, { version: vBefore, action: 'confirm' });
  const rcCfo = await api('cfo', 'PATCH', `/api/tasks/${P.task_id}`, { version: vBefore, action: 'confirm' });
  const rcCfoD = await api('cfo', 'PATCH', `/api/tasks/${P.task_id}`, { version: vBefore, action: 'draft', title: 'x' });
  R.check('X-01#4/W03', '다른 팀장 최기획장 confirm 403 CONFIRM_FORBIDDEN, CFO confirm·draft 403 FORBIDDEN', rcPlan.status === 403 && rcPlan.json?.error?.code === 'CONFIRM_FORBIDDEN' && rcCfo.status === 403 && rcCfo.json?.error?.code === 'FORBIDDEN' && rcCfoD.status === 403 && rcCfoD.json?.error?.code === 'FORBIDDEN' && row(P.task_id).version === vBefore, `${rcPlan.json?.error?.code} ${rcCfo.json?.error?.code} ${rcCfoD.json?.error?.code}`);
  // #5 김재무 다시 저장
  R.check('X-01 준비', '김재무 로그인', await T.uiLogin('fin.member'));
  await tA.fresh(`${B}/#/task/${P.task_id}/edit`); await tA.waitFor(q('save-confirm'));
  await T.click('save-confirm'); await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-11-27') && ${loadedTeam}`);
  p = row(P.task_id); d = await T.dot(`task-status-${P.task_id}`);
  R.check('X-01#5/W03', '김재무 저장 → 녹색, 확정자 김재무', p.status === 'confirmed' && p.confirmed_by === U['fin.member'] && d?.green, DQ({ s: p.status, d }));
  // #6 박기획·CFO 코멘트(화면)
  const vP = row(P.task_id).version;
  for (const who of ['plan.member', 'cfo']) {
    R.check('X-01 준비', `${who} 로그인`, await T.uiLogin(who));
    await tA.fresh(`${B}/#/task/${P.task_id}`); await tA.waitFor(`${q('comment-input')} && ${q('comment-list')} || ${q('comment-empty')}`);
    await T.setVal('comment-input', `QA7 ${A.NAME[who]} 코멘트`); await T.click('comment-submit');
    await tA.waitFor(`[...document.querySelectorAll('[data-testid^="comment-body-"]')].some(e=>/${A.NAME[who]} 코멘트/.test(e.textContent))`);
  }
  const cm = qdb('SELECT c.*, u.display_name n FROM task_comments c JOIN users u ON u.user_id=c.created_by WHERE task_id=? AND c.deleted_at IS NULL', P.task_id);
  const det6 = await tA.ev(`[...document.querySelectorAll('[data-testid^="comment-item-"]')].map(e=>e.innerText.replace(/\\s+/g,' '))`);
  await tA.fresh(`${B}/#/team/2?week=2026-11-27`); await tA.waitFor(loadedTeam);
  let li = await listItem(tA, P.task_id); d = await T.dot(`task-status-${P.task_id}`);
  R.check('X-01#6/P02', '박기획·강씨에프오 코멘트 → 작성자 이름·등록일 2026-11-24 표시, 업무 녹색·version 불변, 현황 "코멘트 2"', cm.length === 2 && DQ(cm.map((c) => c.n).sort()) === DQ(['강씨에프오', '박기획']) && row(P.task_id).version === vP && row(P.task_id).status === 'confirmed' && li?.cc === '코멘트 2' && d?.green && det6.every((x) => /2026-11-24/.test(x)), DQ({ det6, li }));
  await tA.shot('x01_6_comments');

  // #7 김재무 실적 생성
  R.check('X-01 준비', '김재무 로그인', await T.uiLogin('fin.member'));
  await tA.fresh(`${B}/#/task/${P.task_id}`); await tA.waitFor(q('task-to-actual'));
  await T.click('task-to-actual'); await tA.waitFor(q('derive-dialog'));
  await T.click('derive-confirm'); await tA.waitFor(`/#\\/task\\/\\d+\\/edit/.test(location.hash)`);
  const Aid = Number((await T.hash()).match(/task\/(\d+)\/edit/)?.[1]);
  const Ar = row(Aid); const pAfter = row(P.task_id);
  const cA = await comments('fin.member', Aid);
  R.check('X-01#7/W04/P02/U01', '실적 생성 → 12/04 보고 실적 작성중, 등록자 김재무, source=P, 원본 불변(version·확정), 새 실적 코멘트 0건, 확정 이력 미복사', Ar?.kind === 'actual' && Ar.report_date === '2026-12-04' && Ar.status === 'draft' && Ar.created_by === U['fin.member'] && Ar.source_task_id === P.task_id && Ar.confirmed_by === null && pAfter.version === vP && pAfter.status === 'confirmed' && cA.s === 200 && cA.n === 0 && Ar.content === pAfter.content, DQ({ Ar: Ar && [Ar.kind, Ar.report_date, Ar.status], cA }));
  // 박기획(다른 팀원) 실적 생성은 이미 있으므로 409 + 존재 안내 / CFO 403
  const ta2 = await api('plan.member', 'POST', `/api/tasks/${P.task_id}/to-actual`);
  const taC = await api('cfo', 'POST', `/api/tasks/${P.task_id}/to-actual`);
  R.check('X-01#7/W04', '같은 계획 재실적 생성(박기획) 409 DUPLICATE_DERIVED, CFO 403', ta2.status === 409 && ta2.json?.error?.code === 'DUPLICATE_DERIVED' && taC.status === 403, `${ta2.status} ${ta2.json?.error?.code} ${taC.status}`);

  // #8 12/04 보고 회계 필터 → 차주 계획 작성 → 후보에서 실적 → 그룹 자금 → 저장
  await tA.fresh(`${B}/#/team/2?week=2026-12-04&group=${encodeURIComponent('회계')}`); await tA.waitFor(loadedTeam);
  const newHref = await tA.ev(`${q('task-new-link-plan')}.getAttribute('href')`);
  await T.click('task-new-link-plan');
  await tA.waitFor(`${q('task-form')} && ${q('carry-source-select')} && !${q('carry-source-select')}.disabled && /건|없습니다/.test((${q('carry-source-status')}||{}).textContent||'')`);
  let opts = await tA.ev(`[...${q('carry-source-select')}.options].map(o=>[o.value,o.textContent])`);
  await T.setVal('carry-source-select', String(Aid)); await T.setVal('task-group', '자금');
  const filled = { t: await T.getVal('task-title'), c: (await T.getVal('task-content'))?.length, g: await T.getVal('task-group') };
  r0 = tA.reqs.length;
  await T.click('save-confirm');
  await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-12-04') && ${loadedTeam}`); await sleep(300);
  const C = qdb("SELECT * FROM weekly_tasks WHERE source_action='carry' AND source_task_id=? AND deleted_at IS NULL", Aid)[0];
  const h8 = await T.hash();
  const inFiltered = await T.exists(`task-item-${C?.task_id}`);
  await T.setVal('group-filter', ''); await sleep(200);
  const gf = await tA.ev(`(() => { const g=${q('group-filter')}; return g ? (g.tagName==='SELECT' ? [...g.options].map(o=>o.value+':'+o.textContent) : g.innerText) : null; })()`);
  R.check('X-01#8/W04/W06/W07', `작성 링크가 group 유지(${newHref}), 후보에 실적(12/04)·원 계획(11/27) 모두, 업무명·내용 채움·그룹 자금, 저장 → 확정 이월 계획(source=실적, 등록자 김재무), 회계 필터 현황 복귀(이월 계획은 자금이라 미표시)`, /group=%ED%9A%8C%EA%B3%84|group=회계/.test(newHref) && opts.some((o) => Number(o[0]) === Aid) && opts.some((o) => Number(o[0]) === P.task_id) && filled.t === '자금수지 점검' && filled.c === [...row(P.task_id).content].length && filled.g === '자금' && C && C.status === 'confirmed' && C.created_by === U['fin.member'] && C.report_date === '2026-12-04' && C.kind === 'plan' && /group=(%ED%9A%8C%EA%B3%84|회계)/.test(h8) && !inFiltered, DQ({ opts, filled, h8, inFiltered, C: C && [C.task_id, C.status] }));
  // 전체로 보기
  await tA.fresh(`${B}/#/team/2?week=2026-12-04`); await tA.waitFor(loadedTeam);
  li = await listItem(tA, C.task_id); const liA = await listItem(tA, Aid);
  R.check('X-01#8/W06', `'전체'에서 이월 계획(이월 배지·녹색)과 생성 실적(실적 생성 배지·회색) 보임, 등록자 김재무`, li?.badge === '이월' && /등록자 김재무/.test(li.text) && !!liA?.badge && /등록자 김재무/.test(liA.text), DQ({ li, liA, gf }));
  // #9 원 계획 선택 → 이미 이월됨
  await tA.fresh(`${B}/#/team/2/new?type=plan&week=2026-12-04`);
  await tA.waitFor(`${q('carry-source-select')} && !${q('carry-source-select')}.disabled && /건|없습니다/.test((${q('carry-source-status')}||{}).textContent||'')`);
  opts = await tA.ev(`[...${q('carry-source-select')}.options].map(o=>[o.value,o.textContent])`);
  await T.setVal('carry-source-select', String(P.task_id));
  const ex9 = await tA.ev(`({ notice: ${q('carry-existing-notice')}.hidden ? null : ${q('carry-existing-notice')}.innerText, d: ${q('save-draft')}.disabled, c: ${q('save-confirm')}.disabled })`);
  const dup9 = await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-12-04', kind: 'plan', group_name: '자금', title: 'QA7 dup', carry_from_task_id: P.task_id });
  R.check('X-01#9/W04', '원 계획·실적 모두 "(이미 이월됨)", 원 계획 선택 시 안내·저장 비활성, API 409 DUPLICATE_DERIVED', opts.filter((o) => [P.task_id, Aid].includes(Number(o[0]))).every((o) => /이미 이월됨/.test(o[1])) && ex9.d && ex9.c && /이미 이월/.test(ex9.notice || '') && dup9.status === 409 && dup9.json?.error?.code === 'DUPLICATE_DERIVED', DQ({ opts, ex9, dup: dup9.json?.error?.code }));
  // 오재무(재무팀 업무 없음) 후보 0건, 이재무장 이월 시도 403
  const cand7 = await api('fin.member2', 'GET', '/api/tasks/carry-candidates?team_id=2&report_date=2026-12-04');
  const carryLeader = await api('fin.leader', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-12-11', kind: 'plan', group_name: '자금', title: 'QA7 x', carry_from_task_id: C.task_id });
  R.check('X-01#9/W04', '오재무 후보 0건, 이재무장이 김재무 업무로 이월 403 CARRY_NOT_OWNER', cand7.status === 200 && cand7.json.items.length === 0 && carryLeader.status === 403 && carryLeader.json?.error?.code === 'CARRY_NOT_OWNER', `${cand7.json?.items?.length} ${carryLeader.json?.error?.code}`);

  // #10 박기획 Drop 임시저장
  R.check('X-01 준비', '박기획 로그인', await T.uiLogin('plan.member'));
  await tA.fresh(`${B}/#/task/${C.task_id}/edit`); await tA.waitFor(q('drop-checkbox'));
  await tA.ev(`${q('drop-checkbox')}.click()`); await T.click('save-draft');
  await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-12-04') && ${loadedTeam}`);
  let c = row(C.task_id);
  R.check('X-01#10/W05/U01', 'Drop + 임시저장 → is_dropped 1·작성중, 원등록자 김재무, 수정자 박기획', c.is_dropped === 1 && c.status === 'draft' && c.created_by === U['fin.member'] && c.updated_by === U['plan.member'], DQ({ dr: c.is_dropped, s: c.status }));
  // #11 김재무 저장
  R.check('X-01 준비', '김재무 로그인', await T.uiLogin('fin.member'));
  await tA.fresh(`${B}/#/task/${C.task_id}/edit`); await tA.waitFor(q('save-confirm'));
  await T.click('save-confirm'); await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-12-04') && ${loadedTeam}`);
  c = row(C.task_id); li = await listItem(tA, C.task_id); d = await T.dot(`task-status-${C.task_id}`);
  await tA.fresh(`${B}/#/task/${C.task_id}`); await tA.waitFor(q('task-detail'));
  const det11 = { toActual: await T.exists('task-to-actual'), dropped: await T.txt('task-detail-dropped'), derDrop: await T.txt('task-derive-dropped') };
  const cand11 = await api('fin.member', 'GET', '/api/tasks/carry-candidates?team_id=2&report_date=2026-12-11');
  const ta11 = await api('fin.member', 'POST', `/api/tasks/${C.task_id}/to-actual`);
  R.check('X-01#11/W05', "김재무 저장 → 'Drop · 확정'(Drop 배지 + 녹색), 이월 배지, 상세 실적 생성 버튼 없음 + Drop 안내, 12/11 후보에 없음, API to-actual 409 TASK_DROPPED", c.status === 'confirmed' && c.is_dropped === 1 && li?.drop && li.badge === '이월' && /Drop\s*·\s*확정/.test(li.text) && d?.green && !det11.toActual && /Drop/.test(det11.dropped || '') && !cand11.json.items.some((x) => x.task_id === C.task_id) && ta11.status === 409 && ta11.json?.error?.code === 'TASK_DROPPED', DQ({ li, det11, ta: ta11.json?.error?.code }));
  await tA.shot('x01_11_drop_confirmed');
  const dropLeader = await api('fin.leader', 'PATCH', `/api/tasks/${C.task_id}`, { version: c.version, is_dropped: false, action: 'confirm' });
  const dropCfo = await api('cfo', 'PATCH', `/api/tasks/${C.task_id}`, { version: c.version, is_dropped: false });
  const dropDirect = await api('fin.member', 'PATCH', `/api/tasks/${P.task_id}`, { version: row(P.task_id).version, is_dropped: true });
  R.check('X-01#11/W05', '이재무장 Drop+confirm 403 CONFIRM_FORBIDDEN, CFO is_dropped 403, 직접 입력 계획 Drop 400 fields.is_dropped', dropLeader.status === 403 && dropLeader.json?.error?.code === 'CONFIRM_FORBIDDEN' && dropCfo.status === 403 && dropDirect.status === 400 && !!dropDirect.json?.error?.fields?.is_dropped && row(C.task_id).version === c.version, `${dropLeader.json?.error?.code} ${dropCfo.status} ${dropDirect.status}`);
  // #12 네 계정 코멘트 동일
  const v12 = {};
  for (const who of ['fin.member', 'fin.member2', 'law.leader', 'cfo']) v12[who] = { P: await comments(who, P.task_id), A: await comments(who, Aid), C: await comments(who, C.task_id) };
  const same12 = Object.values(v12).every((v) => v.P.n === 2 && v.P.vc === 2 && v.A.n === 0 && v.C.n === 0 && DQ(v.P.ids) === DQ(v12['fin.member'].P.ids));
  const lists12 = {};
  for (const who of ['fin.member', 'fin.member2', 'law.leader', 'cfo']) { const w = await api(who, 'GET', '/api/teams/2/weekly?week=2026-11-27'); const all = [...(w.json?.actual?.items || w.json?.actual || []), ...(w.json?.plan?.items || w.json?.plan || [])]; lists12[who] = all.find((x) => x.task_id === P.task_id)?.comment_count; }
  R.check('X-01#12/P02', '김재무·오재무·한준법장·강씨에프오: 원 계획 코멘트 2(같은 id), 파생 실적·이월 계획 0, 현황 comment_count 2', same12 && Object.values(lists12).every((n) => n === 2), DQ({ lists12, ids: v12['fin.member'].P.ids }));
  // #13 박기획 원 계획 삭제(화면) + 뒤로 가기
  R.check('X-01 준비', '박기획 로그인', await T.uiLogin('plan.member'));
  await tA.fresh(`${B}/#/team/2?week=2026-11-27`); await tA.waitFor(loadedTeam);
  await T.click(`task-link-${P.task_id}`); await tA.waitFor(q('task-delete'));
  await T.click('task-delete'); await tA.waitFor(q('delete-dialog'));
  const dlg = await T.txt('delete-dialog');
  await T.click('delete-confirm'); await tA.waitFor(`location.hash.startsWith('#/team/2') && ${loadedTeam}`); await sleep(300);
  const afterDel = { h: await T.hash(), inList: await T.exists(`task-item-${P.task_id}`), row: row(P.task_id) };
  await tA.ev('history.back()'); await sleep(900);
  const back = { h: await T.hash(), nf: await T.exists('task-not-found'), team: await T.exists('team-view'), detail: await T.exists('task-detail') };
  R.check('X-01#13/P01', '박기획 원 계획 삭제(대화에 대상 표시) → 목록 제외, deleted_by 박기획·deleted_at 기록(행 유지)', /자금수지 점검/.test(dlg || '') && !afterDel.inList && afterDel.row.deleted_by === U['plan.member'] && !!afterDel.row.deleted_at, DQ({ dlg: (dlg || '').slice(0, 120), h: afterDel.h }));
  R.check('D7/뒤로', '업무 삭제 후 브라우저 뒤로 → 삭제 전 화면(찾을 수 없음 아님)', !back.nf && (back.team || back.detail === false) && !back.h.startsWith(`#/task/${P.task_id}`), DQ(back));
  await tA.fresh(`${B}/#/task/${Aid}`); await tA.waitFor(q('task-detail'));
  const srcA = await T.txt('task-source');
  await tA.fresh(`${B}/#/task/${C.task_id}`); await tA.waitFor(q('task-detail'));
  const srcC = await tA.ev(`(${q('task-source-link')}||{}).getAttribute?.('href') ?? null`);
  const cmP = await comments('fin.member', P.task_id); const cmA = await comments('fin.member', Aid); const cmC = await comments('fin.member', C.task_id);
  R.check('X-01#13/P02', `실적 상세 "원본 삭제됨", 이월 계획 출처 링크 = 실적(#/task/${Aid}) 유지, 원 계획 코멘트 API 404, 파생 항목 코멘트 200`, /원본 삭제됨/.test(srcA || '') && srcC === `#/task/${Aid}` && cmP.s === 404 && cmA.s === 200 && cmC.s === 200, DQ({ srcA, srcC, cmP: cmP.s }));

  // W07 신규: 과거 주차(11/20, 그룹 회계)에서 이월 계획·실적 생성 실적 저장 시 복귀
  {
    const p13 = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-13', kind: 'plan', group_name: '회계', title: 'QA7 과거 계획' })).json;
    const a20 = (await api('fin.member', 'POST', `/api/tasks/${p13.task_id}/to-actual`)).json;
    const c20 = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-20', kind: 'plan', group_name: '회계', title: 'QA7 과거 이월', carry_from_task_id: p13.task_id })).json;
    R.check('X-01 준비', '김재무 로그인', await T.uiLogin('fin.member'));
    const res = [];
    for (const id of [a20.task_id, c20.task_id]) {
      const base = `#/team/2?week=2026-11-20&group=${encodeURIComponent('회계')}`;
      await tA.fresh(`${B}/${base}`); await tA.waitFor(loadedTeam);
      await T.click(`task-link-${id}`); await tA.waitFor(q('task-edit'));
      await T.click('task-edit'); await tA.waitFor(q('save-draft'));
      await T.click('save-draft'); await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-11-20') && ${loadedTeam}`);
      const h1 = await T.hash(); const s1 = row(id).status;
      await T.click(`task-link-${id}`); await tA.waitFor(q('task-edit')); await T.click('task-edit'); await tA.waitFor(q('save-confirm'));
      await T.click('save-confirm'); await tA.waitFor(`location.hash.startsWith('#/team/2?week=2026-11-20') && ${loadedTeam}`);
      const h2 = await T.hash(); await tA.reload(); await tA.waitFor(loadedTeam);
      const dd = await T.dot(`task-status-${id}`); const g = (await api('fin.member', 'GET', `/api/tasks/${id}`)).json;
      res.push({ id, h1, s1, h2, dd, st: g.status, cb: g.confirmed_by?.display_name });
    }
    R.check('X-01/W07', '과거 주차 11/20·회계에서 실적 생성 실적·이월 계획: 임시저장 후 같은 현황(작성중) → 저장 후 같은 현황(확정자 김재무) → 새로고침 후 confirmed', res.every((x) => /week=2026-11-20&group=(%ED%9A%8C%EA%B3%84|회계)/.test(x.h1) && x.s1 === 'draft' && /week=2026-11-20&group=(%ED%9A%8C%EA%B3%84|회계)/.test(x.h2) && x.dd?.green && x.st === 'confirmed' && x.cb === '김재무'), DQ(res));
  }

  // =====================================================================
  // X-02 캘린더 + 업무 동시 사용, 다른 탭의 계정 전환
  // =====================================================================
  const tB = await br.newTab('B');
  const TB = domTools(tB, B, A);
  // 준비: 김재무 확정 업무 W (재무팀 11/27)
  const W = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'actual', group_name: '회계', title: 'QA7 확정 업무 W', content: '원래 내용', action: 'confirm' })).json;
  const single = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 단건 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26' })).json;
  R.check('X-02 준비', '김재무 로그인(탭 A)', await T.uiLogin('fin.member'));
  // #1 드롭다운 준법팀 → 재무팀 현황 → 업무 상세 → 배너
  await tA.fresh(`${B}/#/`); await tA.waitFor(loadedCal);
  await T.setVal('calendar-select', 'team-3'); await tA.waitFor(`location.hash.includes('calendar=team-3')`); await sleep(300);
  await T.click('team-link-2'); await tA.waitFor(loadedTeam);
  await T.click(`task-link-${W.task_id}`); await tA.waitFor(q('task-detail'));
  await T.click('banner-home-link'); await tA.waitFor(loadedCal); await sleep(300);
  const sel1 = await T.getVal('calendar-select');
  R.check('X-02#1/C01', '드롭다운 준법팀 → 재무팀 현황 → 업무 상세 → 배너 클릭 → 같은 탭 캘린더 선택 준법팀 유지', sel1 === 'team-3', sel1);
  // #2 탭 A 재무팀 반복 일정 등록(화면)
  await tA.fresh(`${B}/#/calendar/new?calendar=team-2&date=2026-11-30`); await tA.waitFor(q('event-form'));
  await T.setVal('event-title', 'QA7 주간 회의'); await T.setVal('event-recurrence-freq', 'weekly'); await sleep(100);
  await T.setVal('event-recurrence-end', 'count'); await sleep(100); await T.setVal('event-recurrence-count', '4');
  await T.click('event-save'); await tA.waitFor(`location.hash.startsWith('#/?calendar=team-2&month=2026-11') && ${loadedCal}`);
  const EV = qdb("SELECT * FROM calendar_events WHERE title='QA7 주간 회의'")[0];
  R.check('X-02#2/C02', '탭 A 반복 일정 등록 → 해당 월 캘린더 복귀, 등록자 김재무, 매주 4회', EV && EV.created_by === U['fin.member'] && EV.rec_freq === 'weekly' && EV.rec_count === 4 && (await T.hash()) === '#/?calendar=team-2&month=2026-11', DQ(EV && { f: EV.rec_freq, c: EV.rec_count }));
  // 탭 B: 김재무 확정 업무 수정 화면(저장 보임)
  await tB.fresh(`${B}/#/task/${W.task_id}/edit`); await tB.waitFor(q('save-confirm'));
  await TB.setVal('task-content', '탭B에서 바꾼 내용');
  const wV = row(W.task_id).version;
  // #3 탭 A에서 #/login → 박기획
  R.check('X-02#3/U02', '탭 A에서 주소 #/login → 박기획 선택 → 세션 교체', await T.switchInTab('plan.member'));
  // #4 탭 B 저장
  r0 = tB.reqs.length;
  await TB.click('save-confirm'); await tB.waitFor(`${q('task-form-error')} && !${q('task-form-error')}.hidden`);
  const e4 = { msg: await TB.txt('task-form-error'), val: await TB.getVal('task-content'), h: await TB.hash(), body: posts(tB, r0, /\/api\/tasks\/\d+$/)[0]?.body };
  const w4 = row(W.task_id);
  R.check('X-02#4/W08', '탭 B(화면은 김재무) 저장 → 서버는 박기획으로 판단 403 CONFIRM_FORBIDDEN 안내, 입력 보존, 수정 화면 유지, 데이터 불변', /원등록자만 확정/.test(e4.msg || '') && e4.val === '탭B에서 바꾼 내용' && e4.h.startsWith(`#/task/${W.task_id}/edit`) && w4.version === wV && w4.status === 'confirmed' && w4.content === '원래 내용', DQ(e4));
  await tB.shot('x02_4_confirm_forbidden');
  await TB.click('save-draft'); await tB.waitFor(`location.hash.startsWith('#/team/2') && ${loadedTeam}`);
  const w4b = row(W.task_id);
  R.check('X-02#4/U01', '같은 탭 B에서 임시저장 → 성공(현황 복귀), 수정자 박기획·작성중·원등록자 김재무', w4b.status === 'draft' && w4b.updated_by === U['plan.member'] && w4b.created_by === U['fin.member'] && w4b.content === '탭B에서 바꾼 내용', DQ({ s: w4b.status, ub: w4b.updated_by }));
  // #5 박기획 탭 A에서 회차 수정, 다른 일정 삭제
  await tA.fresh(`${B}/#/calendar/event/${EV.event_id}/edit?date=2026-12-07&scope=occurrence`); await tA.waitFor(q('event-form'));
  await T.setVal('event-start-time', '14:00'); await T.setVal('event-end-time', '15:00'); await T.click('event-save');
  await tA.waitFor(`location.hash.startsWith('#/?calendar=team-2&month=2026-12') && ${loadedCal}`);
  const exc = qdb('SELECT * FROM calendar_event_exceptions WHERE event_id=? AND deleted_at IS NULL', EV.event_id);
  await tA.fresh(`${B}/#/?calendar=team-2&month=2026-11`); await tA.waitFor(loadedCal);
  await tA.fresh(`${B}/#/calendar/event/${single.event_id}?date=2026-11-26`); await tA.waitFor(q('event-delete'));
  await T.click('event-delete'); await tA.waitFor(`${q('event-delete-dialog')}?.open`); await T.click('event-delete-confirm');
  await tA.waitFor(`location.hash.startsWith('#/?calendar=team-2&month=2026-11') && ${loadedCal}`); await sleep(200);
  await tA.ev('history.back()'); await sleep(900);
  const evBack = { h: await T.hash(), nf: await T.exists('event-not-found'), detail: await T.exists('event-detail') };
  const evs = (await api('fin.member', 'GET', `/api/events/${EV.event_id}`)).json;
  const sd = qdb('SELECT deleted_by, deleted_at FROM calendar_events WHERE event_id=?', single.event_id)[0];
  R.check('X-02#5/P01/U01/C03', '박기획: 12/07 회차만 14:00(예외 1건, 12월 캘린더 복귀), 김재무 단건 일정 삭제(deleted_by 박기획), 등록자 김재무 유지·수정자 박기획', exc.length === 1 && exc[0].occurrence_date === '2026-12-07' && exc[0].start_time === '14:00' && sd.deleted_by === U['plan.member'] && !!sd.deleted_at && evs.created_by?.display_name === '김재무' && evs.updated_by?.display_name === '박기획', DQ({ exc: exc.map((e) => [e.occurrence_date, e.start_time]), evs: [evs.created_by?.display_name, evs.updated_by?.display_name] }));
  R.check('D7/뒤로', '일정 삭제 후 브라우저 뒤로 → 삭제 전 화면(일정 찾을 수 없음 아님)', !evBack.nf && !evBack.h.startsWith(`#/calendar/event/${single.event_id}`), DQ(evBack));
  // #6 탭 B 재무팀 일정 수정 화면 → 탭 A CFO 전환 → 탭 B 저장
  await tB.fresh(`${B}/#/calendar/event/${EV.event_id}/edit?date=2026-11-30&scope=series`); await tB.waitFor(q('event-form'));
  await TB.setVal('event-title', 'QA7 주간 회의(탭B)');
  const evV = qdb('SELECT version, title FROM calendar_events WHERE event_id=?', EV.event_id)[0];
  R.check('X-02#6 준비', '탭 A #/login → 강씨에프오', await T.switchInTab('cfo'));
  await TB.click('event-save'); await tB.waitFor(`${q('event-form-error')} && !${q('event-form-error')}.hidden`);
  const e6 = { msg: await TB.txt('event-form-error'), val: await TB.getVal('event-title'), h: await TB.hash() };
  const evA = qdb('SELECT version, title FROM calendar_events WHERE event_id=?', EV.event_id)[0];
  R.check('X-02#6/P03', '탭 B 일정 저장 → 403 안내(권한 없음), 입력 보존, 수정 화면 유지, 데이터 불변', /권한|조회만|수정할 수 없/.test(e6.msg || '') && e6.val === 'QA7 주간 회의(탭B)' && /\/edit/.test(e6.h) && evA.version === evV.version && evA.title === evV.title, DQ(e6));
  await tB.shot('x02_6_event_forbidden');
  // #7 박기획으로 전환 → 탭 B에 수정 화면·탭 C에 상세 → 탭 A에서 시리즈 전체 삭제 → 탭 B 저장 404, 탭 C 새로고침 없는 일정
  R.check('X-02#7 준비', '탭 A #/login → 박기획', await T.switchInTab('plan.member'));
  await tB.fresh(`${B}/#/calendar/event/${EV.event_id}/edit?date=2026-11-30&scope=series`); await tB.waitFor(q('event-form'));
  await TB.setVal('event-location', 'QA7 회의실');
  const tC = await br.newTab('C'); const TC = domTools(tC, B, A);
  await tC.fresh(`${B}/#/calendar/event/${EV.event_id}?date=2026-12-14`); await tC.waitFor(q('event-detail'));
  await tA.fresh(`${B}/#/calendar/event/${EV.event_id}?date=2026-12-14`); await tA.waitFor(q('event-delete'));
  await T.click('event-delete'); await tA.waitFor(`${q('event-delete-dialog')}?.open`);
  await T.click('event-delete-scope-series'); await T.click('event-delete-confirm');
  await tA.waitFor(`location.hash.startsWith('#/?calendar=team-2&month=2026-12') && ${loadedCal}`);
  await tC.reload(); await tC.waitFor(`${q('event-not-found')} || ${q('event-detail')}`);
  const c7 = await TC.exists('event-not-found');
  await TB.click('event-save'); await tB.waitFor(`${q('event-form-error')} && !${q('event-form-error')}.hidden`);
  const e7 = { msg: await TB.txt('event-form-error'), val: await TB.getVal('event-location'), home: await tB.ev(`(${q('go-home')}||{}).getAttribute?.('href') ?? null`) };
  R.check('X-02#7/C04', '탭 A 시리즈 전체 삭제 → 탭 C 상세 새로고침 "일정을 찾을 수 없음", 탭 B 수정 화면 저장 → 404 안내 + 첫 화면 링크, 입력 보존', c7 && /찾을 수 없습니다/.test(e7.msg || '') && e7.val === 'QA7 회의실' && e7.home === '#/', DQ({ c7, e7 }));
  {
    await tB.fresh(`${B}/#/task/${W.task_id}/edit`); await tB.waitFor(q('task-edit-status'));
    const st = await TB.txt('task-edit-status');
    const msgs = { e4: e4.msg, e6: e6.msg, e7: e7.msg, status: st };
    R.check('D7-01 재검증', '오류 안내(업무 403·일정 403·일정 404)와 수정 화면 현재 상태 줄에 "null"·"undefined" 문자열 없음', Object.values(msgs).every((m) => typeof m === 'string' && m.length > 0 && !/null|undefined/.test(m)), DQ(msgs));
  }
  // #8 저장 복귀 위치는 위 #2(일정 → 월 캘린더)·#4(업무 → 현황)·#5(일정 → 12월)에서 확인

  // =====================================================================
  // X-10 금요일 보고 열람 (P03)
  // =====================================================================
  const mkT = async (who, team, kind, group, title, action) => (await api(who, 'POST', '/api/tasks', { team_id: team, report_date: '2026-11-27', kind, group_name: group, title, action })).json;
  const X = [];
  X.push(await mkT('plan.member', 1, 'actual', 'IR', 'QA7 IR 실적', 'confirm'), await mkT('plan.member', 1, 'plan', '기획', 'QA7 기획 계획', 'draft'), await mkT('plan.leader', 1, 'plan', 'IR', 'QA7 IR 계획', 'confirm'));
  X.push(await mkT('fin.member2', 2, 'actual', '자금', 'QA7 자금 실적', 'confirm'), await mkT('fin.leader', 2, 'plan', '회계', 'QA7 회계 계획', 'draft'));
  X.push(await mkT('law.member', 3, 'actual', '준법', 'QA7 준법 실적', 'confirm'), await mkT('law.leader', 3, 'plan', '준법', 'QA7 준법 계획', 'draft'));
  R.check('X-10#1', '세 팀 팀원·팀장 6명 11/27 보고 업무 7건(일부 확정)', X.every((x) => x?.task_id), X.map((x) => x?.task_id).join(','));
  // #2 각 팀장 자기 팀 현황
  const lead = [];
  for (const [who, team] of [['plan.leader', 1], ['fin.leader', 2], ['law.leader', 3]]) {
    R.check('X-10 준비', `${who} 로그인`, await T.uiLogin(who));
    await tA.fresh(`${B}/#/team/${team}?week=2026-11-27`); await tA.waitFor(loadedTeam);
    const mine = X.filter((x) => x.team_id === team);
    const st = [];
    for (const x of mine) { const dd = await T.dot(`task-status-${x.task_id}`); st.push({ id: x.task_id, want: x.status, label: dd?.label, ok: x.status === 'confirmed' ? dd?.green : dd?.gray }); }
    lead.push({ team, st, empty: team === 3 ? null : null });
  }
  R.check('X-10#2', '각 팀장 현황에서 항목별 녹색(확정)·회색(작성중) 구분', lead.every((l) => l.st.every((s) => s.ok)), DQ(lead));
  // 빈 목록 '미등록' (준법팀 다음 주)
  await tA.fresh(`${B}/#/team/3?week=2026-12-04`); await tA.waitFor(loadedTeam);
  const emp = { a: await T.txt('actual-empty'), p: await T.txt('plan-empty') };
  R.check('X-10#2', '빈 목록은 "미등록"', /미등록/.test(emp.a || '') && /미등록/.test(emp.p || ''), DQ(emp));
  // #3 CFO: 일정 등록 → 세 팀 현황 → 그룹 필터 → 코멘트 2건 → 작성 화면 주소
  R.check('X-10 준비', 'CFO 로그인', await T.uiLogin('cfo'));
  await tA.fresh(`${B}/#/`); await tA.waitFor(loadedCal);
  await T.setVal('calendar-select', 'cfo'); await tA.waitFor(`location.hash.includes('calendar=cfo')`); await sleep(300);
  const addCfo = await tA.ev(`document.querySelectorAll('[data-testid^="calendar-add-"]').length`);
  await T.click('calendar-add-2026-11-27'); await tA.waitFor(q('event-form'));
  const calOpts = await tA.ev(`[...${q('event-calendar')}.options].map(o=>o.value)`);
  await T.setVal('event-title', 'QA7 CFO 주간 보고'); await T.setVal('event-recurrence-freq', 'weekly'); await sleep(80); await T.setVal('event-recurrence-end', 'count'); await sleep(80); await T.setVal('event-recurrence-count', '3');
  await T.click('event-save'); await tA.waitFor(`location.hash.startsWith('#/?calendar=cfo') && ${loadedCal}`);
  const CE = qdb("SELECT * FROM calendar_events WHERE title='QA7 CFO 주간 보고'")[0];
  R.check('X-10#3/P03', `CFO 드롭다운 CFO → '+' 링크(${addCfo}개) → 등록 화면 캘린더 선택지 CFO만 → 매주 3회 저장, CFO 캘린더에 표시`, addCfo > 0 && DQ(calOpts) === DQ(['cfo']) && CE && CE.calendar_id === 'cfo' && CE.created_by === U.cfo && (await tA.ev(`!!document.querySelector('[data-testid^="calendar-event-${CE?.event_id}-"]')`)), DQ({ addCfo, calOpts }));
  const seen = [];
  for (const team of [1, 2, 3]) { await tA.fresh(`${B}/#/team/${team}?week=2026-11-27`); await tA.waitFor(loadedTeam); seen.push({ team, items: X.filter((x) => x.team_id === team).map((x) => x.task_id).filter(Boolean).length, shown: await tA.ev(`document.querySelectorAll('[data-testid^="task-item-"]').length`), newLink: await T.exists('task-new-link-plan') }); }
  await tA.fresh(`${B}/#/team/1?week=2026-11-27&group=IR`); await tA.waitFor(loadedTeam);
  const irShown = await tA.ev(`[...document.querySelectorAll('[data-testid^="task-item-"]')].map(e=>Number(e.dataset.taskId))`);
  R.check('X-10#3', 'CFO 세 팀 현황 열람(작성 링크 없음), 기획팀 IR 필터 → IR 업무만', seen.every((s) => s.shown >= s.items && !s.newLink) && DQ(irShown.sort()) === DQ([X[0].task_id, X[2].task_id].sort()), DQ({ seen, irShown }));
  for (const x of [X[0], X[3]]) {
    await tA.fresh(`${B}/#/task/${x.task_id}`); await tA.waitFor(q('comment-input'));
    await T.setVal('comment-input', 'QA7 CFO 확인했습니다'); await T.click('comment-submit');
    await tA.waitFor(`[...document.querySelectorAll('[data-testid^="comment-body-"]')].some(e=>/CFO 확인했습니다/.test(e.textContent))`);
  }
  await tA.fresh(`${B}/#/team/2/new?type=actual&week=2026-11-27`); await tA.waitFor(`${q('task-new-forbidden')} || ${q('task-form')}`);
  const nf3 = { forb: await T.exists('task-new-forbidden'), form: await T.exists('task-form') };
  const cfoPost = await api('cfo', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'actual', group_name: '자금', title: 'QA7 CFO 작성' });
  const cfoTeamEv = await api('cfo', 'POST', '/api/calendars/team-2/events', { title: 'x', all_day: true, start_date: '2026-11-27', end_date: '2026-11-27' });
  await tA.fresh(`${B}/#/calendar/new?calendar=team-2&date=2026-11-30`); await tA.waitFor(`${q('event-form')} || ${q('event-forbidden')}`);
  const cfoNewTeam = { forb: await T.exists('event-forbidden'), opts: await tA.ev(`${q('event-calendar')} ? [...${q('event-calendar')}.options].map(o=>o.value) : null`), txt: (await tA.ev('document.querySelector("#main").innerText')).slice(0, 200) };
  R.check('X-10#3/P03', 'CFO 코멘트 2건 성공, 업무 작성 화면 권한 없음 안내(양식 없음)·API 403 FORBIDDEN, 팀 캘린더 일정 API 403', nf3.forb && !nf3.form && cfoPost.status === 403 && cfoPost.json?.error?.code === 'FORBIDDEN' && cfoTeamEv.status === 403, DQ({ nf3, cfoPost: cfoPost.status, cfoTeamEv: cfoTeamEv.status }));
  R.check('X-10#3/P03', 'CFO 팀 캘린더 등록 주소 직접 열기 → 권한 밖 안내 또는 CFO만 선택 가능', cfoNewTeam.forb || DQ(cfoNewTeam.opts) === DQ(['cfo']), DQ(cfoNewTeam));
  // #4 각 팀원 CFO 코멘트 확인
  const v4 = {};
  for (const who of ['plan.member', 'fin.member2', 'law.member', 'fin.leader']) v4[who] = [await comments(who, X[0].task_id), await comments(who, X[3].task_id)];
  R.check('X-10#4/P02', '팀원·팀장 네 계정 모두 CFO 코멘트 같은 목록·건수(각 1)', Object.values(v4).every((v) => v[0].n === 1 && v[1].n === 1 && DQ(v[0].ids) === DQ(v4['plan.member'][0].ids)), DQ(v4));
  // P03: 팀원 CFO 일정 조회·수정 시도
  R.check('P03 준비', '김재무 로그인', await T.uiLogin('fin.member'));
  await tA.fresh(`${B}/#/calendar/event/${CE.event_id}?date=2026-11-27`); await tA.waitFor(q('event-detail'));
  const p3 = { edit: await T.exists('event-edit'), del: await T.exists('event-delete'), ro: await T.txt('event-readonly-notice') };
  await tA.fresh(`${B}/#/calendar/event/${CE.event_id}/edit?date=2026-11-27&scope=series`); await tA.waitFor(`${q('event-forbidden')} || ${q('event-form')}`);
  p3.forb = await T.exists('event-forbidden');
  const cv = (await api('fin.member', 'GET', `/api/events/${CE.event_id}`)).json.version;
  p3.patch = (await api('fin.member', 'PATCH', `/api/events/${CE.event_id}`, { version: cv, scope: 'series', title: 'x' })).status;
  p3.del2 = (await api('fin.leader', 'DELETE', `/api/events/${CE.event_id}?version=${cv}&scope=series`)).status;
  p3.post = (await api('fin.leader', 'POST', '/api/calendars/cfo/events', { title: 'x', all_day: true, start_date: '2026-11-27', end_date: '2026-11-27' })).status;
  R.check('P03', '팀원 CFO 일정 조회 가능, 수정·삭제 버튼 없음, "CFO 일정은 조회만", 수정 주소 event-forbidden, 팀원 PATCH·팀장 DELETE·POST 403', !p3.edit && !p3.del && /조회만/.test(p3.ro || '') && p3.forb && p3.patch === 403 && p3.del2 === 403 && p3.post === 403, DQ(p3));

  // =====================================================================
  // 공통: favicon 404 없음, 대화 상자·스크립트 오류 없음
  // =====================================================================
  const allBad = [...tA.bad, ...tB.bad, ...tC.bad];
  const fav = allBad.filter((b) => /favicon/.test(b.url));
  const nonApi404 = allBad.filter((b) => !/\/api\//.test(b.url));
  R.check('D7/favicon', `세 탭 전체 탐색 중 /favicon.ico 404 0건, API 외 4xx 0건`, fav.length === 0 && nonApi404.length === 0, DQ({ fav, nonApi404 }));
  R.check('공통', '브라우저 alert/confirm 0건, 화면 스크립트 예외 0건', tA.dialogs.length + tB.dialogs.length + tC.dialogs.length === 0 && tA.errs.length + tB.errs.length + tC.errs.length === 0, DQ([...tA.errs, ...tB.errs, ...tC.errs].slice(0, 3)));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 600));
} finally {
  R.save('s7_flow_results.json');
  await br.close();
  await A.stop();
}
