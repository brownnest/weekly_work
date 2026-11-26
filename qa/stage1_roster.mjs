// 1단계 명단 가져오기 독립 검증 (qa-reviewer). 가상 명단만 사용. 실행: node qa/stage1_roster.mjs
// 2026-11-26 갱신(7단계 QA): dev 모드 seed가 @example.com 외 명단을 거부(7단계 안전장치)하므로 픽스처 도메인을 example.test → example.com으로 변경. 시험 의미는 동일.
// 2026-11-24 갱신(2단계 QA): 사용자 결정 반영
//   I-01 경영기획팀 → 기획팀, I-03 타 부서 = UNSUPPORTED_ROLE·dept_name 없음,
//   I-04/I-06 명단에 없으면 자동 중지·사용 여부 열 없으면 명단 포함=사용, R-13 오류 시 자동 중지도 안 함.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, OUT, rmDb, Results, deepEq, startServer, raw, tokenFrom } from './lib.mjs';

const R = new Results();
const DIR = path.join(OUT, 'roster');
fs.mkdirSync(DIR, { recursive: true });
const DB = path.join(DIR, 'roster.db');

const HEAD = '| 이름 | 회사 이메일(로그인 계정) | 소속팀 | 앱 역할 | 사용 여부 |\n|---|---|---|---|---|\n';
const HEAD4 = '| 이름 | 회사 이메일(로그인 계정) | 소속팀 | 앱 역할 |\n|---|---|---|---|\n';
const BASE_ROWS = [
  ['가상일', 'qa.one@example.com', '재무팀', '팀원', '사용'],
  ['가상이', 'qa.two@example.com', '기획팀', '팀장', '사용'],
  ['가상삼', 'qa.three@example.com', 'CFO', 'CFO', '사용'],
  ['가상사', 'qa.four@example.com', '재무팀', '팀원', '중지'],
  ['가상오', 'qa.five@example.com', '준법팀', '팀원', '사용'],
];
const row = (r) => `| ${r.join(' | ')} |\n`;
const file = (name, text) => { const p = path.join(DIR, name); fs.writeFileSync(p, text); return p; };
const run = (script, f, dbPath = DB) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), f], { cwd: ROOT, env: { ...process.env, DB_PATH: dbPath }, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const snap = (dbPath = DB) => {
  if (!fs.existsSync(dbPath)) return [];
  const d = new DatabaseSync(dbPath);
  const rows = d.prepare('SELECT user_id,email,display_name,team_id,role,is_active FROM users ORDER BY user_id').all().map((x) => ({ ...x }));
  d.close();
  return rows;
};
const byEmail = (s, e) => s.find((u) => u.email.toLowerCase() === e);
const baseText = (rows = BASE_ROWS, title = '# 가상 명단\n\n## 직원 명단\n\n') => title + HEAD + rows.map(row).join('');
const noPii = (out) => !/@/.test(out) && !/가상[일이삼사오육칠팔구십]/.test(out);
const line = (out, kw) => out.split('\n').find((l) => l.includes(kw)) || '';

rmDb(DB);
// 정상 적용
const good = file('good.md', baseText());
let r = run('seed.js', good);
let s1 = snap();
R.check('S1-24', '정상 가상 명단 1회 적용 → 5건 추가', r.code === 0 && s1.length === 5 && /추가 5/.test(r.out), r.out.split('\n').slice(-3).join(' / '));
R.check('S1-28(a)', '사용 여부 열 값대로 is_active 반영(사용=1, 중지=0)', byEmail(s1, 'qa.four@example.com')?.is_active === 0 && byEmail(s1, 'qa.one@example.com')?.is_active === 1);
R.check('S1-04/I-02', 'CFO 행 team_id NULL', byEmail(s1, 'qa.three@example.com')?.team_id === null && byEmail(s1, 'qa.three@example.com')?.role === 'cfo');
{
  const d = new DatabaseSync(DB);
  const cols = d.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  d.close();
  R.check('S1-05', 'users에 dept_name 열 없음', !cols.includes('dept_name'), cols.join(','));
}
r = run('seed.js', good);
const s2 = snap();
R.check('S1-24', '2회차 적용: 건수 불변, user_id 동일, 자동 중지 0건', deepEq(s1, s2) && /동일 5/.test(r.out) && /명단에 없어 중지한 계정 0건/.test(r.out), r.out.split('\n').slice(-2).join(' / '));

// 대소문자·공백만 다른 이메일 재적용 → 같은 user_id
const caseRows = BASE_ROWS.map((x, i) => (i === 0 ? [x[0], '  QA.One@Example.COM ', ...x.slice(2)] : x));
r = run('seed.js', file('case.md', baseText(caseRows)));
const s3 = snap();
R.check('R-02/R-08', '대소문자·앞뒤 공백 다른 이메일 재적용 → 같은 user_id, 신규·자동 중지 없음', s3.length === 5 && s3[0].user_id === s1[0].user_id && /중지한 계정 0건/.test(r.out) && s3.filter((u) => u.is_active).length === 4, `${r.code} n=${s3.length} ${line(r.out, '중지한')}`);
run('seed.js', good); // 원복

// S1-25 이름·소속·역할 변경
const chg = BASE_ROWS.map((x, i) => (i === 0 ? ['가상일변경', x[1], '준법팀', '팀장', '사용'] : x));
r = run('seed.js', file('changed.md', baseText(chg)));
const s4 = snap();
const u1 = byEmail(s4, 'qa.one@example.com');
R.check('S1-25', '이름·소속·역할 변경 재적용 → 같은 user_id에서 갱신, 새 계정 없음', s4.length === 5 && u1.user_id === s1[0].user_id && u1.display_name === '가상일변경' && u1.team_id === 3 && u1.role === 'leader', JSON.stringify(u1));

// S1-32 (먼저: 오류 + 행 삭제 → 전체 미반영, 자동 중지도 없음)
{
  const before = snap();
  const bad = file('removed_bad.md', baseText([...chg.slice(0, 4), ['가상팔', 'qa.eight@example.com', '재무팀', '부장', '사용']]));
  const sb = run('seed.js', bad);
  const five = byEmail(before, 'qa.five@example.com');
  R.check('S1-32', '한 행 삭제 + 다른 행 오류 → 종료코드≠0, DB 불변(삭제한 행 계정도 사용 유지)', sb.code !== 0 && deepEq(before, snap()) && byEmail(snap(), 'qa.five@example.com').is_active === 1, line(sb.out, 'DB 반영'));
  R.check('S1-32', `검증 실패 출력에 "중지 예정 1건: user_id ${five.user_id}"(반영 안 함)`, new RegExp(`명단에 없어 중지 예정 1건: user_id ${five.user_id}$`, 'm').test(sb.out), line(sb.out, '중지 예정'));
  R.check('S1-32', '출력에 이름·이메일 없음', noPii(sb.out));
}

// import:check (dry-run) — 읽기 전용, 중지 예정 보고
{
  const stat = (f) => { try { return createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16) + ':' + fs.statSync(f).size; } catch { return 'none'; } };
  const removed = file('removed.md', baseText(chg.slice(0, 4)));
  const five = byEmail(snap(), 'qa.five@example.com');
  const b = [stat(DB), stat(DB + '-wal')];
  const ck = run('import-check.js', removed);
  const a = [stat(DB), stat(DB + '-wal')];
  R.check('S1-26', `import:check: "명단에 없어 중지 예정 1건: user_id ${five.user_id}", 종료코드 0`, ck.code === 0 && new RegExp(`명단에 없어 중지 예정 1건: user_id ${five.user_id}$`, 'm').test(ck.out), line(ck.out, '중지 예정'));
  R.check('S1-26', 'import:check 후 DB 파일 해시 불변·사용자 행 불변(중지하지 않음)', b[0] === a[0] && (a[1] === 'none' || a[1].endsWith(':0')) && byEmail(snap(), 'qa.five@example.com').is_active === 1, JSON.stringify({ b, a }));
  R.check('S1-26', 'import:check 출력에 이름·이메일 없음', noPii(ck.out));
  const ghost = path.join(DIR, 'nonexistent.db');
  rmDb(ghost);
  const g = run('import-check.js', removed, ghost);
  R.check('추가', 'import:check: DB 파일 없으면 비교 생략 안내, DB 파일 생성 안 함', !fs.existsSync(ghost) && /비교 생략/.test(g.out), line(g.out, '비교 생략'));
}

