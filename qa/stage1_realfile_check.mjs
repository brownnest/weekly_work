// 실제 명단에 대한 import:check가 DB를 바꾸지 않고 이름·이메일을 출력하지 않는지 확인 (qa-reviewer).
// 실제 파일 내용은 메모리에서만 비교하고, 화면에는 건수·불리언만 출력한다. 파일·로그에 저장하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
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
for (const line of text.split(/\r?\n/)) {
  if (!line.trim().startsWith('|')) continue;
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 2 && /@/.test(cells[1])) names.push(cells[0]);
}
const leakEmail = emails.filter((e) => out.toLowerCase().includes(e.toLowerCase())).length;
const leakLocal = emails.filter((e) => out.includes(e.split('@')[0])).length;
const leakDomain = domains.filter((d) => out.toLowerCase().includes(d)).length;
const leakName = names.filter((n) => out.includes(n)).length;
const after = dbFiles.map(sha);

// 출력 중 건수 줄만 (실명·이메일 없음 확인 후)
const summary = out.split('\n').filter((l) => /데이터 행|역할별|사용 여부 열|DB 반영|결과|UNKNOWN_TEAM|오류 유형/.test(l))
  .map((l) => l.replace(/\[.*\]/, '[행번호 생략]'));
console.log(JSON.stringify({
  exitCode: r.status,
  emailsInFile: emails.length, namesInFile: names.length, domainsInFile: domains.length,
  leakEmail, leakLocal, leakDomain, leakName,
  appDbUnchanged: JSON.stringify(before) === JSON.stringify(after),
  realFileUnchanged: realBefore === sha(REAL),
  outputHasAt: out.includes('@'),
  summary: leakEmail + leakName + leakLocal + leakDomain === 0 ? summary : ['(누출 발견: 요약 생략)'],
}, null, 2));
