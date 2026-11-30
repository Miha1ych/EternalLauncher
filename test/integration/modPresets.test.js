// The real handlers must keep an installed pack usable when a dependency is
// missing, then reuse the same local preset for a different Minecraft version.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { app, __test } = require('electron');
const store = require('../../electron/store');
const paths = require('../../electron/mc/paths');
const content = require('../../electron/mc/content');
const register = require('../../electron/modPresetsIpc');
const { _test: { stacks } } = require('../../electron/mc/netFetch');
app.isReady = () => false;

const cdn = 'https://cdn.modrinth.com';
const call = (name, args) => __test.handlers.get(`modPresets:${name}`)({}, args);
const hash = (body) => createHash('sha1').update(body).digest('hex');

function mr(project, id, game, dependencies = []) {
  const filename = `${id}.jar`;
  return {
    id, project_id: project, version_number: id, version_type: 'release', date_published: '2026-01-01',
    game_versions: [game], loaders: ['fabric'], dependencies,
    files: [{ filename, url: `${cdn}/${filename}`, size: id.length, hashes: { sha1: hash(id) } }],
  };
}

const first = '0e07a96e-868a-4f07-80bb-0ebe349d56ed';
const second = '97a74509-aaa3-476f-aaf2-ce959f70622b';
function instance(id, version, loader) {
  return { id, name: id, folderName: id, mcVersion: version, loader };
}
function mods(id) {
  return path.join(paths.knownInstanceGameDir(id), 'mods');
}

