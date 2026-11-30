// The mirrored archive must install on a clean machine without consulting GitHub.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { app } = require('electron');
const paths = require('../../electron/mc/paths');
const { listReleases, resolveBuild, tagForBuild } = require('../../electron/mc/horizon');
const { ASSET, OFFLINE_RELEASE, SIGNED_MANIFEST } = require('../../electron/mc/horizonOffline');

const offline = 'Horizon-Offline-Windows-' + (process.arch === 'arm64' ? 'ARM64' : 'x64');
const mirror = 'https://horizon-mirror.nikitagrimm.de/' + offline + '.zip';
const manifests = [SIGNED_MANIFEST + '/SHA256SUMS', SIGNED_MANIFEST + '/SHA256SUMS.v2.sig'];
const legacy = 'nightly-2026-11-25';

function fixture(t) {
  const root = path.join(app.getPath('userData'), crypto.randomUUID());
  t.mock.method(paths, 'horizonRoot', () => root);
  const state = new Map();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  t.mock.method(crypto, 'createPublicKey', () => publicKey);
  const game = new AdmZip();
  game.addFile('horizon-client.exe', Buffer.from('verified game'));
  const archive = game.toBuffer();
  const hash = crypto.createHash('sha256').update(archive).digest('hex');
  const sums = hash + ' *' + ASSET + '\n';
  const sign = (tag, contents) => crypto.sign(null, Buffer.from('horizon release ' + tag + '\n' + contents), privateKey).toString('base64');
  const bundle = new AdmZip();
  bundle.addFile(offline + '/Install-Horizon.bat', Buffer.from('outside game'));
  function prepare(contents, signedSums = sums) {
    bundle.addFile(offline + '/assets/game-SHA256SUMS', Buffer.from(signedSums));
    bundle.addFile(offline + '/assets/game-SHA256SUMS.sig', Buffer.from(sign('nightly', signedSums)));
    bundle.addFile(offline + '/assets/' + ASSET, contents);
  }
  prepare(archive);
  const scenario = { signature: sign(OFFLINE_RELEASE.tag, sums), transferFailures: 0 };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url === manifests[0]) return new Response(sums);
    if (url === manifests[1]) return new Response(scenario.signature);
    assert.equal(url, mirror, 'Unexpected URL in mirror-only mode');
    if (scenario.transferFailures > 0) {
      scenario.transferFailures -= 1;
      return new Response(null, { status: 503 });
    }
    return new Response(bundle.toBuffer());
  });
  const store = { get: (key) => state.get(key), set: (key, value) => state.set(key, value) };
  return { root, store, hash, archive, prepare, scenario, sign, sums, requested: () => fetch.mock.calls.map(({ arguments: [url] }) => url) };
}

test('clean and simultaneous Horizon installs use the signed mirror once', async (t) => {
  const { store, hash, requested } = fixture(t);
  const [a, b] = await Promise.all([resolveBuild(store, () => {}), resolveBuild(store, () => {})]);
  assert.deepEqual(a, b);
  assert.equal(a.tag, tagForBuild(hash));
  assert.deepEqual(fs.readdirSync(a.dir), ['.installed', 'horizon-client.exe']);
  assert.equal(fs.readFileSync(path.join(a.dir, 'horizon-client.exe'), 'utf8'), 'verified game');
  assert.deepEqual(requested(), [...manifests, mirror]);
  assert.deepEqual(await resolveBuild(store, () => {}, OFFLINE_RELEASE.tag), a);
  assert.deepEqual(requested(), [...manifests, mirror]);
});

test('existing default and old pinned builds launch without a mirror request or replacement', async (t) => {
  const { root, store, requested } = fixture(t);
  const tag = 'nightly-111111111111';
  const dir = path.join(root, 'versions', tag);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.installed'), '');
  fs.writeFileSync(path.join(dir, 'horizon-client.exe'), 'cached game');
  store.set('horizon', { played: tag, pins: { [legacy]: tag }, checkedAt: 1 });
  assert.deepEqual(await resolveBuild(store, () => {}), { tag, dir });
  assert.deepEqual(await resolveBuild(store, () => {}, legacy), { tag, dir });
  assert.deepEqual(requested(), []);
});

test('missing legacy pins fail explicitly without substituting a different release', async (t) => {
  const { store, requested } = fixture(t);
  await assert.rejects(resolveBuild(store, () => {}, legacy), /нет на зеркале/);
  assert.deepEqual(requested(), []);
});

test('the settings list and clean install require the exact dated signature', async (t) => {
  const { store, scenario, sign, sums, requested } = fixture(t);
  scenario.signature = sign('nightly', sums);
  await assert.rejects(listReleases(), /Подпись релиза Horizon не прошла проверку/);
  await assert.rejects(resolveBuild(store, () => {}), /Подпись релиза Horizon не прошла проверку/);
  assert.deepEqual(requested(), [...manifests, ...manifests]);
  scenario.signature = sign(OFFLINE_RELEASE.tag, sums);
  assert.deepEqual(await listReleases(), [OFFLINE_RELEASE]);
});

test('a corrupt or different archive is refused without leaving a build', async (t) => {
  const { root, store, prepare, archive, requested } = fixture(t);
  const versions = path.join(root, 'versions');
  prepare(Buffer.from('wrong bytes'));
  await assert.rejects(resolveBuild(store, () => {}), /Контрольная сумма резервной сборки Horizon не совпала/);
  assert.deepEqual(fs.readdirSync(versions), []);
  assert.equal(store.get('horizon'), undefined);
  prepare(archive, 'a'.repeat(64) + ' *' + ASSET + '\n');
  await assert.rejects(resolveBuild(store, () => {}, OFFLINE_RELEASE.tag), /Резервный пакет содержит другую версию Horizon/);
  assert.deepEqual(fs.readdirSync(versions), []);
  assert.deepEqual(requested(), [...manifests, mirror, ...manifests, mirror]);
});

test('a temporary mirror failure is retried once and can recover', async (t) => {
  const { store, scenario, requested } = fixture(t);
  scenario.transferFailures = 2;
  await assert.rejects(resolveBuild(store, () => {}), /503/);
  assert.equal(store.get('horizon'), undefined);
  assert.deepEqual(requested(), [...manifests, mirror, mirror]);
  scenario.transferFailures = 1;
  assert.ok(await resolveBuild(store, () => {}));
  assert.deepEqual(requested(), [...manifests, mirror, mirror, ...manifests, mirror, mirror]);
});
