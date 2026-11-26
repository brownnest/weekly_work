// 5단계 API 독립 검증 (qa-reviewer) — 업무별 코멘트. 실행: node qa/stage5_api.mjs
// 2026-11-26 갱신(qa-reviewer, 6단계): 계약 변경에 따른 기대값 갱신 — schema_version 7→8.
// 기준: docs/api_contract_stage5.md(A~E, **F절 조회 정책 변경 2026-11-25: 모든 로그인 임직원이 업무의 코멘트 전체 조회**), docs/stage5_spec.md(갱신본 4.2 세트 K, S5-01~73), PRD 5단계·7단계 P01·P02.
// 2026-11-25 갱신(qa-reviewer): 옛 역할별 기대(own_or_*, 범위 밖 404, 숨김)를 F절 공통 규칙으로 교체. S5-16·S5-41·S5-73 추가.
// - 서버 A: PORT 3180, DB qa/out/s5_api.db(매 실행 초기화), FAKE_NOW 2026-11-24T10:00+09:00(기본 보고 2026-11-27)
// - 서버 B(같은 DB, 다른 프로세스): PORT 3181 — 프로세스 간 동시 수정
// - 자정 경계: 같은 DB에 FAKE_NOW 23:59:59 / 00:00:00(KST) 서버를 PORT 3182로 차례로 띄움
// - 마이그레이션: qa/out/s5_v6src/s4_api.db(4단계 코드가 만든 v6 DB 사본) → qa/out/s5_mig.db 복사, PORT 3183
// - 소속 변경: 저장소 밖(OS 임시 폴더) 가상 명단 사본 → `npm run seed -- <사본>` (DB_PATH=qa/out/s5_api.db 명시)
// - 3000 포트 서버·data/app.db는 건드리지 않는다(시작·끝 mtime 비교). 가상 계정만.
// - 결과 qa/out/s5_api_results.json, 전수 대조표 qa/out/s5_api_matrix.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, OUT, rmDb, startServer, raw, tokenFrom, Results } from './lib.mjs';

