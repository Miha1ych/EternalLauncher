const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, __test } = require('electron');

function openLibrary() {
  const modulePath = require.resolve('../../electron/mc/skins');
  delete require.cache[modulePath];
  return require(modulePath);
}

function useProfile(t) {
  const profile = fs.mkdtempSync(path.join(__test.userData, 'skin-library-'));
  t.mock.method(app, 'getPath', () => profile);
  return openLibrary();
}

const samplePng = path.resolve(__dirname, '../../electron/assets/default-skins/steve.png');

// Catches a legacy marker silently leaving a player's skin library without any vanilla skins.
test('seeds a legacy library with imports and keeps imports at the top', (t) => {
  const skins = useProfile(t);
  const first = skins.addSkin({ filePath: samplePng, name: 'First import' });
  fs.writeFileSync(path.join(skins.skinsDir(), '.vanilla-seeded'), '1');
  const list = skins.listSkins();
  assert.equal(list[0].id, first.id);
  assert.equal(list.length, 10);
  assert.equal(new Set(list.slice(1).map((skin) => skin.vanilla)).size, 9);

  const second = skins.addSkin({ filePath: samplePng, name: 'Second import' });
  assert.deepEqual(openLibrary().listSkins().slice(0, 2).map((skin) => skin.id), [second.id, first.id]);

  for (const skin of list.slice(1)) skins.deleteSkin(skin.id);
  assert.deepEqual(openLibrary().listSkins().map((skin) => skin.id), [second.id, first.id]);
});

// Catches the update restoring a default that the player already removed.
test('preserves deletions from a legacy library that was already seeded', (t) => {
  const skins = useProfile(t);
  const list = skins.listSkins();
  assert.equal(list.length, 9);
  fs.renameSync(path.join(skins.skinsDir(), '.vanilla-seeded-v2'), path.join(skins.skinsDir(), '.vanilla-seeded'));
  skins.deleteSkin(list[0].id);
  const updated = openLibrary().listSkins();
  assert.deepEqual(updated.map((skin) => skin.id), list.slice(1).map((skin) => skin.id));
});
