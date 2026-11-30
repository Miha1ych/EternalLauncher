// Local test environment: makes (or logs in) the test site account with an active Premium key; writes its site token to TOKEN_FILE.
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const base = `http://127.0.0.1:${process.env.PORT}`;
const user = { username: 'testplayer', password: 'Local-test-pass-12345-xyz' };
const j = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let d = null; try { d = await r.json(); } catch { /* */ } return { s: r.status, d }; };
(async () => {
  let r = await j('/api/auth/register', user);
  if (!r.d || !r.d.token) r = await j('/api/auth/login', user);
  if (!r.d || !r.d.token) { console.error('could not sign in the test site account', r.s, JSON.stringify(r.d)); process.exit(1); }
  const db = new DatabaseSync(process.env.DB_PATH);
  db.prepare('DELETE FROM keys WHERE key = ?').run('local-test-key');
  const now = new Date().toISOString();
  db.prepare("INSERT INTO keys (key, plan, created_at, activated_at, expires_at, owner_username) VALUES ('local-test-key','premium',?,?,?,'testplayer')").run(now, now, new Date(Date.now() + 30 * 864e5).toISOString());
  db.close();
  fs.writeFileSync(process.env.TOKEN_FILE, r.d.token);
  console.log('test site account ready: testplayer (Premium active)');
})();
