// What a CurseForge pack puts on disk is decided from three lists (manifest, the files the API returned, the projects' classes). Silent
// breakages caught here: a file the API did not return just vanished from the pack, an optional file was switched on, resource packs and
// shaders landed in mods/ (the loader then chokes on them), and "update" offered a beta or a version for another Minecraft.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const { planManifestFiles, pickPackUpdate } = require('../../electron/mc/curseforge');

const gameDir = path.join(os.tmpdir(), 'eternal-cf-inst');
const file = (id, modId, fileName, extra = {}) => ({
  id, modId, fileName, fileLength: 10, hashes: [], downloadUrl: `https://edge.forgecdn.net/files/${id}/${fileName}`, ...extra,
});

test('files go where their kind belongs; an optional file is written disabled', () => {
  const manifest = [
    { projectID: 1, fileID: 11, required: true },
    { projectID: 2, fileID: 22, required: true },
    { projectID: 3, fileID: 33, required: true },
    { projectID: 4, fileID: 44, required: false },
  ];
  const files = [file(11, 1, 'jei.jar'), file(22, 2, 'Faithful.zip'), file(33, 3, 'BSL.zip'), file(44, 4, 'extra.jar')];
  const classes = new Map([[1, 6], [2, 12], [3, 6552], [4, 6]]);
  const rel = planManifestFiles(manifest, files, classes, gameDir).map((t) => path.relative(gameDir, t.dest));
  assert.deepEqual(rel, [
    path.join('mods', 'jei.jar'),
    path.join('resourcepacks', 'Faithful.zip'),
    path.join('shaderpacks', 'BSL.zip'),
    path.join('mods', 'extra.jar.disabled'),
  ]);
});

test('a class that is not known keeps the file in mods/', () => {
  const tasks = planManifestFiles([{ projectID: 1, fileID: 11 }], [file(11, 1, 'a.jar')], new Map(), gameDir);
  assert.equal(path.relative(gameDir, tasks[0].dest), path.join('mods', 'a.jar'));
});

test('a file the API did not return is an error naming it', () => {
  assert.throws(
    () => planManifestFiles([{ projectID: 1, fileID: 11 }, { projectID: 2, fileID: 22 }], [file(11, 1, 'a.jar')], new Map(), gameDir),
    /22/,
  );
});

test('pack update: newest release for the same Minecraft, newer than the installed one', () => {
  const files = [
    { id: 1, releaseType: 1, fileDate: '2024-01-01', gameVersions: ['1.20.1', 'Forge'] },
    { id: 2, releaseType: 2, fileDate: '2024-03-01', gameVersions: ['1.20.1', 'Forge'] }, // beta
    { id: 3, releaseType: 1, fileDate: '2024-04-01', gameVersions: ['1.21.1', 'NeoForge'] }, // other Minecraft
    { id: 4, releaseType: 1, fileDate: '2024-02-01', gameVersions: ['1.20.1', 'Forge'] },
  ];
  assert.equal(pickPackUpdate(files, '1').id, 4);
  assert.equal(pickPackUpdate(files, '4'), null);
  assert.equal(pickPackUpdate(files, '1', '1.21.1').id, 3);
});
