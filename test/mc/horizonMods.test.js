// Mod downloads go directly to the mirror, with the registry checksum checked independently.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { app } = require('electron');
const paths = require('../../electron/mc/paths');
const { installFile, installProject, list, loadCatalog, catalog } = require('../../electron/mc/horizonMods');

// Catches source links being replaced by the registry release repository or a disguised external host.
test('catalog uses the mod source and preserves its folder in a shared repository', () => {
  const project = { id: 'demo', kind: 'native-mod', source: 'https://github.com/author/ports/tree/main/demo', versions: [
    { game: 'old', file: { url: 'https://github.com/example/old/releases/download/v1/a.hnmod' } },
    { game: '26.3', file: { url: 'https://github.com/example/demo/releases/download/v2/a.hnmod' } },
  ] };
  assert.equal(catalog({ projects: [project] }, '26.3')[0].githubUrl, project.source);
  for (const url of [undefined, 'https://github.com.evil.test/a/b/releases/download/v1/a', 'https://github.com@evil.test/a/b/releases/download/v1/a']) {
    assert.equal(catalog({ projects: [{ ...project, source: url }] }, '26.3')[0].githubUrl, null);
  }
});

const index = require('../../electron/mc/horizonModIndex.json');
const MIRROR = 'https://horizonmc.info/files/additional_lights/3.1.4/';
const missing = () => new Response(null, { status: 404 });

function fixture(t, mirrorResponse, {
  revoked = false,
  kind = 'mod',
  name = 'additional_lights.hmod',
  entry = 'horizon-mod.toml',
  contents = '[mod]\nid = "additional_lights"\nname = "Additional Lights"\nversion = "3.1.4"\n',
} = {}) {
  const root = path.join(app.getPath('userData'), crypto.randomUUID());
  const game = path.join(root, 'game');
  t.mock.method(paths, 'horizonRoot', () => root);
  const zip = new AdmZip();
  zip.addFile(entry, Buffer.from(contents));
  const archive = zip.toBuffer();
  const file = {
    name,
    size: archive.length,
    sha256: crypto.createHash('sha256').update(archive).digest('hex'),
  };
  const project = {
    id: 'additional_lights', name: 'Additional Lights', kind,
    versions: [{ game: '26.3', version: '3.1.4', file }],
  };
  t.mock.property(index, 'projects', [project]);
  t.mock.property(index, 'revoked', revoked ? [{ id: project.id, sha256: file.sha256 }] : []);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === MIRROR) {
      assert.equal(options.redirect, 'manual');
      return mirrorResponse(archive);
    }
    if (url.startsWith('https://horizonmc.info/en/')) return missing();
    assert.fail(`Unexpected URL: ${url}`);
  });

  return {
    root, game, archive,
    install: () => installProject(game, project.id, '26.3'),
    requestedFiles: () => fetch.mock.calls.map(({ arguments: [url] }) => url),
  };
}

const archiveResponse = (archive) => new Response(archive);

test('a mod installs directly from the mirror with its registry checksum', async (t) => {
  const { game, install, requestedFiles } = fixture(t, archiveResponse);
  await install();
  assert.deepEqual(requestedFiles(), [MIRROR]);
  assert.equal(fs.existsSync(path.join(game, 'horizon-mods', 'additional_lights.hmod')), true);
  assert.equal(list(game)[0].enabled, true);
});

test('a corrupt mirror download is never installed', async (t) => {
  const { game, install, requestedFiles } = fixture(t, (archive) => new Response(Buffer.alloc(archive.length)));
  await assert.rejects(install(), /не совпала контрольная сумма SHA-256/);
  assert.deepEqual(requestedFiles(), [MIRROR]);
  assert.deepEqual(list(game), []);
});

test('a version missing from the mirror is reported as unavailable', async (t) => {
  const { game, install, requestedFiles } = fixture(t, missing);
  await assert.rejects(install(), /Эта версия временно недоступна/);
  assert.deepEqual(requestedFiles(), [MIRROR]);
  assert.deepEqual(list(game), []);
});

