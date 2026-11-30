// Ловит тихие поломки схематик: у Litematica размер региона бывает отрицательным, и тогда блоки лежат
// НАЗАД от Position (раньше схема смещалась на размер региона); copyTo брал destName из сырого имени от окна
// и писал за пределы папки схематик, а имя без расширения превращалось в пустую основу.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const schematics = require('../../electron/mc/schematics');
const { regionOrigin, decodeRegion } = schematics._test;

test('regionOrigin: positive size starts at Position', () => {
  assert.deepEqual(regionOrigin({ Position: { x: 10, y: 4, z: -3 }, Size: { x: 3, y: 2, z: 5 } }), { x: 10, y: 4, z: -3 });
});

test('regionOrigin: negative size on an axis starts at Position + Size + 1', () => {
  const o = regionOrigin({ Position: { x: 10, y: 4, z: -3 }, Size: { x: -3, y: 2, z: -5 } });
  assert.deepEqual(o, { x: 8, y: 4, z: -7 });
});

test('regionOrigin: a missing Position means the origin', () => {
  assert.deepEqual(regionOrigin({ Size: { x: -1, y: 1, z: 1 } }), { x: 0, y: 0, z: 0 });
});

test('decodeRegion still reads the absolute size of a negative region', () => {
  const d = decodeRegion({
    Size: { x: -2, y: 1, z: 1 },
    BlockStatePalette: [{ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }],
    BlockStates: [0b0100n], // 2 bits per entry: block 0 = air, block 1 = stone
  });
  assert.equal(d.sizeX, 2);
  assert.deepEqual(d.blocks.map((b) => [b.x, b.name]), [[1, 'minecraft:stone']]);
});

function put(instanceId, name, content) {
  const dir = schematics.schematicsDir(instanceId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

test('copyTo keeps the copy inside the target schematics folder', () => {
  put('aaaaaaaa-0001', 'house.schem', 'x');
  const destDir = schematics.schematicsDir('bbbbbbbb-0001');
  const name = schematics.copyTo('aaaaaaaa-0001', '..\\..\\..\\house.schem', 'bbbbbbbb-0001');
  assert.equal(name, 'house.schem');
  assert.ok(fs.existsSync(path.join(destDir, 'house.schem')));
  assert.equal(fs.existsSync(path.join(destDir, '..', '..', 'house.schem')), false);
});

test('copyTo of a name without an extension numbers the copy instead of emptying the name', () => {
  put('aaaaaaaa-0002', 'plain', 'x');
  assert.equal(schematics.copyTo('aaaaaaaa-0002', 'plain', 'bbbbbbbb-0002'), 'plain');
  assert.equal(schematics.copyTo('aaaaaaaa-0002', 'plain', 'bbbbbbbb-0002'), 'plain (2)');
});
