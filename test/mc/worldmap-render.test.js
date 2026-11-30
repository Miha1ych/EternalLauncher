// Ловит тихие поломки карты мира: чанк 1.13+ со статусом 'postprocessed' молча пропадал с карты (регулярка
// ждала только 'full'), а один битый чанк ронял отрисовку всего региона.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { renderRegion, SIZE } = require('../../electron/mc/worldmap/regionRender');

// ---- tiny NBT writer (test only) ----
const str = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const named = (type, name, payload) => Buffer.concat([Buffer.from([type]), str(name), payload]);
const nInt = (name, v) => named(3, name, i32(v));
const nByte = (name, v) => named(1, name, Buffer.from([v & 0xff]));
const nStr = (name, s) => named(8, name, str(s));
const nCompound = (name, fields) => named(10, name, Buffer.concat([...fields, Buffer.from([0])]));
const nList = (name, itemType, items) => named(9, name, Buffer.concat([Buffer.from([itemType]), i32(items.length), ...items]));

function section(y, paletteNames, longCount = 0) {
  const fields = [
    nByte('Y', y),
    nList('Palette', 10, paletteNames.map((n) => Buffer.concat([nStr('Name', n), Buffer.from([0])]))),
  ];
  if (longCount) fields.push(named(12, 'BlockStates', Buffer.concat([i32(longCount), Buffer.alloc(longCount * 8)])));
  return Buffer.concat([...fields, Buffer.from([0])]);
}

function chunkNbt({ status, sections }) {
  const level = nCompound('Level', [nStr('Status', status), nList('Sections', 10, sections)]);
  return Buffer.concat([Buffer.from([10]), str(''), nInt('DataVersion', 1519), level, Buffer.from([0])]);
}

// Region file: 8 KiB header (offset table + timestamps), then chunks each padded to 4 KiB sectors.
function buildRegion(chunksByIndex) {
  const header = Buffer.alloc(8192);
  const bodies = [];
  let sector = 2;
  for (const [index, nbt] of Object.entries(chunksByIndex)) {
    const z = zlib.deflateSync(nbt);
    const len = Buffer.alloc(5);
    len.writeInt32BE(z.length + 1);
    len[4] = 2; // zlib
    const raw = Buffer.concat([len, z]);
    const sectors = Math.ceil(raw.length / 4096);
    header.writeUInt32BE(((sector << 8) | sectors) >>> 0, Number(index) * 4);
    bodies.push(Buffer.concat([raw, Buffer.alloc(sectors * 4096 - raw.length)]));
    sector += sectors;
  }
  return Buffer.concat([header, ...bodies]);
}

const goodChunk = (status) => chunkNbt({ status, sections: [section(0, ['minecraft:stone'])] });
// Two palette entries but only 1 long of BlockStates: reading block indices runs off the end.
const brokenChunk = () => chunkNbt({ status: 'full', sections: [section(0, ['minecraft:air', 'minecraft:stone'], 1)] });

const alphaAt = (res, px, pz) => res.rgba[(pz * SIZE + px) * 4 + 3];

test('a chunk with status "postprocessed" is drawn', () => {
  const res = renderRegion(buildRegion({ 0: goodChunk('postprocessed') }));
  assert.equal(res.chunks, 1);
  assert.equal(alphaAt(res, 3, 3), 255);
});

test('status "fullchunk" and "minecraft:full" are drawn, half-generated ones are not', () => {
  assert.equal(renderRegion(buildRegion({ 0: goodChunk('fullchunk') })).chunks, 1);
  assert.equal(renderRegion(buildRegion({ 0: goodChunk('minecraft:full') })).chunks, 1);
  assert.equal(renderRegion(buildRegion({ 0: goodChunk('carvers') })).chunks, 0);
});

test('a corrupt chunk does not blank its neighbour', () => {
  // chunk 0 is broken, chunk 1 (cx = 1) is fine
  const res = renderRegion(buildRegion({ 0: brokenChunk(), 1: goodChunk('full') }));
  assert.equal(res.chunks, 1);
  assert.equal(alphaAt(res, 16 + 5, 5), 255, 'the neighbouring chunk is rendered');
});