// Catches missing mirror coverage silently falling back to the upstream release host.
test('a mirror redirect is reported as unavailable without following it', async (t) => {
  const { game, install, requestedFiles } = fixture(t, () => new Response(null, {
    status: 302, headers: { location: 'https://github.com/example/project/releases/download/v1/a.hmod' },
  }));
  await assert.rejects(install(), { code: 'HORIZON_MIRROR_UNAVAILABLE', message: /недоступна на зеркале Horizon/ });
  assert.deepEqual(requestedFiles(), [MIRROR]);
  assert.deepEqual(list(game), []);
});

test('a revoked file is not fetched from any source', async (t) => {
  const { install, requestedFiles } = fixture(t, archiveResponse, { revoked: true });
  await assert.rejects(install(), /отозван из каталога/);
  assert.deepEqual(requestedFiles(), []);
});

// Catches catalog and manual native installs diverging in their destination or enabled state.
test('native mods install from the catalog and from a picked file', async (t) => {
  const name = 'sample.hnmod';
  const { root, game, archive, install, requestedFiles } = fixture(t, archiveResponse, {
    kind: 'native-mod', name, entry: 'horizon-native.json', contents: '{"id":"sample","version":"1.0"}',
  });
  const [project] = await loadCatalog('26.3');
  assert.equal(project.kind, 'native');
  await install();
  assert.deepEqual(requestedFiles().filter((url) => url === MIRROR), [MIRROR]);
  assert.equal(list(game)[0].kind, 'native');
  assert.equal(list(game)[0].enabled, true);

  fs.mkdirSync(root, { recursive: true });
  const picked = path.join(root, name);
  fs.writeFileSync(picked, archive);
  installFile(game, picked);
  assert.equal(list(game)[0].kind, 'native');
});

// The SDK uses .hmod for native code too. The UI needs to recognise it without moving the file.
test('a native SDK package stays in the .hmod directory and is marked as native code', async (t) => {
  const { game, install } = fixture(t, archiveResponse, {
    kind: 'native-mod',
    entry: 'horizon-mod.toml',
    contents: '[mod]\nid = "additional_lights"\n[native]\n',
  });
  await install();
  const [item] = list(game);
  assert.equal(item.file, 'additional_lights.hmod');
  assert.equal(item.kind, 'mod');
  assert.equal(item.hasNativeCode, true);
  assert.equal(fs.existsSync(path.join(game, 'horizon-mods', item.file)), true);
});

for (const [kind, entry, folder] of [
  ['shaderpack', 'shaders/readme.txt', 'shaderpacks'],
  ['resourcepack', 'pack.mcmeta', 'resourcepacks'],
]) {
  test(`the catalog still installs a ${kind}`, async (t) => {
    const name = 'sample.zip';
    const { game, install } = fixture(t, archiveResponse, { kind, name, entry, contents: '{}' });
    const [project] = await loadCatalog('26.3');
    assert.equal(project.compatible, true);
    await install();
    assert.equal(fs.existsSync(path.join(game, folder, name)), true);
  });
}

// Catches backup registry cards losing their description or keeping the dead icon URL.
test('backup catalog gets descriptions from the index and icons from matching mirror entries', async (t) => {
  const site = 'https://horizonmc.info';
  const projects = ['additional_lights', 'zoom'].map((id) => ({
    id, kind: 'mod', name: id, summary: 'Summary', description: 'Full **description**',
    versions: [{ game: '26.3', version: '3.0', file: { name: `${id}.hmod` } }],
  }));
  t.mock.property(index, 'projects', projects);
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(new URL(url).origin, site);
    if (url === `${site}/en/mods/`) return new Response('<a href="/en/mods/?page=2">2</a><img src="https://example.test/media/icons/zoom-4eb4e870-128.webp">');
    if (url === `${site}/en/mods/?page=2`) return new Response('<img src="/media/icons/additional_lights-4b592504-128.webp" alt="">');
    return missing();
  });
  const [lights, zoom] = await loadCatalog('26.3', true);
  assert.equal(lights.icon, `${site}/media/icons/additional_lights-4b592504-128.webp`);
  assert.equal(lights.description, 'Full **description**');
  assert.deepEqual(lights.fileNames, ['additional_lights.hmod']);
  assert.equal(zoom.icon, null);
  assert.ok(fetch.mock.calls.some(({ arguments: [url] }) => url === `${site}/en/mods/?page=2`));
});
