// Ловит тихую поломку проверок того, что приходит из окна: имя, которое Windows молча обрезает
// ("x.bat." -> "x.bat", "..." -> пусто, то есть сама папка), путь с ':' (поток NTFS / диск) или
// имя устройства (NUL.txt) проходило проверку и превращалось в удаление всей saves/ или запуск файла.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const safe = require('../../electron/mc/safe');

const root = path.join(os.tmpdir(), 'eternal-safe-root');

test('safeChild: an ordinary world/file name is a direct child of root', () => {
  assert.equal(safe.safeChild(root, 'New World'), path.join(root, 'New World'));
  assert.equal(safe.safeChild(root, 'Новый мир (2)'), path.join(root, 'Новый мир (2)'));
  assert.equal(safe.safeChild(root, '.hidden'), path.join(root, '.hidden'));
});

test('safeChild: never root itself, never a non-string, never what Windows rewrites', () => {
  const bad = [
    ['.'], ['..'], { toString: () => '.' }, 42, null, undefined, '',
    '.', '..', '...', ' .', '. ', 'a.', 'a ', 'World.', 'x.bat.', 'x.bat ',
    'a:b', 'C:', 'a/b', 'a\\b', '../x', 'a\u0000b', 'a|b', 'a?b', 'a*b', 'a"b', 'a<b',
    'CON', 'nul', 'NUL.txt', 'com1.log', 'LPT9', 'CONIN$', 'conout$.x', 'COM¹',
  ];
  for (const name of bad) {
    assert.throws(() => safe.safeChild(root, name), Error, `accepted ${JSON.stringify(String(name))}`);
  }
});

test('safeChild: names that only look like device names are fine', () => {
  for (const name of ['CONSOLE', 'nullx', 'COM10', 'my NUL', 'LPT']) {
    assert.equal(safe.safeChild(root, name), path.join(root, name));
  }
});

test('safeRelPath: relative paths inside root, every segment checked', () => {
  assert.equal(safe.safeRelPath(root, ''), root);
  assert.equal(safe.safeRelPath(root, 'mods/a.jar'), path.join(root, 'mods', 'a.jar'));
  assert.equal(safe.safeRelPath(root, 'config\\x.toml'), path.join(root, 'config', 'x.toml'));
  assert.equal(safe.safeRelPath(root, './saves//w'), path.join(root, 'saves', 'w'));
  const bad = ['x.bat.', 'x.bat ', 'mods/x.exe.', 'a/../b', '..', '../x', 'a:b', 'x.txt:evil.exe', 'C:\\x', '/abs', '\\\\host\\share',
    'a/NUL.txt', ['mods'], 5];
  for (const rel of bad) assert.throws(() => safe.safeRelPath(root, rel), Error, `accepted ${JSON.stringify(rel)}`);
});

test('checkJavaExecutablePath: only java(w)[.exe], absolute, local, outside the forbidden folders', () => {
  const javaHome = path.join(os.tmpdir(), 'jdk', 'bin');
  const builds = path.join(os.tmpdir(), 'eternal-builds');
  const opts = { forbiddenRoots: [builds] };
  assert.equal(safe.checkJavaExecutablePath(path.join(javaHome, 'java.exe'), opts), null);
  assert.equal(safe.checkJavaExecutablePath(path.join(javaHome, 'JAVAW.EXE'), opts), null);
  assert.equal(safe.checkJavaExecutablePath(path.join(javaHome, 'java'), opts), null);
  const bad = [
    path.join(javaHome, 'calc.exe'), path.join(javaHome, 'java.exe.'), path.join(javaHome, 'java.cmd'), path.join(javaHome, 'java.bat'),
    path.join(javaHome, 'x.txt:java.exe'), 'java.exe', 'bin\\java.exe', '\\\\evil\\share\\java.exe', '//evil/share/java.exe',
    path.join(builds, 'pack', '.minecraft', 'java.exe'), path.join(builds.toUpperCase(), 'java.exe'), ['java.exe'], 7,
  ];
  for (const p of bad) assert.ok(safe.checkJavaExecutablePath(p, opts), `accepted ${JSON.stringify(p)}`);
});

test('checkJavaArgs: arguments that make the JVM run OS commands or load code from elsewhere are refused', () => {
  for (const ok of ['', '-Xss4m -XX:+UseG1GC', '-XX:+UnlockExperimentalVMOptions -XX:G1NewSizePercent=20', '-javaagent:C:\\tools\\agent.jar',
    '-Dfile.encoding=UTF-8', '-Dlog4j.configurationFile=https://example.com/x.xml',
    '-javaagent:"C:\\Program Files\\Tools\\agent.jar"', '-Dnote="keep @world" -Xss4m']) {
    assert.equal(safe.checkJavaArgs(ok), null, ok);
  }
  for (const bad of ['-XX:OnError=calc', '-XX:OnOutOfMemoryError=cmd /c calc', '-xx:onerror=calc', '-XX:Flags=C:\\x\\flags',
    '-XX:VMOptionsFile=C:\\x\\opts', '@C:\\x\\args.txt', '-javaagent:\\\\evil\\s\\a.jar', '-agentpath://evil/s/a.dll',
    '-Xbootclasspath/a:\\\\evil\\s\\a.jar', '-agentlib:\\\\evil\\a', 7]) {
    assert.ok(safe.checkJavaArgs(bad), `accepted ${JSON.stringify(bad)}`);
  }
});

test('createPathGrants: a path is accepted once, only if the main process issued it', () => {
  const grants = safe.createPathGrants(3);
  const p = path.join(root, 'pack.mrpack');
  assert.equal(grants.take(p), false, 'never issued');
  grants.issue(p);
  assert.equal(grants.take(p.toUpperCase()), process.platform === 'win32', 'case-insensitive on Windows');
  if (process.platform !== 'win32') assert.equal(grants.take(p), true);
  assert.equal(grants.take(p), false, 'one-shot');
  for (const n of [1, 2, 3, 4]) grants.issue(path.join(root, `${n}.zip`));
  assert.equal(grants.take(path.join(root, '1.zip')), false, 'the oldest grant is dropped past the cap');
  assert.equal(grants.take(path.join(root, '4.zip')), true);
  assert.equal(grants.take(['x']), false);
});
