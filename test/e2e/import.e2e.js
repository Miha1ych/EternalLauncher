// E2E: importing a .mrpack through the library's «Импортировать» menu. The pack is made here (no mods to download, one override file),
// the file dialog of the main process is replaced to return it. Offline: an import of a pack without files needs no network, and any
// request to the game hosts fails the test (helpers.js GAME_HOSTS).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const {
  ROOT, withLauncher, openSidebarPage, unexpectedRequests, gameHostRequests,
} = require('./helpers');

const CFG_TEXT = 'e2e=override\n';

function makeMrpack(dir) {
  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
    formatVersion: 1, game: 'minecraft', versionId: '1.0.0', name: 'Импорт E2E', files: [], dependencies: { minecraft: '1.20.1' },
  })));
  zip.addFile('overrides/config/test.cfg', Buffer.from(CFG_TEXT));
  const file = path.join(dir, 'e2e-pack.mrpack');
  zip.writeZip(file);
  return file;
}

// Every overrides/config/test.cfg under root (the instances folder layout is the app's business: found by walking, not by guessing).
function findOverride(root) {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'test.cfg' && path.basename(dir) === 'config') hits.push(p);
    }
  };
  walk(root);
  return hits;
}

test('a .mrpack is imported from the library and its overrides land in the build folder', { timeout: 180_000 }, async (t) => {
  await withLauncher(async ({ app, page, errors, rendererRequests, dataDir }) => {
    const packDir = fs.mkdtempSync(path.join(dataDir, 'pack-')); // outside EternalLauncher/, removed with the data folder
    const packFile = makeMrpack(packDir);
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, packFile);

    await openSidebarPage(page, 'Библиотека');
    const importButton = page.getByRole('button', { name: /Импортировать/ });
    assert.equal(await importButton.count(), 1, 'the «Импортировать» button is not found - ImportPackButton.jsx changed');
    await importButton.click();
    const fromFile = page.locator('.import-menu .import-item', { hasText: 'Из файла' });
    await fromFile.click();

    const tile = page.locator('.instance-tile').filter({ has: page.locator('.instance-tile-name', { hasText: /^Импорт E2E$/ }) });
    await tile.waitFor({ timeout: 30_000 });
    assert.match(await tile.locator('.instance-tile-meta').textContent(), /^\s*1\.20\.1\s*$/);

    const saved = (await page.evaluate(() => window.api.instances.list())).find((i) => i.name === 'Импорт E2E');
    assert.ok(saved, 'the imported build is not in the store');
    assert.equal(saved.loader, 'vanilla');
    assert.equal(saved.source, 'mrpack-import');

    // Where the app itself says this build's game folder is (electron/mc/paths.js, the module instance main.js already loaded). Asked
    // BEFORE looking at the disk: the import writes into instances/<id>, and the first lookup of a build renames that folder after the
    // build's name (resolveFolderName) - exactly what the app does when the person opens the build.
    const launcherDir = path.join(dataDir, 'EternalLauncher');
    const gameDir = await app.evaluate((_electron, { root, id }) => process.getBuiltinModule('module')
      .createRequire(`${root}/electron/main.js`)('./mc/paths').instanceGameDir(id), { root: ROOT, id: saved.id });
    assert.ok(path.resolve(gameDir).startsWith(launcherDir + path.sep), `the build folder is outside ETERNAL_DATA_DIR: ${gameDir}`);
    const hits = findOverride(launcherDir);
    assert.equal(hits.length, 1, `overrides/config/test.cfg must land once in the data folder, found: ${hits.join(', ') || 'nothing'}`);
    assert.equal(fs.readFileSync(hits[0], 'utf8'), CFG_TEXT);
    assert.equal(path.resolve(hits[0]), path.join(path.resolve(gameDir), 'config', 'test.cfg'), 'the override is not in the build folder');

    assert.deepEqual(errors, [], 'errors in the window');
    const main = await unexpectedRequests(app);
    if (main.length) t.diagnostic(`blocked in the main process: ${main.join(', ')}`);
    if (rendererRequests.length) t.diagnostic(`blocked in the window: ${[...new Set(rendererRequests)].join(', ')}`);
    assert.deepEqual(gameHostRequests([...main, ...rendererRequests]), [], 'the import reached for game files');
  });
});
