// «Мой сервер» -> «Играть» (electron/mc/hardmine.js, hardmineStarter.js): HardMine's ordinary starter is fetched from the mirrors in
// order, trusted only by its Authenticode signature (checked on the download and again before every start), kept while the mirror says
// it is the same version, and started with the partner mark and the nick in its environment.
// Catches silent breakage: a file failing its signature being started or kept, a changed file on disk not re-checked, an updated
// starter on the site never fetched (or fetched on every start), no start while offline with a good copy, a nick that is not a nick
// passed on, the state of a running «Играть» lost for a page opened again, a disk problem reported as «check the internet».
// NEVER a real program here: spawn and the signature check (PowerShell) are fakes; every file is a dummy in the test folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { app } = require('electron');
const hardmine = require('../../electron/mc/hardmine');

const GOOD = Buffer.from('not a real program: a starter signed by HardMine');
const GOOD2 = Buffer.from('not a real program: the NEXT starter signed by HardMine, longer');
const BAD = Buffer.from('not a real program: swapped bytes, no signature!');
const MIRRORS = ['https://mirror-1.invalid/HardMine.exe', 'https://mirror-2.invalid/HardMine.exe'];
const starter = {
  name: 'HardMine.exe', urls: MIRRORS, signer: 'Test Org', maxBytes: 1024,
};
const NETWORK_TEXT = /Не удалось загрузить игру с серверов HardMine/;
const VERIFY_TEXT = 'Не удалось проверить файлы игры HardMine';

// mirrors: { [url]: { body, etag, lastModified } | undefined (503) | 'down' (network error) }
function fixture(t, mirrors) {
  const dir = path.join(app.getPath('userData'), 'servers', crypto.randomUUID());
  const calls = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(`${method} ${url}`);
    const m = f.mirrors[String(url)];
    if (m === 'down') throw new TypeError('fetch failed');
    if (!m) return new Response(null, { status: 503 });
    const headers = { 'content-length': String(m.body.length) };
    if (m.etag) headers.etag = m.etag;
    if (m.lastModified) headers['last-modified'] = m.lastModified;
    return new Response(method === 'HEAD' ? null : m.body, { headers });
  });
  const spawned = [];
  const spawnImpl = (file, args, opts) => {
    spawned.push({ file, args, opts, bytes: fs.readFileSync(file) });
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit('spawn'));
    return child;
  };
  // The fake signature check: a file is «signed» when its bytes are one of the good builds.
  const checked = [];
  const checkImpl = async (file) => {
    checked.push(file);
    const bytes = fs.readFileSync(file);
    return bytes.equals(GOOD) || bytes.equals(GOOD2) ? { ok: true } : { ok: false, verdict: true, reason: 'signature NotSigned' };
  };
  const f = {
    dir, fetch, calls, spawned, spawnImpl, checkImpl, checked, mirrors, file: path.join(dir, starter.name),
  };
  f.play = (extra = {}) => hardmine.play({
    starter, dir, spawnImpl, checkImpl, ...extra,
  });
  f.gets = () => calls.filter((c) => c.startsWith('GET '));
  return f;
}

const launcherLog = () => {
  try { return fs.readFileSync(path.join(app.getPath('userData'), 'launcher.log'), 'utf8'); } catch { return ''; }
};

