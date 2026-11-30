// downloadAll runs thousands of files through a few workers that pause/resume with the install switch: a worker that wakes up after a
// pause must not take a task past the end (the install died with a TypeError), and two tasks for one file must not race on one temp
// file. fileNeedsDownload decides what is fetched again: a 0-byte leftover without a hash must not count as "already there".
// No network here: files are either on disk or served by a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { downloadAll, fileNeedsDownload } = require('../../electron/mc/download');
const { _test: { stacks } } = require('../../electron/mc/netFetch');
require('electron').app.isReady = () => false;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-dl-'));
}

function presentTasks(dir, n) {
  return Array.from({ length: n }, (_, i) => {
    const dest = path.join(dir, `f${i}.bin`);
    fs.writeFileSync(dest, `file ${i}`);
    return { url: 'https://example.invalid/x', dest, label: `f${i}` };
  });
}

// gate() lets the first `free` calls through at once, then holds every caller until `held` of them wait, and releases them together:
// the moment a pause ends, with more workers waiting than tasks left.
function heldControl(free, held) {
  let calls = 0;
  let release;
  const wall = new Promise((r) => { release = r; });
  let waiting = 0;
  return {
    cancelled: false,
    signal: undefined,
    gate() {
      calls += 1;
      if (calls <= free) return Promise.resolve();
      waiting += 1;
      if (waiting === held) setImmediate(release);
      return wall;
    },
  };
}

test('workers released from a pause do not take a task past the end', async () => {
  const dir = tmpDir();
  const tasks = presentTasks(dir, 3);
  const labels = [];
  // 2 workers take f0, f1 freely; both come back to the gate while one task (f2) is left, and are let through together
  await downloadAll(tasks, { concurrency: 2, control: heldControl(2, 2), onProgress: (p) => labels.push(p.label) });
  assert.deepEqual(labels.sort(), ['f0', 'f1', 'f2']);
});

test('two tasks for the same file are one download', async () => {
  const dir = tmpDir();
  const [t] = presentTasks(dir, 1);
  const totals = [];
  await downloadAll([t, { ...t, label: 'again' }], { concurrency: 4, onProgress: (p) => totals.push(p.total) });
  assert.deepEqual(totals, [1]);
});

test('an empty file with no hash or size is downloaded again', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'empty.jar');
  fs.writeFileSync(f, '');
  assert.equal(await fileNeedsDownload(f), true);
  const g = path.join(dir, 'full.jar');
  fs.writeFileSync(g, 'x');
  assert.equal(await fileNeedsDownload(g), false);
});

test('any of several accepted checksums is enough', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'a.jar');
  fs.writeFileSync(f, 'abc');
  const sha1Abc = 'a9993e364706816aba3e25717850c26c9cd0d89d';
  assert.equal(await fileNeedsDownload(f, undefined, ['0'.repeat(40), sha1Abc]), false);
  assert.equal(await fileNeedsDownload(f, undefined, ['0'.repeat(40)]), true);
});

test('md5 from the pack is checked on a file already there', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'm.zip');
  fs.writeFileSync(f, 'abc');
  assert.equal(await fileNeedsDownload(f, undefined, undefined, '900150983cd24fb0d6963f7d28e17f72'), false);
  assert.equal(await fileNeedsDownload(f, undefined, undefined, 'ffffffffffffffffffffffffffffffff'), true);
});

function speedUpDownloadTimers(t) {
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    const ms = delay === 30_000 ? 10 : [500, 1500, 3000].includes(delay) ? 0 : delay;
    return realSetTimeout(callback, ms, ...args);
  });
}

// Catches a download staying at 48/49 when a response starts and then stops sending bytes.
test('an idle library stream is cancelled and only that file is retried', { timeout: 2000 }, async (t) => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  speedUpDownloadTimers(t);
  const url = 'https://example.invalid/slow.jar';
  const label = 'slow.jar';
  const dest = path.join(dir, label);
  let attempts = 0;
  let cancelled = 0;
  t.mock.method(stacks, 'node', async (requestedUrl) => {
    assert.equal(requestedUrl, url);
    attempts++;
    if (attempts === 2) return new Response('ok');
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from('o')); },
      cancel() { cancelled++; },
    }));
  });
  const progress = [];
  await downloadAll([...presentTasks(dir, 48), { url, label, dest, size: 2 }], {
    concurrency: 10,
    onProgress: (p) => progress.push(p),
  });
  assert.equal(attempts, 2);
  assert.equal(cancelled, 1);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'ok');
  assert.equal(fs.readdirSync(dir).some((file) => file.endsWith('.part')), false);
  assert.deepEqual(progress.at(-1), { completed: 49, total: 49, label });
});

// Catches repeated stalls leaving a partial jar or an error that cannot identify the download.
test('exhausted idle retries report the library and the host', { timeout: 2000 }, async (t) => {
  const dir = tmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  speedUpDownloadTimers(t);
  const task = {
    url: 'https://example.invalid/slow.jar',
    label: 'group/slow.jar',
    dest: path.join(dir, 'slow.jar'),
  };
  const fetch = t.mock.method(stacks, 'node', async () => new Response(new ReadableStream()));
  await assert.rejects(downloadAll([task]), /group\/slow\.jar.*example\.invalid.*30 секунд/);
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(fs.readdirSync(dir), []);
});

// downloadChecked (pinned files: Horizon, authlib-injector, the HardMine starter) follows redirects. A redirect that lands on plain http
// must be refused before the body is read, even when the bytes would match: on http the answer can be read and swapped on the way.
test('downloadChecked refuses a redirect to http before reading the body, and keeps an https one', async (t) => {
  const { downloadChecked } = require('../../electron/mc/download');
  const dir = tmpDir();
  const bytes = Buffer.from('pinned test bytes');
  const sha = require('crypto').createHash('sha256').update(bytes).digest('hex');
  let landed = 'http://plain.invalid/file.bin';
  let bodyRead = false;
  t.mock.method(globalThis, 'fetch', async () => {
    const body = new ReadableStream({ pull(c) { bodyRead = true; c.enqueue(new Uint8Array(bytes)); c.close(); } }, { highWaterMark: 0 });
    const res = new Response(body);
    Object.defineProperty(res, 'url', { value: landed });
    return res;
  });
  const dest = path.join(dir, 'file.bin');
  await assert.rejects(downloadChecked('https://example.invalid/file.bin', dest, sha), /https/);
  assert.equal(bodyRead, false, 'the body must not be read from an http answer');
  assert.deepEqual(fs.readdirSync(dir), []);

  landed = 'https://cdn.example.invalid/file.bin';
  await downloadChecked('https://example.invalid/file.bin', dest, sha);
  assert.deepEqual(fs.readFileSync(dest), bytes);
});
