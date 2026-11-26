// 실제 명단(employee_list.md, Git 제외)에 대한 결정 반영 확인 (qa-reviewer). 실행: node qa/stage2_realfile_check.mjs
// - npm run import:check(읽기 전용)가 data/app.db·실제 파일을 바꾸지 않고 이름·이메일을 출력하지 않는지
// - 명단의 `경영기획팀` 행이 오류 없이 기획팀(team_id 1)으로 매핑되는지(메모리 안에서만 파싱)
// - 중지 예정 건수(data/app.db의 가상 계정 대비)
// 화면에는 건수·불리언만 출력한다. 실제 내용은 파일·로그에 저장하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ROOT } from './lib.mjs';

const REAL = path.join(ROOT, 'employee_list.md');
if (!fs.existsSync(REAL)) { console.log('employee_list.md 없음 — 미검증'); process.exit(0); }
const sha = (p) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : 'none');
const dbFiles = ['app.db', 'app.db-wal', 'app.db-shm'].map((f) => path.join(ROOT, 'data', f));
const before = dbFiles.map(sha);
const realBefore = sha(REAL);

const r = spawnSync('npm', ['run', 'import:check', '--', 'employee_list.md'], { cwd: ROOT, encoding: 'utf8', shell: true });
const out = (r.stdout || '') + (r.stderr || '');

const text = fs.readFileSync(REAL, 'utf8');
const emails = [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])];
const domains = [...new Set(emails.map((e) => e.split('@')[1].toLowerCase()))];
const names = [];
let aliasRowsInFile = 0;
for (const line of text.split(/\r?\n/)) {
  if (!line.trim().startsWith('|')) continue;
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 2 && /@/.test(cells[1])) { names.push(cells[0]); if (cells[2] === '경영기획팀') aliasRowsInFile++; }
}
// 메모리 안 파싱(DB 미사용): 별칭 행이 team_id 1로 매핑되는지
const require = createRequire(import.meta.url);
const { parseRoster } = require(path.join(ROOT, 'server', 'roster.js'));
const parsed = parseRoster(text);
const aliasEmails = new Set();
for (const line of text.split(/\r?\n/)) {
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 3 && /@/.test(cells[1]) && cells[2] === '경영기획팀') aliasEmails.add(cells[1].toLowerCase());
}
const aliasParsed = parsed.rows.filter((x) => aliasEmails.has(x.email.toLowerCase()));
const leakEmail = emails.filter((e) => out.toLowerCase().includes(e.toLowerCase())).length;
const leakLocal = emails.filter((e) => out.includes(e.split('@')[0])).length;
const leakDomain = domains.filter((d) => out.toLowerCase().includes(d)).length;
const leakName = names.filter((n) => out.includes(n)).length;
const after = dbFiles.map(sha);
const pick = (re) => (out.split('\n').find((l) => re.test(l)) || '').replace(/: user_id .*/, ': user_id (생략)');
console.log(JSON.stringify({
  exitCode: r.status,
  rowsInFile: names.length, aliasRowsInFile,
  parsedOk: parsed.ok, parsedErrors: parsed.errors.length, parsedValidRows: parsed.rows.length,
  aliasMappedToTeam1: aliasParsed.filter((x) => x.team_id === 1).length,
  aliasRolesLeader: aliasParsed.filter((x) => x.role === 'leader').length, aliasRolesMember: aliasParsed.filter((x) => x.role === 'member').length,
  allActive: parsed.rows.every((x) => x.is_active === 1),
  leakEmail, leakLocal, leakDomain, leakName, outputHasAt: out.includes('@'), outputHasAliasWord: out.includes('경영기획팀') ? 'yes(오류 라벨 문구일 수 있음)' : 'no',
  appDbUnchanged: JSON.stringify(before) === JSON.stringify(after),
  realFileUnchanged: realBefore === sha(REAL),
  summary: leakEmail + leakName + leakLocal + leakDomain === 0
    ? [pick(/데이터 행/), pick(/역할별/), pick(/사용 여부 열/), pick(/DB 반영/), pick(/중지 예정/), pick(/이미 중지/), pick(/^결과/)].filter(Boolean)
    : ['(누출 발견: 요약 생략)'],
}, null, 2));
