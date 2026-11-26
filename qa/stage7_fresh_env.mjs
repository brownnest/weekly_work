// 7단계 X-07 새 환경 재현 확인 (qa-reviewer). 사용: node qa/stage7_fresh_env.mjs <Git 대상 파일만 복사하고 npm ci를 마친 폴더>
// - 그 폴더의 server/index.js(= npm start 스크립트)를 PORT 3560으로 띄워 README 절차대로 확인: 빈 DB 생성·schema_version 8·가상 계정 11명(활성 10·중지 1)
//   시드, 역할별 dev 로그인과 /api/me, 중지 계정 403, FAKE_NOW 기동, db:reset·db:migrate·seed 명령 동작.
// - 결과 qa/out/s7_fresh_results.json
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Results, startServer, raw, tokenFrom } from './lib.mjs';
import { cleanProcessEnv, DQ } from './stage7_lib.mjs';

cleanProcessEnv();
const DIR = path.resolve(process.argv[2] || '');
if (!fs.existsSync(path.join(DIR, 'server', 'index.js'))) { console.log('폴더 없음'); process.exit(2); }
const R = new Results();
const DBF = path.join(DIR, 'data', 'app.db');
const npm = (args, env = {}) => { const r = spawnSync('npm', args, { cwd: DIR, env: { ...process.env, ...env }, encoding: 'utf8', shell: true, timeout: 60000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const q1 = (sql) => { const d = new DatabaseSync(DBF, { readOnly: true }); try { return d.prepare(sql).all(); } finally { d.close(); } };
try {
  R.check('X-07#1', '복사본에 실제 명단·dev DB·node_modules 전 상태 확인(employee_list.md 없음, data/app.db 없음)', !fs.existsSync(path.join(DIR, 'employee_list.md')) && !fs.existsSync(DBF), '');
  let s = await startServer({ PORT: '3560' }, DIR);
  const h = await raw(s.base, 'GET', '/api/health');
  const acc = (await raw(s.base, 'GET', '/api/dev/accounts')).json;
  const ver = q1("SELECT value FROM schema_meta WHERE key='schema_version'")[0]?.value;
  R.check('X-07#2', `npm start(PORT 3560) → 기동, /api/health 200, data/app.db 생성·schema_version 8, 가상 계정 11명(활성 10·중지 1)`, h.status === 200 && fs.existsSync(DBF) && String(ver) === '8' && acc.length === 11 && acc.filter((a) => a.is_active === false || a.is_active === 0).length === 1, DQ({ h: h.status, ver, n: acc.length, log: s.log.split('\n').filter((l) => /seed|listening|schema/i.test(l)).slice(0, 3) }));
  const me = [];
  for (const em of ['fin.member', 'fin.leader', 'cfo']) {
    const a = acc.find((x) => x.email.startsWith(em + '@'));
    const lr = await raw(s.base, 'POST', '/api/dev/login', { body: { user_id: a.user_id } });
    const m = await raw(s.base, 'GET', '/api/me', { headers: { cookie: `ww_session=${tokenFrom(lr.setCookies)}` } });
    me.push(`${m.json?.display_name}/${m.json?.org_label ?? m.json?.team_name}/${m.json?.role_label ?? m.json?.role}`);
  }
  const st = await raw(s.base, 'POST', '/api/dev/login', { body: { user_id: acc.find((x) => x.email.startsWith('stopped.member@')).user_id } });
  const html = await raw(s.base, 'GET', '/');
  R.check('X-07#3', '역할별 로그인 → /api/me 이름·소속·역할, 중지 계정 403 ACCOUNT_INACTIVE, 화면(/) 200', me.length === 3 && me.every((x) => !/undefined/.test(x)) && st.status === 403 && st.json?.error?.code === 'ACCOUNT_INACTIVE' && html.status === 200, DQ(me));
  await s.stop();
  s = await startServer({ PORT: '3560', FAKE_NOW: '2026-11-28T10:00:00+09:00' }, DIR);
  const lr = await raw(s.base, 'POST', '/api/dev/login', { body: { user_id: 1 } });
  const wk = await raw(s.base, 'GET', '/api/weeks/current', { headers: { cookie: `ww_session=${tokenFrom(lr.setCookies)}` } });
  await s.stop();
  R.check('X-07#5', 'FAKE_NOW=2026-11-28T10:00+09:00 기동 → 기본 주차 2026-11-27 보고', /2026-11-27/.test(wk.text), wk.text.slice(0, 120));
  const before = q1('SELECT COUNT(*) n FROM users')[0].n;
  const mg = npm(['run', 'db:migrate']);
  const rs = npm(['run', 'db:reset']);
  const after = q1('SELECT COUNT(*) n FROM users')[0].n;
  const sd = npm(['run', 'seed']);
  R.check('X-07#5', 'db:migrate(이미 v8, 종료 0) → db:reset(삭제 후 재생성·11명 재시드, 종료 0) → seed(가상 명단 재반영, 동일 11, 종료 0)', mg.code === 0 && rs.code === 0 && after === 11 && before === 11 && sd.code === 0 && /동일 11/.test(sd.out), DQ({ mg: mg.out.split('\n').filter((l) => l.trim() && !l.startsWith('>')).slice(-1), rs: rs.out.split('\n').filter((l) => l.trim() && !l.startsWith('>')).slice(-2), sd: sd.out.split('\n').find((l) => /DB 반영/.test(l)) }));
} catch (e) {
  R.check('실행', '예외 없이 완료', false, String(e.stack || e).slice(0, 600));
} finally {
  R.save('s7_fresh_results.json');
}
