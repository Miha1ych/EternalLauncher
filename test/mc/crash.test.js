// Crash analysis turns an exit into a finding for the player. Two silent misses caught here: Windows reports a native crash as an unsigned
// code (3221225477 = 0xC0000005) that never equalled the signed one in the table, and a Java that could not be started at all (ENOENT)
// produced no exit, so the "Java not found" advice never appeared.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { analyzeCrash } = require('../../electron/mc/crash');
const gameProc = require('../../electron/mc/gameProc');

const emptyGameDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-crash-'));

test('an unsigned Windows access-violation code is a native crash', () => {
  const r = analyzeCrash({ gameDir: emptyGameDir(), lines: ['[main] INFO hello\n'], startedAt: Date.now(), exitCode: 3221225477 });
  assert.ok(r.findings.some((f) => f.id === 'native-exit'), JSON.stringify(r.findings.map((f) => f.id)));
});

test('the signed form still counts', () => {
  const r = analyzeCrash({ gameDir: emptyGameDir(), lines: [], startedAt: Date.now(), exitCode: -1073741819 });
  assert.ok(r.findings.some((f) => f.id === 'native-exit'));
});

test('a Java that cannot be started ends the run with an exit, after the error line', async () => {
  const lines = [];
  const exit = await new Promise((resolve) => {
    gameProc.startDetached({
      exe: path.join(emptyGameDir(), 'no-such-java.exe'),
      args: ['-version'],
      cwd: os.tmpdir(),
      instanceId: `test-${process.pid}`,
      onLine: (l) => lines.push(l),
      onError: (err) => lines.push(`[launcher] Failed to start Java: ${err.message}\n`),
      onExit: resolve,
    });
    setTimeout(() => resolve('no exit'), 3000).unref();
  });
  assert.notEqual(exit, 'no exit');
  assert.equal(exit.code, -1);
  const r = analyzeCrash({ gameDir: emptyGameDir(), lines, startedAt: Date.now(), exitCode: exit.code });
  assert.ok(r.findings.some((f) => f.id === 'java-missing'));
});