test('the first mirror is down: the starter comes from the second, its signature is checked, it starts with the mark and the nick', async (t) => {
  const f = fixture(t, { [MIRRORS[1]]: { body: GOOD, etag: '"a"' } });
  const states = [];
  const res = await f.play({ account: { name: 'Steve_01' }, onState: (s) => states.push(s) });
  assert.equal(res.ok, true);
  assert.deepEqual(f.calls, [`HEAD ${MIRRORS[0]}`, `HEAD ${MIRRORS[1]}`, `GET ${MIRRORS[1]}`], 'HEAD in order, GET from the one that answered');
  assert.deepEqual(fs.readFileSync(f.file), GOOD);
  assert.equal(f.spawned.length, 1);
  const [{ file, args, opts }] = f.spawned;
  assert.equal(file, f.file);
  assert.deepEqual(args, []);
  assert.equal(opts.detached, true);
  // A GUI program: there is no console to hide, and SW_HIDE would hide its first window (the starter's own error dialog included).
  assert.ok(!opts.windowsHide, 'windowsHide must not be set for the starter');
  assert.equal(opts.env.HARDMINE_PARTNER, 'eternal');
  assert.equal(opts.env.HARDMINE_NICK, 'Steve_01');
  assert.ok(f.checked.some((p) => p.endsWith('.part')), 'the download is checked before it takes the name');
  assert.equal(f.checked.at(-1), f.file, 'and the file is checked again right before the start');
  assert.ok(states.some((s) => s.busy && s.stage === 'download' && s.completed === GOOD.length));
  assert.ok(states.some((s) => s.busy && s.stage === 'starting'));
  assert.deepEqual(fs.readdirSync(f.dir).sort(), [starter.name, `${starter.name}.source.json`], 'no .part left behind');
});

test('a download that fails its signature on every mirror: nothing starts, nothing is kept', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: BAD, etag: '"x"' }, [MIRRORS[1]]: { body: BAD, etag: '"y"' } });
  const res = await f.play();
  assert.equal(res.ok, false);
  assert.equal(res.error, VERIFY_TEXT);
  assert.equal(f.spawned.length, 0);
  assert.deepEqual(fs.existsSync(f.dir) ? fs.readdirSync(f.dir) : [], []);
  assert.match(launcherLog(), /\[hardmine\].*EAUTHENTICODE/);
});

test('the check could not run (PowerShell timed out): this start is refused, the file stays, nothing is downloaded again', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  assert.equal((await f.play()).ok, true);
  for (const broken of [
    async () => ({ ok: false, failed: true, reason: 'check failed: ETIMEDOUT powershell timed out' }),
    async () => { throw new Error('powershell vanished'); },
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const res = await f.play({ checkImpl: broken });
    assert.equal(res.ok, false);
    assert.equal(res.error, VERIFY_TEXT);
    assert.deepEqual(fs.readFileSync(f.file), GOOD, 'a failed check says nothing about the file: it must stay');
  }
  assert.equal(f.spawned.length, 1);
  assert.equal(f.gets().length, 1, 'no download because of a broken check');
  assert.match(launcherLog(), /could not run, file kept.*timed out/);

  // A verdict is different: the file is removed and fetched again.
  fs.writeFileSync(f.file, BAD);
  assert.equal((await f.play()).ok, true);
  assert.equal(f.gets().length, 2);
  assert.match(launcherLog(), /signature refused, file removed/);
});

test('the same ETag from the other mirror keeps the copy; a download starts with the mirror that answered', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"same"' }, [MIRRORS[1]]: { body: GOOD, etag: '"same"' } });
  await f.play(); // saved: source = mirror 1
  f.mirrors[MIRRORS[0]] = 'down';
  assert.equal((await f.play()).ok, true);
  assert.equal(f.gets().length, 1, 'same ETag on mirror 2: no download');

  // A new build; mirror 1 answers 503 now: the download goes straight to mirror 2, which answered the HEAD.
  f.mirrors[MIRRORS[0]] = undefined;
  f.mirrors[MIRRORS[1]] = { body: GOOD2, etag: '"new"' };
  f.calls.length = 0;
  assert.equal((await f.play()).ok, true);
  assert.deepEqual(f.gets(), [`GET ${MIRRORS[1]}`]);
  assert.deepEqual(f.spawned.at(-1).bytes, GOOD2);
});

