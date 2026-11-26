// 1단계 API 독립 검증 (qa-reviewer). 실행: node qa/stage1_api.mjs
// 2026-11-24 갱신(2단계 QA): 사용자 결정 반영 — 가상 계정 11명, role other 없음, 팀장 scope own_or_team_creator_task.
// 2026-11-25 갱신(5단계 F절 조회 정책 변경): comment_view_scope는 팀원·팀장·CFO 모두 'all'.
// DB는 qa/out/qa.db(매 실행 초기화), 포트 3100(dev) / 3101(AUTH_MODE=prod).
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OUT, rmDb, startServer, raw, tokenFrom, Results, deepEq } from './lib.mjs';

const R = new Results();
const DB = path.join(OUT, 'qa.db');
rmDb(DB);

// PRD_stages.md 1단계 권한표에서 직접 옮긴 기대값 (개발자 테스트와 독립)
const T = true, F = false;
const PRD = {
  member: { task_view: T, task_edit_all_teams: T, task_confirm_own: T, comment_write: T, comment_edit_own: T, comment_view_scope: 'all', calendar_view: T, team_calendar_edit: T, cfo_calendar_edit: F },
  leader: { task_view: T, task_edit_all_teams: T, task_confirm_own: T, comment_write: T, comment_edit_own: T, comment_view_scope: 'all', calendar_view: T, team_calendar_edit: T, cfo_calendar_edit: F },
  cfo: { task_view: T, task_edit_all_teams: F, task_confirm_own: F, comment_write: T, comment_edit_own: T, comment_view_scope: 'all', calendar_view: T, team_calendar_edit: F, cfo_calendar_edit: T },
};
const LABEL = { member: '본부 팀원', leader: '본부 팀장', cfo: 'CFO' };