const R = new Results();
const APPDB = path.join(ROOT, 'data', 'app.db');
const appDbStat = () => { try { const s = fs.statSync(APPDB); return `${s.size}:${s.mtimeMs}`; } catch { return 'none'; } };
const appDbBefore = appDbStat();
const DB = path.join(OUT, 's5_api.db');
rmDb(DB);
const BASE_ENV = { HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', SEED_FILE: '', SESSION_TTL_HOURS: '12', COOKIE_SECURE: '' };
const cleanEnv = (extra) => { const e = { ...BASE_ENV, ...extra }; for (const k of Object.keys(e)) if (e[k] === '') delete e[k]; return e; };
// lib.startServer는 process.env를 합치므로 셸에서 넘어온 값을 지운다
for (const k of ['DB_PATH', 'PORT', 'FAKE_NOW', 'SEED_FILE', 'AUTH_MODE', 'HOST', 'SESSION_TTL_HOURS', 'COOKIE_SECURE']) delete process.env[k];
const FN = '2026-11-24T10:00:00+09:00';
const srv = await startServer(cleanEnv({ PORT: '3180', FAKE_NOW: FN }));
const B = srv.base;
const srv2 = await startServer(cleanEnv({ PORT: '3181', FAKE_NOW: FN }));
const B2 = srv2.base;
const acc = (await raw(B, 'GET', '/api/dev/accounts')).json;
const L = (a) => a.email.split('@')[0];
const U = Object.fromEntries(acc.map((a) => [L(a), a.user_id]));
const NAME = Object.fromEntries(acc.map((a) => [L(a), a.display_name]));
const UL = Object.fromEntries(acc.map((a) => [a.user_id, L(a)]));
// 기대값 계산용 소속(가상 명단 기준, 서버 응답과 독립)
const TEAM = { 'fin.member': 2, 'fin.member2': 2, 'gildong.fin': 2, 'fin.leader': 2, 'plan.member': 1, 'gildong.plan': 1, 'plan.leader': 1, 'law.member': 3, 'law.leader': 3, cfo: null, 'stopped.member': 2 };
const ROLE = { 'fin.leader': 'leader', 'plan.leader': 'leader', 'law.leader': 'leader', cfo: 'cfo' };
const roleOf = (l) => ROLE[l] || 'member';
const SCOPE = { member: 'all', leader: 'all', cfo: 'all' }; // F절: 모든 역할 all
const ACTIVE = ['fin.member', 'fin.member2', 'gildong.fin', 'fin.leader', 'plan.member', 'gildong.plan', 'plan.leader', 'law.member', 'law.leader', 'cfo'];
const C = {};
const login = async (l, base = B) => { const r = await raw(base, 'POST', '/api/dev/login', { body: { user_id: U[l] } }); const t = tokenFrom(r.setCookies); C[l] = t ? `ww_session=${t}` : null; return r; };
for (const l of ACTIVE) await login(l);
const call = (m, p, who, body, base = B) => raw(base, m, p, { headers: who ? { cookie: C[who] } : {}, body });
const sum = (r) => `${r.status} ${r.text.slice(0, 240)}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const qdb = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { d.exec('PRAGMA busy_timeout=5000'); return d.prepare(sql).all(...a); } finally { d.close(); } };
const taskRow = (id) => qdb('SELECT * FROM weekly_tasks WHERE task_id=?', id)[0];
const cRow = (id) => qdb('SELECT * FROM task_comments WHERE comment_id=?', id)[0];
const err = (r, s, code) => r.status === s && r.json?.error?.code === code;
const RD = '2026-11-27';
const mkTask = async (who, o = {}) => { const r = await call('POST', '/api/tasks', who, { team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: 'QA5 업무', ...o }); if (r.status !== 201) throw new Error('mkTask ' + sum(r)); return r.json; };
const mkC = async (who, tid, body, base = B) => { const r = await call('POST', `/api/tasks/${tid}/comments`, who, { body }, base); if (r.status !== 201) throw new Error(`mkC ${who} ${tid} ` + sum(r)); return r.json; };
const getC = (who, tid, base = B) => call('GET', `/api/tasks/${tid}/comments`, who, undefined, base);
const ids = (r) => (r.json?.comments || []).map((c) => c.comment_id);
const weekly = (who, team) => call('GET', `/api/teams/${team}/weekly?report_date=${RD}`, who);
const itemIn = (wk, tid) => [...(wk.json?.actual?.items || []), ...(wk.json?.plan?.items || [])].find((x) => x.task_id === tid);

// npm run seed -- <사본> (임시 DB 지정). 사본은 저장소 밖(OS 임시 폴더)에 둔다.
const TMPD = fs.mkdtempSync(path.join(os.tmpdir(), 'ww_s5_'));
const ROSTER = fs.readFileSync(path.join(ROOT, 'data', 'virtual_employees.md'), 'utf8');
function npmSeed(file) {
  const env = { ...process.env, DB_PATH: DB }; delete env.SEED_FILE;
  const args = ['run', 'seed', ...(file ? ['--', file] : [])];
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: ROOT, env, encoding: 'utf8', shell: process.platform === 'win32' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function rosterCopy(name, edit) { const f = path.join(TMPD, name); fs.writeFileSync(f, edit(ROSTER)); return f; }
const moveLaw = (txt) => txt.replace('| 정준법 | law.member@example.com | 준법팀 | 팀원 | 사용 |', '| 정준법 | law.member@example.com | 기획팀 | 팀원 | 사용 |');
const activateStopped = (txt) => txt.replace('| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 중지 |', '| 서중지 | stopped.member@example.com | 재무팀 | 팀원 | 사용 |');

// 기대 조회 판정(계약 F절, C5-02 대체): 활성 로그인 임직원은 삭제되지 않은 코멘트 전체. 관계·소속·역할 무관.
// eslint-disable-next-line no-unused-vars
function canSee(viewer, author, creator, team = TEAM) { return ACTIVE.includes(viewer); }
const matrix = [];

try {
  // ================= 스키마 =================
  {
    const v = qdb("SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
    const cols = qdb('PRAGMA table_info(task_comments)').map((c) => c.name);
    const idx = qdb("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='task_comments' AND sql IS NOT NULL").map((x) => x.sql).join(' | ');
    const trg = qdb("SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='task_comments'").map((x) => x.sql).join(' | ');
    R.check('B', 'schema_version 8(6단계 갱신), task_comments 열(comment_id·task_id·body·version·created_by·created_at·updated_at·deleted_by·deleted_at)', v === '8' && ['comment_id', 'task_id', 'body', 'version', 'created_by', 'created_at', 'updated_at', 'deleted_by', 'deleted_at'].every((c) => cols.includes(c)), `v=${v} cols=${cols}`);
    R.check('B', '인덱스 (task_id, created_at) + created_by 불변 트리거', /task_id\s*,\s*created_at/.test(idx) && /created_by/.test(trg) && /RAISE/i.test(trg), idx + ' || ' + trg.slice(0, 120));
  }

  // ================= 세트 K =================
  const T1 = await mkTask('fin.member', { title: 'K-T1 재무 계획(확정)', action: 'confirm' });
  const T2 = await mkTask('plan.member', { kind: 'actual', title: 'K-T2 박기획이 재무팀 페이지에 등록' });
  const T3 = await mkTask('fin.leader', { title: 'K-T3 재무팀장 계획' });
  const T4 = await mkTask('law.member', { team_id: 3, group_name: '준법', title: 'K-T4 준법 계획' });
  const T5 = await mkTask('fin.member2', { kind: 'actual', title: 'K-T5 오재무 실적' });
  R.check('준비', '세트 K 업무 T1~T5 생성, T1 확정(confirmed)', T1.status === 'confirmed' && [T2, T3, T4, T5].every((t) => t.status === 'draft'), `T1..T5=${[T1, T2, T3, T4, T5].map((t) => t.task_id)}`);
  const K = { T1: { t: T1, creator: 'fin.member', team: 2, plan: ['fin.member', 'fin.member2', 'plan.member', 'fin.leader', 'plan.leader', 'law.leader', 'cfo'], p: 'c' },
    T2: { t: T2, creator: 'plan.member', team: 2, plan: ['plan.member', 'gildong.plan', 'fin.member', 'fin.leader', 'plan.leader', 'cfo'], p: 'd' },
    T3: { t: T3, creator: 'fin.leader', team: 2, plan: ['fin.leader', 'fin.member', 'plan.leader'], p: 'e' },
    T4: { t: T4, creator: 'law.member', team: 3, plan: ['law.member', 'law.leader', 'plan.leader', 'fin.member', 'cfo'], p: 'f' },
    T5: { t: T5, creator: 'fin.member2', team: 2, plan: [], p: 'g' } };
  const CM = {}; // 'c1' → { id, author, task }
  for (const [tk, k] of Object.entries(K)) {
    k.comments = [];
    for (let i = 0; i < k.plan.length; i++) {
      const lab = `${k.p}${i + 1}`;
      const c = await mkC(k.plan[i], k.t.task_id, `QA5MARK-${lab}-${k.plan[i]} 코멘트 본문`);
      CM[lab] = { id: c.comment_id, author: k.plan[i], task: tk };
      k.comments.push(lab);
    }
  }
  R.check('준비', '세트 K 코멘트 21건(c1~c7, d1~d6, e1~e3, f1~f5) 작성 201', Object.keys(CM).length === 21, Object.entries(CM).map(([l, c]) => `${l}=${c.id}`).join(' '));
  const idOf = (labs) => labs.map((l) => CM[l].id);
  const track = (tk, lab, author, id) => { CM[lab] = { id, author, task: tk }; K[tk].comments.push(lab); };
  const untrack = (tk, lab) => { K[tk].comments = K[tk].comments.filter((x) => x !== lab); };
  const range = (p, a, b) => Array.from({ length: b - a + 1 }, (_, i) => `${p}${a + i}`);

  // 스펙 4.2 기대표(문자 그대로) — 판정식과 일치하는지 먼저 대조
  // stage5_spec 4.2 (2026-11-25 변경): 활성 계정 10명 모두 같음
  const ALLK = { T1: range('c', 1, 7), T2: range('d', 1, 6), T3: range('e', 1, 3), T4: range('f', 1, 5) };
  const SPEC = Object.fromEntries(ACTIVE.map((v) => [v, ALLK]));
  const expectLabs = (viewer, tk, team = TEAM) => K[tk].comments.filter((lab) => canSee(viewer, CM[lab].author, K[tk].creator, team));
  let oracleOk = true;
  for (const v of ACTIVE) for (const tk of ['T1', 'T2', 'T3', 'T4']) if (!same(expectLabs(v, tk), SPEC[v][tk])) { oracleOk = false; console.log('oracle mismatch', v, tk, expectLabs(v, tk), SPEC[v][tk]); }
  R.check('준비', 'QA 판정식 = stage5_spec 4.2 기대표(F절 갱신본, 10계정×T1~T4 40칸 모두 전체)', oracleOk);

  // 전수 대조: 10계정 × T1~T5 × (comments GET, visible_count, scope, GET task comment_count, weekly comment_count, 숨김 본문 미노출)
  async function fullMatrix(tag, team = TEAM, tasks = ['T1', 'T2', 'T3', 'T4', 'T5']) {
    let bad = [];
    for (const v of ACTIVE) {
      const wk = { 1: await weekly(v, 1), 2: await weekly(v, 2), 3: await weekly(v, 3) };
      for (const tk of tasks) {
        const k = K[tk]; const tid = k.t.task_id;
        const exp = idOf(expectLabs(v, tk, team));
        const g = await getC(v, tid);
        const got = ids(g);
        const td = await call('GET', `/api/tasks/${tid}`, v);
        const wi = itemIn(wk[k.team], tid);
        const hidden = k.comments.filter((lab) => !exp.includes(CM[lab].id));
        const leakTexts = [g.text, td.text, JSON.stringify(wk[1].json), JSON.stringify(wk[2].json), JSON.stringify(wk[3].json)].join('\n');
        const leaks = hidden.filter((lab) => leakTexts.includes(`QA5MARK-${lab}-`));
        const ok = g.status === 200 && same(got, exp) && g.json.visible_count === exp.length && g.json.scope === SCOPE[roleOf(v)] && g.json.task_id === tid
          && td.json?.comment_count === exp.length && wi?.comment_count === exp.length && leaks.length === 0
          && g.json.comments.every((c) => c.created_by?.user_id === U[CM[Object.keys(CM).find((l) => CM[l].id === c.comment_id)].author]);
        matrix.push({ tag, viewer: v, task: tk, expected: exp, got, visible_count: g.json?.visible_count, scope: g.json?.scope, task_comment_count: td.json?.comment_count, weekly_comment_count: wi?.comment_count, leaks, ok });
        if (!ok) bad.push(`${v}/${tk} exp=${exp} got=${got} vc=${g.json?.visible_count} tc=${td.json?.comment_count} wc=${wi?.comment_count} scope=${g.json?.scope} leaks=${leaks}`);
      }
    }
    return bad;
  }
  let bad = await fullMatrix('K');
  R.check('S5-01~10/S5-53', '전수 대조 10계정×T1~T5: GET comments id 목록(오름차순)·visible_count·scope·GET task comment_count·주간 목록 comment_count = 기대, 숨긴 코멘트 본문이 어떤 응답에도 없음', bad.length === 0, bad.length ? bad.slice(0, 6).join(' ; ') : `${ACTIVE.length * 5}칸 일치`);
  // 대표 셀 개별 기록(보고서 인용용)
  const cell = (v, tk) => matrix.find((m) => m.tag === 'K' && m.viewer === v && m.task === tk);
  const all7 = idOf(range('c', 1, 7)), all6 = idOf(range('d', 1, 6)), all3 = idOf(range('e', 1, 3)), all5 = idOf(range('f', 1, 5));
  const cellOk = (v, tk, exp) => same(cell(v, tk).got, exp) && cell(v, tk).visible_count === exp.length && cell(v, tk).task_comment_count === exp.length && cell(v, tk).weekly_comment_count === exp.length && cell(v, tk).scope === 'all';
  R.check('S5-01', 'fin.member(원등록자) T1 = c1~c7 7건, scope all', cellOk('fin.member', 'T1', all7), JSON.stringify(cell('fin.member', 'T1')));
  R.check('S5-02', 'fin.member2(같은 팀 동료) T1 = c1~c7 전체, visible_count·상세·주간 목록 comment_count 7', cellOk('fin.member2', 'T1', all7), JSON.stringify(cell('fin.member2', 'T1')));
  R.check('S5-03', 'plan.member(다른 팀 팀원)·gildong.fin(코멘트 안 쓴 같은 팀) T1 = 전체 7', cellOk('plan.member', 'T1', all7) && cellOk('gildong.fin', 'T1', all7), '');
  R.check('S5-04', 'fin.leader T1 = 전체 7건, scope all', cellOk('fin.leader', 'T1', all7), '');
  R.check('S5-05', '다른 팀 팀장 plan.leader·law.leader T1 = 전체 7', cellOk('plan.leader', 'T1', all7) && cellOk('law.leader', 'T1', all7), '');
  R.check('S5-06', 'CFO T1~T4 각 전체(7/6/3/5), scope all', cellOk('cfo', 'T1', all7) && cellOk('cfo', 'T2', all6) && cellOk('cfo', 'T3', all3) && cellOk('cfo', 'T4', all5), '');
  R.check('S5-07', 'T2(기획팀원이 재무팀 페이지에 등록): plan.leader·fin.leader 모두 d1~d6 전체', cellOk('plan.leader', 'T2', all6) && cellOk('fin.leader', 'T2', all6), '');
  R.check('S5-08', 'T2: gildong.plan·fin.member 모두 d1~d6 전체', cellOk('gildong.plan', 'T2', all6) && cellOk('fin.member', 'T2', all6), '');
  R.check('S5-09', 'T3(팀장 원등록): fin.leader·plan.leader·fin.member2 모두 e1~e3', cellOk('fin.leader', 'T3', all3) && cellOk('plan.leader', 'T3', all3) && cellOk('fin.member2', 'T3', all3), '');
  R.check('S5-10', 'T4: law.leader·plan.leader·law.member·fin.member 모두 f1~f5', ['law.leader', 'plan.leader', 'law.member', 'fin.member'].every((v) => cellOk(v, 'T4', all5)), '');
  R.check('S5-15(API)', '원등록자 fin.member·동료 fin.member2·다른 팀 팀장 plan.leader·CFO: T1 목록 7건·T2 6건, comment_id·작성자·visible_count·task/주간 comment_count 네 계정 동일', ['fin.member', 'fin.member2', 'plan.leader', 'cfo'].every((v) => cellOk(v, 'T1', all7) && cellOk(v, 'T2', all6)), ['fin.member', 'fin.member2', 'plan.leader', 'cfo'].map((v) => `${v}:T1=${cell(v, 'T1').got.length}/${cell(v, 'T1').weekly_comment_count} T2=${cell(v, 'T2').got.length}/${cell(v, 'T2').weekly_comment_count}`).join(' '));
  {
    const s16 = [];
    for (const v of ['fin.member', 'fin.leader', 'cfo']) { const me = (await call('GET', '/api/me', v)).json; s16.push([v, me?.capabilities?.comment_view_scope, cell(v, 'T1').scope]); }
    R.check('S5-16', 'GET /api/me capabilities.comment_view_scope·코멘트 GET scope: 팀원·팀장·CFO 모두 all', s16.every((x) => x[1] === 'all' && x[2] === 'all'), JSON.stringify(s16));
  }
  // 응답 필드 형태
  {
    const r = await getC('fin.member', T1.task_id);
    const c = r.json.comments[0];
    const keys = Object.keys(r.json).sort().join(',');
    R.check('C', 'GET 응답 키 = comments·scope·task_id·visible_count(전체 개수 필드 없음)', keys === 'comments,scope,task_id,visible_count', keys);
    R.check('C', '코멘트 응답 필드: comment_id·task_id·body·version·created_by{user_id,display_name,org_label}·created_at(+09:00)·created_date·updated_at null·can_edit·can_delete', c.comment_id === CM.c1.id && c.task_id === T1.task_id && c.version === 1 && same(Object.keys(c.created_by).sort(), ['display_name', 'org_label', 'user_id']) && c.created_by.display_name === '김재무' && c.created_by.org_label === '재무팀' && /\+09:00$/.test(c.created_at) && c.created_date === '2026-11-24' && c.updated_at === null && c.can_edit === true && c.can_delete === true, JSON.stringify(c));
    R.check('C', 'fin.member가 보는 c2(남의 것) can_edit·can_delete false', r.json.comments.find((x) => x.comment_id === CM.c2.id)?.can_edit === false && r.json.comments.find((x) => x.comment_id === CM.c2.id)?.can_delete === false, '');
    const td = await call('GET', `/api/tasks/${T1.task_id}`, 'gildong.fin');
    const ck = Object.keys(td.json).filter((x) => /comment/i.test(x));
    const wk = await weekly('gildong.fin', 2);
    const wkeys = [...new Set([...(wk.json.actual.items), ...(wk.json.plan.items)].flatMap((x) => Object.keys(x)).filter((x) => /comment/i.test(x)))];
    R.check('S5-53/C', '업무 상세·주간 목록 항목의 코멘트 관련 필드는 comment_count 하나뿐', same(ck, ['comment_count']) && same(wkeys, ['comment_count']), `detail=${ck} weekly=${wkeys}`);
  }

  // ================= 작성 =================
  let r;
  // S5-20 세 역할
  const s20 = [];
  for (const who of ['fin.member', 'plan.leader', 'cfo']) { r = await call('POST', `/api/tasks/${T5.task_id}/comments`, who, { body: `S5-20 ${who} 작성` }); s20.push([who, r.status, r.json?.created_by?.user_id === U[who], r.json?.can_edit, r.json?.created_date]); }
  R.check('S5-20/C5-01', 'T5에 fin.member·plan.leader·cfo 작성 → 모두 201, created_by=세션 사용자, can_edit true, created_date 2026-11-24', s20.every((x) => x[1] === 201 && x[2] && x[3] === true && x[4] === '2026-11-24'), JSON.stringify(s20));
  // S5-21 위조 필드
  r = await call('POST', `/api/tasks/${T5.task_id}/comments`, 'fin.member', { body: '위조 시도', created_by: U.cfo, created_by_user_id: U.cfo, display_name: '강씨에프오', email: 'cfo@example.com', created_at: '2020-01-01T00:00:00+09:00', created_date: '2020-01-01', task_id: T1.task_id, version: 9, can_edit: false });
  R.check('S5-21', '본문의 created_by·display_name·email·created_at·task_id·version 무시 → 작성자 fin.member, 서버 시각, T5, version 1', r.status === 201 && r.json.created_by.user_id === U['fin.member'] && r.json.created_by.display_name === '김재무' && r.json.created_date === '2026-11-24' && r.json.task_id === T5.task_id && r.json.version === 1 && cRow(r.json.comment_id).created_by === U['fin.member'], sum(r));
  // S5-22 본문 경계
  const bpost = (body) => call('POST', `/api/tasks/${T5.task_id}/comments`, 'fin.member', { body });
  const ko1000 = '가'.repeat(1000), emo1000 = '😀'.repeat(1000);
  const cases = [
    ['빈 문자열', '', 400], ['공백·줄바꿈만', '  \n\t \r\n ', 400], ['한글 1000자', ko1000, 201], ['이모지 1000개(UTF-16 2000)', emo1000, 201],
    ['1001자', '가'.repeat(1001), 400], ['이모지 1001개', '😀'.repeat(1001), 400], ['앞뒤 공백 + 1000자', `   ${ko1000}  \n`, 201], ['\\u0007', '벨\u0007문자', 400],
    ['\\u0000', 'a\u0000b', 400], ['\\u007F', 'a\u007Fb', 400], ['탭 포함', '앞\t뒤', 201], ['body 누락', undefined, 400], ['숫자 body', 123, 400], ['null body', null, 400],
  ];
  const res22 = [];
  for (const [nm, b, st] of cases) {
    r = await call('POST', `/api/tasks/${T5.task_id}/comments`, 'fin.member', b === undefined ? {} : { body: b });
    const okc = r.status === st && (st !== 400 || (r.json?.error?.code === 'VALIDATION_ERROR' && typeof r.json?.error?.fields?.body === 'string'));
    res22.push({ nm, st: r.status, okc, code: r.json?.error?.code, len: r.json?.body ? [...r.json.body].length : null });
  }
  R.check('S5-22/C5-04', '본문 경계: 빈·공백만·1001자·이모지1001·제어문자(\\u0007 \\u0000 \\u007F)·누락·비문자열 400 VALIDATION_ERROR fields.body / 한글1000·이모지1000·앞뒤공백+1000·탭 201', res22.every((x) => x.okc), JSON.stringify(res22.filter((x) => !x.okc)) || 'all ok');
  r = await bpost('  앞뒤 공백\r\n둘째 줄\r셋째 줄  ');
  R.check('S5-22', '저장값: 앞뒤 공백 제거, CRLF·CR→LF', r.status === 201 && r.json.body === '앞뒤 공백\n둘째 줄\n셋째 줄', JSON.stringify(r.json?.body));
  const nfd = '한글'.normalize('NFD');
  r = await bpost(nfd);
  R.check('S5-22', 'NFD 한글 → NFC 저장', r.status === 201 && r.json.body === '한글'.normalize('NFC') && r.json.body.length === 2, JSON.stringify([nfd.length, r.json?.body?.length]));
  r = await bpost('각'.normalize('NFD').repeat(1000));
  R.check('S5-22', 'NFD 1000자(정규화 전 3000 코드 포인트) → 정규화 후 1000자로 201', r.status === 201 && [...r.json.body].length === 1000, sum(r).slice(0, 80));
  r = await call('POST', `/api/tasks/${T5.task_id}/comments`, 'fin.member', '"문자열 본문"');
  R.check('C', 'JSON 객체가 아닌 본문 → 400', r.status === 400, sum(r));
  // S5-23 상태 무관
  const draft = await mkTask('fin.member', { title: 'S5-23 작성중' });
  const conf = await mkTask('fin.member', { title: 'S5-23 확정', action: 'confirm' });
  const src = await mkTask('fin.member', { report_date: '2026-11-20', title: 'S5-23 이월 원본' });
  const car = (await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: 'S5-23 Drop', carry_from_task_id: src.task_id })).json;
  const dr = await call('PATCH', `/api/tasks/${car.task_id}`, 'fin.member', { version: car.version, is_dropped: true });
  const s23 = [];
  for (const t of [draft, conf, { task_id: car.task_id }, T4]) { r = await call('POST', `/api/tasks/${t.task_id}/comments`, 'plan.member', { body: t === T4 ? 'QA5MARK-f6-plan.member S5-23' : 'S5-23' }); s23.push(r.status); if (t === T4 && r.status === 201) track('T4', 'f6', 'plan.member', r.json.comment_id); }
  R.check('S5-23', 'plan.member: 작성중·확정·Drop·다른 팀(준법) 업무에 작성 → 모두 201', dr.status === 200 && dr.json.is_dropped === true && s23.every((s) => s === 201), `drop=${dr.status} ${s23}`);
  // S5-24 업무 불변 (fin.member2 작성·수정·삭제, fin.member 작성)
  const snap = (t) => { const x = taskRow(t); return JSON.stringify([x.status, x.version, x.updated_by, x.updated_at, x.confirmed_by, x.confirmed_at]); };
  const s0 = snap(T1.task_id);
  const steps = [];
  const nc = await mkC('fin.member2', T1.task_id, 'S5-24 작성'); steps.push(snap(T1.task_id) === s0);
  r = await call('PATCH', `/api/comments/${nc.comment_id}`, 'fin.member2', { body: 'S5-24 수정', version: 1 }); steps.push(r.status === 200 && snap(T1.task_id) === s0);
  r = await call('DELETE', `/api/comments/${nc.comment_id}?version=2`, 'fin.member2'); steps.push(r.status === 204 && snap(T1.task_id) === s0);
  const nc2 = await mkC('fin.member', T1.task_id, 'QA5MARK-x1-fin.member S5-24 원등록자 작성'); track('T1', 'x1', 'fin.member', nc2.comment_id); steps.push(snap(T1.task_id) === s0);
  const t1api = (await call('GET', `/api/tasks/${T1.task_id}`, 'fin.member')).json;
  R.check('S5-24/C5-05', 'T1(확정) 코멘트 작성·수정·삭제·원등록자 작성 매 단계 status·version·updated_by/at·confirmed_by/at 불변, API status confirmed', steps.every(Boolean) && t1api.status === 'confirmed' && t1api.version === T1.version, `${steps} ${s0}`);
  // S5-26 미로그인
  const s26 = [await call('GET', `/api/tasks/${T1.task_id}/comments`), await call('POST', `/api/tasks/${T1.task_id}/comments`, null, { body: 'x' }), await call('PATCH', `/api/comments/${CM.c1.id}`, null, { body: 'x', version: 1 }), await call('DELETE', `/api/comments/${CM.c1.id}?version=1`)].map((x) => x.status);
  R.check('S5-26', '미로그인 4개 엔드포인트 → 401', s26.every((s) => s === 401), String(s26));
  // S5-27 XSS 저장값(화면은 stage5_ui)
  r = await bpost('<script>alert(1)</script> <b>굵게</b> <img src=x onerror=alert(2)>');
  R.check('S5-27', 'HTML/스크립트 본문은 그대로 저장·응답(서버 변형 없음)', r.status === 201 && r.json.body === '<script>alert(1)</script> <b>굵게</b> <img src=x onerror=alert(2)>', '');

  // ================= 수정·삭제 =================
  // S5-30 수정
  r = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: 'c2 수정본', version: 1 });
  R.check('S5-30/C5-07', 'fin.member2 c2 수정 → 200, version 2, updated_at(+09:00) 기록, created_date 유지', r.status === 200 && r.json.version === 2 && /\+09:00$/.test(r.json.updated_at || '') && r.json.created_date === '2026-11-24' && r.json.body === 'c2 수정본', sum(r));
  // S5-31 no-op
  const updAt = cRow(CM.c2.id).updated_at;
  r = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: '  c2 수정본 \n', version: 2 });
  R.check('S5-31/Q5-08', '같은 본문(앞뒤 공백만 다름) PATCH → 200, version 2 유지, updated_at 불변', r.status === 200 && r.json.version === 2 && cRow(CM.c2.id).version === 2 && cRow(CM.c2.id).updated_at === updAt, sum(r));
  // S5-32~34 403
  const body404 = (x) => JSON.stringify(x.json);
  const s32 = [await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.leader', { body: '팀장 수정', version: 2 }), await call('DELETE', `/api/comments/${CM.c2.id}?version=2`, 'fin.leader')];
  R.check('S5-32', 'fin.leader가 c2(볼 수 있음) PATCH·DELETE → 403 COMMENT_FORBIDDEN, c2 불변', s32.every((x) => err(x, 403, 'COMMENT_FORBIDDEN')) && cRow(CM.c2.id).body === 'c2 수정본' && cRow(CM.c2.id).deleted_at === null, s32.map(sum).join(' | '));
  const s33 = [await call('PATCH', `/api/comments/${CM.c1.id}`, 'cfo', { body: 'CFO 수정', version: 1 }), await call('DELETE', `/api/comments/${CM.c1.id}?version=1`, 'cfo')];
  R.check('S5-33', 'CFO가 c1 PATCH·DELETE → 403 COMMENT_FORBIDDEN', s33.every((x) => err(x, 403, 'COMMENT_FORBIDDEN')) && cRow(CM.c1.id).body.includes('QA5MARK-c1'), s33.map(sum).join(' | '));
  const s34 = [await call('PATCH', `/api/comments/${CM.c3.id}`, 'fin.member', { body: '원등록자 수정', version: 1 }), await call('DELETE', `/api/comments/${CM.c3.id}?version=1`, 'fin.member')];
  R.check('S5-34', 'T1 원등록자 fin.member가 c3 PATCH·DELETE → 403', s34.every((x) => err(x, 403, 'COMMENT_FORBIDDEN')), s34.map(sum).join(' | '));
  // S5-35 404 존재 숨김
  const s35 = [await call('PATCH', `/api/comments/${CM.c4.id}`, 'plan.leader', { body: 'x', version: 1 }), await call('DELETE', `/api/comments/${CM.c4.id}?version=1`, 'plan.leader'),
    await call('PATCH', '/api/comments/999999', 'plan.leader', { body: 'x', version: 1 }), await call('DELETE', '/api/comments/999999?version=1', 'plan.leader'),
    await call('PATCH', '/api/comments/abc', 'plan.leader', { body: 'x', version: 1 }), await call('DELETE', '/api/comments/abc?version=1', 'plan.leader')];
  const c4row = JSON.stringify(cRow(CM.c4.id));
  R.check('S5-35(변경)', 'plan.leader: 이제 볼 수 있는 남의 c4 PATCH·DELETE → 403 COMMENT_FORBIDDEN(c4 DB 행 불변) / 없는 999999·형식 오류 abc → 404 COMMENT_NOT_FOUND', err(s35[0], 403, 'COMMENT_FORBIDDEN') && err(s35[1], 403, 'COMMENT_FORBIDDEN') && s35.slice(2).every((x) => err(x, 404, 'COMMENT_NOT_FOUND')) && cRow(CM.c4.id).deleted_at === null && cRow(CM.c4.id).body.includes('QA5MARK-c4'), s35.map(sum).join(' | ').slice(0, 400));
  // 이전 '범위 밖' 조합: version 누락이어도 403이 version 400보다 먼저 (gildong.fin→c1 PATCH, fin.member2→f1 DELETE)
  const s35b = [await call('PATCH', `/api/comments/${CM.c1.id}`, 'gildong.fin', { body: 'x' }), await call('DELETE', `/api/comments/${CM.f1.id}`, 'fin.member2')];
  R.check('S5-35/3.2', '이전 범위 밖이던 남의 코멘트(gildong.fin→c1 PATCH, fin.member2→f1 DELETE, version 누락) → 403 COMMENT_FORBIDDEN(404 아님), c1·f1·c4 불변', s35b.every((x) => err(x, 403, 'COMMENT_FORBIDDEN')) && JSON.stringify(cRow(CM.c4.id)) === c4row && cRow(CM.f1.id).deleted_at === null && cRow(CM.c1.id).version === 1, s35b.map(sum).join(' | '));
  {
    // 팀장·CFO 포함 남의 코멘트 전수: 각 계정이 T1~T4의 남의 코멘트 모두에 PATCH·DELETE → 전부 403, DB 해시 불변
    const h0 = JSON.stringify(qdb('SELECT comment_id, body, version, updated_at, deleted_at FROM task_comments ORDER BY comment_id'));
    const badF = [];
    for (const v of ['fin.member', 'fin.member2', 'plan.leader', 'fin.leader', 'law.leader', 'cfo']) {
      for (const lab of Object.keys(CM).filter((l) => /^[cdef]\d$/.test(l) && CM[l].author !== v)) {
        const cv = cRow(CM[lab].id);
        if (cv.deleted_at) continue;
        const p = await call('PATCH', `/api/comments/${CM[lab].id}`, v, { body: '남의 코멘트 수정 시도', version: cv.version });
        const dl = await call('DELETE', `/api/comments/${CM[lab].id}?version=${cv.version}`, v);
        if (!err(p, 403, 'COMMENT_FORBIDDEN') || !err(dl, 403, 'COMMENT_FORBIDDEN')) badF.push(`${v}->${lab} ${p.status}/${dl.status}`);
      }
    }
    const h1 = JSON.stringify(qdb('SELECT comment_id, body, version, updated_at, deleted_at FROM task_comments ORDER BY comment_id'));
    R.check('C5-03/F', '원등록자·동료·다른 팀 팀장·같은 팀 팀장·CFO가 세트 K의 남의 코멘트 전부(현재 version 포함) PATCH·DELETE → 모두 403 COMMENT_FORBIDDEN, task_comments 전체 불변', badF.length === 0 && h0 === h1, badF.slice(0, 6).join(' ; ') || 'all 403, DB 불변');
  }
  // S5-37 처리 순서
  const o1 = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.leader', { body: 'x' });
  const o2 = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: '', version: 1 });
  const o3 = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: 'x' });
  const o4 = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: 'x', version: 'abc' });
  const o5 = await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: '', version: 2 });
  R.check('S5-37', '처리 순서: 팀장 version 없이 → 403 / 낡은 version+빈 본문 → 409 / version 누락·형식 오류 → 400 / 현재 version+빈 본문 → 400 fields.body', err(o1, 403, 'COMMENT_FORBIDDEN') && err(o2, 409, 'VERSION_CONFLICT') && o2.json.error.current?.comment_id === CM.c2.id && o2.json.error.current?.version === 2 && o3.status === 400 && o4.status === 400 && o5.status === 400 && !!o5.json?.error?.fields?.body, [o1, o2, o3, o4, o5].map(sum).join(' | ').slice(0, 400));
  // S5-36 409 (API 수준: 같은 version 두 번)
  const cc = await mkC('fin.member2', T5.task_id, '탭 충돌 대상');
  const a1 = await call('PATCH', `/api/comments/${cc.comment_id}`, 'fin.member2', { body: '탭 A 저장', version: 1 });
  const a2 = await call('PATCH', `/api/comments/${cc.comment_id}`, 'fin.member2', { body: '탭 B 저장', version: 1 });
  R.check('S5-36', '같은 version 두 번 저장 → 첫째 200, 둘째 409 VERSION_CONFLICT + error.current(최신 본문·version 2)', a1.status === 200 && err(a2, 409, 'VERSION_CONFLICT') && a2.json.error.current.body === '탭 A 저장' && a2.json.error.current.version === 2, sum(a2));
  // 동시 요청(프로세스 간) 25회
  const conc = { patch: { ok: 0, conflict: 0, other: 0 }, del: { ok: 0, nf: 0, conflict: 0, other: 0 } };
  for (let i = 0; i < 25; i++) {
    const c = await mkC('fin.member2', T5.task_id, `동시 ${i}`);
    const [p1, p2] = await Promise.all([call('PATCH', `/api/comments/${c.comment_id}`, 'fin.member2', { body: `A${i}`, version: 1 }), call('PATCH', `/api/comments/${c.comment_id}`, 'fin.member2', { body: `B${i}`, version: 1 }, B2)]);
    const ss = [p1.status, p2.status].sort().join();
    if (ss === '200,409') conc.patch.ok++; else { conc.patch.other++; console.log('patch race', sum(p1), sum(p2)); }
    const [d1, d2] = await Promise.all([call('DELETE', `/api/comments/${c.comment_id}?version=2`, 'fin.member2'), call('DELETE', `/api/comments/${c.comment_id}?version=2`, 'fin.member2', undefined, B2)]);
    const ds = [d1.status, d2.status].sort().join();
    if (ds === '204,404' || ds === '204,409') conc.del.ok++; else { conc.del.other++; console.log('del race', sum(d1), sum(d2)); }
    if (cRow(c.comment_id).version !== 3 || !cRow(c.comment_id).deleted_at) conc.del.other++;
  }
  R.check('C5-07 동시', '서버 2개 프로세스로 같은 version 동시 PATCH 25회: 매번 200+409 하나씩 / 동시 DELETE 25회: 매번 204 하나 + 404(또는 409)', conc.patch.ok === 25 && conc.del.ok === 25 && conc.del.other === 0, JSON.stringify(conc));
  // S5-38 삭제
  const before38 = {};
  for (const v of ['fin.member', 'fin.leader', 'cfo', 'fin.member2', 'plan.leader', 'gildong.fin', 'law.member']) before38[v] = (await getC(v, T1.task_id)).json.visible_count;
  r = await call('DELETE', `/api/comments/${CM.c2.id}?version=2`, 'fin.member2');
  const after38 = {}; let gone = true;
  for (const v of ['fin.member', 'fin.leader', 'cfo', 'fin.member2', 'plan.leader', 'gildong.fin', 'law.member']) { const g = await getC(v, T1.task_id); after38[v] = g.json.visible_count; if (ids(g).includes(CM.c2.id) || g.text.includes('c2 수정본')) gone = false; const td = await call('GET', `/api/tasks/${T1.task_id}`, v); if (td.json.comment_count !== after38[v]) gone = false; }
  untrack('T1', 'c2');
  const cr = cRow(CM.c2.id);
  const re = [await call('DELETE', `/api/comments/${CM.c2.id}?version=3`, 'fin.member2'), await call('PATCH', `/api/comments/${CM.c2.id}`, 'fin.member2', { body: 'x', version: 3 })];
  R.check('S5-38/C5-06', 'c2 삭제 204 → fin.member·fin.leader·cfo·fin.member2·plan.leader·gildong.fin·law.member 응답에서(모두 같은 건수) 사라지고 visible_count·comment_count 1 감소, DB deleted_by=fin.member2·deleted_at 기록, 재삭제·PATCH 404', r.status === 204 && gone && Object.keys(before38).every((v) => after38[v] === before38[v] - 1) && new Set(Object.values(after38)).size === 1 && cr.deleted_by === U['fin.member2'] && !!cr.deleted_at && re.every((x) => err(x, 404, 'COMMENT_NOT_FOUND')), `${JSON.stringify(before38)}→${JSON.stringify(after38)} ${re.map(sum).join('|')}`);
  // S5-39 DELETE version
  const dv = await mkC('fin.member2', T5.task_id, 'DELETE version 대상');
  const v1 = await call('DELETE', `/api/comments/${dv.comment_id}`, 'fin.member2');
  const v2 = await call('DELETE', `/api/comments/${dv.comment_id}?version=abc`, 'fin.member2');
  await call('PATCH', `/api/comments/${dv.comment_id}`, 'fin.member2', { body: '수정', version: 1 });
  const v3 = await call('DELETE', `/api/comments/${dv.comment_id}?version=1`, 'fin.member2');
  R.check('S5-39', 'DELETE version 누락 400 / 형식 오류 400 / 낡은 version 409(current 포함)', v1.status === 400 && v2.status === 400 && err(v3, 409, 'VERSION_CONFLICT') && v3.json.error.current?.version === 2, [v1, v2, v3].map(sum).join(' | ').slice(0, 300));
  // 작성자 불변 트리거
  {
    let blocked = false;
    const d = new DatabaseSync(DB); try { d.exec('PRAGMA busy_timeout=5000'); d.prepare('UPDATE task_comments SET created_by=? WHERE comment_id=?').run(U.cfo, CM.c1.id); } catch (e) { blocked = /immutable/.test(e.message); } finally { d.close(); }
    R.check('B', 'DB에서 task_comments.created_by 변경 시도 → 트리거가 거부', blocked && cRow(CM.c1.id).created_by === U['fin.member']);
  }

  // ================= 중지 계정 (S5-25, S5-40) =================
  r = await login('stopped.member');
  R.check('S5-25', '중지 계정 dev 로그인 → 403 ACCOUNT_INACTIVE', err(r, 403, 'ACCOUNT_INACTIVE'), sum(r));
  const fAct = rosterCopy('roster_stopped_active.md', activateStopped);
  let sd = npmSeed(fAct);
  r = await login('stopped.member');
  const sTok = C['stopped.member'];
  const sc = await call('POST', `/api/tasks/${T1.task_id}/comments`, 'stopped.member', { body: 'QA5MARK-s1-서중지 코멘트' });
  if (sc.status === 201) track('T1', 's1', 'stopped.member', sc.json.comment_id);
  // ⑨: 서중지가 원등록한 업무 + 오재무 코멘트
  const T9 = await mkTask('stopped.member', { title: 'K-T9 서중지 원등록' });
  const s9c = await mkC('fin.member2', T9.task_id, '⑨ 오재무 코멘트');
  const s9c2 = await mkC('plan.leader', T9.task_id, '⑨ 기획팀장 코멘트');
  R.check('S5-40 준비', '명단 사본(서중지 사용)을 npm run seed로 반영 → 로그인 200, T1에 코멘트 201, 업무 T9 생성', sd.code === 0 && r.status === 200 && sc.status === 201, `seed=${sd.code} login=${r.status} post=${sum(sc)}`);
  sd = npmSeed(null); // 기본 명단 → 서중지 중지
  C['stopped.member'] = sTok;
  const sAfter = await call('POST', `/api/tasks/${T1.task_id}/comments`, 'stopped.member', { body: '중지 후 작성 시도' });
  const sGet = await getC('stopped.member', T1.task_id);
  const sPatch = await call('PATCH', `/api/comments/${sc.json?.comment_id}`, 'stopped.member', { body: '중지 후 수정', version: 1 });
  const nStop = qdb("SELECT COUNT(*) n FROM task_comments WHERE body='중지 후 작성 시도'")[0].n;
  R.check('S5-25', '기본 명단 재반영(중지) 후 기존 세션으로 POST·GET·PATCH → 401/403 거부, 코멘트 생성 안 됨', sd.code === 0 && [sAfter, sGet, sPatch].every((x) => x.status === 401 || x.status === 403) && nStop === 0, [sAfter, sGet, sPatch].map(sum).join(' | ').slice(0, 300));
  r = await login('stopped.member');
  const fm = await getC('fin.member', T1.task_id);
  const sItem = fm.json.comments.find((c) => c.comment_id === sc.json.comment_id);
  R.check('S5-40', '중지 후 원등록자 fin.member T1 조회에 서중지 코멘트 유지·이름 "서중지", 서중지 재로그인 403', !!sItem && sItem.created_by.display_name === '서중지' && err(r, 403, 'ACCOUNT_INACTIVE'), JSON.stringify(sItem));
  const n9 = ids(await getC('fin.leader', T9.task_id)); const n9p = ids(await getC('plan.leader', T9.task_id));
  R.check('3.1 ⑨(변경)', '원등록자(서중지) 중지 후 T9: fin.leader·plan.leader 모두 전체 2건', same(n9, [s9c.comment_id, s9c2.comment_id]) && same(n9p, [s9c.comment_id, s9c2.comment_id]), `fin.leader=${n9} plan.leader=${n9p}`);

  // ================= 업무 삭제 (S5-50~52) =================
  const t5c2 = (await getC('fin.member2', T5.task_id)).json.comments.find((c) => c.created_by.user_id === U['fin.member2']);
  const t5 = taskRow(T5.task_id);
  r = await call('DELETE', `/api/tasks/${T5.task_id}?version=${t5.version}`, 'fin.member');
  const s50 = [await getC('fin.member', T5.task_id), await call('POST', `/api/tasks/${T5.task_id}/comments`, 'fin.member', { body: 'x' }), await getC('cfo', T5.task_id), await call('POST', `/api/tasks/${T5.task_id}/comments`, 'cfo', { body: 'x' })];
  const wk50 = await weekly('fin.member', 2);
  R.check('S5-50/C5-06', 'T5 삭제 후 GET·POST comments (fin.member·CFO) → 404 TASK_NOT_FOUND, 재무팀 목록에 T5 없음', r.status === 204 && s50.every((x) => err(x, 404, 'TASK_NOT_FOUND')) && !itemIn(wk50, T5.task_id), `${r.status} ${s50.map((x) => x.status)}`);
  const s51 = [await call('PATCH', `/api/comments/${t5c2?.comment_id}`, 'fin.member2', { body: 'x', version: t5c2?.version }), await call('DELETE', `/api/comments/${t5c2?.comment_id}?version=${t5c2?.version}`, 'fin.member2')];
  R.check('S5-51/Q5-05', '삭제된 업무에 남은 본인 코멘트 PATCH·DELETE → 404 COMMENT_NOT_FOUND', s51.every((x) => err(x, 404, 'COMMENT_NOT_FOUND')), s51.map(sum).join(' | '));
  const s52 = [await getC('fin.member', 999999), await call('POST', '/api/tasks/999999/comments', 'fin.member', { body: 'x' }), await getC('fin.member', 'abc'), await call('POST', '/api/tasks/abc/comments', 'fin.member', { body: 'x' }), await getC('fin.member', '0'), await getC('fin.member', '1.5')];
  R.check('S5-52', '없는·형식 오류 task_id(999999, abc, 0, 1.5) GET·POST → 404 TASK_NOT_FOUND', s52.every((x) => err(x, 404, 'TASK_NOT_FOUND')), s52.map((x) => x.status).join());
  r = await call('POST', '/api/tasks/999999/comments', 'fin.member', { body: '' });
  R.check('C', 'POST 순서: 없는 업무 + 빈 본문 → 404 먼저', err(r, 404, 'TASK_NOT_FOUND'), sum(r));

  // ================= 소속 변경 (S5-11, S5-12) — 서버 가동 중, 재로그인 없이 =================
  const t4b = taskRow(T4.task_id);
  const fMove = rosterCopy('roster_law_moved.md', moveLaw);
  sd = npmSeed(fMove);
  const uLaw = qdb('SELECT user_id, team_id, is_active FROM users WHERE email=?', 'law.member@example.com')[0];
  R.check('4.3', `npm run seed -- <저장소 밖 사본>(정준법 준법팀→기획팀) 반영: user_id 유지(${U['law.member']}), team_id 1, 사용 유지`, sd.code === 0 && uLaw.user_id === U['law.member'] && uLaw.team_id === 1 && uLaw.is_active === 1, sd.out.split('\n').filter((x) => /seed|반영|변경|중지/.test(x)).slice(0, 4).join(' / '));
  const MOVED = { ...TEAM, 'law.member': 1 };
  bad = await fullMatrix('moved', MOVED, ['T1', 'T2', 'T3', 'T4']);
  R.check('S5-11', '이동 후 재로그인 없이 기존 세션으로 전수 대조 10계정×T1~T4: 판정식(현재 소속) = 응답·comment_count', bad.length === 0, bad.slice(0, 5).join(' ; ') || 'ok');
  const mc = (v) => matrix.find((m) => m.tag === 'moved' && m.viewer === v && m.task === 'T4');
  const kT4 = matrix.find((m) => m.tag === 'K' && m.viewer === 'plan.leader' && m.task === 'T4');
  R.check('S5-11(변경)', 'T4 이동 후: plan.leader·law.leader·law.member·fin.leader 모두 f1~f6 전체(f6=S5-23 박기획), 건수 6 — 이동과 무관', ['plan.leader', 'law.leader', 'law.member', 'fin.leader'].every((v) => same(mc(v).got, idOf(range('f', 1, 6))) && mc(v).task_comment_count === 6 && mc(v).weekly_comment_count === 6), `pl=${mc('plan.leader').got} ll=${mc('law.leader').got} (K 시점 ${kT4?.got?.length}건)`);
  const t4a = taskRow(T4.task_id);
  const wk3 = await weekly('law.leader', 3);
  R.check('S5-11', 'T4 team_id(준법팀 3)·created_by·status·version·updated_at 그대로, 준법팀 현황에 계속 표시', t4a.team_id === 3 && t4a.created_by === t4b.created_by && t4a.status === t4b.status && t4a.version === t4b.version && t4a.updated_at === t4b.updated_at && !!itemIn(wk3, T4.task_id), JSON.stringify([t4a.team_id, t4a.created_by, t4a.status, t4a.version]));
  // ⑥: 정준법이 이동 후 기획팀장이 그 사람의 이전 업무(T4)를 전체 봄(위). ⑧: law.member 본인 여전히 전체(위).
  const me = (await call('GET', '/api/me', 'law.member')).json;
  R.check('S5-11', '정준법 세션 유지(GET /api/me 200, 소속 기획팀으로 표시)', /기획팀/.test(JSON.stringify(me)), JSON.stringify(me).slice(0, 160));
  sd = npmSeed(null);
  bad = await fullMatrix('restored', TEAM, ['T1', 'T2', 'T3', 'T4']);
  const rc = (v) => matrix.find((m) => m.tag === 'restored' && m.viewer === v && m.task === 'T4');
  R.check('S5-12(변경)', '기본 명단(npm run seed)으로 원복 → law.leader·plan.leader 모두 T4 전체 6건, 전수 대조 일치', sd.code === 0 && bad.length === 0 && rc('law.leader').got.length === 6 && rc('plan.leader').got.length === 6, bad.slice(0, 3).join(' ; ') || 'ok');
  // ================= S5-41 원등록자 중지 후 조회 =================
  {
    const pre41 = { pl: ids(await getC('plan.leader', T1.task_id)), f2: ids(await getC('fin.member2', T1.task_id)) };
    const fStopFm = rosterCopy('roster_fm_stopped.md', (t) => t.replace('| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 사용 |', '| 김재무 | fin.member@example.com | 재무팀 | 팀원 | 중지 |'));
    sd = npmSeed(fStopFm);
    const act = qdb('SELECT is_active FROM users WHERE user_id=?', U['fin.member'])[0].is_active;
    const mid = { pl: await getC('plan.leader', T1.task_id), f2: await getC('fin.member2', T1.task_id) };
    const tcPl = (await call('GET', `/api/tasks/${T1.task_id}`, 'plan.leader')).json?.comment_count;
    const wkF2 = itemIn(await weekly('fin.member2', 2), T1.task_id)?.comment_count;
    const fmLogin = await login('fin.member');
    const sd2 = npmSeed(null);
    await login('fin.member');
    const post41 = { pl: ids(await getC('plan.leader', T1.task_id)), f2: ids(await getC('fin.member2', T1.task_id)) };
    R.check('S5-41', `원등록자 fin.member 중지(명단 사본) → plan.leader·fin.member2의 T1 목록 = 중지 전과 동일(${pre41.pl.length}건), comment_count·주간 목록 동일, fin.member 로그인 403 → 원복 후에도 동일`, sd.code === 0 && act === 0 && same(ids(mid.pl), pre41.pl) && same(ids(mid.f2), pre41.pl) && same(pre41.f2, pre41.pl) && mid.pl.json.visible_count === pre41.pl.length && tcPl === pre41.pl.length && wkF2 === pre41.pl.length && err(fmLogin, 403, 'ACCOUNT_INACTIVE') && sd2.code === 0 && same(post41.pl, pre41.pl) && same(post41.f2, pre41.pl), JSON.stringify({ pre: pre41.pl.length, mid: [ids(mid.pl).length, ids(mid.f2).length, tcPl, wkF2], login: fmLogin.status, post: [post41.pl.length, post41.f2.length] }));
  }

  // ================= S5-70 실적 생성·이월 시 코멘트 비복사 =================
  const P = await mkTask('fin.member', { report_date: '2026-11-20', title: 'S5-70 코멘트 있는 계획' });
  await mkC('fin.member', P.task_id, 'S5-70 원본 코멘트 1'); await mkC('fin.leader', P.task_id, 'S5-70 원본 코멘트 2');
  const ta = await call('POST', `/api/tasks/${P.task_id}/to-actual`, 'fin.member');
  const cy = await call('POST', '/api/tasks', 'fin.member', { team_id: 2, report_date: RD, kind: 'plan', group_name: '자금', title: 'S5-70 이월', carry_from_task_id: P.task_id });
  const cnts = [ta.json?.comment_count, cy.json?.comment_count, (await getC('cfo', ta.json?.task_id)).json?.visible_count, (await getC('cfo', cy.json?.task_id)).json?.visible_count, (await getC('cfo', P.task_id)).json?.visible_count];
  R.check('S5-70/W04', '코멘트 2건 있는 계획에서 실적 생성·이월 → 새 항목 코멘트 0(CFO 기준), 원본 2건 유지', ta.status === 201 && cy.status === 201 && same(cnts, [0, 0, 0, 0, 2]), `${ta.status} ${cy.status} ${cnts}`);

  // ================= S5-24 마지막: fin.member2가 T1 version v로 업무 저장 → 409 아님 =================
  const t1 = taskRow(T1.task_id);
  r = await call('PATCH', `/api/tasks/${T1.task_id}`, 'fin.member2', { version: T1.version, content: '오재무가 코멘트 뒤 임시저장' });
  R.check('S5-24/W03', `코멘트 여러 건 후에도 T1 version ${T1.version} 그대로 → fin.member2가 그 version으로 업무 PATCH 200(409 아님)`, t1.version === T1.version && r.status === 200, sum(r).slice(0, 160));

  // ================= S5-60·62 KST 자정 경계 (같은 DB, FAKE_NOW 서버 교대) =================
  {
    const s59 = await startServer(cleanEnv({ PORT: '3182', FAKE_NOW: '2026-11-25T23:59:59+09:00' }));
    const ck = tokenFrom((await raw(s59.base, 'POST', '/api/dev/login', { body: { user_id: U['fin.member'] } })).setCookies);
    const h = { cookie: `ww_session=${ck}` };
    const x1 = await raw(s59.base, 'POST', `/api/tasks/${T1.task_id}/comments`, { headers: h, body: { body: 'KST 23:59:59 코멘트' } });
    await s59.stop();
    const s00 = await startServer(cleanEnv({ PORT: '3182', FAKE_NOW: '2026-11-26T00:00:00+09:00' }));
    const x2 = await raw(s00.base, 'POST', `/api/tasks/${T1.task_id}/comments`, { headers: h, body: { body: 'KST 00:00:00 코멘트' } });
    const db1 = cRow(x1.json.comment_id), db2 = cRow(x2.json.comment_id);
    R.check('S5-60/Q5-06', 'FAKE_NOW 23:59:59 KST 작성 → created_date 2026-11-25 / 00:00:00 KST → 2026-11-26, created_at +09:00 표기, DB는 UTC(14:59:59Z / 15:00:00Z)', x1.json.created_date === '2026-11-25' && x2.json.created_date === '2026-11-26' && x1.json.created_at === '2026-11-25T23:59:59+09:00' && x2.json.created_at === '2026-11-26T00:00:00+09:00' && /^2026-11-25T14:59:59/.test(db1.created_at) && /^2026-11-25T15:00:00/.test(db2.created_at), `${x1.json.created_at} ${x1.json.created_date} / ${x2.json.created_at} ${x2.json.created_date} / db ${db1.created_at} ${db2.created_at}`);
    const x3 = await raw(s00.base, 'PATCH', `/api/comments/${x1.json.comment_id}`, { headers: h, body: { body: '11/26에 수정', version: 1 } });
    R.check('S5-62', '11/25 코멘트를 KST 11/26에 수정 → created_date 2026-11-25 유지, updated_at 2026-11-26T00:00:00+09:00', x3.status === 200 && x3.json.created_date === '2026-11-25' && x3.json.updated_at === '2026-11-26T00:00:00+09:00', sum(x3).slice(0, 200));
    const g = await getC('fin.member', T1.task_id);
    const order = ids(g); const i1 = order.indexOf(x1.json.comment_id), i2 = order.indexOf(x2.json.comment_id);
    R.check('C', 'GET 정렬: created_at 오름차순(23:59:59 코멘트가 00:00:00 코멘트 앞, FAKE_NOW 11/24 코멘트들 뒤)', i1 > 0 && i2 === i1 + 1 && i2 === order.length - 1, `${order}`);
    await s00.stop();
    fs.writeFileSync(path.join(OUT, 's5_kst_ids.json'), JSON.stringify({ task: T1.task_id, c2359: x1.json.comment_id, c0000: x2.json.comment_id }));
  }

  // ================= S5-73 정책 변경 전 구현이 만든 v7 DB =================
  {
    const SRC = path.join(OUT, 's5_policy_v7src', 's5_api.db');
    const OLD = path.join(OUT, 's5_policy_oldv7_api.db');
    if (!fs.existsSync(SRC)) R.check('S5-73', '정책 변경 전 v7 DB 원본(qa/out/s5_policy_v7src/s5_api.db) 존재', false, '원본 없음 — 미검증');
    else {
      rmDb(OLD);
      for (const sfx of ['', '-wal', '-shm']) if (fs.existsSync(SRC + sfx)) fs.copyFileSync(SRC + sfx, OLD + sfx);
      const o = await startServer(cleanEnv({ PORT: '3187', DB_PATH: OLD, FAKE_NOW: FN }));
      try {
        const od = (sql) => { const d = new DatabaseSync(OLD, { readOnly: true }); try { return d.prepare(sql).all(); } finally { d.close(); } };
        const ver = od("SELECT value FROM schema_meta WHERE key='schema_version'")[0].value;
        const live = od('SELECT c.task_id, c.comment_id FROM task_comments c JOIN weekly_tasks t ON t.task_id=c.task_id AND t.deleted_at IS NULL WHERE c.deleted_at IS NULL ORDER BY c.created_at, c.comment_id');
        const byTask = {}; for (const x of live) (byTask[x.task_id] ??= []).push(x.comment_id);
        const oa = (await raw(o.base, 'GET', '/api/dev/accounts')).json;
        const badO = []; let cells = 0;
        for (const v of ACTIVE) {
          const a = oa.find((x) => x.email === `${v}@example.com`);
          const tk = tokenFrom((await raw(o.base, 'POST', '/api/dev/login', { body: { user_id: a.user_id } })).setCookies);
          const h = { cookie: `ww_session=${tk}` };
          for (const [tid, exp] of Object.entries(byTask)) {
            const g = await raw(o.base, 'GET', `/api/tasks/${tid}/comments`, { headers: h });
            const t = await raw(o.base, 'GET', `/api/tasks/${tid}`, { headers: h });
            cells++;
            if (!(g.status === 200 && same(ids(g), exp) && g.json.visible_count === exp.length && g.json.scope === 'all' && t.json?.comment_count === exp.length)) badO.push(`${v}/task${tid} exp=${exp.length} got=${ids(g).length} tc=${t.json?.comment_count} scope=${g.json?.scope}`);
          }
        }
        // 같은 DB가 이전 정책에서는 계정마다 달랐다는 근거: 이전 실행의 matrix(K 시점)
        let oldDiff = '';
        try { const om = JSON.parse(fs.readFileSync(path.join(OUT, 's5_policy_v7src', 's5_api_matrix.json'), 'utf8')).filter((m) => m.tag === 'K' && m.task === 'T1'); oldDiff = om.map((m) => `${m.viewer}:${m.got.length}`).join(','); } catch { oldDiff = '이전 matrix 없음'; }
        R.check('S5-73', `정책 변경 전 구현(역할별 필터)이 만든 schema 7 DB 사본을 그대로 기동 → 6단계 7→8 마이그레이션만(schema ${ver}, 코멘트 무변경), 활성 10계정 × 코멘트 있는 업무 ${Object.keys(byTask).length}건 모두 GET 목록 = DB의 삭제되지 않은 코멘트 전체, visible_count·comment_count 동일, scope all`, ver === '8' && /7 -> 8/.test(o.log) && !/6 -> 7/.test(o.log) && badO.length === 0 && cells > 0, (badO.slice(0, 5).join(' ; ') || `${cells}칸 일치`) + ` | 이전 정책 당시 T1 건수(계정별): ${oldDiff}`);
      } finally { await o.stop(); }
    }
  }

  // ================= S5-71 v6 → v7 마이그레이션 =================
  {
    const SRC = path.join(OUT, 's5_v6src', 's4_api.db');
    const MIG = path.join(OUT, 's5_mig.db');
    if (!fs.existsSync(SRC)) { R.check('S5-71', 'v6 원본(qa/out/s5_v6src/s4_api.db) 존재', false, '원본 없음 — 미검증'); }
    else {
      rmDb(MIG);
      for (const s of ['', '-wal', '-shm']) if (fs.existsSync(SRC + s)) fs.copyFileSync(SRC + s, MIG + s);
      const snapDb = (p) => { const d = new DatabaseSync(p, { readOnly: true }); try {
        const v = d.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()?.value;
        const h = (sql) => crypto.createHash('sha256').update(JSON.stringify(d.prepare(sql).all())).digest('hex').slice(0, 16);
        return { v, users: h('SELECT * FROM users ORDER BY user_id'), tasks: h('SELECT * FROM weekly_tasks ORDER BY task_id'), nTasks: d.prepare('SELECT COUNT(*) n FROM weekly_tasks').get().n, carry: d.prepare("SELECT COUNT(*) n FROM weekly_tasks WHERE carry_key IS NOT NULL").get().n, sessions: h('SELECT * FROM sessions ORDER BY 1'), hasComments: !!d.prepare("SELECT 1 FROM sqlite_master WHERE name='task_comments'").get() };
      } finally { d.close(); } };
      const pre = snapDb(MIG);
      const m = await startServer(cleanEnv({ PORT: '3183', DB_PATH: MIG, FAKE_NOW: FN }));
      const post = snapDb(MIG);
      const nC = (() => { const d = new DatabaseSync(MIG, { readOnly: true }); try { return d.prepare('SELECT COUNT(*) n FROM task_comments').get().n; } finally { d.close(); } })();
      R.check('S5-71', `v6 DB(업무 ${pre.nTasks}건·이월 키 ${pre.carry}건) 기동 → schema 8(6단계: 6→7→8), users·weekly_tasks·sessions 해시 동일, task_comments 생성·0건, 마이그레이션 로그`, pre.v === '6' && !pre.hasComments && post.v === '8' && post.hasComments && pre.users === post.users && pre.tasks === post.tasks && pre.sessions === post.sessions && nC === 0 && /6 -> 7/.test(m.log), `pre=${JSON.stringify(pre)} post=${JSON.stringify(post)} log=${m.log.split('\n').find((x) => /migrate/.test(x))}`);
      // 마이그레이션된 DB에서 코멘트 동작
      const ma = (await raw(m.base, 'GET', '/api/dev/accounts')).json;
      const fid = ma.find((a) => a.email === 'fin.member@example.com').user_id;
      const mt = tokenFrom((await raw(m.base, 'POST', '/api/dev/login', { body: { user_id: fid } })).setCookies);
      const anyTask = (() => { const d = new DatabaseSync(MIG, { readOnly: true }); try { return d.prepare('SELECT task_id FROM weekly_tasks WHERE deleted_at IS NULL ORDER BY task_id LIMIT 1').get().task_id; } finally { d.close(); } })();
      const mc1 = await raw(m.base, 'POST', `/api/tasks/${anyTask}/comments`, { headers: { cookie: `ww_session=${mt}` }, body: { body: '마이그레이션 후 코멘트' } });
      const mt2 = await raw(m.base, 'GET', `/api/tasks/${anyTask}`, { headers: { cookie: `ww_session=${mt}` } });
      R.check('S5-71', '마이그레이션된 DB에서 기존 업무에 코멘트 작성 201, comment_count 1', mc1.status === 201 && mt2.json?.comment_count === 1, `${mc1.status} ${mt2.json?.comment_count}`);
      await m.stop();
    }
  }
} catch (e) {
  R.check('실행', '스크립트 예외 없이 완료', false, e.stack);
} finally {
  await srv.stop(); await srv2.stop();
  fs.rmSync(TMPD, { recursive: true, force: true });
  R.check('안전', 'data/app.db 변경 없음(크기·mtime 동일), 명단 사본은 저장소 밖 임시 폴더에서 삭제', appDbStat() === appDbBefore && !fs.existsSync(TMPD), `${appDbBefore} → ${appDbStat()}`);
  fs.writeFileSync(path.join(OUT, 's5_api_matrix.json'), JSON.stringify(matrix, null, 1));
  R.save('s5_api_results.json');
}
