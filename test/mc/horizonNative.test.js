const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { app } = require('electron');
const native = require('../../electron/mc/horizonNative');
const { stageNativeSources, clearNativeSources } = require('../../electron/mc/horizonNativeSources');
const { installFile, setEnabled } = require('../../electron/mc/horizonMods');

// Catches an enabled native .hmod being ignored or a WebAssembly package triggering a build.
test('native build status follows enabled native packages and the compiler record', (t) => {
  const root = app.getPath('userData');
  fs.mkdirSync(root, { recursive: true });
  const savedHome = process.env.HORIZON_LAUNCHER_HOME;
  process.env.HORIZON_LAUNCHER_HOME = path.join(root, 'compiler');
  t.after(() => {
    if (savedHome === undefined) delete process.env.HORIZON_LAUNCHER_HOME;
    else process.env.HORIZON_LAUNCHER_HOME = savedHome;
  });
  const game = path.join(root, 'game');
  const install = (id, manifest, version = '1') => {
    const file = path.join(root, `${id}.hmod`);
    const zip = new AdmZip();
    zip.addFile('horizon-mod.toml', Buffer.from(`id = "${id}"\nversion = "${version}"\n${manifest}`));
    zip.writeZip(file);
    return installFile(game, file);
  };

  install('zoom', '[wasm]\n');
  assert.equal(native.status({}, game).state, 'none');
  assert.match(install('mousewheelie', '[native] # source package\n'), /соберите/);
  assert.deepEqual(native.status({}, game).enabled, [{ id: 'mousewheelie', version: '1' }]);
  assert.equal(native.status({}, game).state, 'notBuilt');

  const tag = 'native-example';
  const instance = { horizonNative: { tag } };
  const dir = path.join(native.versionsDir(), tag);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'horizon-client.exe'), '');
  const record = (mods, left_out = []) => {
    fs.writeFileSync(path.join(dir, 'native-mods.json'), JSON.stringify({ mods, left_out }));
  };
  const mousewheelie = { id: 'mousewheelie', version: '1' };
  record([], [mousewheelie]);
  assert.equal(native.status(instance, game).state, 'partial');
  record([mousewheelie]);
  assert.equal(native.status(instance, game).state, 'upToDate');
  install('mousewheelie', '[native]\n', '2');
  assert.equal(native.status(instance, game).state, 'outdated');
  setEnabled(game, 'mod', 'mousewheelie.hmod', false);
  assert.equal(native.status(instance, game).state, 'none');
});

// Catches passing the game folder or the .hmod ZIP itself where the CLI expects unpacked projects.
test('stages each native .hmod as its own Cargo project without changing the installed package', async (t) => {
  const game = path.join(app.getPath('userData'), 'staging-game');
  const mods = path.join(game, 'horizon-mods');
  fs.mkdirSync(mods, { recursive: true });
  for (const id of ['bridgingmod', 'minimap']) {
    const zip = new AdmZip();
    zip.addFile('horizon-mod.toml', Buffer.from(`id = "${id}"\n[native]\n`));
    zip.addFile('Cargo.toml', Buffer.from(`[package]\nname = "${id}"\n`));
    zip.addFile('src/lib.rs', Buffer.from('pub fn init() {}'));
    zip.writeZip(path.join(mods, `${id}.hmod`));
  }
  const root = await stageNativeSources(game, [
    { id: 'bridgingmod', file: 'bridgingmod.hmod' },
    { id: 'minimap', file: 'minimap.hmod' },
  ]);
  t.after(() => clearNativeSources(root));
  assert.deepEqual(fs.readdirSync(root).sort(), ['bridgingmod', 'minimap']);
  assert.equal(fs.readFileSync(path.join(root, 'minimap', 'src', 'lib.rs'), 'utf8'), 'pub fn init() {}');
  assert.deepEqual(fs.readdirSync(mods).sort(), ['bridgingmod.hmod', 'minimap.hmod']);
});
