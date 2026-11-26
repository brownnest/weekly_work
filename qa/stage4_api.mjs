// 4단계 API 독립 검증 (qa-reviewer) — 이월 방식 변경(계약 G절) 반영판. 실행: node qa/stage4_api.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계): 계약 변경에 따른 기대값 갱신 — schema_version 7→8.
// 기준: docs/api_contract_stage4.md(A·B·D·F + G1~G7, G가 D4-03·D4-05 이월 부분·C절 carry·E절 이월 화면을 대체),
//       docs/stage4_spec.md(3.2~3.4 표, 4절 주차, 7절 S4-01~28·S4-30~35·S4-50~66), PRD 7단계 W03~W05.
// - 서버 A: PORT 3170, 서버 B(같은 DB, 다른 프로세스): PORT 3171 — 프로세스 간 경쟁까지 확인
// - DB qa/out/s4_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27)
// - 마이그레이션(S4-66): qa/out/s4_v5src/s4_api.db(구 4단계 코드가 만든 v5 DB 사본)를 qa/out/s4_mig_*.db로 복사해 PORT 3172로 기동
// - 가상 계정(data/virtual_employees.md)만. 결과 qa/out/s4_api_results.json, 동시 요청 통계 qa/out/s4_api_concurrency.json
// - DB 직접 조회는 qa DB만(readOnly). 중지 계정 재현만 qa DB users.is_active를 바꾼다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results } from './lib.mjs';

