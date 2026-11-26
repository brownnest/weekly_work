// 3단계 API 독립 검증 (qa-reviewer). 실행: node qa/stage3_api.mjs
// - 서버: server/index.js를 프로세스로 실행, PORT 3130, DB qa/out/s3_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(화)
// - 시험 계정은 data/virtual_employees.md 가상 계정만 사용. 결과 qa/out/s3_api_results.json
// - DB 직접 조회는 qa DB만(readOnly 또는 중지 처리용 UPDATE). data/app.db는 열지 않는다.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results } from './lib.mjs';

const R = new Results();
const DB = path.join(OUT, 's3_api.db');
rmDb(DB);
const RD = '2026-11-27';
const KST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
const H = (n) => '가'.repeat(n); // 한글 n자(코드 포인트 n)
const srv = await startServer({ PORT: '3130', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', FAKE_NOW: '2026-11-24T10:00:00+09:00', TZ: 'America/Los_Angeles' });
const B = srv.base;
const dbRO = () => new DatabaseSync(DB, { readOnly: true });
const row = (id) => { const d = dbRO(); try { return d.prepare('SELECT * FROM weekly_tasks WHERE task_id=?').get(id); } finally { d.close(); } };
const countRows = () => { const d = dbRO(); try { return d.prepare('SELECT COUNT(*) n FROM weekly_tasks').get().n; } finally { d.close(); } };
const setActive = (uid, v) => { const d = new DatabaseSync(DB); d.exec('PRAGMA busy_timeout=5000'); d.prepare('UPDATE users SET is_active=? WHERE user_id=?').run(v, uid); d.close(); };

const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const U = Object.fromEntries(acc.map((a) => [a.email.split('@')[0], a.user_id]));
async function login(local) {
  const r = await raw(B, 'POST', '/api/dev/login', { body: { user_id: U[local] } });
  const t = tokenFrom(r.setCookies);
  return { status: r.status, json: r.json, cookie: t ? `ww_session=${t}` : null };
}
const call = (method, p, c, body) => raw(B, method, p, { headers: c ? { cookie: c } : {}, body });
const base = (o = {}) => ({ team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: 'QA 업무', ...o });
const sum = (r) => `${r.status} ${r.text.slice(0, 300)}`;
const isVal = (r, f) => r.status === 400 && r.json?.error?.code === 'VALIDATION_ERROR' && r.json.error.fields && typeof r.json.error.fields[f] === 'string';

try {
  const C = {};
  for (const l of ['fin.member', 'fin.member2', 'fin.leader', 'plan.member', 'plan.leader', 'law.member', 'law.leader', 'gildong.fin', 'gildong.plan', 'cfo']) {
    const r = await login(l); C[l] = r.cookie;
    if (r.status !== 200) throw new Error('login fail ' + l);
  }
  const fin = C['fin.member']; const plan = C['plan.member']; const cfo = C.cfo;

  // ===== 미로그인 401 (S3-66) =====
  for (const [m, p, b] of [['GET', '/api/tasks/1'], ['POST', '/api/tasks', base()], ['PATCH', '/api/tasks/1', { version: 1, title: 'x' }], ['DELETE', '/api/tasks/1?version=1'], ['GET', '/api/teams/2/weekly']]) {
    const r = await call(m, p, null, b);
    R.check('S3-66', `미로그인 ${m} ${p} → 401 UNAUTHENTICATED`, r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', sum(r));
  }
  R.check('S3-66', '미로그인 POST 후 행 0', countRows() === 0);

  // ===== S3-02 정상 등록 =====
  let r = await call('POST', '/api/tasks', fin, { team_id: 2, report_date: RD, kind: 'actual', group_name: '자금', title: '11월 자금수지 점검', due_date: '2026-11-26', content: '첫 줄\n둘째 줄' });
  const t1 = r.json;
  R.check('S3-02', 'POST 201, draft·v1·created_by=fin.member·updated null·라벨', r.status === 201 && t1.status === 'draft' && t1.status_label === '작성중' && t1.version === 1
    && t1.created_by?.user_id === U['fin.member'] && t1.created_by.display_name === '김재무' && t1.created_by.org_label === '재무팀'
    && t1.updated_by === null && t1.updated_at === null && KST.test(t1.created_at) && t1.team_name === '재무팀' && t1.kind_label === '주간 실적'
    && t1.due_date_label === '완료일' && t1.content_length === 8 && t1.can_edit === true && t1.can_delete === true, sum(r));
  let wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD}`, fin)).json;
  R.check('S3-02', '팀 주간 actual.items에 항목, plan.items 비어 있음', wk.actual.items.length === 1 && wk.actual.items[0].task_id === t1.task_id && wk.plan.items.length === 0, JSON.stringify(wk.actual.items.map((i) => i.task_id)));

  // ===== S3-03 그룹 검증 (W02) =====
  let n0 = countRows();
  for (const g of ['IR', '준법', '기획', '', null, 'X', ' 자금']) {
    r = await call('POST', '/api/tasks', fin, base({ group_name: g }));
    R.check('S3-03', `재무팀 group_name ${JSON.stringify(g)} → 400 fields.group_name`, isVal(r, 'group_name'), sum(r));
  }
  r = await call('POST', '/api/tasks', fin, (({ group_name, ...x }) => x)(base()));
  R.check('S3-03', '재무팀 group_name 누락 → 400 fields.group_name', isVal(r, 'group_name'), sum(r));
  R.check('S3-03', '그룹 오류 요청 후 행 수 불변', countRows() === n0);
  for (const g of ['자금', '회계']) { r = await call('POST', '/api/tasks', fin, base({ group_name: g, title: `그룹 ${g}` })); R.check('W02', `재무팀 ${g} → 201`, r.status === 201, sum(r)); }
  for (const [tid, ok, bad] of [[1, ['IR', '기획'], ['자금', '준법']], [3, ['준법'], ['IR', '회계']]]) {
    for (const g of ok) { r = await call('POST', '/api/tasks', plan, base({ team_id: tid, group_name: g })); R.check('S3-10', `team ${tid} ${g} → 201`, r.status === 201, sum(r)); }
    for (const g of bad) { r = await call('POST', '/api/tasks', plan, base({ team_id: tid, group_name: g })); R.check('S3-10', `team ${tid} ${g} → 400 group_name`, isVal(r, 'group_name'), sum(r)); }
  }
  const teams = (await call('GET', '/api/teams', fin)).json;
  R.check('S3-10', '/api/teams 그룹: 기획 IR·기획 / 재무 자금·회계 / 준법 준법(기본)', JSON.stringify(teams.map((t) => [t.team_id, t.groups, t.default_group])) === JSON.stringify([[1, ['IR', '기획'], null], [2, ['자금', '회계'], null], [3, ['준법'], '준법']]), JSON.stringify(teams.map((t) => [t.team_id, t.groups, t.default_group])));

  // ===== S3-04 업무명 =====
  for (const [lbl, v] of [['빈 값', ''], ['공백만', '   '], ['101자', H(101)], ['줄바꿈', '첫줄\n둘째'], ['CR', 'a\rb'], ['제어문자', 'a\u0001b'], ['누락', undefined], ['숫자', 123]]) {
    const body = base(); if (v === undefined) delete body.title; else body.title = v;
    r = await call('POST', '/api/tasks', fin, body);
    R.check('S3-04', `업무명 ${lbl} → 400 fields.title`, isVal(r, 'title'), sum(r));
  }
  r = await call('POST', '/api/tasks', fin, base({ title: `  ${H(100)}  ` }));
  R.check('S3-04', '앞뒤 공백 포함 100자 → 201, 저장값 trim 100자', r.status === 201 && r.json.title === H(100), `${r.status} ${r.json?.title?.length}`);
  r = await call('POST', '/api/tasks', fin, base({ title: '😀'.repeat(100) }));
  R.check('S3-04', '업무명 이모지 100개(코드 포인트 100) → 201', r.status === 201, sum(r));
  r = await call('POST', '/api/tasks', fin, base({ title: '😀'.repeat(101) }));
  R.check('S3-04', '업무명 이모지 101개 → 400', isVal(r, 'title'), sum(r));

  // ===== S3-05~08 주요 내용 경계 (W02) =====
  r = await call('POST', '/api/tasks', fin, base({ content: H(300) }));
  const t300 = r.json;
  R.check('S3-05', '한글 300자 → 201, content_length 300', r.status === 201 && t300.content_length === 300 && t300.content === H(300), sum(r));
  r = await call('GET', `/api/tasks/${t300.task_id}`, fin);
  R.check('S3-05', '상세 GET 300자 그대로', r.status === 200 && r.json.content === H(300));
  n0 = countRows();
  r = await call('POST', '/api/tasks', fin, base({ content: H(301) }));
  R.check('S3-06', '한글 301자 → 400 fields.content "300자 이하" "(현재 301자)"', isVal(r, 'content') && r.json.error.fields.content.includes('300자 이하') && r.json.error.fields.content.includes('(현재 301자)'), sum(r));
  R.check('S3-06', '301자 거부 후 행 수 불변', countRows() === n0);
  const cases = [
    ['S3-07a', H(290) + '\n'.repeat(10), 201, 300],
    ['S3-07b', H(290) + '\r\n'.repeat(10), 201, 300],
    ['S3-07c', H(291) + '\n'.repeat(10), 400, 301],
    ['S3-07d CRLF 291+10', H(291) + '\r\n'.repeat(10), 400, 301],
    ['S3-07e 단독 CR 290+10', H(290) + '\r'.repeat(10), 201, 300],
    ['S3-08a', H(299) + '😀', 201, 300],
    ['S3-08b', H(300) + '😀', 400, 301],
    ['결합 이모지 295+가족(5cp)', H(295) + '👨‍👩‍👧', 201, 300],
    ['결합 이모지 296+가족(5cp)', H(296) + '👨‍👩‍👧', 400, 301],
    ['NFD 한글 300자(자모 600cp)', H(300).normalize('NFD'), 201, 300],
    ['NFD 한글 301자', H(301).normalize('NFD'), 400, 301],
    ['NFD 각(3자모) 300자', '각'.repeat(300).normalize('NFD'), 201, 300],
    ['탭 포함 300', H(299) + '\t', 201, 300],
    ['앞뒤 공백 유지 300', ' ' + H(298) + ' ', 201, 300],
  ];
  for (const [id, content, st, len] of cases) {
    r = await call('POST', '/api/tasks', fin, base({ content }));
    if (st === 201) {
      const c = r.json?.content ?? '';
      const extra = id.startsWith('S3-07b') || id.includes('CR') ? !c.includes('\r') : true;
      const keep = id.startsWith('S3-08a') ? c.endsWith('😀') : id.includes('공백') ? c === content : id.includes('NFD') ? c === c.normalize('NFC') && [...c].length === 300 : true;
      R.check(id.split(' ')[0].startsWith('S3') ? id.slice(0, 5) : 'W02', `${id}: 201, length ${len}`, r.status === 201 && r.json.content_length === len && extra && keep, `${r.status} len=${r.json?.content_length} hasCR=${c.includes('\r')}`);
      if (r.status === 201) {
        const dbr = row(r.json.task_id);
        R.check('W02', `${id}: DB 저장값 = 응답값`, dbr.content === r.json.content);
      }
    } else {
      R.check(id.split(' ')[0].startsWith('S3') ? id.slice(0, 5) : 'W02', `${id}: 400 fields.content (현재 ${len}자)`, isVal(r, 'content') && r.json.error.fields.content.includes(`(현재 ${len}자)`), sum(r));
    }
  }
  r = await call('POST', '/api/tasks', fin, base({ content: 'a\u0000b' }));
  R.check('W02', '주요 내용 NUL 제어 문자 → 400 content', isVal(r, 'content'), sum(r));
  r = await call('POST', '/api/tasks', fin, base({ content: 5 }));
  R.check('W02', '주요 내용 숫자 → 400 content', isVal(r, 'content'), sum(r));

  // ===== S3-11 =====
  for (const [lbl, o, f] of [['report_date 목요일', { report_date: '2026-11-26' }, 'report_date'], ['report_date 형식', { report_date: '2026/11/27' }, 'report_date'], ['report_date 없는날', { report_date: '2026-02-30' }, 'report_date'],
    ['kind foo', { kind: 'foo' }, 'kind'], ['kind 누락', { kind: undefined }, 'kind'], ['due 2026-02-30', { due_date: '2026-02-30' }, 'due_date'], ['due 형식', { due_date: '20261210' }, 'due_date'],
    ['team_id 문자열', { team_id: '2' }, 'team_id'], ['team_id 누락', { team_id: undefined }, 'team_id'], ['team_id 0', { team_id: 0 }, 'team_id'], ['team_id 1.5', { team_id: 1.5 }, 'team_id']]) {
    const body = base(o); for (const k of Object.keys(o)) if (o[k] === undefined) delete body[k];
    r = await call('POST', '/api/tasks', fin, body);
    R.check('S3-11', `${lbl} → 400 fields.${f}`, isVal(r, f), sum(r));
  }
  r = await call('POST', '/api/tasks', fin, base({ team_id: 99 }));
  R.check('S3-11', 'team_id 99 → 404 TEAM_NOT_FOUND', r.status === 404 && r.json?.error?.code === 'TEAM_NOT_FOUND', sum(r));
  r = await call('POST', '/api/tasks', fin, base({ due_date: null }));
  R.check('S3-11', 'due_date null → 201, due_date null', r.status === 201 && r.json.due_date === null, sum(r));
  r = await raw(B, 'POST', '/api/tasks', { headers: { cookie: fin, 'content-type': 'text/plain' }, body: JSON.stringify(base()) });
  R.check('계약', 'Content-Type text/plain → 400 BAD_REQUEST', r.status === 400 && r.json?.error?.code === 'BAD_REQUEST', sum(r));
  r = await call('POST', '/api/tasks', fin, '[1,2]');
  R.check('계약', '배열 본문 → 400 BAD_REQUEST', r.status === 400 && r.json?.error?.code === 'BAD_REQUEST', sum(r));
  r = await call('POST', '/api/tasks', fin, '{bad json');
  R.check('계약', '깨진 JSON → 400 BAD_REQUEST', r.status === 400 && r.json?.error?.code === 'BAD_REQUEST', sum(r));
  r = await call('POST', '/api/tasks', fin, base({ content: 'x'.repeat(200000) }));
  R.check('계약', '100kb 초과 본문 → 413', r.status === 413, sum(r));

  // ===== S3-20 위조 필드 무시 =====
  n0 = countRows();
  r = await call('POST', '/api/tasks', fin, base({ created_by: U.cfo, updated_by: U.cfo, deleted_by: U.cfo, deleted_at: '2026-01-01T00:00:00Z', status: 'confirmed', display_name: '강씨에프오', email: 'cfo@example.com', user_id: U.cfo, version: 9, created_at: '2020-01-01T00:00:00Z', updated_at: '2020-01-01T00:00:00Z', task_id: 1, title: '위조 시도' }));
  const tf = r.json;
  R.check('S3-20', '위조 필드 포함 POST → 201, created_by=fin.member, draft, v1, updated null', r.status === 201 && tf.created_by.user_id === U['fin.member'] && tf.status === 'draft' && tf.version === 1 && tf.updated_by === null && tf.updated_at === null && tf.task_id !== 1 && !tf.created_at.startsWith('2020'), sum(r));
  const tfr = row(tf.task_id);
  R.check('S3-20', 'DB: created_by fin.member, deleted_* null, status draft', tfr.created_by === U['fin.member'] && tfr.deleted_by === null && tfr.deleted_at === null && tfr.status === 'draft' && tfr.updated_by === null, JSON.stringify(tfr));
  wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD}`, fin)).json;
  R.check('S3-20', 'deleted_at 위조 항목도 목록에 표시(삭제 아님)', wk.plan.items.some((i) => i.task_id === tf.task_id));

  // ===== S3-21 PATCH 위조 =====
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: 1, title: '박기획이 바꾼 제목', created_by: U['plan.member'], team_id: 1, report_date: '2026-12-04', kind: 'plan', status: 'confirmed', updated_by: U.cfo, display_name: '강씨에프오', created_at: '2020-01-01T00:00:00Z' });
  let t1b = r.json;
  R.check('S3-21', 'PATCH 위조 → 200, title만 변경, created_by 김재무, team 2·RD·actual 유지, updated_by 박기획, v2', r.status === 200 && t1b.title === '박기획이 바꾼 제목' && t1b.created_by.user_id === U['fin.member'] && t1b.team_id === 2 && t1b.report_date === RD && t1b.kind === 'actual' && t1b.status === 'draft' && t1b.updated_by?.user_id === U['plan.member'] && t1b.updated_by.org_label === '기획팀' && t1b.version === 2 && KST.test(t1b.updated_at) && t1b.created_at === t1.created_at, sum(r));
  // S3-30 원등록자/수정자 구분 (U01)
  R.check('S3-30/U01', '수정 후 created_by 김재무·재무팀, updated_by 박기획·기획팀', t1b.created_by.display_name === '김재무' && t1b.updated_by.display_name === '박기획');
  // S3-31 fin.leader 이어서 수정
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, C['fin.leader'], { version: 2, content: '팀장 수정' });
  R.check('S3-31', 'fin.leader 수정 → v3, updated_by 이재무장, created_by 김재무', r.status === 200 && r.json.version === 3 && r.json.updated_by.display_name === '이재무장' && r.json.created_by.user_id === U['fin.member'], sum(r));
  // S3-32 본인 수정
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, fin, { version: 3, due_date: '2026-11-27' });
  R.check('S3-32', '원등록자 본인 수정 → updated_by 김재무, v4', r.status === 200 && r.json.version === 4 && r.json.updated_by.user_id === U['fin.member'] && r.json.created_by.user_id === U['fin.member'], sum(r));
  // 값 변경 없는 PATCH
  let before = row(t1.task_id);
  const cur = (await call('GET', `/api/tasks/${t1.task_id}`, fin)).json;
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: cur.version, group_name: cur.group_name, title: `  ${cur.title} `, due_date: cur.due_date, content: cur.content.replace(/\n/g, '\r\n') });
  let after = row(t1.task_id);
  R.check('Q3-01', '값 변경 없는 PATCH(trim·CRLF 동일값) → 200, version·updated_by·updated_at 불변', r.status === 200 && r.json.version === cur.version && after.version === before.version && after.updated_by === before.updated_by && after.updated_at === before.updated_at, `${sum(r)} | ${JSON.stringify({ b: [before.version, before.updated_by, before.updated_at], a: [after.version, after.updated_by, after.updated_at] })}`);
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: cur.version });
  after = row(t1.task_id);
  R.check('Q3-01', 'version만 보낸 PATCH → 200, 불변', r.status === 200 && after.version === before.version && after.updated_by === before.updated_by);
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: cur.version, team_id: 1, created_by: U['plan.member'] });
  after = row(t1.task_id);
  R.check('Q3-01', '무시 필드만 보낸 PATCH → 200, version 불변', r.status === 200 && after.version === before.version && after.team_id === 2 && after.created_by === U['fin.member']);
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: cur.version, group_name: '기획' });
  R.check('계약', 'PATCH 다른 팀 그룹 → 400 group_name, 불변', isVal(r, 'group_name') && row(t1.task_id).version === before.version, sum(r));
  r = await call('PATCH', `/api/tasks/${t1.task_id}`, plan, { version: cur.version, title: '' });
  R.check('계약', 'PATCH 업무명 빈 값 → 400 title', isVal(r, 'title'), sum(r));

  // ===== S3-09 =====
  const t300v = t300.version;
  r = await call('PATCH', `/api/tasks/${t300.task_id}`, plan, { version: 1, content: H(301) });
  const r300 = row(t300.task_id);
  R.check('S3-09', 'plan.member PATCH 301자 → 400 content, 내용·v1·updated_by null 유지', isVal(r, 'content') && r300.content === H(300) && r300.version === t300v && r300.updated_by === null, sum(r));

  // ===== S3-22 동명이인 =====
  const g1 = (await call('POST', '/api/tasks', C['gildong.fin'], base({ title: '홍길동 재무' }))).json;
  const g2 = (await call('POST', '/api/tasks', C['gildong.plan'], base({ title: '홍길동 기획' }))).json;
  R.check('S3-22', '동명이인: 홍길동 · 재무팀 / 홍길동 · 기획팀, user_id 다름', g1.created_by.display_name === '홍길동' && g2.created_by.display_name === '홍길동' && g1.created_by.org_label === '재무팀' && g2.created_by.org_label === '기획팀' && g1.created_by.user_id !== g2.created_by.user_id, JSON.stringify([g1.created_by, g2.created_by]));

  // ===== S3-33 / S3-34 =====
  const tp = (await call('POST', '/api/tasks', plan, base({ title: '기획팀원이 재무팀에 등록' }))).json;
  R.check('S3-33', '기획팀원이 재무팀 등록 → team_id 2, created_by.org_label 기획팀', tp.team_id === 2 && tp.created_by.org_label === '기획팀');
  const tpl = (await call('POST', '/api/tasks', plan, base({ team_id: 1, group_name: 'IR', title: '기획 항목' }))).json;
  r = await call('PATCH', `/api/tasks/${tpl.task_id}`, C['law.leader'], { version: 1, title: '준법팀장이 수정' });
  R.check('S3-34', 'law.leader가 기획팀 항목 수정 → 원등록자 박기획, 수정자 한준법장', r.status === 200 && r.json.created_by.display_name === '박기획' && r.json.updated_by.display_name === '한준법장', sum(r));

  // ===== P01: 기획팀원이 재무팀 동료(fin.member) 업무 수정·삭제 =====
  const tdel = (await call('POST', '/api/tasks', fin, base({ title: '삭제 대상' }))).json;
  const tkeep = (await call('POST', '/api/tasks', fin, base({ title: '같은 주차 유지 항목' }))).json;
  r = await call('PATCH', `/api/tasks/${tdel.task_id}`, plan, { version: 1, title: '삭제 대상(수정됨)' });
  R.check('P01', '기획팀원이 재무팀원 업무 수정 200', r.status === 200 && r.json.version === 2, sum(r));
  // S3-43 오래된 version으로 삭제
  r = await call('DELETE', `/api/tasks/${tdel.task_id}?version=1`, plan);
  R.check('S3-43', 'DELETE ?version=1(현재 2) → 409 VERSION_CONFLICT, error.current v2', r.status === 409 && r.json?.error?.code === 'VERSION_CONFLICT' && r.json.error.current?.version === 2 && r.json.error.current.task_id === tdel.task_id, sum(r));
  R.check('S3-43', '409 후 삭제 안 됨', row(tdel.task_id).deleted_at === null);
  // S3-44
  for (const q of ['', '?version=', '?version=abc', '?version=0', '?version=-1', '?version=1.5', '?version=2&version=2', '?version=%202']) {
    r = await call('DELETE', `/api/tasks/${tdel.task_id}${q}`, plan);
    R.check('S3-44', `DELETE ${q || '(version 없음)'} → 400 fields.version`, isVal(r, 'version'), sum(r));
  }
  R.check('S3-44', '400 후 삭제 안 됨', row(tdel.task_id).deleted_at === null);
  // CFO 삭제 시도
  r = await call('DELETE', `/api/tasks/${tdel.task_id}?version=2`, cfo);
  R.check('S3-62/P01', 'CFO DELETE(올바른 version) → 403 FORBIDDEN, 삭제 안 됨', r.status === 403 && r.json?.error?.code === 'FORBIDDEN' && row(tdel.task_id).deleted_at === null, sum(r));
  r = await call('DELETE', `/api/tasks/${tdel.task_id}`, cfo);
  R.check('S3-62', 'CFO DELETE(version 없음) → 403(400 아님)', r.status === 403, sum(r));
  // S3-35 정상 삭제
  r = await call('DELETE', `/api/tasks/${tdel.task_id}?version=2`, plan);
  const dr = row(tdel.task_id);
  R.check('S3-35/P01', '기획팀원 DELETE → 204, DB 행 존재, deleted_by=plan.member, deleted_at, created_by 김재무 유지', r.status === 204 && r.text === '' && dr && dr.deleted_by === U['plan.member'] && typeof dr.deleted_at === 'string' && !Number.isNaN(Date.parse(dr.deleted_at)) && dr.created_by === U['fin.member'], `${r.status} ${JSON.stringify(dr)}`);
  R.check('S3-42', 'deleted_at 시각이 현재 시각 근처(실제 시계, 60초 이내)', Math.abs(Date.parse(dr.deleted_at) - Date.now()) < 60000, dr.deleted_at);
  wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD}`, fin)).json;
  R.check('S3-42', '삭제 후 팀 주간 목록에 없음, 같은 주차 다른 항목 유지', !wk.plan.items.some((i) => i.task_id === tdel.task_id) && wk.plan.items.some((i) => i.task_id === tkeep.task_id) && !wk.actual.items.some((i) => i.task_id === tdel.task_id), wk.plan.items.map((i) => i.task_id).join(','));
  for (const [m, p, b] of [['GET', `/api/tasks/${tdel.task_id}`], ['PATCH', `/api/tasks/${tdel.task_id}`, { version: 3, title: 'x' }], ['DELETE', `/api/tasks/${tdel.task_id}?version=3`], ['DELETE', `/api/tasks/${tdel.task_id}?version=2`]]) {
    r = await call(m, p, C['fin.leader'], b);
    R.check('S3-42', `삭제 후 ${m} ${p} → 404 TASK_NOT_FOUND`, r.status === 404 && r.json?.error?.code === 'TASK_NOT_FOUND', sum(r));
  }
  R.check('S3-42', '삭제 후 재요청에도 deleted_by/at 불변', JSON.stringify(row(tdel.task_id)) === JSON.stringify(dr));

  // ===== S3-50 동시 PATCH =====
  const tc = (await call('POST', '/api/tasks', fin, base({ title: '동시 수정 대상' }))).json;
  const editors = ['fin.member', 'plan.member', 'fin.leader', 'plan.leader', 'law.member', 'law.leader', 'gildong.fin', 'gildong.plan', 'fin.member2', 'fin.member'];
  const res = await Promise.all(editors.map((l, i) => call('PATCH', `/api/tasks/${tc.task_id}`, C[l], { version: 1, title: `동시 ${i} ${l}` })));
  const ok = res.filter((x) => x.status === 200); const cf = res.filter((x) => x.status === 409);
  const trow = row(tc.task_id);
  R.check('S3-50', `동시 PATCH 10건(같은 version 1) → 200 정확히 1건, 나머지 409(error.current v2)`, ok.length === 1 && cf.length === 9 && cf.every((x) => x.json?.error?.current?.version === 2) && trow.version === 2 && trow.title === ok[0].json.title && trow.updated_by === ok[0].json.updated_by.user_id, JSON.stringify(res.map((x) => x.status)));
  // 동시 PATCH + DELETE
  const tc2 = (await call('POST', '/api/tasks', fin, base({ title: '동시 수정·삭제 대상' }))).json;
  const res2 = await Promise.all([call('DELETE', `/api/tasks/${tc2.task_id}?version=1`, plan), call('PATCH', `/api/tasks/${tc2.task_id}`, C['fin.leader'], { version: 1, title: '동시' }), call('DELETE', `/api/tasks/${tc2.task_id}?version=1`, C['law.member']), call('PATCH', `/api/tasks/${tc2.task_id}`, C['law.leader'], { version: 1, content: '동시' })]);
  const succ = res2.filter((x) => x.status === 200 || x.status === 204).length;
  R.check('S3-50', `동시 DELETE·PATCH 4건(version 1) → 성공 1건, 나머지 409/404`, succ === 1 && res2.every((x) => [200, 204, 404, 409].includes(x.status)), JSON.stringify(res2.map((x) => x.status)));
  // S3-51 최신 version으로 재수정
  r = await call('PATCH', `/api/tasks/${tc.task_id}`, plan, { version: 2, title: '최신 기준 재수정' });
  R.check('S3-51', '최신 version으로 재수정 → 200 v3, updated_by 박기획, created_by 김재무', r.status === 200 && r.json.version === 3 && r.json.updated_by.user_id === U['plan.member'] && r.json.created_by.user_id === U['fin.member'], sum(r));
  // S3-52
  const vb = row(tc.task_id);
  for (const [lbl, b] of [['version 없음', { title: 'x' }], ['"x"', { version: 'x', title: 'x' }], ['문자열 "3"', { version: '3', title: 'x' }], ['0', { version: 0, title: 'x' }], ['-1', { version: -1, title: 'x' }], ['3.5', { version: 3.5, title: 'x' }], ['null', { version: null, title: 'x' }], ['배열', { version: [3], title: 'x' }]]) {
    r = await call('PATCH', `/api/tasks/${tc.task_id}`, plan, b);
    R.check('S3-52', `PATCH version ${lbl} → 400 fields.version`, isVal(r, 'version'), sum(r));
  }
  R.check('S3-52', 'version 오류 후 변경 없음', JSON.stringify(row(tc.task_id)) === JSON.stringify(vb));
  r = await call('PATCH', `/api/tasks/${tc.task_id}`, plan, { version: 1, title: '옛 version' });
  R.check('TK-32', 'PATCH 옛 version → 409, error.current = 최신(v3, 제목·수정자)', r.status === 409 && r.json?.error?.code === 'VERSION_CONFLICT' && r.json.error.current?.version === 3 && r.json.error.current.title === '최신 기준 재수정' && r.json.error.current.updated_by?.user_id === U['plan.member'] && JSON.stringify(row(tc.task_id)) === JSON.stringify(vb), sum(r));
  r = await call('PATCH', `/api/tasks/${tc.task_id}`, plan, { version: 1, content: H(301) });
  R.check('계약 순서', 'PATCH 옛 version + 301자 → 409(검증 400보다 version 먼저)', r.status === 409, sum(r));

  // ===== S3-60~62 CFO =====
  wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD}`, cfo)).json;
  R.check('S3-60', 'CFO 팀 주간 조회 200, can_edit false, 항목 can_edit/can_delete false', wk.can_edit === false && wk.plan.items.length > 0 && [...wk.plan.items, ...wk.actual.items].every((i) => i.can_edit === false && i.can_delete === false));
  r = await call('GET', `/api/tasks/${t1.task_id}`, cfo);
  R.check('S3-60', 'CFO 상세 조회 200, can_edit false', r.status === 200 && r.json.can_edit === false && r.json.can_delete === false, sum(r));
  n0 = countRows();
  r = await call('POST', '/api/tasks', cfo, base({ title: 'CFO 작성' }));
  R.check('S3-61/P03', 'CFO POST → 403 FORBIDDEN, 행 생성 없음', r.status === 403 && r.json?.error?.code === 'FORBIDDEN' && countRows() === n0, sum(r));
  r = await call('POST', '/api/tasks', cfo, { title: '' });
  R.check('S3-61', 'CFO POST 잘못된 본문 → 403(400 아님)', r.status === 403, sum(r));
  const b1 = row(t1.task_id);
  for (const [lbl, b] of [['올바른 version', { version: b1.version, title: 'CFO 수정' }], ['틀린 version', { version: 1, title: 'CFO 수정' }], ['version 없음', { title: 'CFO' }], ['301자', { version: b1.version, content: H(301) }]]) {
    r = await call('PATCH', `/api/tasks/${t1.task_id}`, cfo, b);
    R.check('S3-62/P01', `CFO PATCH ${lbl} → 403 FORBIDDEN`, r.status === 403 && r.json?.error?.code === 'FORBIDDEN', sum(r));
  }
  r = await call('PATCH', '/api/tasks/999999', cfo, { version: 1, title: 'x' });
  R.check('계약 순서', 'CFO PATCH 없는 항목 → 403(권한이 404보다 먼저)', r.status === 403, sum(r));
  R.check('S3-62', 'CFO 시도 후 항목 내용·version·updated_by 불변', JSON.stringify(row(t1.task_id)) === JSON.stringify(b1));

  // ===== S3-67 =====
  for (const id of ['abc', '0', '999999', '-1', '1.5', '01', '1e2', '%20']) {
    for (const [m, sfx, b] of [['GET', ''], ['PATCH', '', { version: 1, title: 'x' }], ['DELETE', '?version=1']]) {
      r = await call(m, `/api/tasks/${id}${sfx}`, fin, b);
      R.check('S3-67', `${m} /api/tasks/${id} → 404 TASK_NOT_FOUND`, r.status === 404 && r.json?.error?.code === 'TASK_NOT_FOUND', sum(r));
    }
  }

  // ===== S3-70 등록 순서 / S3-71 / S3-72 / S3-73 =====
  const RD2 = '2026-12-04';
  const o = [];
  for (const tt of ['첫째', '둘째', '셋째']) { o.push((await call('POST', '/api/tasks', fin, base({ report_date: RD2, kind: 'actual', title: tt }))).json.task_id); await new Promise((s) => setTimeout(s, 5)); }
  wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD2}`, fin)).json;
  R.check('S3-70', '3건 등록 순서(created_at 오름차순)로 표시, 모두 draft', JSON.stringify(wk.actual.items.map((i) => i.task_id)) === JSON.stringify(o) && wk.actual.items.every((i) => i.status === 'draft'), JSON.stringify(wk.actual.items.map((i) => i.task_id)));
  const tpl2 = (await call('POST', '/api/tasks', fin, base({ due_date: '2026-12-10', title: '예정일 변경' }))).json;
  r = await call('PATCH', `/api/tasks/${tpl2.task_id}`, fin, { version: 1, due_date: '2026-12-17' });
  const lists = {};
  for (const d of [RD, '2026-12-04', '2026-12-11', '2026-12-18']) lists[d] = (await call('GET', `/api/teams/2/weekly?report_date=${d}`, fin)).json.plan.items.some((i) => i.task_id === tpl2.task_id);
  R.check('S3-71', '예정일 12-17로 수정해도 2026-11-27 보고 계획에만 표시', r.status === 200 && r.json.due_date === '2026-12-17' && r.json.report_date === RD && lists[RD] && !lists['2026-12-04'] && !lists['2026-12-11'] && !lists['2026-12-18'], JSON.stringify(lists));
  const xss = '첫째 줄\n둘째 줄\n셋째 줄 <b>굵게</b><script>alert(1)</script>';
  const tx = (await call('POST', '/api/tasks', fin, base({ title: '<img src=x onerror=alert(1)>태그', content: xss }))).json;
  R.check('S3-72', '태그 포함 업무명·내용 원문 그대로 저장(JSON 응답)', tx.content === xss && tx.title === '<img src=x onerror=alert(1)>태그');
  const tu = (await call('GET', `/api/tasks/${tpl2.task_id}`, fin)).json; const tn = (await call('GET', `/api/tasks/${tkeep.task_id}`, fin)).json;
  R.check('S3-73', '미수정 항목 updated_by/at null, 수정 항목 updated_at KST', tn.updated_by === null && tn.updated_at === null && tu.updated_by?.user_id === U['fin.member'] && KST.test(tu.updated_at));

  // ===== S3-65 중지 처리 → 403 → 401, S3-23 중지 계정 기록 표시 =====
  const t2 = (await call('POST', '/api/tasks', C['fin.member2'], base({ title: '오재무 등록' }))).json;
  setActive(U['fin.member2'], 0);
  n0 = countRows();
  r = await call('POST', '/api/tasks', C['fin.member2'], base({ title: '중지 후 등록' }));
  R.check('S3-65/P01', '중지 처리 후 POST → 403 ACCOUNT_INACTIVE, 생성 안 됨', r.status === 403 && r.json?.error?.code === 'ACCOUNT_INACTIVE' && countRows() === n0, sum(r));
  r = await call('GET', `/api/tasks/${t2.task_id}`, C['fin.member2']);
  R.check('S3-65', '다음 GET → 401 UNAUTHENTICATED(세션 삭제)', r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', sum(r));
  const lr = await login('fin.member2');
  R.check('S3-65/P01', '중지된 fin.member2 재로그인 → 403 ACCOUNT_INACTIVE, 쿠키 없음', lr.status === 403 && lr.json?.error?.code === 'ACCOUNT_INACTIVE' && !lr.cookie, String(lr.status));
  const sm = await login('stopped.member');
  R.check('S3-64/P01', 'stopped.member 로그인 → 403 ACCOUNT_INACTIVE, 세션 없음', sm.status === 403 && sm.json?.error?.code === 'ACCOUNT_INACTIVE' && !sm.cookie, String(sm.status));
  r = await call('GET', `/api/tasks/${t2.task_id}`, fin);
  wk = (await call('GET', `/api/teams/2/weekly?report_date=${RD}`, fin)).json;
  const li = wk.plan.items.find((i) => i.task_id === t2.task_id);
  R.check('S3-23', '중지 계정 등록 항목: 상세·목록 등록자 오재무 · 재무팀 유지', r.status === 200 && r.json.created_by.display_name === '오재무' && r.json.created_by.org_label === '재무팀' && li?.created_by?.display_name === '오재무', sum(r));
  r = await call('PATCH', `/api/tasks/${t2.task_id}`, plan, { version: 1, title: '중지자 항목 수정' });
  R.check('S3-23', '중지 계정 원등록 항목도 다른 사람이 수정 가능, 원등록자 유지', r.status === 200 && r.json.created_by.user_id === U['fin.member2'], sum(r));

  // ===== DB 트리거: created_by 불변 =====
  {
    const d = new DatabaseSync(DB); d.exec('PRAGMA busy_timeout=5000');
    let err = null; try { d.prepare('UPDATE weekly_tasks SET created_by=? WHERE task_id=?').run(U.cfo, t1.task_id); } catch (e) { err = e.message; }
    d.close();
    R.check('TK-10', 'DB 직접 UPDATE created_by → 트리거 거부', !!err && /immutable/.test(err) && row(t1.task_id).created_by === U['fin.member'], err);
  }
  // 응답에 이메일 노출 여부(업무 항목 created_by 형식)
  R.check('계약', '항목 created_by에 email 없음(user_id·display_name·org_label만)', JSON.stringify(Object.keys(t1.created_by).sort()) === JSON.stringify(['display_name', 'org_label', 'user_id']));
  // 2단계 회귀: 팀 주간 기본 주차
  r = await call('GET', '/api/teams/2/weekly', fin);
  R.check('S2 회귀', '/api/teams/2/weekly(생략) → 2026-11-27, 범위 유지', r.status === 200 && r.json.week.report_date === RD && r.json.actual.start === '2026-11-23' && r.json.plan.end === '2026-12-04', sum(r));
} catch (e) {
  R.check('실행', '스크립트 예외 없음', false, e.stack);
} finally {
  await srv.stop();
  R.save('s3_api_results.json');
}