test('a copy on disk that fails its check before the start is removed and fetched again; one that keeps failing is refused', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  assert.equal((await f.play()).ok, true);
  fs.writeFileSync(f.file, BAD); // changed on disk; the mirror still says it is the same version
  assert.equal((await f.play()).ok, true);
  assert.deepEqual(f.spawned.at(-1).bytes, GOOD, 'the changed file must not be started');
  assert.equal(f.gets().length, 2);

  f.mirrors[MIRRORS[0]] = { body: BAD, etag: '"a"' }; // and now the mirror serves bad bytes too
  fs.writeFileSync(f.file, BAD);
  const res = await f.play();
  assert.equal(res.ok, false);
  assert.equal(res.error, VERIFY_TEXT);
  assert.equal(f.spawned.length, 2);
  assert.equal(fs.existsSync(f.file), false);
});

test('freshness: the same ETag keeps the copy, a new ETag or a new size downloads the new starter', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"v1"', lastModified: 'Mon, 23 Nov 2026 10:00:00 GMT' } });
  await f.play();
  await f.play();
  assert.equal(f.gets().length, 1, 'same version: no second download');
  assert.equal(f.calls.filter((c) => c.startsWith('HEAD ')).length, 2, 'one cheap HEAD per start');

  f.mirrors[MIRRORS[0]] = { body: GOOD2, etag: '"v2"', lastModified: 'Mon, 23 Nov 2026 10:00:00 GMT' };
  await f.play();
  assert.equal(f.gets().length, 2, 'a new ETag must bring the new file');
  assert.deepEqual(f.spawned.at(-1).bytes, GOOD2);

  f.mirrors[MIRRORS[0]] = { body: GOOD, etag: '"v2"', lastModified: 'Mon, 23 Nov 2026 10:00:00 GMT' }; // same ETag, other size
  await f.play();
  assert.equal(f.gets().length, 3, 'a new size must bring the new file');
  assert.deepEqual(f.spawned.at(-1).bytes, GOOD);
});

test('offline with a good copy on disk: it is checked and started without any download', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  await f.play();
  f.mirrors[MIRRORS[0]] = 'down';
  f.mirrors[MIRRORS[1]] = 'down';
  const res = await f.play();
  assert.equal(res.ok, true);
  assert.equal(f.gets().length, 1);
  assert.equal(f.spawned.length, 2);
  assert.equal(f.checked.at(-1), f.file);
});

test('the state lives in the main process: a page opened later sees the run going on and its result', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = f.checkImpl;
  const run = f.play({ checkImpl: async (file) => { await gate; return slow(file); } });
  await new Promise((r) => setTimeout(r, 20));
  const during = hardmine.getState();
  assert.equal(during.busy, true);
  release();
  await run;
  const after = hardmine.getState();
  assert.equal(after.busy, false);
  assert.equal(after.lastResult.ok, true);
  assert.ok(Math.abs(Date.now() - after.lastResult.at) < 5000);

  const g = fixture(t, {}); // every mirror 503, nothing on disk
  await g.play();
  const failed = hardmine.getState();
  assert.equal(failed.busy, false);
  assert.equal(failed.lastResult.ok, false);
  assert.match(failed.lastResult.error, NETWORK_TEXT);
});

test('.part files of the starter older than 10 minutes are removed before a download; fresh ones and other files stay', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  fs.mkdirSync(f.dir, { recursive: true });
  const old = path.join(f.dir, `${starter.name}.${crypto.randomUUID()}.part`);
  const fresh = path.join(f.dir, `${starter.name}.${crypto.randomUUID()}.part`);
  const other = path.join(f.dir, `Other.exe.${crypto.randomUUID()}.part`);
  for (const p of [old, fresh, other]) fs.writeFileSync(p, 'x');
  const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(old, elevenMinutesAgo, elevenMinutesAgo);
  fs.utimesSync(other, elevenMinutesAgo, elevenMinutesAgo);
  assert.equal((await f.play()).ok, true);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), [starter.name, `${starter.name}.source.json`, path.basename(fresh), path.basename(other)].sort());
});

