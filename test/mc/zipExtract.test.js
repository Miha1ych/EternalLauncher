// Modpack archives come from the internet. An entry named "../../x" or "C:/x" must never be
// written outside the instance folder (zip-slip), and a zip bomb must stop at the declared size.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const { collectOverrideJobs, entryData } = require('../../electron/mc/zipExtract');

function fakeZip(names) {
  return { getEntries: () => names.map((entryName) => ({ entryName, isDirectory: entryName.endsWith('/') })) };
}

const gameDir = path.join(os.tmpdir(), 'eternal-inst');

test('only entries under the prefix, mapped into the game folder', () => {
  const jobs = collectOverrideJobs(fakeZip(['overrides/config/a.cfg', 'manifest.json', 'overrides/', 'overrides/mods/b.jar']), ['overrides/'], gameDir);
  assert.deepEqual(jobs.map((j) => path.relative(gameDir, j.dest)).sort(), [path.join('config', 'a.cfg'), path.join('mods', 'b.jar')]);
});

test('entries escaping the instance folder are dropped', () => {
  const evil = [
    'overrides/../../evil.txt',
    'overrides/..\\..\\evil2.txt',
    'overrides/C:/Windows/evil3.txt',
    'overrides//abs/evil4.txt',
    'overrides/..',
  ];
  const jobs = collectOverrideJobs(fakeZip(evil), ['overrides/'], gameDir);
  for (const j of jobs) {
    assert.ok(j.dest.startsWith(path.resolve(gameDir) + path.sep), `escaped: ${j.dest}`);
  }
});

test('a folder whose name starts like the instance folder is not "inside" it', () => {
  const jobs = collectOverrideJobs(fakeZip(['overrides/../eternal-inst-other/x']), ['overrides/'], gameDir);
  assert.equal(jobs.length, 0);
});

test('later duplicates win', () => {
  const entries = [{ entryName: 'o/a', isDirectory: false, n: 1 }, { entryName: 'o\\a', isDirectory: false, n: 2 }];
  const jobs = collectOverrideJobs({ getEntries: () => entries }, ['o/'], gameDir);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].entry.n, 2);
});

// .mrpack spec: client-overrides/ replaces overrides/ for the same file, whatever order the zip lists them in.
test('a later prefix wins over an earlier one regardless of the order in the zip', () => {
  const entries = [
    { entryName: 'client-overrides/options.txt', isDirectory: false, n: 'client' },
    { entryName: 'overrides/options.txt', isDirectory: false, n: 'common' },
  ];
  const jobs = collectOverrideJobs({ getEntries: () => entries }, ['overrides/', 'client-overrides/'], gameDir);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].entry.n, 'client');
});

test('on Windows two names differing only in case are one file', { skip: process.platform !== 'win32' }, () => {
  const entries = [{ entryName: 'o/Config.cfg', isDirectory: false, n: 1 }, { entryName: 'o/config.cfg', isDirectory: false, n: 2 }];
  const jobs = collectOverrideJobs({ getEntries: () => entries }, ['o/'], gameDir);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].entry.n, 2);
});

test('entry inflating past its declared size is refused (zip bomb)', async () => {
  const zip = new AdmZip();
  zip.addFile('big.bin', Buffer.alloc(1024 * 1024));
  const entry = new AdmZip(zip.toBuffer()).getEntries()[0];
  entry.header.size = 100; // the header lies
  await assert.rejects(entryData(entry));
});

test('normal entry inflates to its content', async () => {
  const zip = new AdmZip();
  zip.addFile('a.txt', Buffer.from('hello '.repeat(1000)));
  const entry = new AdmZip(zip.toBuffer()).getEntries()[0];
  assert.equal((await entryData(entry)).toString(), 'hello '.repeat(1000));
});
