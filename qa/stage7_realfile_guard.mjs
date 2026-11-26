// 7단계 실제 명단 안전장치 확인 (qa-reviewer). 실행: node qa/stage7_realfile_guard.mjs
// - employee_list.md 내용은 메모리 안에서만 비교하고 화면에는 건수·불리언·요약 건수 줄만 출력한다(파일·로그에 이름·이메일 미저장).
// - (1) dev 모드 `npm run seed -- employee_list.md`(DB_PATH = qa/out 임시 DB) → NON_VIRTUAL 거부, 종료코드 1, 임시 DB 해시 불변, 출력에 이름·이메일 없음
//   (1b) DB_PATH가 없는 경로일 때도 거부하고 DB 파일을 만들지 않음
// - (2) `npm run import:check -- employee_list.md`(DB_PATH = 존재하지 않는 경로) → 요약 3줄(팀별·별칭·같은 이름)에 이름 없음, DB 파일 생성 안 함
// - (3) dev 서버 SEED_FILE=employee_list.md + 빈 DB → 자동 시드 거부(NON_VIRTUAL_ROSTER 경고), 계정 0
// - data/app.db는 열지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, OUT, rmDb, startServer, raw } from './lib.mjs';
import { cleanProcessEnv } from './stage7_lib.mjs';

cleanProcessEnv();
const REAL = path.join(ROOT, 'employee_list.md');
if (!fs.existsSync(REAL)) { console.log('employee_list.md 없음 — 미검증'); process.exit(0); }
const sha = (p) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : 'none');
const realBefore = sha(REAL);
const text = fs.readFileSync(REAL, 'utf8');
const emails = [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])];
const domains = [...new Set(emails.map((e) => e.split('@')[1].toLowerCase()))];
const names = [];
for (const line of text.split(/\r?\n/)) {
  if (!line.trim().startsWith('|')) continue;
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 2 && /@/.test(cells[1])) names.push(cells[0]);
}
const leaks = (out) => ({
  email: emails.filter((e) => out.toLowerCase().includes(e.toLowerCase())).length,
  local: emails.filter((e) => out.includes(e.split('@')[0])).length,
  domain: domains.filter((d) => out.toLowerCase().includes(d)).length,
  name: names.filter((n) => out.includes(n)).length,
});
const zero = (l) => l.email + l.local + l.domain + l.name === 0;
const run = (args, env) => { const r = spawnSync('npm', args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', shell: true }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };

const result = { rowsInFile: names.length };
// (1) seed 거부 — 기존 임시 DB(가상 계정 시드) 해시 불변
const DB = path.join(OUT, 's7_seedguard.db'); rmDb(DB);
{ const s = await startServer({ HOST: '127.0.0.1', DB_PATH: DB, AUTH_MODE: 'dev', PORT: '3540' }); await s.stop(); }
const h0 = ['', '-wal', '-shm'].map((x) => sha(DB + x));
const s1 = run(['run', 'seed', '--', 'employee_list.md'], { DB_PATH: DB });
const h1 = ['', '-wal', '-shm'].map((x) => sha(DB + x));
const l1 = leaks(s1.out);
result.seed = { exitCode: s1.code, nonVirtualRejected: /가상 계정\(@example\.com\)이 아닌 행 \d+건/.test(s1.out), rejectedRows: Number((s1.out.match(/아닌 행 (\d+)건/) || [])[1]), dbHashUnchanged: JSON.stringify(h0) === JSON.stringify(h1), leaks: l1 };
// (1b) DB 파일 없음
const DBX = path.join(OUT, 's7_seedguard_none.db'); rmDb(DBX);
const s1b = run(['run', 'seed', '--', 'employee_list.md'], { DB_PATH: DBX });
result.seedNoDb = { exitCode: s1b.code, dbCreated: fs.existsSync(DBX), leaks: leaks(s1b.out) };
// (2) import:check, DB 없음
const DBN = path.join(OUT, 's7_nonexistent_dir', 'none.db');
const s2 = run(['run', 'import:check', '--', 'employee_list.md'], { DB_PATH: DBN });
const l2 = leaks(s2.out);
const lines = s2.out.split(/\r?\n/);
const pick = (re) => lines.find((l) => re.test(l)) || '';
result.importCheck = {
  exitCode: s2.code, dbCreated: fs.existsSync(DBN), leaks: l2, outputHasAtSign: s2.out.includes('@'),
  summary: zero(l2) ? [pick(/^데이터 행/), pick(/^유효 행 역할별/), pick(/^사용 여부 열/), pick(/^유효 행 팀별/), pick(/^별칭 매핑/), pick(/^같은 이름/), pick(/^중지 예정/), pick(/^결과/)] : ['(누출 발견: 요약 생략)'],
};
// (3) SEED_FILE 자동 시드 거부
const DB3 = path.join(OUT, 's7_seedfile_guard.db'); rmDb(DB3);
let log3 = ''; let accounts = null;
try { const s = await startServer({ HOST: '127.0.0.1', DB_PATH: DB3, AUTH_MODE: 'dev', PORT: '3541', SEED_FILE: REAL }); accounts = (await raw(s.base, 'GET', '/api/dev/accounts')).json?.length ?? null; log3 = s.log; await s.stop(); } catch (e) { log3 = String(e.message); }
result.seedFile = { warned: /NON_VIRTUAL_ROSTER/.test(log3), accounts, leaks: leaks(log3) };
result.realFileUnchanged = realBefore === sha(REAL);
console.log(JSON.stringify(result, null, 2));
for (const p of [DB, DBX, DB3]) rmDb(p);
