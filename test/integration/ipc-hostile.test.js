// Integration: the real electron/ipc.js, driven like a compromised window would (XSS in a mod description
// reaches window.api). Each attack is paired with the legitimate call next to it, so "everything refused"
// cannot pass for "everything safe". Runs on a temporary data folder (test/setup/electron-stub.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { __test } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..');
const license = require(path.join(ROOT, 'electron/mc/license'));
license.isValid = () => true; // the subscription gate is not what is tested here
const store = require(path.join(ROOT, 'electron/store'));
const paths = require(path.join(ROOT, 'electron/mc/paths'));
require(path.join(ROOT, 'electron/ipc'))({ isDestroyed: () => false, webContents: { send() {} }, on() {}, once() {} });

const call = async (channel, ...args) => __test.handlers.get(channel)({ sender: {} }, ...args);
const refused = async (channel, ...args) => {
  try {
    const r = await call(channel, ...args);
    return r && typeof r === 'object' && r.ok === false;
  } catch {
    return true;
  }
};

const id = '11111111-2222-3333-4444-555555555555';
store.set('instances', [{ id, name: 'Test', mcVersion: '1.20.1', loader: 'vanilla' }]);
const gameDir = paths.instanceGameDir(id);
const saves = path.join(gameDir, 'saves');

test.after(() => setImmediate(() => process.exit(process.exitCode || 0))); // ipc.js keeps timers; the run must still end

test('deleteSave: a name that resolves to saves/ itself is refused, a real world is deleted', async () => {
  fs.mkdirSync(path.join(saves, 'W1'), { recursive: true });
  fs.mkdirSync(path.join(saves, 'W2'), { recursive: true });
  for (const name of [['.'], '.', '..', '../..', 'W1/../..', 'a:b', '']) {
    assert.ok(await refused('instances:deleteSave', { id, name }), `accepted ${JSON.stringify(name)}`);
  }
  assert.deepEqual(fs.readdirSync(saves).sort(), ['W1', 'W2']);
  await call('instances:deleteSave', { id, name: 'W2' });
  assert.deepEqual(fs.readdirSync(saves), ['W1']);
});

test('files:open never hands an executable to the OS, but opens a text file', async () => {
  fs.writeFileSync(path.join(gameDir, 'run.cmd'), 'echo');
  fs.writeFileSync(path.join(gameDir, 'a.txt'), 'x');
  __test.shellCalls.length = 0;
  for (const relPath of ['run.cmd', 'run.cmd.', 'run.cmd ', 'x.bat.', 'run.cmd::$DATA']) {
    try { await call('files:open', { instanceId: id, relPath }); } catch {}
  }
  const opened = __test.shellCalls.filter(([what]) => what === 'openPath').map(([, p]) => p);
  assert.deepEqual(opened, [], `executables were opened: ${opened.join(', ')}`);
  await call('files:open', { instanceId: id, relPath: 'a.txt' });
  assert.ok(__test.shellCalls.some(([what, p]) => what === 'openPath' && p.endsWith('a.txt')), 'a plain text file must still open');
});

test('openFolder: a trailing-dot subpath (ShellExecute would run x.exe) is refused, mods opens', async () => {
  assert.ok(await refused('instances:openFolder', { id, subpath: 'x.exe.' }));
  assert.equal(fs.existsSync(path.join(gameDir, 'x.exe.')), false);
  __test.shellCalls.length = 0;
  await call('instances:openFolder', { id, subpath: 'mods' });
  assert.ok(__test.shellCalls.length > 0, 'a normal folder must open');
});

// NEVER point these at a real program: on vulnerable code java:check RUNS the path it is given.
// Every path here is either missing or an empty dummy in the test folder, so a regression fails the
// assertion instead of starting something on the developer's machine.
test('java:check runs only java.exe/javaw.exe', async () => {
  const dummy = path.join(__test.userData, 'not-java.exe');
  fs.writeFileSync(dummy, '');
  fs.mkdirSync(gameDir, { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'java.exe'), '');
  for (const p of [dummy, path.join(__test.userData, 'missing', 'calc.exe'), '\\\\127.0.0.1\\no-such-share\\java.exe', path.join(gameDir, 'java.exe')]) {
    assert.ok(await refused('java:check', p), `accepted ${p}`);
  }
});

test('JVM arguments that run OS commands are refused, ordinary ones are kept', async () => {
  for (const javaArgs of ['-XX:OnError=calc', '-Xmx1m -XX:OnOutOfMemoryError=calc', '@C:\\x\\args.txt', '-XX:VMOptionsFile=C:\\x']) {
    assert.ok(await refused('instances:updateJava', { id, javaPath: '', javaArgs }), `accepted ${javaArgs}`);
  }
  const ok = await call('instances:updateJava', { id, javaPath: '', javaArgs: '-XX:+UseG1GC -Dfile.encoding=UTF-8' });
  assert.notEqual(ok && ok.ok, false);
});

test('an import source must come from the main-process file dialog, once', async () => {
  const GRANT_ERROR = 'Выберите файл сборки заново.';
  const pack = path.join(__test.userData, 'missing-pack.mrpack'); // never read: the grant check comes first
  const typed = await call('instances:importPackFile', { filePath: pack, installId: 'a' });
  assert.equal(typed && typed.error, GRANT_ERROR, 'a path typed by the window must be refused before the file is touched');
  require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pack] });
  const picked = await call('instances:pickPack');
  const first = await call('instances:importPackFile', { filePath: picked.filePath, installId: 'b' });
  assert.notEqual(first && first.error, GRANT_ERROR, 'the file the user picked must be accepted');
  const again = await call('instances:importPackFile', { filePath: picked.filePath, installId: 'c' });
  assert.equal(again && again.error, GRANT_ERROR, 'a grant is single-use');
});

test('an unknown instance id creates no folders', async () => {
  const before = fs.readdirSync(paths.instancesDir()).sort();
  const ghost = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  try { await call('instances:getSize', ghost); } catch {}
  try { await call('files:list', { instanceId: ghost, relPath: '' }); } catch {}
  assert.deepEqual(fs.readdirSync(paths.instancesDir()).sort(), before);
});

test('memory limits outside 256 MB..RAM are refused', async () => {
  assert.ok(await refused('instances:updateMemory', { id, minMemoryMb: 1e9, maxMemoryMb: null }));
  assert.ok(await refused('instances:updateMemory', { id, minMemoryMb: 'abc', maxMemoryMb: null }));
  const ok = await call('instances:updateMemory', { id, minMemoryMb: 1024, maxMemoryMb: 2048 });
  assert.notEqual(ok && ok.ok, false);
});