// S1-26 한 행 삭제 후 재적용 → 자동 중지
const tokFive = { tok: null };
{
  // 중지 전에 qa.five 세션을 하나 만들어 둔다(자동 중지 시 세션 삭제 확인)
  const srv = await startServer({ PORT: '3105', HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev' });
  try {
    const five = byEmail(snap(), 'qa.five@example.com');
    tokFive.tok = tokenFrom((await raw(srv.base, 'POST', '/api/dev/login', { body: { user_id: five.user_id } })).setCookies);
    const ok = await raw(srv.base, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokFive.tok}` } });
    R.check('S1-26', '사전: qa.five 로그인 세션 200', ok.status === 200, String(ok.status));
    r = run('seed.js', path.join(DIR, 'removed.md'));
    const s5 = snap();
    const f5 = byEmail(s5, 'qa.five@example.com');
    R.check('S1-26', '명단에서 빠진 계정 삭제되지 않고 is_active=0 (이름·팀·user_id 유지)', s5.length === 5 && f5 && f5.is_active === 0 && f5.user_id === five.user_id && f5.display_name === five.display_name && f5.team_id === five.team_id, JSON.stringify(f5));
    R.check('S1-26', `seed 출력 "명단에 없어 중지한 계정 1건: user_id ${five.user_id}"`, new RegExp(`명단에 없어 중지한 계정 1건: user_id ${five.user_id}$`, 'm').test(r.out) && r.code === 0, line(r.out, '중지한'));
    R.check('S1-26', 'seed 출력에 이름·이메일 없음', noPii(r.out));
    R.check('S1-26', '나머지 계정 값·user_id 불변', deepEq(s5.filter((u) => u.user_id !== five.user_id), s4.filter((u) => u.user_id !== five.user_id)));
    const d = new DatabaseSync(DB);
    const ns = d.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').get(five.user_id).n;
    d.close();
    const after = await raw(srv.base, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokFive.tok}` } });
    // 7단계 D7-02(2026-11-26): 명단 반영은 세션을 지우지 않고, 다음 요청에서 403 ACCOUNT_INACTIVE + 세션 삭제 → 이후 401(R-06)
    const after2 = await raw(srv.base, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokFive.tok}` } });
    const dS7 = new DatabaseSync(DB); const ns2 = dS7.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').get(five.user_id).n; dS7.close();
    R.check('S1-26', '자동 중지 후 기존 세션 첫 요청 403 ACCOUNT_INACTIVE(그때 세션 삭제) → 이후 401', after.status === 403 && after.json?.error?.code === 'ACCOUNT_INACTIVE' && ns2 === 0 && after2.status === 401, `sessions(반영 직후)=${ns} 첫=${after.status} 세션(이후)=${ns2} 다음=${after2.status}`);
    const relog = await raw(srv.base, 'POST', '/api/dev/login', { body: { user_id: five.user_id } });
    R.check('S1-26', '자동 중지된 계정 로그인 403 ACCOUNT_INACTIVE', relog.status === 403 && relog.json?.error?.code === 'ACCOUNT_INACTIVE', relog.text);
    // 이미 중지 상태로 남은 계정은 별도 표시
    const r2 = run('seed.js', path.join(DIR, 'removed.md'));
    R.check('R-10', `재적용 시 "명단에 없고 이미 중지 상태인 계정 1건: user_id ${five.user_id}", 중지한 계정 0건`, /명단에 없어 중지한 계정 0건/.test(r2.out) && new RegExp(`이미 중지 상태인 계정 1건: user_id ${five.user_id}$`, 'm').test(r2.out), r2.out.split('\n').slice(-2).join(' / '));

    // S1-33 자동 중지된 계정을 다시 명단에 넣어 재적용(사용 여부 열 없음)
    const noAct = '# 조직도\n\n' + HEAD4 + chg.map((x) => row(x.slice(0, 4))).join('');
    const r3 = run('seed.js', file('readd_noactive.md', noAct));
    const s6 = snap();
    const f6 = byEmail(s6, 'qa.five@example.com');
    R.check('S1-33', '같은 user_id로 is_active=1 복귀, 새 계정 없음', r3.code === 0 && s6.length === 5 && f6.user_id === five.user_id && f6.is_active === 1, `${r3.code} ${JSON.stringify(f6)}`);
    const relog2 = await raw(srv.base, 'POST', '/api/dev/login', { body: { user_id: five.user_id } });
    R.check('S1-33', '복귀한 계정 로그인 200, /api/me user_id 동일', relog2.status === 200 && relog2.json?.user_id === five.user_id, String(relog2.status));
    // S1-28(c) 열 없음 → 명단 포함 모두 사용(이전 중지였던 qa.four 포함)
    R.check('S1-28(c)', '사용 여부 열 없음: 명단의 모든 계정 is_active=1(이전 중지 qa.four 포함)', s6.every((u) => u.is_active === 1), JSON.stringify(s6.map((u) => [u.user_id, u.is_active])));
    // S1-30 경영기획팀 별칭
    const alias = [...chg.slice(0, 5), ['가상육', 'qa.six@example.com', '경영기획팀', '팀원', '사용'], ['가상칠', 'qa.seven@example.com', '경영기획팀', '팀장', '사용']];
    const ra = run('seed.js', file('alias.md', baseText(alias)));
    const s7 = snap();
    const six = byEmail(s7, 'qa.six@example.com'), seven = byEmail(s7, 'qa.seven@example.com');
    R.check('S1-30', '경영기획팀 팀원·팀장 행 오류 없이 team_id 1로 저장', ra.code === 0 && /오류: 0건/.test(ra.out) && six?.team_id === 1 && seven?.team_id === 1 && seven.role === 'leader', `${ra.code} ${line(ra.out, '데이터 행')}`);
    const t6 = tokenFrom((await raw(srv.base, 'POST', '/api/dev/login', { body: { user_id: six.user_id } })).setCookies);
    const me6 = await raw(srv.base, 'GET', '/api/me', { headers: { cookie: `ww_session=${t6}` } });
    R.check('S1-30', '/api/me team 기획팀, org_label 기획팀', me6.json?.team?.team_name === '기획팀' && me6.json?.org_label === '기획팀' && me6.json?.team?.team_id === 1, JSON.stringify(me6.json?.team));
    const accTxt = (await raw(srv.base, 'GET', '/api/dev/accounts')).text + me6.text + (await raw(srv.base, 'GET', '/api/teams', { headers: { cookie: `ww_session=${t6}` } })).text;
    const d2 = new DatabaseSync(DB);
    const dump = JSON.stringify(d2.prepare('SELECT * FROM users').all()) + JSON.stringify(d2.prepare('SELECT * FROM teams').all()) + JSON.stringify(d2.prepare('SELECT * FROM team_groups').all());
    d2.close();
    R.check('S1-30', 'DB(users·teams·team_groups)와 API 응답 어디에도 "경영기획팀" 없음', !dump.includes('경영기획팀') && !accTxt.includes('경영기획팀'));
    R.check('S1-30', 'seed 출력에 이름·이메일 없음', noPii(ra.out));
  } finally {
    await srv.stop();
  }
}

// 오류 시 전체 미반영 공통 확인 (명단에서 한 행을 빼 두어 자동 중지도 일어나지 않는지 함께 확인)
const errCase = (id, name, rows, expectType, text) => {
  const before = snap();
  const f = file(`${name}.md`, text ?? baseText(rows));
  const rr = run('seed.js', f);
  const after = snap();
  const ck = run('import-check.js', f);
  R.check(id, `${name}: 오류(${expectType}) 보고 + DB 변경 없음(자동 중지 없음) + 종료코드≠0`, rr.code !== 0 && rr.out.includes(expectType) && deepEq(before, after) && ck.code !== 0 && ck.out.includes(expectType),
    rr.out.split('\n').filter((l) => /오류|DB|-|중지/.test(l)).join(' / '));
  return rr;
};
// 기준 상태 재설정
rmDb(DB);
run('seed.js', good);
const BASE4 = BASE_ROWS.slice(0, 4); // qa.five를 빼 둠 → 오류가 없다면 자동 중지 대상
// S1-20 필수값
for (const [ci, col] of [[0, '이름'], [1, '회사 이메일(로그인 계정)'], [2, '소속팀'], [3, '앱 역할']]) {
  const rows = [...BASE4, ['가상육', 'qa.six@example.com', '재무팀', '팀원', '사용']];
  rows[4] = [...rows[4]]; rows[4][ci] = '';
  const rr = errCase('S1-20', `필수값누락_${col}`, rows, 'REQUIRED_MISSING');
  R.check('S1-20', `필수값누락_${col}: 행 번호·열 이름 보고`, rr.out.includes(`행(${col})`), line(rr.out, 'REQUIRED'));
}
R.check('S1-20', '오류 파일의 정상 신규 행도 미반영, 빠진 qa.five도 사용 유지', !snap().some((u) => u.email === 'qa.six@example.com') && byEmail(snap(), 'qa.five@example.com').is_active === 1);
// S1-21
errCase('S1-21', '이메일중복_동일', [...BASE4, ['가상칠', 'qa.one@example.com', '재무팀', '팀원', '사용']], 'DUPLICATE_EMAIL');
errCase('S1-21', '이메일중복_대소문자공백', [...BASE4, ['가상칠', '  QA.ONE@example.com ', '재무팀', '팀원', '사용']], 'DUPLICATE_EMAIL');
// S1-22
errCase('S1-22', '역할값_부장', [...BASE4, ['가상팔', 'qa.eight@example.com', '재무팀', '부장', '사용']], 'INVALID_ROLE');
errCase('S1-22', '역할값_팀 원', [...BASE4, ['가상팔', 'qa.eight@example.com', '재무팀', '팀 원', '사용']], 'INVALID_ROLE');
errCase('S1-22', '역할값_member', [...BASE4, ['가상팔', 'qa.eight@example.com', '재무팀', 'member', '사용']], 'INVALID_ROLE');
// S1-23 (명세 갱신본 a~d) + 추가
errCase('S1-23', '(a)팀원+CFO', [...BASE4, ['가상구', 'qa.nine@example.com', 'CFO', '팀원', '사용']], 'INVALID_TEAM_FOR_ROLE');
errCase('S1-23', '(b)CFO+재무팀', [...BASE4, ['가상구', 'qa.nine@example.com', '재무팀', 'CFO', '사용']], 'INVALID_TEAM_FOR_ROLE');
errCase('S1-23', '(c)팀장+영업팀', [...BASE4, ['가상구', 'qa.nine@example.com', '영업팀', '팀장', '사용']], 'UNKNOWN_TEAM');
errCase('S1-23', '(d)CFO+빈소속', [...BASE4, ['가상구', 'qa.nine@example.com', '', 'CFO', '사용']], 'REQUIRED_MISSING');
errCase('S1-23', '(추가)CFO+경영기획팀', [...BASE4, ['가상구', 'qa.nine@example.com', '경영기획팀', 'CFO', '사용']], 'INVALID_TEAM_FOR_ROLE');
errCase('S1-23', '(추가)팀원+기획 팀(공백)', [...BASE4, ['가상구', 'qa.nine@example.com', '기획 팀', '팀원', '사용']], 'UNKNOWN_TEAM');
// S1-31 타 부서
{
  const rr = errCase('S1-31', '타부서_행포함', [...BASE4, ['가상구', 'qa.nine@example.com', '영업팀', '타 부서', '사용']], 'UNSUPPORTED_ROLE');
  R.check('S1-31', 'UNSUPPORTED_ROLE에 행 번호 보고', /UNSUPPORTED_ROLE[^\n]*\[\d+행\]/.test(rr.out), line(rr.out, 'UNSUPPORTED_ROLE'));
  errCase('S1-31', '타부서_빈소속', [...BASE4, ['가상구', 'qa.nine@example.com', '', '타 부서', '사용']], 'UNSUPPORTED_ROLE');
}
// S1-28(b) 값 오류
errCase('S1-28(b)', '사용여부값_Y', [...BASE4, ['가상십', 'qa.ten@example.com', '재무팀', '팀원', 'Y']], 'INVALID_ACTIVE_VALUE');
errCase('추가', '이메일형식', [...BASE4, ['가상십', 'not-an-email', '재무팀', '팀원', '사용']], 'INVALID_EMAIL');

// S1-27 제목
for (const [nm, title] of [['조직도제목', '# 조직도\n\n'], ['제목없음', '']]) {
  rmDb(DB);
  const rr = run('seed.js', file(`${nm}.md`, baseText(BASE_ROWS, title)));
  R.check('S1-27', `${nm} 표 정상 인식·반영`, rr.code === 0 && snap().length === 5, rr.out.split('\n').slice(-2).join(' / '));
}
const missCol = '# 조직도\n\n| 이름 | 회사 이메일(로그인 계정) | 앱 역할 | 사용 여부 |\n|---|---|---|---|\n| 가상일 | qa.one@example.com | 팀원 | 사용 |\n';
errCase('S1-27', '필수열없음_소속팀', null, 'MISSING_COLUMN', missCol);
{
  const ck = run('import-check.js', path.join(DIR, '필수열없음_소속팀.md'));
  R.check('S1-27', '표를 찾지 못하면 중지 예정 비교 생략(전원 중지로 오해하지 않음)', /비교 생략/.test(ck.out), line(ck.out, '비교'));
}

// S1-28(c) 신규 생성 포함
{
  const noAct = '# 조직도\n\n' + HEAD4 + BASE_ROWS.map((x) => row(x.slice(0, 4))).join('') + row(['신규가상', 'qa.new@example.com', '재무팀', '팀원']);
  const rr = run('seed.js', file('no_active.md', noAct));
  const s = snap();
  R.check('S1-28(c)', '열 없음: 신규 생성 + 기존 갱신, 모두 is_active=1(이전 중지 qa.four 포함)', rr.code === 0 && s.length === 6 && s.every((u) => u.is_active === 1) && /사용 여부 열: 없음/.test(rr.out), line(rr.out, 'DB 반영'));
}

// import:check 출력에 이름·이메일 미포함 (가상 파일 기준)
{
  const ck = run('import-check.js', path.join(DIR, '이메일중복_동일.md'));
  R.check('추가', 'import:check 출력에 이름·이메일 없음(가상 오류 파일)', noPii(ck.out));
  const beforeM = fs.statSync(DB).mtimeMs;
  run('import-check.js', path.join(DIR, 'good.md'));
  R.check('추가', 'import:check는 DB 파일을 건드리지 않음', fs.statSync(DB).mtimeMs === beforeM);
}
R.save('roster_results.json');