const R = new Results();
const DB = path.join(OUT, 's4_api.db');
rmDb(DB);
const N = Number(process.env.S4_REPEAT || 25); // 동시 시나리오 반복 횟수(20 이상)
const env = { HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' };
const srv = await startServer({ ...env, PORT: '3170' });
const B = srv.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const srv2 = await startServer({ ...env, PORT: '3171' });
const B2 = srv2.base;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
const C = {};
const login = async (l) => { const r = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } }); const t = tokenFrom(r.setCookies); C[l] = t ? `ww_session=${t}` : null; return r; };
for (const l of ['fin.member', 'fin.member2', 'fin.leader', 'plan.member', 'plan.leader', 'law.member', 'gildong.fin', 'gildong.plan', 'cfo']) await login(l);
const call = (m, p, who, body, base = B) => raw(base, m, p, { headers: who ? { cookie: C[who] } : {}, body });
const sum = (r) => `${r.status} ${r.text.slice(0, 260)}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dbRO = () => new DatabaseSync(DB, { readOnly: true });
const qdb = (sql, ...a) => { const d = dbRO(); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const row = (id) => qdb('SELECT * FROM weekly_tasks WHERE task_id=?', id)[0];
const total = () => qdb('SELECT COUNT(*) n FROM weekly_tasks')[0].n;
const activeCarry = (key, rd) => qdb("SELECT task_id FROM weekly_tasks WHERE carry_key=? AND report_date=? AND source_action='carry' AND deleted_at IS NULL", key, rd);
const err = (r, s, code) => r.status === s && r.json?.error?.code === code;
const CUR = '2026-11-27'; const NEXT = '2026-12-04';
const post = (who, o, base) => call('POST', '/api/tasks', who, { team_id: 2, report_date: CUR, kind: 'plan', group_name: '자금', title: 'QA4 업무', ...o }, base);
const mk = async (who, o = {}) => { const r = await post(who, o); if (r.status !== 201) throw new Error('mk 실패 ' + sum(r)); return r.json; };
const toA = (id, who, base) => call('POST', `/api/tasks/${id}/to-actual`, who, undefined, base);
const cands = (who, team, rd) => call('GET', `/api/tasks/carry-candidates?team_id=${team}&report_date=${rd}`, who);
const carryPost = (who, from, o = {}, base) => post(who, { report_date: '2026-11-20', title: '이월 계획', carry_from_task_id: from, ...o }, base);
const del = async (id, who = 'fin.member') => { const v = row(id).version; return call('DELETE', `/api/tasks/${id}?version=${v}`, who); };
const patch = async (id, who, body) => call('PATCH', `/api/tasks/${id}`, who, { version: row(id).version, ...body });
const statusCount = {};
const tally = (...rs) => rs.forEach((r) => { statusCount[r.status] = (statusCount[r.status] || 0) + 1; });
const conc = {};
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

/** 이월 데이터 세트 D(spec 7절). R 기준(기본 11/20). 반환: 각 항목 id */
async function dataSetD(R = '2026-11-20', tag = '') {
  const R7 = addDays(R, -7), R14 = addDays(R, -14);
  const P1 = await mk('fin.member', { report_date: R7, title: `자금수지 점검${tag}`, content: `P1 내용${tag}\n둘째 줄`, due_date: addDays(R7, 4) });
  const A1r = await toA(P1.task_id, 'fin.member'); if (A1r.status !== 201) throw new Error('A1 ' + sum(A1r));
  const A1 = A1r.json;
  const B1 = await mk('fin.member', { report_date: R, kind: 'actual', group_name: '회계', title: `결산 준비${tag}`, content: 'B1 내용' });
  const P2 = await mk('fin.member', { report_date: R, title: `P2 이번주 계획${tag}` });
  const A0 = await mk('fin.member', { report_date: R7, kind: 'actual', title: `A0 두주전 실적${tag}` });
  const P0 = await mk('fin.member', { report_date: R14, title: `P0 두주전 계획${tag}` });
  const PL = await mk('fin.leader', { report_date: R7, title: `PL 팀장 계획${tag}` });
  const PX = await mk('fin.member', { team_id: 1, group_name: 'IR', report_date: R7, title: `PX 기획팀 계획${tag}` });
  const PD = await mk('fin.member', { report_date: R7, title: `PD 삭제 계획${tag}` }); await del(PD.task_id);
  const CDr = await carryPost('fin.member', P0.task_id, { report_date: R7, title: `CD 드롭 계획${tag}` });
  if (CDr.status !== 201) throw new Error('CD ' + sum(CDr));
  const CD = CDr.json; const dr = await patch(CD.task_id, 'fin.member', { is_dropped: true }); if (dr.status !== 200) throw new Error('CD drop ' + sum(dr));
  // 같은 팀 다른 사용자(동명이인 홍길동 2명 포함)
  const GF = await mk('gildong.fin', { report_date: R7, title: `홍길동(재무) 계획${tag}` });
  const GFa = await mk('gildong.fin', { report_date: R, kind: 'actual', title: `홍길동(재무) 실적${tag}` });
  const GP = await mk('gildong.plan', { report_date: R7, title: `홍길동(기획)이 재무팀에 쓴 계획${tag}` });
  const M2 = await mk('fin.member2', { report_date: R7, title: `오재무 계획${tag}`, team_id: 3, group_name: '준법' }); // 재무팀엔 오재무 업무 없음
  return { R, R7, P1: P1.task_id, A1: A1.task_id, B1: B1.task_id, P2: P2.task_id, A0: A0.task_id, P0: P0.task_id, PL: PL.task_id, PX: PX.task_id, PD: PD.task_id, CD: CD.task_id, GF: GF.task_id, GFa: GFa.task_id, GP: GP.task_id, M2: M2.task_id };
}

try {
  // ================= G4 스키마 6 =================
  {
    const v = qdb("SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
    const cols = qdb('PRAGMA table_info(weekly_tasks)').map((c) => c.name);
    const idx = qdb("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='weekly_tasks' AND sql IS NOT NULL");
    const cx = idx.find((i) => /carry_key/.test(i.sql));
    const tx = idx.find((i) => /source_task_id/.test(i.sql) && /UNIQUE/i.test(i.sql));
    R.check('G4', 'schema_version 8(6단계 갱신), carry_key·source_task_id·source_action·is_dropped 열', v === '8' && ['carry_key', 'source_task_id', 'source_action', 'is_dropped'].every((c) => cols.includes(c)), `v=${v}`);
    R.check('G3/G4', '부분 유니크 (carry_key, report_date) WHERE deleted_at IS NULL AND source_action=carry', !!cx && /UNIQUE/i.test(cx.sql) && /report_date/.test(cx.sql) && /deleted_at\s+IS\s+NULL/i.test(cx.sql) && /carry/.test(cx.sql), cx?.sql);
    R.check('G3', 'to_actual 유니크 (source_task_id, source_action) 유지(to_actual 한정)', !!tx && /to_actual/.test(tx.sql) && /deleted_at\s+IS\s+NULL/i.test(tx.sql), tx?.sql);
  }

  // ================= 데이터 세트 D =================
  const D = await dataSetD();
  R.check('준비', '데이터 세트 D(P1·A1·B1·P2·A0·P0·PL·PX·PD·CD + 홍길동 2명·오재무) 준비', Object.values(D).every(Boolean), JSON.stringify(D));
  R.check('준비', 'CD: carry(P0→11/13) + Drop, A1: P1 to_actual', row(D.CD).source_action === 'carry' && row(D.CD).is_dropped === 1 && row(D.A1).source_task_id === D.P1, '');

  // ================= S4-53 후보 조회 =================
  let r = await cands('fin.member', 2, '2026-11-20');
  const it = r.json?.items || [];
  R.check('S4-53/G2', 'fin.member 재무팀 R=11/20 후보 = [P1(plan 11/13), A1(actual 11/20), B1(actual 11/20)] 순서 정확', r.status === 200 && same(it.map((x) => x.task_id), [D.P1, D.A1, D.B1]) && r.json.team_id === 2 && r.json.report_date === '2026-11-20', sum(r));
  R.check('S4-53', 'P2(plan 11/20)·A0(actual 11/13)·P0(plan 11/06, 2주 전)·PL(팀장)·PX(기획팀)·PD(삭제)·CD(Drop)·홍길동 2명 업무 없음', ![D.P2, D.A0, D.P0, D.PL, D.PX, D.PD, D.CD, D.GF, D.GFa, D.GP, D.M2].some((id) => it.some((x) => x.task_id === id)), it.map((x) => x.task_id).join(','));
  const p1c = it[0] || {};
  R.check('S4-53/G2', '항목 필드: task_id·kind·kind_label·group_name·title·content·report_date·status·existing_carry(null)', p1c.kind === 'plan' && p1c.kind_label === '차주 계획' && p1c.group_name === '자금' && p1c.title === '자금수지 점검' && p1c.content === 'P1 내용\n둘째 줄' && p1c.report_date === '2026-11-13' && p1c.status === 'draft' && p1c.existing_carry === null
    && it[1]?.kind_label === '주간 실적' && it[2]?.group_name === '회계' && it.every((x) => x.existing_carry === null), JSON.stringify(p1c));
  r = await cands('fin.leader', 2, '2026-11-20');
  R.check('S4-54', 'fin.leader 후보 = [PL]만(팀원 업무 제외)', r.status === 200 && same(r.json.items.map((x) => x.task_id), [D.PL]), sum(r));
  r = await cands('gildong.fin', 2, '2026-11-20');
  R.check('동명이인', '홍길동(재무) 후보 = 본인 것 [계획, 실적]만, 홍길동(기획)이 재무팀에 쓴 업무 제외', r.status === 200 && same(r.json.items.map((x) => x.task_id), [D.GF, D.GFa]), sum(r));
  r = await cands('gildong.plan', 2, '2026-11-20');
  R.check('동명이인', '홍길동(기획) 재무팀 후보 = 본인이 쓴 [GP]만(소속 팀 아닌 화면 팀 기준)', r.status === 200 && same(r.json.items.map((x) => x.task_id), [D.GP]), sum(r));
  r = await cands('fin.member2', 2, '2026-11-20');
  R.check('S4-51', 'fin.member2(재무팀 업무 없음) 후보 items: []', r.status === 200 && same(r.json.items, []), sum(r));
  r = await cands('fin.member', 1, '2026-11-20');
  R.check('S4-55', 'fin.member 기획팀 R=11/20 후보 = [PX]', r.status === 200 && same(r.json.items.map((x) => x.task_id), [D.PX]), sum(r));
  // 작성일 무관: 지금(11/24 이후 실제 시각) 작성한 미래 주차 계획 plan(12/04)이 R=12/11 후보에 포함
  const FUT = await mk('fin.member', { report_date: NEXT, title: '미래 주차 계획(먼저 작성)' });
  r = await cands('fin.member', 2, '2026-12-11');
  R.check('G2 작성일 무관', '보고일보다 먼저 작성한 plan(12/04)이 R=12/11 후보에 포함 / 지난 주차를 나중에 작성한 P1도 포함(위)', r.status === 200 && r.json.items.some((x) => x.task_id === FUT.task_id), sum(r));
  // 확정 여부 무관: 확정 항목도 후보
  const CF = await mk('fin.member', { report_date: '2026-11-13', title: '확정된 지난 계획', action: 'confirm' });
  r = await cands('fin.member', 2, '2026-11-20');
  R.check('R4-13', '확정(confirmed) 항목도 후보, plan 그룹 안 created_at 순(P1 다음)', r.json.items.map((x) => x.task_id).indexOf(CF.task_id) === 1 && r.json.items.find((x) => x.task_id === CF.task_id).status === 'confirmed', r.json.items.map((x) => x.task_id).join(','));

  // 후보 조회 오류
  for (const [nm, who, q, st, code] of [
    ['CFO', 'cfo', 'team_id=2&report_date=2026-11-20', 403, 'FORBIDDEN'],
    ['미로그인', null, 'team_id=2&report_date=2026-11-20', 401, null],
    ['금요일 아님 11/19', 'fin.member', 'team_id=2&report_date=2026-11-19', 400, 'INVALID_REPORT_DATE'],
    ['없는 팀 99', 'fin.member', 'team_id=99&report_date=2026-11-20', 404, 'TEAM_NOT_FOUND'],
    ['report_date=abc', 'fin.member', 'team_id=2&report_date=abc', 400, null],
    ['team_id=abc', 'fin.member', 'team_id=abc&report_date=2026-11-20', 400, null],
    ['team_id 누락', 'fin.member', 'report_date=2026-11-20', 400, null],
    ['2026-02-30', 'fin.member', 'team_id=2&report_date=2026-02-30', 400, null],
  ]) {
    r = await call('GET', `/api/tasks/carry-candidates?${q}`, who);
    R.check('S4-63/G2', `후보 조회 ${nm} → ${st}${code ? ' ' + code : ''}`, r.status === st && (!code || r.json?.error?.code === code), sum(r));
  }

  // ================= S4-50·51 직접 입력 =================
  const n50 = total();
  r = await post('fin.member', { report_date: '2026-11-20', title: '자금수지 점검', content: '직접 입력' });
  const S50 = r.json;
  R.check('S4-50/G1', '직접 입력(carry_from 없음, P1과 같은 제목) → 201, source_action·source null, can_drop false', r.status === 201 && S50.source_action === null && S50.source === null && S50.can_drop === false && row(S50.task_id).carry_key === null && total() === n50 + 1, sum(r));
  r = await post('fin.member', { report_date: '2026-11-20', title: '자금수지 점검', content: '직접 입력 2', carry_from_task_id: null });
  R.check('G1', '같은 제목 직접 입력 재등록(carry_from_task_id: null 포함) → 201 제한 없음', r.status === 201 && r.json.source_action === null, sum(r));
  r = await cands('fin.member', 2, '2026-11-20');
  R.check('G3', '직접 입력은 계보와 무관: 후보 P1 existing_carry null 유지', r.json.items.find((x) => x.task_id === D.P1)?.existing_carry === null, '');
  r = await post('fin.member2', { report_date: '2026-11-20', title: '오재무 직접 입력', action: 'confirm' });
  R.check('S4-51', '후보 0건 계정 직접 입력 저장 → 201 confirmed, 확정자 본인', r.status === 201 && r.json.status === 'confirmed' && r.json.confirmed_by?.user_id === U['fin.member2'], sum(r));

  // ================= S4-52 이월 생성 =================
  const P1row0 = row(D.P1);
  const n52 = total();
  r = await carryPost('fin.member', D.P1, { group_name: '회계', due_date: '2026-11-26', title: '자금수지 점검(수정)', content: 'P1 내용\n둘째 줄\n추가', action: 'draft',
    created_by: U['plan.member'], display_name: '박기획', email: 'plan.member@example.com', status: 'confirmed', source_action: 'to_actual', source_task_id: D.B1, carry_key: 1, is_dropped: true, confirmed_by: U['fin.leader'] });
  const C1 = r.json;
  R.check('S4-52/G3', 'P1 이월 POST(임시저장) → 201 plan(11/20) draft, 본문 값 그대로(그룹 회계·예정일 11/26·수정 제목·내용), source_action carry·source P1, created_by 김재무', r.status === 201 && C1.kind === 'plan' && C1.report_date === '2026-11-20' && C1.team_id === 2 && C1.status === 'draft' && C1.version === 1
    && C1.group_name === '회계' && C1.due_date === '2026-11-26' && C1.title === '자금수지 점검(수정)' && C1.content === 'P1 내용\n둘째 줄\n추가' && C1.source_action === 'carry' && C1.source_action_label === '이월'
    && C1.source?.task_id === D.P1 && C1.source.deleted === false && C1.created_by?.user_id === U['fin.member'] && C1.is_dropped === false && C1.confirmed_by === null && total() === n52 + 1, sum(r));
  R.check('보안/G3', '본문 위조(created_by·이름·이메일·status·source_*·carry_key·is_dropped·confirmed_by) 무시, DB carry_key = P1', row(C1.task_id).carry_key === D.P1 && row(C1.task_id).source_task_id === D.P1 && row(C1.task_id).created_by === U['fin.member'] && row(C1.task_id).is_dropped === 0, JSON.stringify({ ck: row(C1.task_id).carry_key }));
  R.check('S4-52/R4-04', 'P1 원본 DB 행 전체 불변(version·status·updated_*)', same(row(D.P1), P1row0), '');
  R.check('G5', 'C1 응답: can_carry 없음(또는 false), can_drop true, can_to_actual true, derived []', (C1.can_carry === undefined || C1.can_carry === false) && C1.can_drop === true && C1.can_to_actual === true && same(C1.derived, []), JSON.stringify({ cc: C1.can_carry, cd: C1.can_drop, ct: C1.can_to_actual }));
  r = await call('GET', `/api/tasks/${D.P1}`, 'fin.member');
  R.check('D절', 'P1 GET derived = [A1(to_actual), C1(carry, 11/20 plan)]', r.status === 200 && same(r.json.derived.map((d) => [d.task_id, d.action]), [[D.A1, 'to_actual'], [C1.task_id, 'carry']]) && r.json.derived[1].action_label === '이월' && r.json.derived[1].report_date === '2026-11-20' && (r.json.can_carry === undefined || r.json.can_carry === false), JSON.stringify(r.json.derived));
  r = await patch(C1.task_id, 'fin.member', { action: 'confirm' });
  R.check('S4-52/G7', '이월 계획 원등록자 저장 → confirmed, 확정자 김재무', r.status === 200 && r.json.status === 'confirmed' && r.json.confirmed_by?.user_id === U['fin.member'], sum(r));
  r = await call('GET', '/api/teams/2/weekly?report_date=2026-11-20', 'fin.member');
  const wC1 = r.json.plan.items.find((i) => i.task_id === C1.task_id);
  R.check('D절', '팀 주간 목록 plan items에 C1(source_action carry, source P1, is_dropped false)', !!wC1 && wC1.source_action === 'carry' && wC1.source?.task_id === D.P1 && wC1.is_dropped === false, JSON.stringify(wC1)?.slice(0, 200));

  // existing_carry
  r = await cands('fin.member', 2, '2026-11-20');
  const exP1 = r.json.items.find((x) => x.task_id === D.P1)?.existing_carry; const exA1 = r.json.items.find((x) => x.task_id === D.A1)?.existing_carry; const exB1 = r.json.items.find((x) => x.task_id === D.B1)?.existing_carry;
  R.check('S4-58/G2', '후보 P1·A1 모두 existing_carry = {C1, 11/20, 제목}, B1 null', same(exP1, { task_id: C1.task_id, report_date: '2026-11-20', title: '자금수지 점검(수정)' }) && same(exA1, exP1) && exB1 === null, JSON.stringify({ exP1, exA1, exB1 }));

  // ================= S4-58 교차 경로 =================
  let n0 = total();
  r = await carryPost('fin.member', D.A1, { title: 'A1에서 이월' });
  R.check('S4-58①/G3', 'P1 이월 후 A1 이월 → 409 DUPLICATE_DERIVED, existing = C1, 생성 없음', err(r, 409, 'DUPLICATE_DERIVED') && r.json.error.existing?.task_id === C1.task_id && total() === n0, sum(r));
  r = await carryPost('fin.member', D.P1, { title: 'P1 재이월' });
  R.check('S4-58/R4-05', '같은 P1 재이월 → 409 DUPLICATE_DERIVED existing C1', err(r, 409, 'DUPLICATE_DERIVED') && r.json.error.existing?.task_id === C1.task_id && total() === n0, sum(r));
  r = await carryPost('fin.member', D.P1, { title: 'P1 재이월 확정', action: 'confirm' });
  R.check('S4-58', '재이월 action=confirm → 409(확정 경로도 막힘)', err(r, 409, 'DUPLICATE_DERIVED') && total() === n0, sum(r));
  R.check('S4-58', '활성 이월(carry_key P1, 11/20) 1건', activeCarry(D.P1, '2026-11-20').length === 1);
  // 반대 순서(새 세트, R=2026-12-18)
  const D2 = await dataSetD('2026-12-18', '·역순');
  r = await carryPost('fin.member', D2.A1, { report_date: D2.R, title: 'A1 먼저 이월' });
  const C2 = r.json;
  R.check('S4-58②', '새 세트: A1 먼저 이월 → 201, carry_key = P1(A1.source_task_id)', r.status === 201 && C2.source?.task_id === D2.A1 && row(C2.task_id).carry_key === D2.P1, sum(r));
  n0 = total();
  r = await carryPost('fin.member', D2.P1, { report_date: D2.R, title: 'P1 나중' });
  R.check('S4-58②', '이어서 P1 이월 → 409 DUPLICATE_DERIVED existing = A1발 계획, 활성 1건', err(r, 409, 'DUPLICATE_DERIVED') && r.json.error.existing?.task_id === C2.task_id && total() === n0 && activeCarry(D2.P1, D2.R).length === 1, sum(r));

  // ================= S4-59 다른 계보(같은 제목) =================
  await patch(D.B1, 'fin.member', { title: '자금수지 점검' });
  r = await cands('fin.member', 2, '2026-11-20');
  R.check('S4-59', 'B1(제목 P1과 같게 수정) 저장 전 existing_carry null', r.json.items.find((x) => x.task_id === D.B1)?.existing_carry === null, '');
  r = await carryPost('fin.member', D.B1, { title: '자금수지 점검', group_name: '회계' });
  const CB = r.json;
  R.check('S4-59', 'B1 이월 → 201 (carry_key = B1, 다른 계보)', r.status === 201 && row(CB.task_id).carry_key === D.B1, sum(r));

  // ================= S4-54 타인 업무 =================
  for (const [nm, who, src] of [['fin.member → PL(팀장)', 'fin.member', D.PL], ['fin.leader → P1(팀원)', 'fin.leader', D.P1], ['fin.member → 홍길동(재무) GF', 'fin.member', D.GF],
    ['fin.member → 홍길동(기획)이 재무팀에 쓴 GP', 'fin.member', D.GP], ['홍길동(기획) → 홍길동(재무) GF(동명이인)', 'gildong.plan', D.GF], ['홍길동(재무) → 홍길동(기획) GP', 'gildong.fin', D.GP]]) {
    n0 = total();
    r = await carryPost(who, src, { title: '남의 업무 이월 시도' });
    R.check('S4-54/G3', `${nm} → 403 CARRY_NOT_OWNER, 생성 없음`, err(r, 403, 'CARRY_NOT_OWNER') && total() === n0, sum(r));
  }
  r = await carryPost('fin.leader', D.P1, { title: '남의 업무', action: 'confirm' });
  R.check('S4-54', '팀장이 confirm으로 팀원 업무 이월 → 403 CARRY_NOT_OWNER', err(r, 403, 'CARRY_NOT_OWNER'), sum(r));

  // ================= S4-55 다른 팀 =================
  n0 = total();
  r = await carryPost('fin.member', D.PX, { title: 'PX를 재무팀으로' });
  R.check('S4-55/G3', 'team_id=2, carry_from=PX(기획팀) → 400 CARRY_TEAM_MISMATCH', err(r, 400, 'CARRY_TEAM_MISMATCH') && total() === n0, sum(r));
  r = await carryPost('fin.member', D.PX, { team_id: 1, group_name: 'IR', title: 'PX 기획팀 이월' });
  R.check('S4-55', '기획팀(team_id=1)으로 PX 이월 → 201', r.status === 201 && r.json.team_id === 1 && r.json.source.task_id === D.PX, sum(r));

  // ================= S4-56 주차 불일치 =================
  const FUT27 = await mk('fin.member', { report_date: CUR, kind: 'actual', title: 'actual(11/27)' });
  for (const [nm, src] of [['P2 plan(11/20)', D.P2], ['A0 actual(11/13)', D.A0], ['P0 plan(11/06)', D.P0], ['actual(11/27, 미래)', FUT27.task_id], ['plan(12/04, 미래)', FUT.task_id]]) {
    n0 = total();
    r = await carryPost('fin.member', src, { title: '주차 불일치' });
    R.check('S4-56/G7', `R=11/20, carry_from=${nm} → 400 CARRY_WEEK_MISMATCH`, err(r, 400, 'CARRY_WEEK_MISMATCH') && total() === n0, sum(r));
  }

  // ================= S4-61 Drop / 404 / 형식 / kind =================
  n0 = total();
  r = await carryPost('fin.member', D.CD, { title: 'Drop 원본' });
  R.check('S4-61/R4-07', 'CD(Drop된 이월 계획 plan 11/13) 지정 → 409 TASK_DROPPED, 생성 없음', err(r, 409, 'TASK_DROPPED') && total() === n0, sum(r));
  for (const [nm, src] of [['없는 id 99999', 99999], ['삭제된 PD', D.PD]]) {
    r = await carryPost('fin.member', src, { title: '없는 원본' });
    R.check('G7/R4-08', `carry_from=${nm} → 404 CARRY_SOURCE_NOT_FOUND`, err(r, 404, 'CARRY_SOURCE_NOT_FOUND') && total() === n0, sum(r));
  }
  for (const bad of ['x', '12', 0, -1, 1.5, true, {}, [D.P1]]) {
    r = await carryPost('fin.member', bad, { title: '형식 오류' });
    R.check('S4-63/G7', `carry_from_task_id=${JSON.stringify(bad)} → 400 VALIDATION_ERROR fields.carry_from_task_id`, r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && typeof r.json.error.fields?.carry_from_task_id === 'string' && total() === n0, sum(r));
  }
  r = await carryPost('fin.member', D.P1, { kind: 'actual', title: '실적에 이월' });
  R.check('S4-62/G7', 'kind=actual + carry_from=P1 → 400 VALIDATION_ERROR fields.carry_from_task_id, 생성 없음', r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && typeof r.json.error.fields?.carry_from_task_id === 'string' && total() === n0, sum(r));
  r = await carryPost('cfo', D.P1, { title: 'CFO' });
  R.check('S4-63', 'CFO 이월 POST → 403 FORBIDDEN', err(r, 403, 'FORBIDDEN') && total() === n0, sum(r));
  r = await carryPost(null, D.P1, { title: '미로그인' });
  R.check('R4-01', '미로그인 이월 POST → 401', r.status === 401 && total() === n0, sum(r));
  // 검증 순서
  r = await carryPost('fin.leader', D.PX, { title: '순서: 남의 것+다른 팀' });
  R.check('G3 순서', '남의 업무 + 다른 팀 → 403 CARRY_NOT_OWNER가 400보다 먼저', err(r, 403, 'CARRY_NOT_OWNER'), sum(r));
  r = await carryPost('fin.member', D.PX, { report_date: '2026-12-04', title: '순서: 다른 팀+주차' });
  R.check('G3 순서', '다른 팀 + 주차 불일치 → 400 CARRY_TEAM_MISMATCH 먼저', err(r, 400, 'CARRY_TEAM_MISMATCH'), sum(r));
  r = await carryPost('fin.member', D.CD, { report_date: '2026-12-04', title: '순서: Drop+주차' });
  R.check('G3 순서', 'Drop + 주차 불일치 → 400 CARRY_WEEK_MISMATCH 먼저(409보다)', err(r, 400, 'CARRY_WEEK_MISMATCH'), sum(r));
  r = await carryPost('fin.member', 'x', { kind: 'actual', title: '' });
  R.check('G3 순서', '형식 오류는 다른 필드 오류와 함께 400 fields', r.status === 400 && r.json?.error?.fields?.carry_from_task_id && r.json.error.fields.title, sum(r));
  r = await carryPost('fin.member', D.P1, { title: '' });
  R.check('3.3 주석', '기존 필수 검증(업무명 빈칸) → 400 fields.title, 생성 없음(이월 409보다 먼저)', r.status === 400 && r.json?.error?.fields?.title && total() === n0, sum(r));

  // ================= S4-64 /carry 제거·can_carry =================
  r = await call('POST', `/api/tasks/${D.P1}/carry`, 'fin.member', { due_date: null });
  R.check('S4-64/G1', 'POST /api/tasks/:id/carry → 404', r.status === 404 && total() === n0, sum(r));
  r = await call('POST', `/api/tasks/${D.P1}/carry`, 'cfo', {});
  R.check('S4-64', 'CFO도 /carry → 404(경로 없음)', r.status === 404, sum(r));
  r = await call('GET', `/api/tasks/${D.A1}`, 'fin.member');
  R.check('S4-64/G5', '항목 응답: can_carry 없음/false, can_to_actual·can_drop·source·derived·is_dropped 유지', r.status === 200 && (r.json.can_carry === undefined || r.json.can_carry === false) && typeof r.json.can_to_actual === 'boolean' && typeof r.json.can_drop === 'boolean' && 'source' in r.json && Array.isArray(r.json.derived) && typeof r.json.is_dropped === 'boolean', Object.keys(r.json).filter((k) => k.startsWith('can_')).join(','));
  r = await call('GET', '/api/teams/2/weekly?report_date=2026-11-20', 'fin.member');
  R.check('G5', '팀 주간 목록 전 항목 can_carry 없음/false', [...r.json.actual.items, ...r.json.plan.items].every((i) => i.can_carry === undefined || i.can_carry === false), '');

  // ================= S4-60 삭제 후 재이월 =================
  r = await del(C1.task_id);
  R.check('S4-60', 'C1 삭제 → 204', r.status === 204, sum(r));
  r = await cands('fin.member', 2, '2026-11-20');
  R.check('S4-60', '삭제 후 후보 P1·A1 existing_carry null', r.json.items.find((x) => x.task_id === D.P1)?.existing_carry === null && r.json.items.find((x) => x.task_id === D.A1)?.existing_carry === null, '');
  r = await carryPost('fin.member', D.A1, { title: 'A1로 재이월' });
  const C1b = r.json;
  R.check('S4-60', '삭제 후 재이월(A1 경로) → 201 새 task_id, carry_key P1', r.status === 201 && C1b.task_id !== C1.task_id && row(C1b.task_id).carry_key === D.P1, sum(r));
  r = await call('GET', `/api/tasks/${D.P1}`, 'fin.member');
  R.check('D절', 'P1 derived에 삭제된 C1 없음(A1만, C1b는 A1의 파생)', same(r.json.derived.map((d) => d.task_id), [D.A1]), JSON.stringify(r.json.derived));

  // ================= S4-12 원본 삭제 → source.deleted =================
  {
    const Dz = await dataSetD('2027-01-15', '·원본삭제');
    const Cz = (await carryPost('fin.member', Dz.P1, { report_date: Dz.R, title: '원본 삭제될 이월' })).json;
    r = await del(Dz.P1);
    const g = await call('GET', `/api/tasks/${Cz.task_id}`, 'fin.member');
    R.check('S4-12/D4-07', '원본 P1 삭제 → 이월 계획 유지, source = {task_id, deleted:true}', r.status === 204 && g.status === 200 && same(g.json.source, { task_id: Dz.P1, deleted: true }) && g.json.source_action === 'carry', sum(g));
    r = await cands('fin.member', 2, Dz.R);
    R.check('S4-12', '원본 P1 삭제 후 후보에서 P1 제외, A1은 남고 existing_carry = 이월 계획(계보 유지)', !r.json.items.some((x) => x.task_id === Dz.P1) && r.json.items.find((x) => x.task_id === Dz.A1)?.existing_carry?.task_id === Cz.task_id, JSON.stringify(r.json.items.map((x) => [x.task_id, x.existing_carry?.task_id])));
  }

  // ================= 7.1 실적 생성 회귀 =================
  const P = await mk('fin.member', { title: '자금 수지 계획', due_date: '2026-12-02', content: '계획 내용\n둘째 줄', action: 'confirm' });
  const P0row = row(P.task_id);
  r = await toA(P.task_id, 'fin.member');
  const A = r.json;
  R.check('S4-01/W04', 'plan(11/27) 실적 생성 → 201 actual(12/04) draft v1, 4필드 복사, to_actual, 원본 불변', r.status === 201 && A.kind === 'actual' && A.report_date === NEXT && A.status === 'draft' && A.version === 1 && A.created_by?.user_id === U['fin.member']
    && A.group_name === '자금' && A.title === P.title && A.due_date === '2026-12-02' && A.content === P.content && A.source_action === 'to_actual' && A.source?.task_id === P.task_id && same(row(P.task_id), P0row) && row(A.task_id).carry_key === null, sum(r));
  const P2x = await mk('fin.member', { title: '김재무 계획 P2' });
  r = await toA(P2x.task_id, 'plan.member');
  R.check('S4-02', '타인(plan.member)이 실적 생성 → 201 created_by 박기획, team 2', r.status === 201 && r.json.created_by.user_id === U['plan.member'] && r.json.team_id === 2, sum(r));
  for (const who of ['fin.member', 'fin.leader']) { n0 = total(); r = await toA(P.task_id, who); R.check('S4-03', `${who} 재요청 → 409 DUPLICATE_DERIVED existing=A`, err(r, 409, 'DUPLICATE_DERIVED') && r.json.error.existing?.task_id === A.task_id && total() === n0, sum(r)); }
  r = await toA(A.task_id, 'fin.member');
  R.check('S4-06', 'actual에서 to-actual → 400 INVALID_SOURCE_KIND', err(r, 400, 'INVALID_SOURCE_KIND'), sum(r));
  for (const id of [P2x.task_id, 99999]) { r = await toA(id, 'cfo'); R.check('S4-08', `CFO to-actual ${id} → 403 FORBIDDEN`, err(r, 403, 'FORBIDDEN'), sum(r)); }
  r = await call('GET', `/api/tasks/${P2x.task_id}`, 'cfo');
  R.check('S4-08', 'CFO GET: can_to_actual·can_drop false', r.json.can_to_actual === false && r.json.can_drop === false, '');
  { const P3 = await mk('fin.member', { title: 'P3' }); await del(P3.task_id); r = await toA(P3.task_id, 'fin.member'); R.check('S4-10', '삭제된 plan to-actual → 404 TASK_NOT_FOUND', err(r, 404, 'TASK_NOT_FOUND'), sum(r)); }
  { const P4 = await mk('fin.member', { title: 'P4' }); const A4 = (await toA(P4.task_id, 'fin.member')).json; const b = await toA(P4.task_id, 'fin.member'); await del(A4.task_id); const a = await toA(P4.task_id, 'fin.member');
    const g = await call('GET', `/api/tasks/${P4.task_id}`, 'fin.member');
    R.check('S4-11', '파생 삭제 전 409, 삭제 후 201 새 id, derived엔 새 항목만', err(b, 409, 'DUPLICATE_DERIVED') && a.status === 201 && a.json.task_id !== A4.task_id && same(g.json.derived.map((d) => d.task_id), [a.json.task_id]), `${b.status} ${a.status}`); }
  // S4-13 연말
  {
    const PY = await mk('fin.member', { report_date: '2026-12-25', title: '연말 계획' });
    const AY = await toA(PY.task_id, 'fin.member');
    const PY18 = await mk('fin.member', { report_date: '2026-12-18', title: '12/18 계획' });
    const AY25 = await mk('fin.member', { report_date: '2026-12-25', kind: 'actual', title: '12/25 실적' });
    const c1 = await cands('fin.member', 2, '2027-01-01'); const c2 = await cands('fin.member', 2, '2026-12-25');
    R.check('S4-13/W01', 'plan(12/25) 실적 생성 → actual(2027-01-01)', AY.status === 201 && AY.json.report_date === '2027-01-01', sum(AY));
    R.check('S4-13/W01', 'R=2027-01-01 후보 = plan(12/25)·actual(2027-01-01) 포함', c1.json.items.some((x) => x.task_id === PY.task_id) && c1.json.items.some((x) => x.task_id === AY.json.task_id), c1.json.items.map((x) => `${x.task_id}:${x.kind}:${x.report_date}`).join(','));
    R.check('S4-13', 'R=2026-12-25 후보 = actual(12/25)·plan(12/18) 포함, plan(12/25) 미포함', c2.json.items.some((x) => x.task_id === PY18.task_id) && c2.json.items.some((x) => x.task_id === AY25.task_id) && !c2.json.items.some((x) => x.task_id === PY.task_id), c2.json.items.map((x) => `${x.task_id}:${x.kind}:${x.report_date}`).join(','));
    r = await carryPost('fin.member', AY.json.task_id, { report_date: '2027-01-01', title: '연도 경계 이월' });
    R.check('S4-13', '연도 경계 이월(actual 2027-01-01 → plan 2027-01-01) → 201, carry_key = plan(12/25)', r.status === 201 && row(r.json.task_id).carry_key === PY.task_id, sum(r));
  }

  // ================= 7.2 Drop =================
  const Dd = await dataSetD('2027-01-29', '·Drop');
  const Cd = (await carryPost('fin.member', Dd.P1, { report_date: Dd.R, title: 'Drop 대상 C' })).json;
  r = await patch(Cd.task_id, 'fin.member', { action: 'confirm' });
  r = await patch(Cd.task_id, 'plan.member', { is_dropped: true });
  R.check('S4-20/W05', '동료 Drop 임시저장 → 200 is_dropped true, draft, 확정 비움, created_by 김재무, updated_by 박기획', r.status === 200 && r.json.is_dropped === true && r.json.status === 'draft' && r.json.confirmed_by === null && r.json.created_by.user_id === U['fin.member'] && r.json.updated_by?.user_id === U['plan.member'], sum(r));
  r = await patch(Cd.task_id, 'fin.member', { action: 'confirm' });
  R.check('S4-21/W05', '원등록자 변경 없이 저장 → confirmed + Drop 유지', r.status === 200 && r.json.status === 'confirmed' && r.json.is_dropped === true, sum(r));
  n0 = total();
  const a1 = await toA(Cd.task_id, 'fin.member');
  const nxt = addDays(Dd.R, 7);
  const cc = await cands('fin.member', 2, nxt);
  const cp1 = await carryPost('fin.member', Cd.task_id, { report_date: nxt, title: 'Drop된 C 이월' });
  const cp2 = await carryPost('fin.leader', Cd.task_id, { report_date: nxt, title: 'Drop된 C 이월(팀장)' });
  R.check('S4-22/W05', 'Drop된 C: to-actual 409 TASK_DROPPED, 다음 주 후보에 없음, 이월 POST 409 TASK_DROPPED, fin.leader 403 CARRY_NOT_OWNER, 생성 없음', err(a1, 409, 'TASK_DROPPED') && !cc.json.items.some((x) => x.task_id === Cd.task_id) && err(cp1, 409, 'TASK_DROPPED') && err(cp2, 403, 'CARRY_NOT_OWNER') && total() === n0, `${a1.status} ${cp1.status} ${cp2.status}`);
  R.check('G7 항목 단위', 'C Drop 후에도 같은 계보 다른 항목(A1) 후보 유지(R=C의 주차)', (await cands('fin.member', 2, Dd.R)).json.items.some((x) => x.task_id === Dd.A1), '');
  for (const [nm, id] of [['직접 입력 plan', S50.task_id], ['actual A1', D.A1], ['to_actual A', A.task_id]]) {
    const b = row(id);
    r = await patch(id, 'fin.member', { is_dropped: true });
    const r2 = await patch(id, 'fin.member', { is_dropped: false });
    R.check('S4-23/F절', `${nm}: is_dropped true → 400 fields.is_dropped, false → 200 변경 없음`, r.status === 400 && r.json?.error?.fields?.is_dropped && r2.status === 200 && row(id).version === b.version && row(id).is_dropped === 0, `${sum(r)} | ${r2.status}`);
  }
  r = await patch(Cd.task_id, 'fin.leader', { is_dropped: false, action: 'confirm' });
  R.check('S4-25/W03', '동료(팀장) Drop 변경 + confirm → 403 CONFIRM_FORBIDDEN, 변화 없음', err(r, 403, 'CONFIRM_FORBIDDEN') && row(Cd.task_id).is_dropped === 1, sum(r));
  r = await call('PATCH', `/api/tasks/${Cd.task_id}`, 'cfo', { version: row(Cd.task_id).version, is_dropped: false });
  R.check('S4-28', 'CFO is_dropped → 403 FORBIDDEN', err(r, 403, 'FORBIDDEN'), sum(r));
  r = await patch(Cd.task_id, 'fin.member', { is_dropped: false });
  R.check('S4-27', '확정·Drop 해제 임시저장 → is_dropped false, draft', r.status === 200 && r.json.is_dropped === false && r.json.status === 'draft', sum(r));
  R.check('S4-27', '해제 후 다음 주 후보에 C 다시 표시', (await cands('fin.member', 2, nxt)).json.items.some((x) => x.task_id === Cd.task_id), '');
  { const v0 = row(Cd.task_id).version; r = await patch(Cd.task_id, 'fin.member', { is_dropped: true, action: 'confirm' });
    R.check('S4-26', 'Drop 선택 + 저장 한 요청 → is_dropped true + confirmed, version +1', r.status === 200 && r.json.is_dropped === true && r.json.status === 'confirmed' && r.json.version === v0 + 1, sum(r)); }
  // S4-24: C' 만든 뒤 C Drop → C' 유지 → 해제 → (이미 이월됨) 409 → C' 삭제 후 201
  {
    await patch(Cd.task_id, 'fin.member', { is_dropped: false });
    const Cp = (await carryPost('fin.member', Cd.task_id, { report_date: nxt, title: "C'" })).json;
    await patch(Cd.task_id, 'fin.member', { is_dropped: true });
    const g = await call('GET', `/api/tasks/${Cd.task_id}`, 'fin.member'); const gp = await call('GET', `/api/tasks/${Cp.task_id}`, 'fin.member');
    R.check('S4-24', "C' 생성 후 C Drop → C' 유지, C derived에 C'", gp.status === 200 && g.json.derived.some((d) => d.task_id === Cp.task_id && d.action === 'carry'), JSON.stringify(g.json.derived));
    await patch(Cd.task_id, 'fin.member', { is_dropped: false });
    const c = await cands('fin.member', 2, nxt); const e = await carryPost('fin.member', Cd.task_id, { report_date: nxt, title: 'C 재이월' });
    R.check('S4-24', "해제 후 후보 C existing_carry = C', POST 409", c.json.items.find((x) => x.task_id === Cd.task_id)?.existing_carry?.task_id === Cp.task_id && err(e, 409, 'DUPLICATE_DERIVED'), sum(e));
    await del(Cp.task_id);
    const f = await carryPost('fin.member', Cd.task_id, { report_date: nxt, title: 'C 재이월2' });
    R.check('S4-24', "C' 삭제 후 → 201", f.status === 201, sum(f));
  }

  // ================= 중지 계정 =================
  {
    const w = new DatabaseSync(DB); w.exec('PRAGMA busy_timeout=5000');
    w.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(U['stopped.member']); w.close();
    await login('stopped.member');
    const w2 = new DatabaseSync(DB); w2.exec('PRAGMA busy_timeout=5000'); w2.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(U['stopped.member']); w2.close();
    const a = await cands('stopped.member', 2, '2026-11-20');
    // 첫 거부 시 서버가 세션을 지우므로(stage1 규칙) POST용 세션을 다시 만든다
    const w3 = new DatabaseSync(DB); w3.exec('PRAGMA busy_timeout=5000'); w3.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(U['stopped.member']); w3.close();
    await login('stopped.member');
    const w4 = new DatabaseSync(DB); w4.exec('PRAGMA busy_timeout=5000'); w4.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(U['stopped.member']); w4.close();
    const n9 = total();
    const b = await carryPost('stopped.member', D.P1, { title: '중지' });
    if (total() !== n9) b.status = -1;
    const lr = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U['stopped.member'] } });
    R.check('S4-63/S4-09', '중지 계정(세션 있음) 후보 조회·이월 POST → 403 ACCOUNT_INACTIVE, dev 로그인 거부', err(a, 403, 'ACCOUNT_INACTIVE') && err(b, 403, 'ACCOUNT_INACTIVE') && lr.status >= 400, `${sum(a)} | ${b.status} | login ${lr.status}`);
  }

  // ================= 동시 요청 =================
  // S4-65① 같은 원본 5건 동시(두 프로세스 교차)
  { const s = { ok: 0, fail: [] };
    for (let i = 0; i < N; i++) {
      const Rw = addDays('2027-03-05', 7 * i * 2);
      const P = await mk('fin.member', { report_date: addDays(Rw, -7), title: `동시① ${i}` });
      const rs = await Promise.all([0, 1, 2, 3, 4].map((k) => carryPost('fin.member', P.task_id, { report_date: Rw, title: `동시① ${i}-${k}`, action: k % 2 ? 'confirm' : 'draft' }, k % 2 ? B2 : B)));
      tally(...rs);
      const win = rs.filter((x) => x.status === 201); const dup = rs.filter((x) => err(x, 409, 'DUPLICATE_DERIVED'));
      const ok = win.length === 1 && dup.length === 4 && dup.every((x) => x.json.error.existing?.task_id === win[0].json.task_id) && activeCarry(P.task_id, Rw).length === 1;
      if (ok) s.ok++; else s.fail.push({ i, st: rs.map((x) => x.status), ex: dup.map((x) => x.json?.error?.existing?.task_id ?? null) });
    }
    conc.s4_65_1 = s;
    R.check('S4-65①/W04', `같은 P로 이월 POST 5건 동시(서버 A·B 교차) ${N}회: 매회 201 1건 + 409 4건(existing=성공 항목), 활성 1건, 500 없음`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-65② P와 그 실적 A를 각각 고른 POST 동시
  { const s = { ok: 0, fail: [], winners: { P: 0, A: 0 } };
    for (let i = 0; i < N; i++) {
      const Rw = addDays('2027-03-12', 7 * i * 2);
      const P = await mk('fin.member', { report_date: addDays(Rw, -7), title: `동시② ${i}` });
      const A = (await toA(P.task_id, 'fin.member')).json;
      const flip = i % 2;
      const rs = await Promise.all([carryPost('fin.member', P.task_id, { report_date: Rw, title: 'P쪽' }, flip ? B2 : B), carryPost('fin.member', A.task_id, { report_date: Rw, title: 'A쪽' }, flip ? B : B2)]);
      tally(...rs);
      const win = rs.filter((x) => x.status === 201); const dup = rs.filter((x) => err(x, 409, 'DUPLICATE_DERIVED'));
      const ok = win.length === 1 && dup.length === 1 && dup[0].json.error.existing?.task_id === win[0].json.task_id && activeCarry(P.task_id, Rw).length === 1;
      if (ok) { s.ok++; s.winners[rs[0].status === 201 ? 'P' : 'A']++; } else s.fail.push({ i, st: rs.map((x) => x.status) });
    }
    conc.s4_65_2 = s;
    R.check('S4-65②/W04', `P·A 교차 경로 동시 이월 ${N}회: 매회 201 1건 + 409 1건, 활성 1건`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-30 동시 to-actual
  { const s = { ok: 0, fail: [] };
    for (let i = 0; i < N; i++) {
      const P = await mk('fin.member', { title: `동시 실적 ${i}` });
      const rs = await Promise.all([toA(P.task_id, 'fin.member', B), toA(P.task_id, 'plan.member', B2)]); tally(...rs);
      const ok = rs.filter((x) => x.status === 201).length === 1 && rs.filter((x) => err(x, 409, 'DUPLICATE_DERIVED')).length === 1 && qdb("SELECT COUNT(*) n FROM weekly_tasks WHERE source_task_id=? AND source_action='to_actual' AND deleted_at IS NULL", P.task_id)[0].n === 1;
      if (ok) s.ok++; else s.fail.push({ i, st: rs.map((x) => x.status) });
    }
    conc.s4_30 = s; R.check('S4-30/W04', `동시 to-actual ${N}회: 201 1 + 409 1, 활성 1건`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-33 같은 version confirm(원등록자) vs 내용 변경 임시저장(팀장) 동시
  { const s = { ok: 0, fail: [], confirmWins: 0, draftWins: 0 };
    for (let i = 0; i < N; i++) {
      const P = await mk('fin.member', { title: `W03 ${i}` });
      const rs = await Promise.all([call('PATCH', `/api/tasks/${P.task_id}`, 'fin.member', { version: 1, action: 'confirm' }, B), call('PATCH', `/api/tasks/${P.task_id}`, 'fin.leader', { version: 1, title: `팀장 변경 ${i}` }, B2)]); tally(...rs);
      const f = row(P.task_id);
      const ok = rs.filter((x) => x.status === 200).length === 1 && rs.filter((x) => x.status === 409).length === 1 && !(f.status === 'confirmed' && f.title.startsWith('팀장'));
      if (ok) { s.ok++; rs[0].status === 200 ? s.confirmWins++ : s.draftWins++; } else s.fail.push({ i, st: rs.map((x) => x.status), f: [f.status, f.title] });
    }
    conc.s4_33 = s; R.check('S4-33/W03', `같은 version 원등록자 confirm vs 팀장 변경 임시저장 동시 ${N}회: 하나만 200, '확정+팀장 내용' 없음`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-34 Drop(동료) vs 이월 POST(원등록자) 동시
  { const s = { ok: 0, fail: [], dropFirst: 0, carryFirst: 0 };
    for (let i = 0; i < N; i++) {
      const Rw = addDays('2028-01-07', 7 * i * 3);
      const P = await mk('fin.member', { report_date: addDays(Rw, -14), title: `S4-34 원본 ${i}` });
      const Cx = (await carryPost('fin.member', P.task_id, { report_date: addDays(Rw, -7), title: `S4-34 C ${i}` })).json;
      const rs = await Promise.all([call('PATCH', `/api/tasks/${Cx.task_id}`, 'plan.member', { version: 1, is_dropped: true }, B2), carryPost('fin.member', Cx.task_id, { report_date: Rw, title: `S4-34 C' ${i}` }, B)]); tally(...rs);
      const [d, c] = rs;
      const ok = d.status === 200 && (err(c, 409, 'TASK_DROPPED') || c.status === 201);
      if (ok) { s.ok++; c.status === 201 ? s.carryFirst++ : s.dropFirst++; } else s.fail.push({ i, st: rs.map((x) => x.status), c: c.text.slice(0, 80) });
    }
    conc.s4_34 = s; R.check('S4-34/W05', `Drop vs 이월 동시 ${N}회: (Drop 200 + 409 TASK_DROPPED) 또는 (201 + Drop 200)`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-35 draft plan confirm(원등록자) vs to-actual(동료) 동시
  { const s = { ok: 0, fail: [] };
    for (let i = 0; i < N; i++) {
      const P = await mk('fin.member', { title: `S4-35 ${i}` });
      const rs = await Promise.all([call('PATCH', `/api/tasks/${P.task_id}`, 'fin.member', { version: 1, action: 'confirm' }, B), toA(P.task_id, 'plan.member', B2)]); tally(...rs);
      const f = row(P.task_id);
      if (rs[0].status === 200 && rs[1].status === 201 && f.version === 2 && f.status === 'confirmed') s.ok++; else s.fail.push({ i, st: rs.map((x) => x.status), v: f.version });
    }
    conc.s4_35 = s; R.check('S4-35', `draft plan 원등록자 confirm vs 동료 to-actual 동시 ${N}회: 둘 다 성공, P version +1 한 번`, s.ok === N, JSON.stringify(s).slice(0, 300)); }
  // S4-41 W03 순서
  { const P = await mk('fin.leader', { title: 'S4-41 팀장 업무' });
    const a = await call('PATCH', `/api/tasks/${P.task_id}`, 'fin.leader', { version: 1, action: 'confirm' });
    const b = await call('PATCH', `/api/tasks/${P.task_id}`, 'fin.member', { version: 2, content: '팀원이 바꾼 내용' });
    const c = await call('PATCH', `/api/tasks/${P.task_id}`, 'fin.member', { version: 3, action: 'confirm' });
    const d = await call('PATCH', `/api/tasks/${P.task_id}`, 'fin.leader', { version: 3, action: 'confirm' });
    R.check('S4-41/W03', '팀장 본인 저장(확정) → 팀원 내용 변경 임시저장(작성중) → 팀원 confirm 403 → 팀장 저장(확정)', a.json?.status === 'confirmed' && b.json?.status === 'draft' && err(c, 403, 'CONFIRM_FORBIDDEN') && d.json?.status === 'confirmed' && d.json.confirmed_by?.user_id === U['fin.leader'], [a, b, c, d].map((x) => `${x.status}:${x.json?.status ?? x.json?.error?.code}`).join(' → ')); }
  R.check('동시 요청', '모든 동시 요청에서 500 없음', !Object.keys(statusCount).some((k) => Number(k) >= 500), JSON.stringify(statusCount));

  // ================= S4-66 v5 → v6 마이그레이션 =================
  {
    const SRC = path.join(OUT, 's4_v5src', 's4_api.db');
    if (!fs.existsSync(SRC)) R.check('S4-66', 'v5 원본 DB(qa/out/s4_v5src) 없음 — 미검증', false, '');
    else {
      const M = path.join(OUT, 's4_mig.db'); rmDb(M);
      for (const s of ['', '-wal', '-shm']) if (fs.existsSync(SRC + s)) fs.copyFileSync(SRC + s, M + s);
      const snap = (p, withKey = false) => {
        const d = new DatabaseSync(p, { readOnly: true });
        try {
          const tables = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('sqlite_sequence','sessions','auth_events') ORDER BY name").all().map((x) => x.name);
          const o = {};
          for (const t of tables) {
            const cols = d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).filter((c) => withKey || c !== 'carry_key');
            o[t] = d.prepare(`SELECT ${cols.join(',')} FROM ${t} ${t === 'schema_meta' ? "WHERE key <> 'schema_version'" : ''} ORDER BY rowid`).all().map((x) => JSON.stringify(x));
          }
          return o;
        } finally { d.close(); }
      };
      const before = snap(M);
      const v5 = new DatabaseSync(M, { readOnly: true });
      const expect = v5.prepare(`SELECT t.task_id, CASE WHEN s.kind='plan' THEN s.task_id WHEN s.source_action='to_actual' THEN s.source_task_id ELSE s.task_id END k, t.report_date, t.deleted_at, t.created_at FROM weekly_tasks t JOIN weekly_tasks s ON s.task_id=t.source_task_id WHERE t.source_action='carry' ORDER BY t.created_at, t.task_id`).all();
      v5.close();
      // 중복 쌍 계산: 활성·같은 (k, report_date)의 두 번째부터 NULL 예상
      const seen = new Set(); const expNull = new Set();
      for (const e of expect) { if (e.deleted_at) continue; const key = `${e.k}|${e.report_date}`; if (seen.has(key)) expNull.add(e.task_id); else seen.add(key); }
      const ms = await startServer({ HOST: '127.0.0.1', DB_PATH: M, AUTH_MODE: 'dev', PORT: '3172' });
      const log1 = ms.log;
      const vv = qdbAt(M, "SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
      const after = snap(M);
      const keys = Object.fromEntries(qdbAt(M, "SELECT task_id, carry_key FROM weekly_tasks WHERE source_action='carry'").map((x) => [x.task_id, x.carry_key]));
      const keyOk = expect.every((e) => (expNull.has(e.task_id) ? keys[e.task_id] === null : keys[e.task_id] === e.k));
      const nonCarryNull = qdbAt(M, "SELECT COUNT(*) n FROM weekly_tasks WHERE source_action IS NOT 'carry' AND carry_key IS NOT NULL")[0].n === 0;
      const diffT = Object.keys(before).filter((t) => !same(before[t], after[t]));
      R.check('S4-66/G4', `v5 DB(구 코드 생성, 업무 ${before.weekly_tasks.length}건·이월 ${expect.length}건) 기동 → schema_version 8(6단계: v5→v6→v7→v8 연속)`, vv === '8', `v=${vv}`);
      R.check('S4-66/G4', '모든 테이블(schema_version 값 제외) 행 수·전 열(task_id·내용·status·version·created_by·confirmed_*·is_dropped·deleted_*) 불변(carry_key 제외)', diffT.length === 0, diffT.join(',') || `tables=${Object.keys(before).join(',')}`);
      R.check('S4-66/G4', `carry_key 계보 규칙대로 백필, 중복 활성 이월 ${expNull.size}건은 나중 것 NULL(먼저 만든 것만 값), 이월 외 항목 NULL`, keyOk && nonCarryNull && expNull.size >= 1, `expNull=${[...expNull].join(',')}`);
      R.check('S4-66/G4', '중복 쌍 경고 로그 출력([migrate][warn] … task_id=N), 삭제 없음', [...expNull].every((id) => new RegExp(`warn[^\\n]*task_id=${id}\\b`).test(log1)) && /5 -> 6/.test(log1), log1.split('\n').filter((l) => /migrate/.test(l)).slice(0, 4).join(' / '));
      // 마이그레이션된 DB에서 API 동작(로그인·후보·이월)
      const t = tokenFrom((await raw(ms.base, 'POST', '/api/dev/login', { body: { user_id: U['fin.member'] } })).setCookies);
      const g = await raw(ms.base, 'GET', '/api/teams/2/weekly?report_date=2026-12-04', { headers: { cookie: `ww_session=${t}` } });
      R.check('S4-66', '마이그레이션 DB에서 로그인·주간 조회 정상(200)', g.status === 200, sum(g));
      await ms.stop();
      const ms2 = await startServer({ HOST: '127.0.0.1', DB_PATH: M, AUTH_MODE: 'dev', PORT: '3172' });
      const after2 = snap(M, true); const after1k = after; // 재기동 무변화(carry_key 포함)
      R.check('S4-66', '재기동 시 마이그레이션 재실행 없음·데이터 변화 없음', !/5 -> 6/.test(ms2.log) && same(Object.keys(after2), Object.keys(after1k)) && same(after2.weekly_tasks.length, after.weekly_tasks.length) && same(Object.fromEntries(qdbAt(M, "SELECT task_id, carry_key FROM weekly_tasks WHERE source_action='carry'").map((x) => [x.task_id, x.carry_key])), keys), ms2.log.split('\n')[0]);
      await ms2.stop();
      // v4 DB → 안내 후 종료, 파일 불변
      const V4 = path.join(OUT, 's4_mig_v4.db'); rmDb(V4);
      { const d = new DatabaseSync(V4); d.exec("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO schema_meta VALUES ('schema_version','4'); CREATE TABLE weekly_tasks(task_id INTEGER PRIMARY KEY, title TEXT); INSERT INTO weekly_tasks VALUES (1,'v4 업무');"); d.close(); }
      const h0 = crypto.createHash('sha256').update(fs.readFileSync(V4)).digest('hex');
      let msg = '';
      try { const s = await startServer({ HOST: '127.0.0.1', DB_PATH: V4, AUTH_MODE: 'dev', PORT: '3173' }); await s.stop(); msg = 'STARTED'; } catch (e) { msg = String(e.message); }
      const h1 = crypto.createHash('sha256').update(fs.readFileSync(V4)).digest('hex');
      R.check('S4-66/G4', 'v4 DB 기동 → 안내 후 종료(기동 안 함), 파일 불변', msg !== 'STARTED' && h0 === h1, msg.split('\n').slice(0, 3).join(' / '));
      // 실패 주입: weekly_tasks에 carry_key 열이 이미 있는 v5 사본 → ALTER 실패 → 원상태
      const MF = path.join(OUT, 's4_mig_fail.db'); rmDb(MF);
      for (const s of ['', '-wal', '-shm']) if (fs.existsSync(SRC + s)) fs.copyFileSync(SRC + s, MF + s);
      { const d = new DatabaseSync(MF); d.exec('ALTER TABLE weekly_tasks ADD COLUMN carry_key INTEGER'); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close(); }
      const fb = snap(MF, true);
      let fmsg = '';
      try { const s = await startServer({ HOST: '127.0.0.1', DB_PATH: MF, AUTH_MODE: 'dev', PORT: '3174' }); fmsg = 'STARTED'; await s.stop(); } catch (e) { fmsg = String(e.message); }
      const fa = snap(MF, true);
      const fv = qdbAt(MF, "SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
      const fidx = qdbAt(MF, "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ux_weekly_tasks%'").map((x) => x.name).join(',');
      R.check('S4-66/G4', '실패 주입(마이그레이션 중 ALTER 오류) → 기동 실패, schema_version 5 그대로·데이터·인덱스 원상태', fmsg !== 'STARTED' && fv === '5' && same(fb, fa) && /ux_weekly_tasks_derived/.test(fidx), `v=${fv} idx=${fidx} :: ${fmsg.split('\n').slice(0, 2).join(' / ')}`);
    }
  }
} catch (e) {
  R.check('실행', '스크립트 예외', false, String(e.stack || e));
} finally {
  fs.writeFileSync(path.join(OUT, 's4_api_concurrency.json'), JSON.stringify({ N, statusCount, conc }, null, 2));
  R.save('s4_api_results.json');
  await srv.stop(); await srv2.stop();
}

function qdbAt(p, sql, ...a) { const d = new DatabaseSync(p, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } }
