// "Update the pack" picked the newest version of any kind: a beta, or a version for another Minecraft that the installed worlds and
// mods do not survive. Nothing on screen tells the player before the build breaks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pickPackUpdate } = require('../../electron/mc/modrinth');

const versions = [
  { id: 'a', version_type: 'release', date_published: '2024-01-01', game_versions: ['1.20.1'] },
  { id: 'b', version_type: 'beta', date_published: '2024-03-01', game_versions: ['1.20.1'] },
  { id: 'c', version_type: 'release', date_published: '2024-04-01', game_versions: ['1.21.1'] },
  { id: 'd', version_type: 'release', date_published: '2024-02-01', game_versions: ['1.20.1'] },
];

test('newest release for the same Minecraft', () => {
  assert.equal(pickPackUpdate(versions, 'a').id, 'd');
});

test('nothing newer: no update', () => {
  assert.equal(pickPackUpdate(versions, 'd'), null);
});

test('an explicit Minecraft version wins', () => {
  assert.equal(pickPackUpdate(versions, 'a', '1.21.1').id, 'c');
});
