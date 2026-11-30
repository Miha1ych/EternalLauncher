// The pre-push check (scripts/prepush-scan.js). Catches silent breakage of the last line of defence before a secret goes public: a rule
// that stopped matching (the push goes through with a key in it), the outgoing range computed wrong (a new branch with zero remote sha,
// commits checked twice or not at all), the allow list or the marker letting through more than it names, a clean push stopped.
// The fake secrets are built from pieces at run time, so this file itself passes the check (the last test makes sure of it).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const scan = require('../../scripts/prepush-scan');

const ROOT = path.resolve(__dirname, '..', '..');
const cat = (...parts) => parts.join('');

const FAKE = {
  'private-key': cat('-----BEGIN', ' OPENSSH PRIVATE', ' KEY-----'),
  'raw-key': cat('const secret', `Key = '${'A'.repeat(43)}=';`),
  'github-token': cat('token is g', 'hp_', 'a1B2'.repeat(9)),
  'curseforge-key': cat('apiKey: "$2a', '$10$', 'abcD'.repeat(13), 'x"'),
  'discord-token': cat('M', 'a'.repeat(23), '.', 'b'.repeat(6), '.', 'c'.repeat(27)),
  'discord-webhook': cat('https://discord.com/api/', 'webhooks/123456/', 'z'.repeat(30)),
  'password-literal': cat("const opts = { pass", "word: '", 'Qw3rty', "Secret9' };"),
  'url-credentials': cat('git clone https://', 'ivan', ':', 'S3cretPw', '@example.com/repo.git'),
  'personal-path': cat('C:', '\\Users\\', 'ivan', '\\Desktop\\x.txt'),
  'signing-key-path': cat('set ETERNAL_UPDATE', '_KEY=', 'C:\\keys\\update.pem'),
};

test('every rule catches its kind of secret, and the finding is masked', () => {
  for (const [rule, line] of Object.entries(FAKE)) {
    const found = scan.scanLine(line, 'notes.md').map((f) => f.rule);
    assert.ok(found.includes(rule), `${rule} not caught in ${scan.mask(line)}`);
  }
  assert.ok(scan.scanLine(cat('API', '_KEY=', 'abcdef123456'), 'app.env').some((f) => f.rule === 'password-assignment'));
  assert.equal(scan.mask('abcdefgh'), 'abcd***');
});

test('ordinary code, placeholders, public keys and hashes pass', () => {
  const clean = [
    'const token = account.minecraftAccessToken;',
    "password: '',",
    cat('const user = { pass', "word: '<пароль>' };"),
    cat('accessToken: `new-', '${account.id}`'),
    cat('C:', '\\Users\\', '<имя>\\AppData'),
    cat('C:', '\\Users\\', '%USERNAME%\\AppData'),
    cat("const RELEASE_KEYS = ['", 'M'.repeat(43), "='];"),
    cat('"integrity": "sha512-', 'X8KEy'.repeat(17), 'a=="'),
    cat('const publicKey = "', 'B'.repeat(43), '=";'),
    "console.error('Не задана переменная окружения ETERNAL_UPDATE_KEY: путь к файлу');",
    cat('https://', 'example.com/path'),
  ];
  for (const line of clean) assert.deepEqual(scan.scanLine(line, 'x.js'), [], `false alarm on ${line}`);
  // KEY=value outside code is a setting; in code the right side is an expression
  assert.deepEqual(scan.scanLine(cat('const api', '_key = getKey();'), 'x.js'), []);
});

test('the same-line marker needs a reason', () => {
  assert.deepEqual(scan.scanLine(`${FAKE['password-literal']} // prepush-allow: test fixture`, 'x.js'), []);
  assert.ok(scan.scanLine(`${FAKE['password-literal']} // prepush-allow:`, 'x.js').length > 0);
});

test('file names: keys, env files, launcher data, logs and dumps', () => {
  for (const f of ['.env', 'cfg/.env.local', 'update.pem', 'a/b.key', 'cert.p12', 'x.pfx', 'id_rsa', 'id_ed25519.pub',
    'my-private-notes.txt', 'launcher-config.json', 'settings.json', 'launcher.log', 'launch-1.cpuprofile', 'heap.hprof']) {
    assert.ok(scan.scanFileName(f).length > 0, `not caught: ${f}`);
  }
  for (const f of ['src/App.jsx', 'docs/howto/git.md', 'electron/updatePublicKey.js', 'package.json']) {
    assert.deepEqual(scan.scanFileName(f), [], `false alarm: ${f}`);
  }
});

test('allow list: path glob + rule + reason; a line without a reason is an error', () => {
  const allow = scan.parseAllow('# c\nsrc/assets/** | large-file | our assets\nscripts/x.js | * | test\nbad.js | password-literal\n');
  assert.equal(allow.rules.length, 2);
  assert.equal(allow.errors.length, 1);
  assert.ok(scan.globToRe('src/assets/**').test('src/assets/servers/a.mp4'));
  assert.ok(!scan.globToRe('src/assets/**').test('src/other/a.mp4'));
  assert.ok(scan.globToRe('build/agent/*.jar').test('build/agent/x.jar'));
  assert.ok(!scan.globToRe('build/agent/*.jar').test('build/agent/sub/x.jar'));
});

test('pre-push stdin -> ranges: a new branch (zero remote sha) is «not on any remote», a deleted ref pushes nothing', () => {
  const z = '0'.repeat(40);
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  assert.deepEqual(scan.rangesFromStdin(`refs/heads/x ${a} refs/heads/x ${z}\nrefs/heads/y ${a} refs/heads/y ${b}\n(delete) ${z} refs/heads/old ${b}\n`), [
    [a, '--not', '--remotes'],
    [`${b}..${a}`],
  ]);
});