test('preset resolves both catalogs, installs only compatible rows, and can be reapplied to another Java build', async (t) => {
  store.set('instances', [instance(first, '1.20.1', 'fabric'), instance(second, '1.21.1', 'fabric')]);
  store.set('settings.curseforgeApiKey', 'fixture-key');
  const installing = new Set();
  register({ installing, busyReason: () => null });
  const required = [{ dependency_type: 'required', project_id: 'library', version_id: 'lib120' }];
  const roots = new Map([
    ['main/1.20.1', [mr('main', 'main120', '1.20.1', required)]],
    ['main/1.21.1', [mr('main', 'main121', '1.21.1')]],
    ['library/1.20.1', [mr('library', 'lib120', '1.20.1')]],
    ['unavailable/1.20.1', []], ['unavailable/1.21.1', []],
  ]);
  let failDownload = true;
  const downloads = [];
  async function fixture(input) {
    const url = new URL(input);
    if (url.pathname === '/v2/project/library') return Response.json({ project_type: 'mod' });
    const match = /^\/v2\/project\/([a-z]+)\/version$/.exec(url.pathname);
    if (match) {
      const [game] = JSON.parse(url.searchParams.get('game_versions'));
      assert.equal(url.searchParams.get('loaders'), '["fabric"]');
      return Response.json(roots.get(`${match[1]}/${game}`) || []);
    }
    if (url.origin === 'https://api.curseforge.com') {
      assert.equal(url.pathname, '/v1/mods/42/files');
      if (url.searchParams.get('gameVersion') !== '1.20.1') return Response.json({ data: [] });
      assert.equal(url.searchParams.get('modLoaderType'), '4');
      return Response.json({ data: [{
        id: 99, modId: 42, releaseType: 1, gameVersions: ['1.20.1', 'Fabric'], fileName: 'cf.jar',
        fileLength: 2, hashes: [{ algo: 1, value: hash('cf') }], downloadUrl: 'https://edge.forgecdn.net/cf.jar',
      }] });
    }
    if (url.pathname === '/v2/version_files') return Response.json({});
    if (url.origin === cdn || url.origin === 'https://edge.forgecdn.net') {
      assert.equal(installing.size, 1);
      downloads.push(url.pathname);
      const body = path.basename(url.pathname, '.jar');
      return body === 'main120' && failDownload ? new Response(null, { status: 404 }) : new Response(body);
    }
    throw new Error(`Unexpected URL: ${url}`);
  }
  t.mock.method(globalThis, 'fetch', fixture);
  t.mock.method(stacks, 'node', fixture);

  const projects = [{ platform: 'modrinth', projectId: 'main', title: 'Main' }, { platform: 'curseforge', projectId: '42', title: 'Curse' },
    { platform: 'modrinth', projectId: 'unavailable', title: 'Unavailable' }];
  assert.equal((await call('save', { name: 'Bad', projects: [{ platform: 'modrinth', projectId: '../main' }] })).ok, false);
  const saved = await call('save', { name: '  Выживание  ', projects });
  assert.equal(saved.ok, true);
  const { id: presetId } = saved.preset;
  assert.equal((await call('list')).presets[0].name, 'Выживание');
  assert.equal(JSON.parse(fs.readFileSync(store.path, 'utf8')).modPresets[0].id, presetId);
  const selected = projects.map((p) => `${p.platform}:${p.projectId}`);
  const preview = (instanceId, enabled = selected) => call('preview', { instanceId, presetId, selected: enabled });
  const apply = (instanceId, token) => call('apply', { instanceId, token });

  fs.mkdirSync(mods(first), { recursive: true });
  fs.writeFileSync(path.join(mods(first), 'lib120.jar.disabled'), 'lib120');
  const plan = await preview(first);
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.rows.map(({ action }) => action), ['add', 'add', 'blocked']);
  assert.deepEqual(plan.actions.map(({ action }) => action), ['add', 'enable', 'add']);
  assert.equal(downloads.length, 0);
  assert.equal((await apply(second, plan.token)).ok, false);
  assert.equal((await apply(first, plan.token)).ok, false);
  assert.ok(downloads.includes('/main120.jar'));
  assert.deepEqual(fs.readdirSync(mods(first)), ['lib120.jar.disabled']);
  assert.equal(installing.size, 0);

  failDownload = false;
  const refreshed = await preview(first);
  assert.deepEqual(await apply(first, refreshed.token), { ok: true, installed: 2, enabled: 1, disabled: 0 });
  assert.deepEqual(fs.readdirSync(mods(first)).sort(), ['cf.jar', 'lib120.jar', 'main120.jar']);
  assert.equal((await preview(first)).actions.length, 0);

  const other = await preview(second);
  assert.deepEqual(other.rows.map(({ action }) => action), ['add', 'blocked', 'blocked']);
  fs.writeFileSync(path.join(mods(second), 'foreign.jar'), 'foreign');
  assert.equal((await apply(second, other.token)).ok, false);
  assert.deepEqual(fs.readdirSync(mods(second)), ['foreign.jar']);
  const current = await preview(second);
  assert.deepEqual(await apply(second, current.token), { ok: true, installed: 1, enabled: 0, disabled: 0 });
  assert.deepEqual(fs.readdirSync(mods(second)).sort(), ['foreign.jar', 'main121.jar']);
  const downloadCount = downloads.length;
  const switchedOff = await preview(second, []);
  assert.deepEqual(switchedOff.actions.map(({ action }) => action), ['disable']);
  assert.deepEqual(await apply(second, switchedOff.token), { ok: true, installed: 0, enabled: 0, disabled: 1 });
  assert.deepEqual(fs.readdirSync(mods(second)).sort(), ['foreign.jar', 'main121.jar.disabled']);
  assert.equal(fs.existsSync(path.join(mods(first), 'main120.jar')), true);
  assert.equal((await call('list')).presets[0].projects.length, 3);
  const switchedOn = await preview(second, ['modrinth:main']);
  assert.deepEqual(await apply(second, switchedOn.token), { ok: true, installed: 0, enabled: 1, disabled: 0 });
  assert.deepEqual(fs.readdirSync(mods(second)).sort(), ['foreign.jar', 'main121.jar']);
  assert.equal(downloads.length, downloadCount);
  const withLibrary = [...projects, { platform: 'modrinth', projectId: 'library', title: 'Library' }];
  await call('save', { id: presetId, name: 'FPS', projects: withLibrary });
  const requiredLibrary = await preview(first);
  assert.equal(requiredLibrary.actions.length, 0);
  assert.match(requiredLibrary.rows.find(({ projectId }) => projectId === 'library').reason, /нужен/);
  const renamed = await call('save', { id: presetId, name: 'FPS', projects });
  assert.equal(renamed.preset.id, presetId);
  assert.equal((await call('list')).presets[0].name, 'FPS');
  assert.equal((await call('remove', { id: presetId })).ok, true);
  assert.deepEqual((await call('list')).presets, []);
  assert.equal(fs.existsSync(path.join(mods(first), 'main120.jar')), true);
});

