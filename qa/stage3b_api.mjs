// 3.5단계 API 독립 검증 (qa-reviewer). 실행: node qa/stage3b_api.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계): 계약 변경에 따른 기대값 갱신 — schema_version 7→8.
// 기준: docs/api_contract_stage3b.md C·D절, docs/stage3_spec.md 7절(S3B-xx), PRD 7단계 W07·W08·W03(저장 경로).
// - 서버: server/index.js 프로세스, PORT 3160, DB qa/out/s3b_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(화)
// - 가상 계정(data/virtual_employees.md)만 사용. 결과 qa/out/s3b_api_results.json
// - DB 직접 조회는 qa DB만(readOnly). data/app.db는 열지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results } from './lib.mjs';

const R = new Results();
const DB = path.join(OUT, 's3b_api.db');
rmDb(DB);
const KST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const PAST = '2026-11-13'; // 기본 주차(2026-11-27)보다 2주 전
const CUR = '2026-11-27';
const srv = await startServer({ PORT: '3160', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00' });
const B = srv.base;
const dbRO = () => new DatabaseSync(DB, { readOnly: true });
const row = (id) => { const d = dbRO(); try { return d.prepare('SELECT * FROM weekly_tasks WHERE task_id=?').get(id); } finally { d.close(); } };
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
const C = {};
for (const l of ['fin.member', 'fin.member2', 'fin.leader', 'plan.member', 'plan.leader', 'law.member', 'cfo']) {
  const r = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[l] } });
  C[l] = `ww_session=${tokenFrom(r.setCookies)}`;
}
const call = (m, p, who, body) => raw(B, m, p, { headers: who ? { cookie: C[who] } : {}, body });
const sum = (r) => `${r.status} ${r.text.slice(0, 260)}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isCF = (r) => r.status === 403 && r.json?.error?.code === 'CONFIRM_FORBIDDEN' && r.json.error.message === '원등록자만 확정할 수 있습니다.';
const mk = async (who, o = {}) => (await call('POST', '/api/tasks', who, { team_id: 2, report_date: PAST, kind: 'actual', group_name: '회계', title: 'QA 3.5 업무', ...o })).json;

try {
  // ===== 스키마 4 =====
  {
    const d = dbRO();
    const v = d.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value;
    const cols = d.prepare('PRAGMA table_info(weekly_tasks)').all().map((c) => c.name);
    d.close();
    R.check('B절', 'schema_version 8(6단계 갱신, 4 이상), weekly_tasks에 confirmed_by·confirmed_at 열', v === '8' && cols.includes('confirmed_by') && cols.includes('confirmed_at'), `v=${v} cols=${cols.join(',')}`);
  }
  // 3 버전 DB는 안내 후 종료
  {
    const old = path.join(OUT, 's3b_api_v3.db'); rmDb(old);
    const d = new DatabaseSync(old); d.exec("CREATE TABLE schema_meta(key TEXT PRIMARY KEY, value TEXT); INSERT INTO schema_meta VALUES('schema_version','3');"); d.close();
    let msg = '';
    try { const s = await startServer({ PORT: '3169', HOST: '127.0.0.1', DB_PATH: old, AUTH_MODE: 'dev' }); await s.stop(); } catch (e) { msg = e.message; }
    R.check('B절', 'schema_version 3 DB로 기동 → 종료(현재 3, 필요 8[6단계 갱신], db:reset 안내)', /exited/.test(msg) && /현재 3/.test(msg) && /필요 8/.test(msg) && /db:reset/.test(msg), msg.split('\n').slice(0, 3).join(' | '));
    rmDb(old);
  }

  // ===== POST action (S3B-15, TK-09 변경) =====
  let r = await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: CUR, kind: 'actual', group_name: '자금', title: '기본 등록' });
  R.check('S3B-15', 'POST action 생략 → 201 draft, confirmed_by/at null, can_confirm true(원등록자)', r.status === 201 && r.json.status === 'draft' && r.json.status_label === '작성중' && r.json.confirmed_by === null && r.json.confirmed_at === null && r.json.can_confirm === true, sum(r));
  r = await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: CUR, kind: 'plan', group_name: '자금', title: '임시저장 등록', action: 'draft' });
  R.check('S3B-15', 'POST action draft → 201 draft', r.status === 201 && r.json.status === 'draft' && r.json.confirmed_by === null, sum(r));
  r = await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: CUR, kind: 'plan', group_name: '회계', title: '저장 등록', action: 'confirm',
    created_by: U['plan.member'], status: 'draft', confirmed_by: U['plan.member'], confirmed_at: '2020-01-01T00:00:00+09:00', display_name: '박기획', email: 'plan.member@example.com' });
  const pc = r.json;
  R.check('S3B-15', 'POST action confirm → 201 confirmed, confirmed_by=fin.member(김재무·재무팀), confirmed_at KST, 본문의 created_by·confirmed_by·status·이름·이메일 무시',
    r.status === 201 && pc.status === 'confirmed' && pc.status_label === '확정' && pc.confirmed_by?.user_id === U['fin.member'] && pc.confirmed_by.display_name === '김재무' && pc.confirmed_by.org_label === '재무팀'
    && KST.test(pc.confirmed_at) && pc.confirmed_at !== '2020-01-01T00:00:00+09:00' && pc.created_by.user_id === U['fin.member'] && pc.version === 1, sum(r));
  r = await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: CUR, kind: 'plan', group_name: '회계', title: 'x', action: 'publish' });
  R.check('S3B-26', 'POST action publish → 400 VALIDATION_ERROR fields.action', r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && typeof r.json.error.fields?.action === 'string', sum(r));
  r = await call('POST', '/api/tasks', 'cfo', { team_id: 2, report_date: CUR, kind: 'plan', group_name: '회계', title: 'x', action: 'confirm' });
  R.check('S3B-25', 'CFO POST action confirm → 403 FORBIDDEN', r.status === 403 && r.json?.error?.code === 'FORBIDDEN', sum(r));

  // 응답 형식(D절): 동료·CFO 관점 can_confirm
  r = await call('GET', `/api/tasks/${pc.task_id}`, 'plan.member');
  R.check('D절', '동료 GET: confirmed_by 객체·confirmed_at 동일, can_confirm false', r.status === 200 && r.json.can_confirm === false && same(r.json.confirmed_by, pc.confirmed_by) && r.json.confirmed_at === pc.confirmed_at, sum(r));
  r = await call('GET', `/api/tasks/${pc.task_id}`, 'fin.leader');
  R.check('D절', '팀장(비원등록자) GET can_confirm false', r.json.can_confirm === false, sum(r));
  r = await call('GET', `/api/tasks/${pc.task_id}`, 'cfo');
  R.check('D절', 'CFO GET can_confirm false, can_edit false', r.json.can_confirm === false && r.json.can_edit === false, sum(r));
  r = await call('GET', `/api/teams/2/weekly?report_date=${CUR}`, 'fin.member');
  const wi = [...r.json.actual.items, ...r.json.plan.items];
  R.check('D절', '팀 주간 items에도 status·status_label·confirmed_by·confirmed_at·can_confirm', wi.length === 3 && wi.every((i) => 'status' in i && 'status_label' in i && 'confirmed_by' in i && 'confirmed_at' in i && typeof i.can_confirm === 'boolean')
    && wi.find((i) => i.task_id === pc.task_id).status === 'confirmed', JSON.stringify(wi.map((i) => [i.task_id, i.status, i.can_confirm])));
  r = await call('GET', `/api/teams/2/weekly?report_date=${CUR}&group=회계`, 'fin.member');
  R.check('D절', '그룹 필터는 화면 적용 — 서버 weekly는 group 쿼리와 무관하게 전체 반환', [...r.json.actual.items, ...r.json.plan.items].length === 3, `${r.status}`);

  // ===== S3B-10~14 원등록자 과거 주차 =====
  const t = await mk('fin.member', { content: '원래 내용' });
  R.check('준비', `과거 주차(${PAST}) 회계 실적 draft 생성`, t?.status === 'draft' && t.report_date === PAST, JSON.stringify(t).slice(0, 120));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 1, title: '임시저장으로 바꾼 제목', action: 'draft' });
  R.check('S3B-10', '원등록자 draft + 변경 → 200 draft v2', r.status === 200 && r.json.status === 'draft' && r.json.version === 2 && r.json.title === '임시저장으로 바꾼 제목' && r.json.confirmed_by === null, sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 2, group_name: '회계', title: '임시저장으로 바꾼 제목', due_date: null, content: '원래 내용', action: 'confirm' });
  const c1 = r.json;
  let db1 = row(t.task_id);
  R.check('S3B-11', '원등록자 변경 없이 confirm → 200 confirmed v3, confirmed_by 김재무, confirmed_at KST, updated_by 본인', r.status === 200 && c1.status === 'confirmed' && c1.version === 3 && c1.confirmed_by?.user_id === U['fin.member'] && KST.test(c1.confirmed_at) && c1.updated_by?.user_id === U['fin.member'], sum(r));
  R.check('S3B-11', 'DB: status confirmed, confirmed_by=created_by, confirmed_at 저장, 같은 시각 updated_at(한 번에 기록)', db1.status === 'confirmed' && db1.confirmed_by === U['fin.member'] && !!db1.confirmed_at && db1.confirmed_at === db1.updated_at, JSON.stringify({ s: db1.status, cb: db1.confirmed_by, ca: db1.confirmed_at, ua: db1.updated_at }));
  r = await call('GET', `/api/tasks/${t.task_id}`, 'fin.member');
  R.check('S3B-11', '다시 GET → confirmed 유지', r.json.status === 'confirmed' && r.json.confirmed_at === c1.confirmed_at, sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 3, title: '임시저장으로 바꾼 제목', action: 'confirm' });
  R.check('S3B-13', '확정 + 변경 없이 confirm → 200 no-op, version 3·confirmed_at 그대로', r.status === 200 && r.json.version === 3 && r.json.confirmed_at === c1.confirmed_at && row(t.task_id).version === 3, sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 3, action: 'confirm' });
  R.check('S3B-13', '필드 없이 confirm만 → no-op 200 v3', r.status === 200 && r.json.version === 3, sum(r));
  // 400 (S3B-14)
  db1 = row(t.task_id);
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 3, title: '', action: 'confirm' });
  R.check('S3B-14', '업무명 빈 값 confirm → 400 fields.title, DB 그대로', r.status === 400 && typeof r.json?.error?.fields?.title === 'string' && same(row(t.task_id), db1), sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 3, content: '가'.repeat(301), action: 'draft' });
  R.check('S3B-14', '주요 내용 301자 draft → 400 fields.content, 상태·version 그대로(확정 유지)', r.status === 400 && typeof r.json?.error?.fields?.content === 'string' && same(row(t.task_id), db1), sum(r));
  // 순서: 원등록자 confirm + 틀린 version + 잘못된 입력 → 409(입력 검증보다 먼저)
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 1, title: '', action: 'confirm' });
  R.check('C절 순서', '원등록자 confirm·틀린 version·빈 업무명 → 409 VERSION_CONFLICT(current 포함)', r.status === 409 && r.json?.error?.code === 'VERSION_CONFLICT' && r.json.error.current?.version === 3 && r.json.error.current?.status === 'confirmed', sum(r));
  // S3B-12
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 3, title: '임시저장으로 바꾼 제목', action: 'draft' });
  R.check('S3B-12', '원등록자: 확정을 변경 없이 draft → 작성중, confirmed_by/at null, v4', r.status === 200 && r.json.status === 'draft' && r.json.confirmed_by === null && r.json.confirmed_at === null && r.json.version === 4, sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 4, action: 'draft' });
  R.check('C절', '원등록자: 작성중을 변경 없이 draft → no-op v4', r.status === 200 && r.json.version === 4 && r.json.status === 'draft', sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 4, title: '원등록자 변경+확정' , action: 'confirm' });
  R.check('C절', '원등록자: 변경 + confirm → confirmed v5, 필드 반영', r.status === 200 && r.json.status === 'confirmed' && r.json.version === 5 && r.json.title === '원등록자 변경+확정', sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 5, title: 'action 생략 수정' });
  R.check('C절', 'action 생략 = draft: 원등록자 변경 → draft v6', r.status === 200 && r.json.status === 'draft' && r.json.version === 6, sum(r));
  for (const bad of ['publish', '', 'CONFIRM', 1, true, ['confirm'], { v: 'confirm' }]) {
    r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 6, title: 'x', action: bad });
    R.check('S3B-26', `PATCH action ${JSON.stringify(bad)} → 400 fields.action, DB 그대로`, r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && typeof r.json.error.fields?.action === 'string' && row(t.task_id).version === 6, sum(r));
  }
  r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: 6, action: 'confirm' });
  R.check('준비', '원등록자 확정(v7)', r.status === 200 && r.json.status === 'confirmed' && r.json.version === 7, sum(r));

  // ===== S3B-20~23 동료(다른 팀원·같은 팀원·팀장) =====
  for (const who of ['plan.member', 'fin.member2', 'fin.leader', 'plan.leader']) {
    let before = row(t.task_id);
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: before.version, title: `${who}의 확정 시도`, action: 'confirm' });
    R.check('S3B-23/W08', `${who}: confirm(올바른 version·변경 포함) → 403 CONFIRM_FORBIDDEN, DB 전체 그대로`, isCF(r) && same(row(t.task_id), before), sum(r));
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: 1, title: `${who}의 확정 시도`, action: 'confirm' });
    R.check('S3B-23/W03', `${who}: confirm(틀린 version) → 403(409 아님), DB 그대로`, isCF(r) && same(row(t.task_id), before), sum(r));
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: before.version, title: '', content: '가'.repeat(400), action: 'confirm' });
    R.check('C절 순서', `${who}: confirm + 잘못된 입력 → 403(입력 검증보다 먼저)`, isCF(r) && same(row(t.task_id), before), sum(r));
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { title: 'x', action: 'confirm' });
    R.check('C절 순서', `${who}: version 누락 + confirm → 400 fields.version(확정 거부보다 먼저)`, r.status === 400 && typeof r.json?.error?.fields?.version === 'string', sum(r));
    // 변경 없는 draft → no-op, 확정 유지 (S3B-22)
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: before.version, group_name: before.group_name, title: before.title, due_date: before.due_date, content: before.content, action: 'draft' });
    R.check('S3B-22', `${who}: 확정 업무를 같은 값으로 draft → 200 no-op, 확정·version 유지`, r.status === 200 && r.json.status === 'confirmed' && r.json.version === before.version && same(row(t.task_id), before), sum(r));
    // 변경 + draft → 작성중 (S3B-21)
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: before.version, title: `${who}가 고친 제목`, action: 'draft',
      created_by: U[who], updated_by: U['fin.member'], confirmed_by: U[who], status: 'confirmed', display_name: '가짜', email: `${who}@example.com` });
    const after = row(t.task_id);
    R.check('S3B-21/W08', `${who}: 변경 + draft → 200 작성중, confirmed_by/at null, created_by 김재무 유지, updated_by=${who}, v+1 (본문 위조 필드 무시)`,
      r.status === 200 && r.json.status === 'draft' && r.json.confirmed_by === null && r.json.confirmed_at === null && r.json.created_by.user_id === U['fin.member'] && r.json.updated_by.user_id === U[who] && r.json.version === before.version + 1
      && after.created_by === U['fin.member'] && after.updated_by === U[who] && after.confirmed_by === null && after.confirmed_at === null && after.status === 'draft' && after.created_at === before.created_at, sum(r));
    // 작성중에서 동료의 변경 없는 draft → no-op
    r = await call('PATCH', `/api/tasks/${t.task_id}`, who, { version: after.version, title: after.title, action: 'draft' });
    R.check('C절', `${who}: 작성중을 변경 없이 draft → no-op`, r.status === 200 && r.json.version === after.version, sum(r));
    // 원등록자가 다시 확정
    r = await call('PATCH', `/api/tasks/${t.task_id}`, 'fin.member', { version: after.version, action: 'confirm' });
    R.check('준비', `원등록자 재확정(${who} 다음)`, r.status === 200 && r.json.status === 'confirmed' && r.json.confirmed_by.user_id === U['fin.member'], sum(r));
  }

  // ===== S3B-24 팀장 본인 항목 =====
  const lt = await mk('fin.leader', { title: '팀장 본인 업무', action: 'confirm' });
  R.check('S3B-24', '팀장이 저장(confirm)으로 생성 → confirmed, confirmed_by 팀장', lt.status === 'confirmed' && lt.confirmed_by?.user_id === U['fin.leader'], JSON.stringify(lt).slice(0, 200));
  r = await call('PATCH', `/api/tasks/${lt.task_id}`, 'fin.member', { version: 1, title: '팀원이 고친 팀장 업무', action: 'draft' });
  R.check('S3B-24', 'fin.member 변경 + draft → 작성중, created_by 팀장 유지', r.status === 200 && r.json.status === 'draft' && r.json.created_by.user_id === U['fin.leader'], sum(r));
  const lb = row(lt.task_id);
  r = await call('PATCH', `/api/tasks/${lt.task_id}`, 'fin.member', { version: 2, action: 'confirm' });
  R.check('S3B-24', 'fin.member가 팀장 업무 confirm → 403 CONFIRM_FORBIDDEN, DB 그대로', isCF(r) && same(row(lt.task_id), lb), sum(r));
  r = await call('PATCH', `/api/tasks/${lt.task_id}`, 'fin.leader', { version: 2, action: 'confirm' });
  R.check('S3B-24', '팀장 본인 confirm → confirmed, confirmed_by 팀장', r.status === 200 && r.json.status === 'confirmed' && r.json.confirmed_by.user_id === U['fin.leader'] && r.json.version === 3, sum(r));

  // ===== S3B-25 CFO =====
  const cb = row(t.task_id);
  for (const a of ['confirm', 'draft', undefined]) {
    r = await call('PATCH', `/api/tasks/${t.task_id}`, 'cfo', { version: cb.version, title: 'CFO 수정', action: a });
    R.check('S3B-25', `CFO PATCH action ${a ?? '(생략)'} → 403 FORBIDDEN, DB 그대로`, r.status === 403 && r.json?.error?.code === 'FORBIDDEN' && same(row(t.task_id), cb), sum(r));
  }
  r = await call('PATCH', `/api/tasks/999999`, 'cfo', { version: 1, action: 'confirm' });
  R.check('C절 순서', 'CFO가 없는 업무에 confirm → 403 FORBIDDEN(404보다 먼저)', r.status === 403 && r.json?.error?.code === 'FORBIDDEN', sum(r));
  r = await call('PATCH', `/api/tasks/999999`, 'plan.member', { version: 1, action: 'confirm' });
  R.check('C절 순서', '동료가 없는 업무에 confirm → 404 TASK_NOT_FOUND', r.status === 404 && r.json?.error?.code === 'TASK_NOT_FOUND', sum(r));
  r = await call('PATCH', `/api/tasks/${t.task_id}`, null, { version: cb.version, action: 'confirm' });
  R.check('C절', '미로그인 confirm → 401', r.status === 401, sum(r));

  // ===== 계획 항목도 동일 =====
  const pt = await mk('fin.member', { kind: 'plan', title: '과거 주차 계획', due_date: '2026-11-18' });
  r = await call('PATCH', `/api/tasks/${pt.task_id}`, 'fin.member', { version: 1, action: 'confirm' });
  R.check('W07', '계획 항목: 원등록자 변경 없이 confirm → confirmed v2', r.status === 200 && r.json.status === 'confirmed' && r.json.version === 2 && r.json.kind === 'plan', sum(r));
  const pb = row(pt.task_id);
  r = await call('PATCH', `/api/tasks/${pt.task_id}`, 'plan.member', { version: 2, action: 'confirm' });
  R.check('W08', '계획 항목: 동료 confirm → 403, DB 그대로', isCF(r) && same(row(pt.task_id), pb), sum(r));

  // ===== 동시: 원등록자 confirm 과 동료 draft 변경이 같은 version으로 경쟁 =====
  {
    const ct = await mk('fin.member', { title: '경쟁 대상' });
    const [a, b] = await Promise.all([
      call('PATCH', `/api/tasks/${ct.task_id}`, 'fin.member', { version: 1, action: 'confirm' }),
      call('PATCH', `/api/tasks/${ct.task_id}`, 'plan.member', { version: 1, title: '동료 동시 수정', action: 'draft' }),
    ]);
    const fin = row(ct.task_id);
    const ok = [a.status, b.status].sort().join(',') === '200,409' && fin.version === 2;
    R.check('정보(4단계 범위)', '같은 version으로 확정·동료 수정 동시 요청 → 하나만 200, 다른 하나 409, version 2', ok, `${a.status}/${b.status} v${fin.version} ${fin.status}`);
  }

  // ===== DB 불변식 =====
  {
    const d = dbRO();
    const bad = d.prepare("SELECT COUNT(*) n FROM weekly_tasks WHERE (status='confirmed') <> (confirmed_by IS NOT NULL) OR (confirmed_by IS NULL) <> (confirmed_at IS NULL) OR (confirmed_by IS NOT NULL AND confirmed_by <> created_by)").get().n;
    d.close();
    R.check('B절', 'DB 전 행: 확정 ⇔ confirmed_by·confirmed_at 존재, confirmed_by = created_by', bad === 0, `위반 ${bad}`);
  }
} catch (e) {
  R.check('실행', '스크립트 예외 없음', false, e.stack);
} finally {
  await srv.stop();
  R.save('s3b_api_results.json');
  fs.writeFileSync(path.join(OUT, 's3b_api_server.log'), srv.log);
}