test('a disk problem is not reported as «check the internet», and its cause goes to launcher.log', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  // The folder the starter goes to cannot be made: a plain file stands where it should be.
  fs.mkdirSync(path.dirname(f.dir), { recursive: true });
  fs.writeFileSync(f.dir, 'not a folder');
  const res = await f.play();
  assert.equal(res.ok, false);
  assert.equal(res.error, 'Не удалось сохранить файлы игры');
  assert.equal(f.spawned.length, 0);
  assert.match(launcherLog(), /\[hardmine\].*(EEXIST|ENOTDIR|ENOENT)/);
});

test('which text the player gets for which failure', () => {
  const err = (code) => Object.assign(new Error(`${code}: x`), { code });
  const fromMirrors = (...causes) => Object.assign(new Error(causes.map((c) => c.message).join('\n')), { causes });
  const fetchFailed = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  assert.equal(hardmine.downloadError(err('ENOSPC')), 'Недостаточно места на диске');
  assert.equal(hardmine.downloadError(fromMirrors(fetchFailed, err('ENOSPC'))), 'Недостаточно места на диске');
  assert.equal(hardmine.downloadError(fromMirrors(err('EPERM'), err('EPERM'))), 'Нет доступа к папке лаунчера');
  assert.equal(hardmine.downloadError(err('EACCES')), 'Нет доступа к папке лаунчера');
  assert.equal(hardmine.downloadError(err('EROFS')), 'Не удалось сохранить файлы игры');
  assert.equal(hardmine.downloadError(fromMirrors(fetchFailed, err('EAUTHENTICODE'))), VERIFY_TEXT);
  assert.match(hardmine.downloadError(fromMirrors(fetchFailed, new Error('Не удалось скачать (503): x'))), NETWORK_TEXT);
});

test('the program cannot be started (blocked, gone): an error for the player, not a crash', async (t) => {
  const f = fixture(t, { [MIRRORS[0]]: { body: GOOD, etag: '"a"' } });
  // Like Node when Windows refuses the file: only 'error', no 'spawn'.
  const failing = () => {
    const child = new EventEmitter();
    process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })));
    return child;
  };
  const res = await f.play({ spawnImpl: failing });
  assert.equal(res.ok, false);
  assert.match(res.error, /запустить/);
  assert.match(launcherLog(), /\[hardmine\].*EACCES/);
});

test('only a real nick is passed, and never one inherited from Eternal\'s own environment', () => {
  const base = { PATH: 'x', HARDMINE_NICK: 'Intruder', hardmine_nick: 'Intruder2' };
  for (const name of ['a', 'name with space', 'Ник', 'x'.repeat(17), '../x', null, undefined, 42]) {
    const env = hardmine.starterEnv({ name }, base);
    assert.equal(env.HARDMINE_PARTNER, 'eternal');
    assert.ok(!Object.keys(env).some((k) => k.toUpperCase() === 'HARDMINE_NICK'), `passed a nick for ${JSON.stringify(name)}`);
    assert.equal(env.PATH, 'x');
  }
  assert.equal(hardmine.starterEnv(null, base).HARDMINE_NICK, undefined);
  assert.equal(hardmine.starterEnv({ name: 'Ab' }, base).HARDMINE_NICK, 'Ab');
  assert.equal(hardmine.starterEnv({ name: 'Player_123456789' }, base).HARDMINE_NICK, 'Player_123456789');
});

test('freshness: a weak ETag from a compressing proxy is the same version as the strong one; a new ETag is not', () => {
  const { sameVersion } = require('../../electron/mc/hardmineStarter')._test;
  assert.equal(sameVersion({ etag: '"6adcfaec-40008"', size: 262152 }, { etag: 'W/"6adcfaec-40008"', size: 262152 }), true);
  assert.equal(sameVersion({ etag: 'W/"a"' }, { etag: '"a"' }), true);
  assert.equal(sameVersion({ etag: '"a"', size: 1 }, { etag: '"b"', size: 1 }), false);
});