test('a mixed preset applies ZIP files independently in a Vanilla build and preserves their catalog identity', async (t) => {
  const id = 'c21a0ef3-c5dd-44cb-90c3-d357cdf8a2c0';
  store.set('instances', [instance(id, '1.21.1', 'vanilla')]);
  store.set('settings.curseforgeApiKey', 'fixture-key');
  register({ installing: new Set(), busyReason: () => null });
  async function fixture(input) {
    const url = new URL(input);
    if (url.pathname === '/v2/project/light') return Response.json({ project_type: 'shader' });
    if (url.pathname === '/v2/project/light/version') {
      assert.equal(url.searchParams.has('loaders'), false);
      const version = mr('light', 'shader121', '1.21.1');
      version.loaders = ['iris'];
      Object.assign(version.files[0], { filename: 'shared.zip', url: `${cdn}/shader/shared.zip` });
      return Response.json([version]);
    }
    if (url.pathname === '/v1/mods/77') return Response.json({ data: { id: 77, name: 'Textures', classId: 12 } });
    if (url.pathname === '/v1/mods/77/files') {
      assert.equal(url.searchParams.get('gameVersion'), '1.21.1');
      assert.equal(url.searchParams.has('modLoaderType'), false);
      return Response.json({ data: [{
        id: 101, modId: 77, releaseType: 1, gameVersions: ['1.21.1'], fileName: 'shared.zip',
        fileLength: 7, hashes: [{ algo: 1, value: hash('texture') }], downloadUrl: 'https://edge.forgecdn.net/texture/shared.zip',
      }] });
    }
    if (url.pathname === '/v2/version_files') return Response.json({});
    if (url.href === `${cdn}/shader/shared.zip`) return new Response('shader121');
    if (url.href === 'https://edge.forgecdn.net/texture/shared.zip') return new Response('texture');
    throw new Error(`Unexpected URL: ${url}`);
  }
  t.mock.method(globalThis, 'fetch', fixture);
  t.mock.method(stacks, 'node', fixture);
  const projects = [
    { platform: 'modrinth', projectId: 'legacy', title: 'Old mod' },
    { platform: 'modrinth', projectId: 'light', kind: 'shader', title: 'Shader' },
    { platform: 'curseforge', projectId: '77', kind: 'resourcepack', title: 'Textures' },
  ];
  const saved = await call('save', { name: 'Mix', projects });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.preset.projects.map(({ kind }) => kind), ['mod', 'shader', 'resourcepack']);
  const preview = (selected) => call('preview', { instanceId: id, presetId: saved.preset.id, selected });
  const apply = (token) => call('apply', { instanceId: id, token });
  const initial = await preview(['modrinth:legacy', 'modrinth:light', 'curseforge:77']);
  assert.deepEqual(initial.rows.map(({ action }) => action), ['blocked', 'add', 'add']);
  assert.deepEqual(await apply(initial.token), { ok: true, installed: 2, enabled: 0, disabled: 0 });
  const game = paths.knownInstanceGameDir(id);
  const shader = path.join(game, 'shaderpacks', 'shared.zip');
  const textures = path.join(game, 'resourcepacks', 'shared.zip');
  assert.equal(fs.readFileSync(shader, 'utf8'), 'shader121');
  assert.equal(fs.readFileSync(textures, 'utf8'), 'texture');
  assert.deepEqual((await content.listContent(id)).map(({ kind, resolved }) => [kind, resolved.projectId]), [
    ['shader', 'light'], ['resourcepack', '77'],
  ]);
  const change = await preview(['modrinth:light']);
  assert.deepEqual(change.actions.map(({ kind, action }) => [kind, action]), [['resourcepack', 'disable']]);
  assert.deepEqual(await apply(change.token), { ok: true, installed: 0, enabled: 0, disabled: 1 });
  assert.equal(fs.existsSync(shader), true);
  assert.equal(fs.existsSync(textures), false);
  assert.equal(fs.readFileSync(`${textures}.disabled`, 'utf8'), 'texture');
  const restore = await preview(['modrinth:light', 'curseforge:77']);
  assert.deepEqual(restore.actions.map(({ kind, action }) => [kind, action]), [['resourcepack', 'enable']]);
  assert.deepEqual(await apply(restore.token), { ok: true, installed: 0, enabled: 1, disabled: 0 });
  assert.equal(fs.existsSync(path.join(game, 'options.txt')), false);
});
