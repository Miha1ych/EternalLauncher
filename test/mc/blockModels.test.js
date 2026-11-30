// Ловит тихую потерю моделей блоков старых версий: в блокстейтах 1.8-1.12 "model": "stone" значит
// models/block/stone.json, и без этой подстановки все такие блоки молча пропадали из 3D-просмотра.
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveBlockParts } = require('../../electron/mc/blockModels');

function fakeZip(files) {
  return {
    getEntry: (p) => (p in files ? { getData: () => Buffer.from(JSON.stringify(files[p])) } : null),
  };
}

const MODEL = {
  textures: { all: 'block/stone' },
  elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#all' }, down: { texture: '#all' } } }],
};

test('old-style blockstate model "stone" resolves to models/block/stone.json', () => {
  const zip = fakeZip({
    'assets/minecraft/blockstates/stone.json': { variants: { normal: { model: 'stone' } } },
    'assets/minecraft/models/block/stone.json': MODEL,
  });
  assert.ok(resolveBlockParts(zip, new Map(), 'minecraft:stone', {}));
});

test('a model id that already has a folder is used as is', () => {
  const zip = fakeZip({
    'assets/minecraft/blockstates/stone.json': { variants: { '': { model: 'block/stone' } } },
    'assets/minecraft/models/block/stone.json': MODEL,
  });
  assert.ok(resolveBlockParts(zip, new Map(), 'minecraft:stone', {}));
});
