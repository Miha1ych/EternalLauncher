// An IPC channel lives in two files: the handler (ipcMain.handle in electron/) and the call
// (ipcRenderer.invoke in preload.js). Renaming or removing one side gives no build error - the
// button just fails at runtime with "No handler registered". This keeps the two lists equal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return jsFiles(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

function channels(files, re) {
  const out = new Set();
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(re)) out.add(m[1]);
  }
  return out;
}

const mainFiles = jsFiles(path.join(ROOT, 'electron')).filter((f) => !f.endsWith('preload.js'));
// A wrapper that registers through ipcMain.handle (like fileHandler) must be listed here, or its channels look missing.
const handled = channels(mainFiles, /(?:ipcMain\.handle|fileHandler)\(\s*'([^']+)'/g);
const invoked = channels([path.join(ROOT, 'electron', 'preload.js')], /ipcRenderer\.invoke\(\s*'([^']+)'/g);

test('the scan found channels at all (an empty match would make the checks below pass vacuously)', () => {
  assert.ok(handled.size > 100, `only ${handled.size} handlers found`);
  assert.ok(invoked.size > 100, `only ${invoked.size} invokes found`);
});

test('every channel the window calls has a handler', () => {
  const missing = [...invoked].filter((c) => !handled.has(c)).sort();
  assert.deepEqual(missing, [], 'preload.js invokes channels nobody handles');
});

test('every handler is reachable from the window', () => {
  const orphan = [...handled].filter((c) => !invoked.has(c)).sort();
  assert.deepEqual(orphan, [], 'handlers no preload call reaches (dead code, or a typo on the preload side)');
});
