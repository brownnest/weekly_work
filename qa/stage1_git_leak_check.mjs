// 커밋 대상(추적 + 미추적·비무시) 파일과 Git 이력에 실제 명단의 이메일 도메인·이메일·실명이 있는지 건수만 출력 (qa-reviewer).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './lib.mjs';

const REAL = path.join(ROOT, 'employee_list.md');
if (!fs.existsSync(REAL)) { console.log('employee_list.md 없음 — 미검증'); process.exit(0); }
const text = fs.readFileSync(REAL, 'utf8');
const emails = [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [])].map((e) => e.toLowerCase());
const domains = [...new Set(emails.map((e) => e.split('@')[1]))];
const names = [];
for (const line of text.split(/\r?\n/)) {
  if (!line.trim().startsWith('|')) continue;
  const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 2 && /@/.test(cells[1])) names.push(cells[0]);
}
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
const files = [...new Set([...git('ls-files', '-z').split('\0'), ...git('ls-files', '-z', '--others', '--exclude-standard').split('\0')])]
  .filter((f) => f && fs.existsSync(path.join(ROOT, f)) && f !== 'qa/stage1_git_leak_check.mjs');
let hitDomain = 0, hitEmail = 0, hitName = 0; const hitFiles = new Set(); let binary = [];
for (const f of files) {
  const buf = fs.readFileSync(path.join(ROOT, f));
  if (buf.includes(0)) { binary.push(f); continue; }
  const s = buf.toString('utf8'); const sl = s.toLowerCase();
  const d = domains.filter((x) => sl.includes(x)).length; const e = emails.filter((x) => sl.includes(x)).length; const n = names.filter((x) => s.includes(x)).length;
  if (d + e + n) hitFiles.add(f);
  hitDomain += d; hitEmail += e; hitName += n;
}
// Git 이력(모든 커밋의 diff)
const hist = git('log', '--all', '-p', '--no-color');
const histL = hist.toLowerCase();
const h = { domain: domains.filter((x) => histL.includes(x)).length, email: emails.filter((x) => histL.includes(x)).length, name: names.filter((x) => hist.includes(x)).length };
console.log(JSON.stringify({
  scannedFiles: files.length, binaryFilesSkipped: binary.length, binaryFiles: binary,
  candidateFiles: { domainHits: hitDomain, emailHits: hitEmail, nameHits: hitName, filesWithHits: hitFiles.size, files: [...hitFiles] },
  gitHistory: h,
}, null, 2));
