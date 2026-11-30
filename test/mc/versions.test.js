// Library rules decide what is checked on disk. A library whose profile carries no downloads.artifact (Fabric/Quilt, legacy Forge) used to
// be accepted by its mere presence, so an empty or cut-off jar stayed for good and the game failed with a ZipException at every start.
// The 1.6-1.7.2 asset copy is silent too: without it those versions start with no sound and raw translation keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveLibraries, reconstructAssets } = require('../../electron/mc/versions');

test('a Fabric library keeps its sha1 and size from the profile', () => {
  const { classpathLibs } = resolveLibraries([{
    name: 'net.fabricmc:fabric-loader:0.16.9', url: 'https://maven.fabricmc.net/', sha1: 'a'.repeat(40), size: 1234,
  }]);
  assert.equal(classpathLibs.length, 1);
  assert.equal(classpathLibs[0].sha1, 'a'.repeat(40));
  assert.equal(classpathLibs[0].size, 1234);
  assert.equal(classpathLibs[0].url, 'https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar');
});

test('a legacy Forge library is checked against its checksums list', () => {
  const { classpathLibs } = resolveLibraries([{
    name: 'org.scala-lang:scala-library:2.11.1', url: 'https://maven.minecraftforge.net/', checksums: ['b'.repeat(40), 'c'.repeat(40)],
  }]);
  assert.deepEqual(classpathLibs[0].sha1, ['b'.repeat(40), 'c'.repeat(40)]);
});

test('downloads.artifact still wins over the loose fields', () => {
  const { classpathLibs } = resolveLibraries([{
    name: 'a:b:1', sha1: 'd'.repeat(40), downloads: { artifact: { path: 'a/b/1/b-1.jar', url: 'https://x/b-1.jar', sha1: 'e'.repeat(40), size: 5 } },
  }]);
  assert.equal(classpathLibs[0].sha1, 'e'.repeat(40));
  assert.equal(classpathLibs[0].size, 5);
});

test('virtual asset index: objects are copied out under their real names', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-assets-'));
  const objects = path.join(root, 'objects');
  const target = path.join(root, 'virtual', 'legacy');
  const hash = 'a9993e364706816aba3e25717850c26c9cd0d89d';
  fs.mkdirSync(path.join(objects, 'a9'), { recursive: true });
  fs.writeFileSync(path.join(objects, 'a9', hash), 'abc');
  const index = {
    virtual: true,
    objects: {
      'sounds/random/click.ogg': { hash, size: 3 },
      'lang/missing.lang': { hash: 'f'.repeat(40), size: 9 }, // not downloaded: skipped, not fatal
      '../../escape.txt': { hash, size: 3 },
    },
  };
  assert.equal(await reconstructAssets(index, objects, target), target);
  assert.equal(fs.readFileSync(path.join(target, 'sounds', 'random', 'click.ogg'), 'utf8'), 'abc');
  assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
  assert.equal(fs.existsSync(path.join(target, 'lang', 'missing.lang')), false);
});