const srv = await startServer({ PORT: '3100', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev' });
const B = srv.base;
const db = new DatabaseSync(DB);
db.exec('PRAGMA busy_timeout = 5000;');
const nSessions = (uid) => uid == null
  ? db.prepare('SELECT COUNT(*) n FROM sessions').get().n
  : db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').get(uid).n;

try {
  // S1-01
  const h = await raw(B, 'GET', '/api/health');
  R.check('S1-01', 'health 200 {ok:true, auth_mode:"dev"}', h.status === 200 && deepEq(h.json, { ok: true, auth_mode: 'dev' }), `${h.status} ${h.text}`);
  const acc = await raw(B, 'GET', '/api/dev/accounts');
  const accounts = acc.json || [];
  const by = (local) => accounts.find((a) => a.email === `${local}@example.com`);
  R.check('S1-01', 'dev/accounts 11건, 중지 1건', acc.status === 200 && accounts.length === 11 && accounts.filter((a) => !a.is_active).length === 1,
    `${acc.status} n=${accounts.length} inactive=${accounts.filter((a) => !a.is_active).length}`);
  R.check('S1-01', 'dev/accounts role 값은 member·leader·cfo만', accounts.every((a) => ['member', 'leader', 'cfo'].includes(a.role)), [...new Set(accounts.map((a) => a.role))].join(','));
  // S1-05 (I-03): 타 부서 계정·role other·dept_name 열 없음
  R.check('S1-05', 'sales.staff 계정 없음, role other 행 없음', !by('sales.staff') && db.prepare("SELECT COUNT(*) n FROM users WHERE role='other'").get().n === 0);
  const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  R.check('S1-05', 'users에 dept_name 열 없음', !ucols.includes('dept_name'), ucols.join(','));
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get().sql;
  R.check('S1-05', "users.role CHECK가 member·leader·cfo만 허용(other 삽입 거부)", (() => { try { db.prepare("INSERT INTO users(email,display_name,team_id,role,is_active,created_at,updated_at) VALUES('qa.other@example.test','x',NULL,'other',1,'t','t')").run(); db.prepare("DELETE FROM users WHERE email='qa.other@example.test'").run(); return false; } catch { return true; } })(), (ddl.includes("'other'") ? "DDL에 other 있음" : "DDL에 other 없음"));
  R.check('S1-02~04', '모든 계정 org_label에 경영기획팀 없음, CFO org_label/role_label = CFO', !accounts.some((a) => /경영기획팀/.test(a.org_label)) && accounts.filter((a) => a.role === 'cfo').every((a) => a.org_label === 'CFO' && a.role_label === 'CFO'));
  const keys = ['user_id', 'display_name', 'email', 'org_label', 'role', 'role_label', 'is_active'];
  R.check('S1-01', 'dev/accounts 항목 필드 = 계약', accounts.every((a) => deepEq(Object.keys(a).sort(), [...keys].sort())), Object.keys(accounts[0] || {}).join(','));

  // S1-02~S1-07: 역할별 /api/me
  const cases = [
    ['S1-02', 'fin.member', '김재무', 'member', { team_id: 2, team_name: '재무팀' }, '재무팀'],
    ['S1-02b', 'fin.leader', '이재무장', 'leader', { team_id: 2, team_name: '재무팀' }, '재무팀'],
    ['S1-03', 'plan.leader', '최기획장', 'leader', { team_id: 1, team_name: '기획팀' }, '기획팀'],
    ['S1-03b', 'plan.member', '박기획', 'member', { team_id: 1, team_name: '기획팀' }, '기획팀'],
    ['S1-04', 'cfo', '강씨에프오', 'cfo', null, 'CFO'],
    ['S1-06', 'law.member', '정준법', 'member', { team_id: 3, team_name: '준법팀' }, '준법팀'],
    ['S1-06', 'law.leader', '한준법장', 'leader', { team_id: 3, team_name: '준법팀' }, '준법팀'],
  ];
  const tokens = {};
  for (const [id, local, name, role, team, org] of cases) {
    const a = by(local);
    const lg = await raw(B, 'POST', '/api/dev/login', { body: { user_id: a.user_id } });
    const sc = lg.setCookies.find((s) => s.startsWith('ww_session=')) || '';
    const tok = tokenFrom(lg.setCookies);
    tokens[local] = tok;
    R.check(id, `${local} 로그인 200 + HttpOnly/SameSite=Lax/Path=/ 쿠키`, lg.status === 200 && tok && /HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc) && /Path=\//.test(sc), sc.replace(tok || '', '<tok>'));
    const me = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${tok}` } });
    const exp = { user_id: a.user_id, email: `${local}@example.com`, display_name: name, team, org_label: org, role, role_label: LABEL[role], is_active: true, capabilities: PRD[role] };
    R.check(id, `${local} /api/me = 이름·소속·역할·PRD 권한표`, me.status === 200 && deepEq(me.json, exp), `${me.status} ${me.text}`);
    R.check(id, `${local} 로그인 응답 본문 = /api/me`, deepEq(lg.json, me.json));
  }
  // 세션은 해시로 저장
  const tk = tokens['fin.member'];
  const rawStored = db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash=?').get(tk).n;
  const hashed = (await import('node:crypto')).createHash('sha256').update(tk).digest('hex');
  R.check('계약', 'sessions에 원문 토큰 미저장, sha256 해시 저장', rawStored === 0 && db.prepare('SELECT COUNT(*) n FROM sessions WHERE token_hash=?').get(hashed).n === 1);

  // /api/teams
  const tm = await raw(B, 'GET', '/api/teams', { headers: { cookie: `ww_session=${tokens['law.member']}` } });
  const expTeams = [
    { team_id: 1, team_name: '기획팀', groups: ['IR', '기획'], default_group: null },
    { team_id: 2, team_name: '재무팀', groups: ['자금', '회계'], default_group: null },
    { team_id: 3, team_name: '준법팀', groups: ['준법'], default_group: '준법' },
  ];
  R.check('S1-06', '/api/teams 3개 팀 순서·그룹·준법 기본값', tm.status === 200 && deepEq(tm.json, expTeams), tm.text);

  // S1-07 동명이인
  const g1 = by('gildong.fin'), g2 = by('gildong.plan');
  const m1 = (await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: g1.user_id } })).setCookies)}` } })).json;
  const m2 = (await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: g2.user_id } })).setCookies)}` } })).json;
  R.check('S1-07', '동명이인 display_name 같고 user_id·email·team 다름',
    m1.display_name === '홍길동' && m2.display_name === '홍길동' && m1.user_id !== m2.user_id && m1.email !== m2.email && m1.org_label === '재무팀' && m2.org_label === '기획팀',
    `${m1.user_id}/${m1.org_label} vs ${m2.user_id}/${m2.org_label}`);
  R.check('S1-07', 'dev/accounts에서 동명이인 org_label로 구분', g1.org_label === '재무팀' && g2.org_label === '기획팀');

  // S1-10 중지 계정 로그인
  const st = by('stopped.member');
  const before = nSessions();
  const sl = await raw(B, 'POST', '/api/dev/login', { body: { user_id: st.user_id } });
  R.check('S1-10', '중지 계정 로그인 403 ACCOUNT_INACTIVE + 한국어 메시지', sl.status === 403 && sl.json?.error?.code === 'ACCOUNT_INACTIVE' && /[가-힣]/.test(sl.json?.error?.message || ''), sl.text);
  R.check('S1-10', '중지 계정 로그인 시 유효 토큰 쿠키 미발급', tokenFrom(sl.setCookies) === null, JSON.stringify(sl.setCookies));
  R.check('S1-10', '중지 계정 로그인 시 sessions 행 미생성', nSessions() === before && nSessions(st.user_id) === 0, `before=${before} after=${nSessions()}`);
  // 기존 로그인 상태에서 중지 계정으로 전환 시도 → 기존 세션도 폐기되고 미로그인 유지
  const finTok = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: by('fin.member').user_id } })).setCookies);
  const sw = await raw(B, 'POST', '/api/dev/login', { headers: { cookie: `ww_session=${finTok}` }, body: { user_id: st.user_id } });
  const afterSw = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${finTok}` } });
  R.check('S1-10', '로그인 상태에서 중지 계정 선택 → 403, 이전 세션 폐기(미로그인 유지)', sw.status === 403 && afterSw.status === 401, `${sw.status}/${afterSw.status}`);

  // S1-11 로그인 중 중지
  const f2 = by('fin.member2');
  const t2a = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: f2.user_id } })).setCookies);
  const t2b = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: f2.user_id } })).setCookies);
  const ok1 = (await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${t2a}` } })).status;
  db.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(f2.user_id);
  const r1 = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${t2a}` } });
  const sessAfter = nSessions(f2.user_id);
  const r2 = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${t2a}` } });
  const r3 = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${t2b}` } });
  R.check('S1-11', '중지 후 첫 요청 403 ACCOUNT_INACTIVE', ok1 === 200 && r1.status === 403 && r1.json?.error?.code === 'ACCOUNT_INACTIVE', `${ok1}->${r1.status} ${r1.text}`);
  R.check('S1-11', '해당 사용자 세션 전부 삭제(다른 브라우저 세션 포함)', sessAfter === 0, `sessions=${sessAfter}`);
  R.check('S1-11', '403 응답이 쿠키 삭제 지시', (r1.setCookies.join(';')).match(/ww_session=;/) !== null, JSON.stringify(r1.setCookies));
  R.check('S1-11', '다음 요청 401 UNAUTHENTICATED (두 세션 모두)', r2.status === 401 && r2.json?.error?.code === 'UNAUTHENTICATED' && r3.status === 401, `${r2.status}/${r3.status}`);
  // /api/teams 동일 거부
  db.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(f2.user_id);
  const t2c = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: f2.user_id } })).setCookies);
  db.prepare('UPDATE users SET is_active=0 WHERE user_id=?').run(f2.user_id);
  const q1 = await raw(B, 'GET', '/api/teams', { headers: { cookie: `ww_session=${t2c}` } });
  const q2 = await raw(B, 'GET', '/api/teams', { headers: { cookie: `ww_session=${t2c}` } });
  R.check('S1-11', '/api/teams도 403 후 401', q1.status === 403 && q2.status === 401, `${q1.status}/${q2.status}`);
  const relog = await raw(B, 'POST', '/api/dev/login', { body: { user_id: f2.user_id } });
  R.check('S1-11', '중지된 계정 재로그인 403', relog.status === 403);
  const urow = db.prepare('SELECT * FROM users WHERE user_id=?').get(f2.user_id);
  R.check('S1-11/R-07', '중지 후 users 행 유지(이름 보존)', urow && urow.display_name === '오재무' && urow.is_active === 0);
  db.prepare('UPDATE users SET is_active=1 WHERE user_id=?').run(f2.user_id);

  // 만료 세션
  const te = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: by('plan.member').user_id } })).setCookies);
  db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE token_hash=?").run((await import('node:crypto')).createHash('sha256').update(te).digest('hex'));
  const ex = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${te}` } });
  R.check('추가', '만료 세션 401', ex.status === 401, String(ex.status));

  // S1-12 미로그인
  for (const p of ['/api/me', '/api/teams']) {
    const r = await raw(B, 'GET', p);
    R.check('S1-12', `쿠키 없이 ${p} 401 공통 오류 형식`, r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED' && typeof r.json.error.message === 'string' && Object.keys(r.json).length === 1, r.text);
  }

  // S1-13 신원 위조 시도
  const ft = tokens['fin.member'] = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: by('fin.member').user_id } })).setCookies);
  const cfo = by('cfo');
  const spoofHeaders = {
    cookie: `ww_session=${ft}`,
    'x-user-id': String(cfo.user_id), 'x-user-email': 'cfo@example.com', 'x-email': 'cfo@example.com', 'x-role': 'cfo',
    'x-forwarded-user': 'cfo@example.com', 'x-remote-user': 'cfo@example.com', 'remote-user': 'cfo@example.com',
    'x-display-name': encodeURIComponent('강씨에프오'), authorization: 'Bearer cfo@example.com',
  };
  const sp = await raw(B, 'GET', `/api/me?user_id=${cfo.user_id}&email=cfo@example.com&role=cfo&display_name=x`, {
    headers: spoofHeaders, body: { user_id: cfo.user_id, email: 'cfo@example.com', role: 'cfo', display_name: '강씨에프오', team_id: null, capabilities: PRD.cfo },
  });
  R.check('S1-13', '쿼리·헤더·본문 위조에도 /api/me는 fin.member(member)', sp.status === 200 && sp.json.email === 'fin.member@example.com' && sp.json.role === 'member' && sp.json.capabilities.cfo_calendar_edit === false, `${sp.status} ${sp.json?.email} ${sp.json?.role}`);
  const lg2 = await raw(B, 'POST', '/api/dev/login', { body: { user_id: by('fin.member').user_id, email: 'cfo@example.com', role: 'cfo', display_name: '강씨에프오', team_id: 1 } });
  R.check('S1-13', '로그인 본문에 다른 이메일·역할·이름 추가해도 user_id 계정으로만 로그인', lg2.status === 200 && lg2.json.email === 'fin.member@example.com' && lg2.json.role === 'member' && lg2.json.display_name === '김재무', `${lg2.json?.email}/${lg2.json?.role}`);
  // 쿠키 두 개(앞: 위조, 뒤: 정상) / (앞: 정상, 뒤: CFO 토큰)
  const cfoTok = tokenFrom((await raw(B, 'POST', '/api/dev/login', { body: { user_id: cfo.user_id } })).setCookies);
  const dup = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${ft}; ww_session=${cfoTok}` } });
  R.check('추가', '중복 쿠키 시 한 세션만 사용(첫 번째) — 혼합 신원 없음', dup.status === 200 && dup.json.email === 'fin.member@example.com', dup.json?.email);

  // S1-14 위조·재사용 토큰
  const forged = ['abc', 'A'.repeat(43), ft.slice(0, -1) + (ft.endsWith('A') ? 'B' : 'A'), hashed, `${ft}%00`, "' OR 1=1 --"];
  for (const f of forged) {
    const r = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${encodeURIComponent(f)}` } });
    R.check('S1-14', `위조 쿠키 401 (${f.length}자 ${f === hashed ? 'DB해시값' : ''})`, r.status === 401 && r.json?.error?.code === 'UNAUTHENTICATED', String(r.status));
  }
  // S1-16 로그아웃 → S1-14 재사용
  const lo = await raw(B, 'POST', '/api/logout', { headers: { cookie: `ww_session=${ft}` } });
  const af = await raw(B, 'GET', '/api/me', { headers: { cookie: `ww_session=${ft}` } });
  R.check('S1-16', '로그아웃 204 → 이후 401', lo.status === 204 && af.status === 401, `${lo.status}/${af.status}`);
  R.check('S1-14', '로그아웃 전 복사한 토큰 재사용 401', af.status === 401 && af.json?.error?.code === 'UNAUTHENTICATED');
  const lo2 = await raw(B, 'POST', '/api/logout');
  R.check('추가', '쿠키 없이 로그아웃도 204', lo2.status === 204, String(lo2.status));

  // S1-15 로그인 입력 검증
  const bad = [
    [{}, 400], [{ user_id: 'abc' }, 400], [{ email: 'fin.member@example.com' }, 400], [{ email: 'cfo@example.com', display_name: '강씨에프오' }, 400],
    [{ user_id: 1.5 }, 400], [{ user_id: -1 }, 400], [{ user_id: 0 }, 400], [{ user_id: true }, 400], [{ user_id: [1] }, 400],
    [{ user_id: '1 ' }, 400], [{ user_id: null }, 400], [[1], 400], ['{bad json', 400], [{ user_id: 999999 }, 404],
  ];
  for (const [body, exp] of bad) {
    const n0 = nSessions();
    const r = await raw(B, 'POST', '/api/dev/login', { body });
    const code = exp === 404 ? 'USER_NOT_FOUND' : 'BAD_REQUEST';
    R.check('S1-15', `login ${typeof body === 'string' ? body : JSON.stringify(body)} → ${exp} ${code}, 쿠키·세션 없음`,
      r.status === exp && r.json?.error?.code === code && tokenFrom(r.setCookies) === null && nSessions() === n0, `${r.status} ${r.text}`);
  }

  // S1-18
  const acc2 = (await raw(B, 'GET', '/api/dev/accounts')).json;
  const st2 = acc2.find((a) => a.email === 'stopped.member@example.com');
  R.check('S1-18', '중지 계정 목록에 is_active:false로 유지, users 행 존재', st2 && st2.is_active === false && db.prepare('SELECT COUNT(*) n FROM users WHERE email=?').get('stopped.member@example.com').n === 1);

  // 404 JSON
  const nf = await raw(B, 'GET', '/api/nope');
  R.check('추가', '알 수 없는 /api 경로 404 JSON', nf.status === 404 && nf.json?.error?.code === 'NOT_FOUND', nf.text);
  // Cache-Control
  R.check('추가', '/api 응답 Cache-Control: no-store', (await raw(B, 'GET', '/api/health')).headers['cache-control'] === 'no-store');
} finally {
  db.close();
  await srv.stop();
}

// S1-17 AUTH_MODE != dev
const DB2 = path.join(OUT, 'qa_prod.db');
rmDb(DB2);
const p = await startServer({ PORT: '3101', HOST: '127.0.0.1', DB_PATH: DB2, AUTH_MODE: 'prod' });
try {
  const a = await raw(p.base, 'GET', '/api/dev/accounts');
  const l = await raw(p.base, 'POST', '/api/dev/login', { body: { user_id: 1 } });
  const h = await raw(p.base, 'GET', '/api/health');
  const m = await raw(p.base, 'GET', '/api/me');
  R.check('S1-17', 'AUTH_MODE=prod: GET /api/dev/accounts 404', a.status === 404, a.text);
  R.check('S1-17', 'AUTH_MODE=prod: POST /api/dev/login 404, 쿠키 없음', l.status === 404 && tokenFrom(l.setCookies) === null, l.text);
  R.check('S1-17', 'AUTH_MODE=prod: health auth_mode=prod, /api/me 401', h.json?.auth_mode === 'prod' && m.status === 401, `${h.text} ${m.status}`);
} finally {
  await p.stop();
}
R.save('api_results.json');