// ---------- a real throwaway repository ----------

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-prepush-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', '1+test@users.noreply.github.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  const commit = (files, message, email) => {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
      git('add', '--', name);
    }
    const env = email ? ['-c', `user.email=${email}`] : [];
    execFileSync('git', [...env, 'commit', '-q', '-m', message], { cwd: dir, stdio: 'ignore' });
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit };
}

test('a real push range: findings with file:line, masked; earlier pushed commits are not looked at; warnings do not stop', () => {
  const r = repo();
  try {
    const c1 = r.commit({ 'old.md': `${FAKE['github-token']}\n` }, 'already pushed (pretend)');
    const c2 = r.commit({ 'a.txt': `line one\n${FAKE['url-credentials']}\n`, '.env': 'X=1\n' }, 'new', 'ivan@example.com');
    const res = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText: `refs/heads/main ${c2} refs/heads/main ${c1}\n` });
    assert.equal(res.code, 1);
    assert.match(res.text, /СТОП a\.txt:2 .*логин и пароль в адресе.*: S3cr\*\*\*/);
    assert.match(res.text, /СТОП \.env .*файл окружения/);
    assert.doesNotMatch(res.text, /old\.md/, 'commits the remote already has are not this push');
    assert.doesNotMatch(res.text, /S3cretPw/, 'the value itself must not be printed');
    assert.match(res.text, /Предупреждение .*ivan@example\.com/);

    // A new branch (zero remote sha, no remotes at all): every commit goes out, the older one too.
    const all = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText: `refs/heads/main ${c2} refs/heads/main ${'0'.repeat(40)}\n` });
    assert.match(all.text, /old\.md:1 .*токен GitHub/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a real push range: a clean push passes, the allow list and a big file', () => {
  const r = repo();
  try {
    const c1 = r.commit({ 'README.md': 'hello\n' }, 'start');
    const c2 = r.commit({ 'src/app.js': 'const token = account.minecraftAccessToken;\n' }, 'clean');
    const clean = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText: `refs/heads/main ${c2} refs/heads/main ${c1}\n` });
    assert.equal(clean.code, 0, clean.text);
    assert.doesNotMatch(clean.text, /Предупреждение/);

    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
    const c3 = r.commit({ 'src/assets/video.bin': big, 'media/huge.bin': big, 'scripts/seed.js': `${FAKE['password-literal']}\n` }, 'big');
    const stdinText = `refs/heads/main ${c3} refs/heads/main ${c2}\n`;
    const before = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText });
    assert.match(before.text, /src\/assets\/video\.bin .*больше 5 МБ/);
    assert.match(before.text, /scripts\/seed\.js:1 /);

    fs.writeFileSync(path.join(r.dir, '.prepush-allow'), 'src/assets/** | large-file | our assets\nscripts/seed.js | password-literal | local fixture\n');
    const after = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText });
    assert.equal(after.code, 1, 'media/huge.bin is not allowed');
    assert.doesNotMatch(after.text, /src\/assets\/video\.bin|scripts\/seed\.js/);
    assert.match(after.text, /media\/huge\.bin/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a merge commit is checked: a secret written while resolving a conflict is caught; one brought from the branch is reported once', () => {
  const r = repo();
  try {
    r.commit({ 'conf.txt': 'value=1\n' }, 'start');
    r.git('checkout', '-q', '-b', 'review');
    r.commit({ 'conf.txt': 'value=2\n', 'notes.md': `${FAKE['github-token']}\n` }, 'review side');
    r.git('checkout', '-q', 'main');
    const base = r.commit({ 'conf.txt': 'value=3\n' }, 'main side');
    try { r.git('merge', '-q', 'review'); } catch { /* the conflict is the point */ }
    fs.writeFileSync(path.join(r.dir, 'conf.txt'), `value=4\n${FAKE['url-credentials']}\n`);
    r.git('add', '--', 'conf.txt');
    execFileSync('git', ['commit', '-q', '--no-edit'], { cwd: r.dir, stdio: 'ignore' });
    const merge = r.git('rev-parse', 'HEAD');
    assert.equal(r.git('rev-list', '--parents', '-n', '1', merge).split(' ').length, 3, 'the test needs a real merge commit');

    const res = scan.run({ git: scan.runGit(r.dir), root: r.dir, stdinText: `refs/heads/main ${merge} refs/heads/main ${base}\n` });
    assert.equal(res.code, 1);
    assert.match(res.text, new RegExp(`СТОП conf\\.txt:2 \\(${merge.slice(0, 8)}\\): логин и пароль в адресе`), res.text);
    assert.equal(res.text.match(/notes\.md:1 /g)?.length, 1, `the token from the branch must be reported once:\n${res.text}`);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

const isGitClone = (() => { try { execFileSync('git', ['rev-parse', '--verify', 'main'], { cwd: ROOT, stdio: 'ignore' }); return true; } catch { return false; } })();

test('the whole history of main passes (or is explained in .prepush-allow)', { skip: !isGitClone && 'not a git clone with main' }, () => {
  const res = scan.run({ git: scan.runGit(ROOT), root: ROOT, range: ['main'] });
  assert.equal(res.code, 0, res.text);
});

test('the check\'s own files pass the check', () => {
  for (const rel of ['test/mc/prepushScan.test.js', 'scripts/prepush-scan.js', 'docs/howto/git.md', '.prepush-allow']) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) continue;
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      assert.deepEqual(scan.scanLine(line, rel), [], `${rel}:${i + 1} would stop a push`);
    });
  }
});
