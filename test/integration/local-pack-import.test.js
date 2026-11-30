// Catches the 2 GiB readFile regression through the same file-picker and
// import handlers used by the library, with an archive that fits on disk sparsely.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const AdmZip = require('adm-zip');
const { __test, dialog } = require('electron');
const license = require('../../electron/mc/license');
const paths = require('../../electron/mc/paths');

license.isValid = () => true;
require('../../electron/ipc')({ isDestroyed: () => false, webContents: { send() {} }, on() {}, once() {} });
test.after(() => setImmediate(() => process.exit(process.exitCode || 0))); // IPC owns background timers.

const call = (channel, ...args) => __test.handlers.get(channel)({ sender: {} }, ...args);
const offset = 2 ** 31;

// Write a small ZIP after a sparse prefix and move its absolute ZIP offsets
// with it, just as in a self-extracting ZIP with a prefix.
function writeLargeZip(file, zip) {
  const data = zip.toBuffer();
  const end = data.length - 22; // AdmZip writes this fixture without a ZIP comment.
  const central = data.readUInt32LE(end + 16);
  for (let pos = central; pos < end;) {
    data.writeUInt32LE(data.readUInt32LE(pos + 42) + offset, pos + 42);
    pos += 46 + data.readUInt16LE(pos + 28) + data.readUInt16LE(pos + 30) + data.readUInt16LE(pos + 32);
  }
  data.writeUInt32LE(central + offset, end + 16);
  const fd = fs.openSync(file, 'r+');
  try {
    fs.writeSync(fd, data, 0, data.length, offset);
  } finally {
    fs.closeSync(fd);
  }
}

test('imports a local Modrinth archive beyond 2 GiB', async (t) => {
  const file = path.join(__test.userData, 'large.mrpack');
  fs.writeFileSync(file, '');
  if (process.platform === 'win32' && spawnSync('fsutil.exe', ['sparse', 'setflag', file], { windowsHide: true }).status !== 0) {
    t.skip('The test volume does not support marking a file sparse');
    return;
  }
  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
    name: 'Large local Modrinth pack', dependencies: { minecraft: '1.20.1' }, files: [],
  })));
  zip.addFile('overrides/config/large.cfg', Buffer.from('common'));
  zip.addFile('client-overrides/config/large.cfg', Buffer.from('client'));
  writeLargeZip(file, zip);
  assert.ok(fs.statSync(file).size > offset);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  const { filePath } = await call('instances:pickPack');
  const res = await call('instances:importPackFile', { filePath, installId: 'large-pack' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.instance.source, 'mrpack-import');
  assert.equal(fs.readFileSync(path.join(paths.instanceGameDir(res.instance.id), 'config/large.cfg'), 'utf8'), 'client');
});

test('imports a local CurseForge archive with a custom overrides folder', async () => {
  const file = path.join(__test.userData, 'curseforge.zip');
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    name: 'Local CurseForge pack', minecraft: { version: '1.20.1', modLoaders: [] }, files: [], overrides: 'custom',
  })));
  const content = 'curseforge override\n'.repeat(4000);
  zip.addFile('custom/config/curse.cfg', Buffer.from(content));
  zip.writeZip(file);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  const { filePath } = await call('instances:pickPack');
  const res = await call('instances:importPackFile', { filePath, installId: 'curse-pack' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.instance.source, 'curseforge-import');
  assert.equal(fs.readFileSync(path.join(paths.instanceGameDir(res.instance.id), 'config/curse.cfg'), 'utf8'), content);
});
