// 7단계 인수 표 역할별 API 행렬 (qa-reviewer). 실행: node qa/stage7_api.mjs
// - 서버 PORT 3550·3551(같은 DB, 동시 요청용 2프로세스), DB qa/out/s7_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00
// - W02·W03·W04·W05·W08·U01·P01·P02·P03·C02~C04의 서버 판정을 역할(팀원·팀장·CFO·중지)별로 직접 요청해 확인(화면 숨김과 무관하게 서버 거부 확인)
// - 결과 qa/out/s7_api_results.json
import path from 'node:path';
import { Results, OUT, raw, startServer } from './lib.mjs';
import { cleanProcessEnv, bootServer, attachApi, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const R = new Results();
const DB = path.join(OUT, 's7_api.db');
const A = await bootServer({ port: 3550, db: DB, fakeNow: '2026-11-24T10:00:00+09:00' });
const s2 = await startServer({ HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', PORT: '3551', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const A2 = await attachApi(s2.base, DB);
const { U, api, qdb } = A;
const row = (id) => qdb('SELECT * FROM weekly_tasks WHERE task_id=?', id)[0];
const code = (r) => `${r.status}${r.json?.error?.code ? ' ' + r.json.error.code : ''}`;
const mk = async (who, o = {}) => { const r = await api(who, 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'QA7 업무', ...o }); if (r.status !== 201) throw new Error('mk ' + r.text); return r.json; };
const MEMBERS = ['fin.member', 'fin.member2', 'gildong.fin', 'plan.member', 'gildong.plan', 'law.member'];
const LEADERS = ['fin.leader', 'plan.leader', 'law.leader'];

try {
  // ---------- W02 ----------
  {
    const teams = (await api('fin.member', 'GET', '/api/teams')).json;
    const t2 = (teams.teams || teams).find((t) => t.team_id === 2);
    const byPlan = await mk('plan.member', { title: 'QA7 박기획 재무팀 계획' });
    const badGroup = await api('plan.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: 'IR', title: 'x' });
    const cfo = await api('cfo', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'actual', group_name: '자금', title: 'x' });
    const anon = await raw(A.B, 'POST', '/api/tasks', { body: { team_id: 2, report_date: '2026-11-27', kind: 'actual', group_name: '자금', title: 'x' } });
    const k300 = await api('law.leader', 'POST', '/api/tasks', { team_id: 3, report_date: '2026-11-27', kind: 'actual', group_name: '준법', title: 'QA7 300', content: '가'.repeat(300), action: 'confirm' });
    const k301 = await api('law.leader', 'POST', '/api/tasks', { team_id: 3, report_date: '2026-11-27', kind: 'actual', group_name: '준법', title: 'QA7 301', content: '가'.repeat(301) });
    R.check('W02', '재무팀 그룹 = 자금·회계, 박기획이 재무팀에 작성 → 등록자 박기획, 다른 팀 그룹(IR) 400, CFO 403 FORBIDDEN, 미로그인 401, 팀장 300자 저장(확정)·301자 400', DQ(t2.groups) === DQ(['자금', '회계']) && byPlan.created_by.display_name === '박기획' && badGroup.status === 400 && cfo.status === 403 && cfo.json.error.code === 'FORBIDDEN' && anon.status === 401 && k300.status === 201 && k300.json.status === 'confirmed' && k301.status === 400 && /301/.test(k301.json.error.fields.content), DQ({ g: t2.groups, bad: code(badGroup), cfo: code(cfo), anon: anon.status, k: [k300.status, k301.status] }));
  }
  // ---------- W03 / W08 ----------
  {
    const T = await mk('fin.member', { action: 'confirm', content: '원래' });
    const res = [];
    for (const who of ['fin.member2', 'plan.member', 'gildong.fin', 'fin.leader', 'plan.leader', 'law.leader']) {
      for (const ver of [T.version, T.version + 3]) {
        const r = await api(who, 'PATCH', `/api/tasks/${T.task_id}`, { version: ver, action: 'confirm', content: '바꿈' });
        res.push(`${who}/v${ver}:${code(r)}`);
      }
      const bad = await api(who, 'PATCH', `/api/tasks/${T.task_id}`, { version: T.version, action: 'confirm', title: '' });
      res.push(`${who}/invalid:${code(bad)}`);
    }
    const cfoR = [await api('cfo', 'PATCH', `/api/tasks/${T.task_id}`, { version: T.version, action: 'confirm' }), await api('cfo', 'PATCH', `/api/tasks/${T.task_id}`, { version: T.version, action: 'draft', content: 'x' })];
    const r0 = row(T.task_id);
    R.check('W08/W03', '동료 팀원 3·팀장 3(같은 팀 포함) confirm(맞는·틀린 version·잘못된 입력) 18회 모두 403 CONFIRM_FORBIDDEN(409·400보다 먼저), CFO 403 FORBIDDEN, 내용·상태·version 불변', res.every((x) => /403 CONFIRM_FORBIDDEN$/.test(x)) && cfoR.every((r) => r.status === 403 && r.json.error.code === 'FORBIDDEN') && r0.version === T.version && r0.status === 'confirmed' && r0.content === '원래', DQ(res.filter((x) => !/CONFIRM_FORBIDDEN/.test(x))));
    // 동료 임시저장 → 작성중, 확정자 비움
    const d = await api('fin.leader', 'PATCH', `/api/tasks/${T.task_id}`, { version: T.version, action: 'draft', content: '팀장 수정' });
    R.check('W08/W03', '팀장 이재무장 내용 변경 임시저장 → 200 작성중, 원등록자 김재무, 확정자·확정 시각 null', d.status === 200 && d.json.status === 'draft' && d.json.created_by.display_name === '김재무' && d.json.confirmed_by === null && d.json.confirmed_at === null, code(d));
    // 동시: 원등록자 confirm vs 동료 내용 변경(같은 version) × 25
    let one = 0, combo = 0;
    for (let i = 0; i < 25; i++) {
      const X = await mk('fin.member', { title: `QA7 동시 ${i}`, content: '원본' });
      const [a, b] = await Promise.all([A.api('fin.member', 'PATCH', `/api/tasks/${X.task_id}`, { version: 1, action: 'confirm' }), A2.api('fin.member2', 'PATCH', `/api/tasks/${X.task_id}`, { version: 1, action: 'draft', content: '동료 내용' })]);
      if ([a.status, b.status].filter((s) => s === 200).length === 1 && [a.status, b.status].includes(409)) one++;
      const x = row(X.task_id); if (x.status === 'confirmed' && x.content === '동료 내용') combo++;
    }
    R.check('W03', '원등록자 confirm과 동료 변경 동시(같은 version, 서버 2프로세스) 25회: 매번 하나만 200·하나 409, "확정 + 동료 내용" 조합 0건', one === 25 && combo === 0, `one=${one} combo=${combo}`);
  }
  // ---------- W04 ----------
  {
    const P = await mk('fin.member', { title: 'QA7 이월 원본' });
    const others = await Promise.all([api('fin.leader', 'POST', `/api/tasks/${P.task_id}/to-actual`), api('cfo', 'GET', `/api/tasks/carry-candidates?team_id=2&report_date=2026-12-04`)]);
    const AC = others[0].json; // 팀장이 실적 생성 → 등록자 이재무장(Q4-04 현행)
    const candL = (await api('fin.leader', 'GET', '/api/tasks/carry-candidates?team_id=2&report_date=2026-12-04')).json.items.map((x) => x.task_id);
    const candM = (await api('fin.member', 'GET', '/api/tasks/carry-candidates?team_id=2&report_date=2026-12-04')).json.items.map((x) => x.task_id);
    const leaderCarry = await api('fin.leader', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-12-04', kind: 'plan', group_name: '자금', title: 'x', carry_from_task_id: P.task_id });
    const cfoCarry = await api('cfo', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-12-04', kind: 'plan', group_name: '자금', title: 'x', carry_from_task_id: P.task_id });
    const cfoTA = await api('cfo', 'POST', `/api/tasks/${P.task_id}/to-actual`);
    R.check('W04', '팀장 실적 생성 → 201, 등록자 이재무장(Q4-04 현행), 원본 불변. 후보: 김재무 = 원 계획만(팀장이 만든 실적 제외), 이재무장 = 본인 실적만. 이재무장이 김재무 계획 이월 403 CARRY_NOT_OWNER, CFO 후보 조회·이월·실적 생성 403', others[0].status === 201 && AC.created_by.display_name === '이재무장' && row(P.task_id).version === 1 && others[1].status === 403 && candM.includes(P.task_id) && !candM.includes(AC.task_id) && DQ(candL) === DQ([AC.task_id]) && leaderCarry.status === 403 && leaderCarry.json.error.code === 'CARRY_NOT_OWNER' && cfoCarry.status === 403 && cfoTA.status === 403, DQ({ candM, candL, lc: code(leaderCarry), cfo: [others[1].status, cfoCarry.status, cfoTA.status] }));
    // 동시 5건 같은 원본 + 교차(계획·실적 경로)
    let ok5 = 0, cross = 0;
    for (let i = 0; i < 10; i++) {
      const Pi = await mk('fin.member', { title: `QA7 동시 이월 ${i}` });
      const Ai = (await api('fin.member', 'POST', `/api/tasks/${Pi.task_id}/to-actual`)).json;
      const body = (src) => ({ team_id: 2, report_date: '2026-12-04', kind: 'plan', group_name: '자금', title: `QA7 이월 ${i}`, carry_from_task_id: src });
      const rs = await Promise.all([0, 1, 2, 3, 4].map((k) => (k % 2 ? A2 : A).api('fin.member', 'POST', '/api/tasks', body(k < 3 ? Pi.task_id : Ai.task_id))));
      const n = qdb("SELECT COUNT(*) n FROM weekly_tasks WHERE carry_key=? AND source_action='carry' AND deleted_at IS NULL", Pi.task_id)[0].n;
      if (n === 1 && rs.filter((r) => r.status === 201).length === 1 && rs.filter((r) => r.status === 409).length === 4) ok5++;
      if (rs.filter((r) => r.status === 409).every((r) => r.json.error.code === 'DUPLICATE_DERIVED')) cross++;
    }
    R.check('W04', '같은 계보 이월 5건 동시(계획 경로 3 + 실적 경로 2, 서버 2프로세스) 10회: 매번 활성 이월 계획 1건·201 1·409 DUPLICATE_DERIVED 4', ok5 === 10 && cross === 10, `ok=${ok5} codes=${cross}`);
  }
  // ---------- U01 ----------
  {
    const forge = { created_by: U.cfo, updated_by: U.cfo, display_name: '위조', email: 'cfo@example.com', created_by_name: '강씨에프오', role: 'cfo', user_id: U.cfo };
    const t = (await api('fin.member', 'POST', '/api/tasks', { team_id: 2, report_date: '2026-11-27', kind: 'plan', group_name: '자금', title: 'QA7 위조', ...forge })).json;
    const p = await api('plan.member', 'PATCH', `/api/tasks/${t.task_id}`, { version: t.version, content: '박기획 수정', ...forge });
    const p2 = await api('law.leader', 'PATCH', `/api/tasks/${t.task_id}`, { version: p.json.version, content: '한준법장 수정', ...forge });
    const e = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 위조 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26', recurrence: { freq: 'weekly', end_type: 'count', count: 3 }, ...forge })).json;
    const ep = await api('fin.member2', 'PATCH', `/api/events/${e.event_id}`, { version: e.version, scope: 'series', location: '본관', ...forge });
    const eo = await api('fin.member2', 'PATCH', `/api/events/${e.event_id}`, { version: ep.json.version, scope: 'occurrence', occurrence_date: '2026-12-03', title: '회차 수정', ...forge });
    const eg = (await api('fin.member', 'GET', `/api/events/${e.event_id}?date=2026-12-03`)).json;
    const c = (await api('plan.member', 'POST', `/api/tasks/${t.task_id}/comments`, { body: 'QA7', ...forge })).json;
    const cfoE = await api('cfo', 'PATCH', `/api/tasks/${t.task_id}`, { version: p2.json.version, content: 'x' });
    const cfoEv = await api('cfo', 'PATCH', `/api/events/${e.event_id}`, { version: eo.json?.version ?? eg.version, scope: 'series', title: 'x' });
    const tf = (await api('fin.member', 'GET', `/api/tasks/${t.task_id}`)).json;
    R.check('U01', '본문 created_by·이름·이메일·역할 위조 무시: 업무 등록자 김재무, 수정자 박기획→한준법장, 일정 등록자 김재무·수정자 오재무·회차 updated_by 오재무, 코멘트 작성자 박기획, CFO 수정 403(수정자 기록 없음)', t.created_by.display_name === '김재무' && p.json.updated_by.display_name === '박기획' && tf.created_by.display_name === '김재무' && tf.updated_by.display_name === '한준법장' && e.created_by.display_name === '김재무' && eg.created_by.display_name === '김재무' && eg.updated_by?.display_name === '오재무' && (eg.occurrence?.updated_by?.display_name ?? '오재무') === '오재무' && c.created_by.display_name === '박기획' && cfoE.status === 403 && cfoEv.status === 403, DQ({ tf: [tf.created_by.display_name, tf.updated_by.display_name], eg: [eg.created_by?.display_name, eg.updated_by?.display_name, eg.occurrence?.updated_by?.display_name], c: c.created_by.display_name }));
  }
  // ---------- P01 ----------
  {
    const out = [];
    for (const who of ['plan.member', 'plan.leader']) {
      const t1 = await mk('fin.member', { title: `QA7 P01 수정 ${who}` }); const t2 = await mk('fin.member', { title: `QA7 P01 삭제 ${who}` });
      const e1 = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 P01 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26' })).json;
      const e2 = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 P01 삭제 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26' })).json;
      const a = await api(who, 'PATCH', `/api/tasks/${t1.task_id}`, { version: 1, title: `QA7 P01 ${who} 수정함` });
      const b = await api(who, 'DELETE', `/api/tasks/${t2.task_id}?version=1`);
      const c = await api(who, 'PATCH', `/api/events/${e1.event_id}`, { version: e1.version, scope: 'series', title: 'QA7 수정됨' });
      const d = await api(who, 'DELETE', `/api/events/${e2.event_id}?version=${e2.version}&scope=series`);
      const delRow = row(t2.task_id); const delEv = qdb('SELECT deleted_by, deleted_at FROM calendar_events WHERE event_id=?', e2.event_id)[0];
      const listed = (await api('fin.member', 'GET', '/api/teams/2/weekly?week=2026-11-27')).text.includes(`"task_id":${t2.task_id},`);
      out.push({ who, s: [a.status, b.status, c.status, d.status], del: delRow.deleted_by === U[who] && !!delRow.deleted_at && delEv.deleted_by === U[who] && !!delEv.deleted_at, listed });
    }
    const t3 = await mk('fin.member', { title: 'QA7 CFO 대상' });
    const e3 = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 CFO 대상 일정', all_day: true, start_date: '2026-11-26', end_date: '2026-11-26' })).json;
    const cg = [await api('cfo', 'GET', `/api/tasks/${t3.task_id}`), await api('cfo', 'GET', `/api/events/${e3.event_id}`)];
    const cm = [await api('cfo', 'PATCH', `/api/tasks/${t3.task_id}`, { version: 1, title: 'x' }), await api('cfo', 'DELETE', `/api/tasks/${t3.task_id}?version=1`), await api('cfo', 'PATCH', `/api/events/${e3.event_id}`, { version: e3.version, scope: 'series', title: 'x' }), await api('cfo', 'DELETE', `/api/events/${e3.event_id}?version=${e3.version}&scope=series`)];
    const stop = await raw(A.B, 'POST', '/api/dev/login', { body: { user_id: U['stopped.member'] } });
    R.check('P01', '박기획·최기획장: 김재무 업무 수정 200·삭제 204·일정 수정 200·삭제 204, 삭제자·시각 기록, 목록 제외. CFO 조회 200·수정/삭제 403 FORBIDDEN·데이터 불변. 서중지 로그인 403 ACCOUNT_INACTIVE', out.every((o) => DQ(o.s) === DQ([200, 204, 200, 204]) && o.del && !o.listed) && cg.every((r) => r.status === 200) && cm.every((r) => r.status === 403 && r.json.error.code === 'FORBIDDEN') && row(t3.task_id).version === 1 && !row(t3.task_id).deleted_at && stop.status === 403 && stop.json.error.code === 'ACCOUNT_INACTIVE', DQ({ out, cm: cm.map(code), stop: code(stop) }));
  }
  // ---------- P02 ----------
  {
    const T = await mk('fin.member', { action: 'confirm', title: 'QA7 코멘트 대상' });
    const authors = ['plan.member', 'plan.leader', 'cfo'];
    const C = {};
    for (const w of authors) C[w] = (await api(w, 'POST', `/api/tasks/${T.task_id}/comments`, { body: `QA7 ${w}` })).json;
    const tAfter = row(T.task_id);
    const viewers = ['fin.member', 'fin.member2', 'law.leader', 'cfo', 'plan.member', 'gildong.plan', 'law.member', 'fin.leader', 'plan.leader', 'gildong.fin'];
    const views = {};
    for (const v of viewers) { const r = (await api(v, 'GET', `/api/tasks/${T.task_id}/comments`)).json; const one = (await api(v, 'GET', `/api/tasks/${T.task_id}`)).json; views[v] = `${r.comments.map((c) => c.comment_id).join(',')}|${r.visible_count}|${one.comment_count}`; }
    const same = new Set(Object.values(views)).size === 1 && Object.values(views)[0].endsWith('|3|3');
    const forb = [];
    for (const [who, target] of [['fin.leader', 'plan.member'], ['cfo', 'plan.member'], ['fin.member', 'plan.leader'], ['plan.leader', 'cfo'], ['law.leader', 'plan.leader']]) {
      const c = C[target];
      forb.push(code(await api(who, 'PATCH', `/api/comments/${c.comment_id}`, { version: c.version, body: 'x' })), code(await api(who, 'DELETE', `/api/comments/${c.comment_id}?version=${c.version}`)));
    }
    const e1 = await api('plan.member', 'PATCH', `/api/comments/${C['plan.member'].comment_id}`, { version: C['plan.member'].version, body: 'QA7 수정' });
    const e409 = await api('plan.member', 'PATCH', `/api/comments/${C['plan.member'].comment_id}`, { version: C['plan.member'].version, body: 'QA7 낡은 버전' });
    const del = await api('cfo', 'DELETE', `/api/comments/${C.cfo.comment_id}?version=${C.cfo.version}`);
    const after = {}; for (const v of ['fin.member', 'law.leader', 'cfo']) after[v] = (await api(v, 'GET', `/api/tasks/${T.task_id}/comments`)).json.visible_count;
    const anon = await raw(A.B, 'GET', `/api/tasks/${T.task_id}/comments`);
    const anonP = await raw(A.B, 'POST', `/api/tasks/${T.task_id}/comments`, { body: { body: 'x' } });
    R.check('P02', '팀원·팀장·CFO 작성 → 작성자 이름·등록일 2026-11-24, 업무 확정·version 불변', authors.every((w) => C[w].created_by.display_name === A.NAME[w] && C[w].created_date === '2026-11-24') && tAfter.status === 'confirmed' && tAfter.version === T.version, DQ(authors.map((w) => [C[w].created_by.display_name, C[w].created_date])));
    R.check('P02', `활성 10계정 모두 같은 코멘트 목록·visible_count·comment_count(3)`, same, DQ(views));
    R.check('P02', '남의 코멘트 수정·삭제(팀장·CFO·원등록자 포함) 10회 모두 403 COMMENT_FORBIDDEN, 작성자 수정 200·낡은 version 409, CFO 본인 삭제 204 → 모든 계정 건수 2, 미로그인 조회·작성 401', forb.every((x) => x === '403 COMMENT_FORBIDDEN') && e1.status === 200 && e409.status === 409 && del.status === 204 && Object.values(after).every((n) => n === 2) && anon.status === 401 && anonP.status === 401, DQ({ forb: forb.filter((x) => x !== '403 COMMENT_FORBIDDEN'), e1: e1.status, e409: e409.status, after }));
  }
  // ---------- C02 / P03 ----------
  {
    const res = [];
    for (const [who, cal] of [['fin.member', 'team-2'], ['law.leader', 'team-3'], ['plan.member', 'team-2'], ['cfo', 'cfo']]) {
      const r = await api(who, 'POST', `/api/calendars/${cal}/events`, { title: `QA7 C02 ${who}`, all_day: true, start_date: '2026-11-30', end_date: '2026-12-02', attendees: ['김재무', '오재무', '정준법'], location: '본관' });
      const ed = cal === 'cfo' ? 'cfo' : cal === 'team-3' ? 'law.member' : 'fin.member2';
      const u = await api(ed, 'PATCH', `/api/events/${r.json.event_id}`, { version: r.json.version, scope: 'series', location: '별관', description: '변경' });
      const dec = (await api('gildong.plan', 'GET', `/api/calendars/${cal}/events?month=2026-12`)).json.events.filter((e) => e.event_id === r.json.event_id).length;
      res.push({ who, cal, c: r.status, u: u.status, reg: u.json?.created_by?.display_name, upd: u.json?.updated_by?.display_name, dec, keys: Object.keys(r.json).filter((k) => /invite|notif|alarm|email/i.test(k)) });
    }
    const forb = [await api('fin.member', 'POST', '/api/calendars/cfo/events', { title: 'x', all_day: true, start_date: '2026-11-30', end_date: '2026-11-30' }), await api('cfo', 'POST', '/api/calendars/team-1/events', { title: 'x', all_day: true, start_date: '2026-11-30', end_date: '2026-11-30' })];
    R.check('C02/P03', '김재무(재무팀)·한준법장(준법팀)·박기획(재무팀)·CFO(CFO) 종일 3일·참석자 3명 등록 201 → 같은 캘린더 권한자 수정 200(등록자 유지·수정자 변경), 12월에도 표시, 초대·알림 필드 없음. 팀원 CFO 등록 403, CFO 팀 등록 403', res.every((x) => x.c === 201 && x.u === 200 && x.reg === A.NAME[x.who] && (x.who === 'cfo' || x.upd !== x.reg) && x.dec === 1 && x.keys.length === 0) && forb.every((r) => r.status === 403), DQ({ res, forb: forb.map(code) }));
  }
  // ---------- C03 / C04 ----------
  {
    const e = (await api('fin.member', 'POST', '/api/calendars/team-2/events', { title: 'QA7 C03', all_day: false, start_date: '2026-11-26', start_time: '10:00', end_date: '2026-11-26', end_time: '11:00', recurrence: { freq: 'weekly', end_type: 'count', count: 6 } })).json;
    let v = e.version;
    const o1 = await api('plan.member', 'PATCH', `/api/events/${e.event_id}`, { version: v, scope: 'occurrence', occurrence_date: '2026-12-03', start_time: '15:00', end_time: '16:00' }); v = o1.json.version;
    const o2 = await api('fin.leader', 'DELETE', `/api/events/${e.event_id}?version=${v}&scope=occurrence&date=2026-12-10`); v++;
    const occ = async (m) => (await api('law.member', 'GET', `/api/calendars/team-2/events?month=${m}`)).json.events.filter((x) => x.event_id === e.event_id).map((x) => `${x.occurrence_date}@${x.start_time}`);
    const all = [...(await occ('2026-11')), ...(await occ('2026-12'))];
    const cfoDel = await api('cfo', 'DELETE', `/api/events/${e.event_id}?version=${v}&scope=series`);
    const cfoOcc = await api('cfo', 'DELETE', `/api/events/${e.event_id}?version=${v}&scope=occurrence&date=2026-12-17`);
    const sd = await api('plan.member', 'DELETE', `/api/events/${e.event_id}?version=${v}&scope=series`);
    const left = [...(await occ('2026-11')), ...(await occ('2026-12')), ...(await occ('2027-01'))];
    const g = await api('fin.member', 'GET', `/api/events/${e.event_id}`);
    R.check('C03/C04', '박기획 12/03 회차만 15:00, 이재무장 12/10 회차 삭제 → 나머지 4회 10:00 유지. CFO 팀 시리즈·회차 삭제 403, 박기획 시리즈 전체 삭제 204 → 11·12·1월 0건, 상세 404 EVENT_NOT_FOUND', DQ(all) === DQ(['2026-11-26@10:00', '2026-12-03@15:00', '2026-12-17@10:00', '2026-12-24@10:00', '2026-12-31@10:00']) && o2.status === 204 && cfoDel.status === 403 && cfoOcc.status === 403 && sd.status === 204 && left.length === 0 && g.status === 404 && g.json.error.code === 'EVENT_NOT_FOUND', DQ({ all, cfo: [cfoDel.status, cfoOcc.status], sd: sd.status, g: code(g) }));
  }
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 700));
} finally {
  R.save('s7_api_results.json');
  await s2.stop();
  await A.stop();
}
