// Chunk palettes pack block indices into 64-bit longs. Two layouts exist:
// 1.13-1.15 entries run across long boundaries, 1.16+ entries never straddle (the tail of each long is padding).
// Getting it wrong gives a map that "looks plausible" but is garbage - nobody notices by eye.
// The packer below follows the format description with BigInt, independently of the code under test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { unpack } = require('../../electron/mc/worldmap/nbtLite');

function pack(values, bits, straddling) {
  const longs = [];
  const mask = (1n << BigInt(bits)) - 1n;
  if (straddling) {
    const total = Math.ceil((values.length * bits) / 64);
    for (let i = 0; i < total; i++) longs.push(0n);
    values.forEach((v, i) => {
      const bit = BigInt(i * bits);
      const li = Number(bit / 64n);
      const off = bit % 64n;
      longs[li] |= (BigInt(v) & mask) << off;
      if (off + BigInt(bits) > 64n) longs[li + 1] |= (BigInt(v) & mask) >> (64n - off);
    });
  } else {
    const per = Math.floor(64 / bits);
    const total = Math.ceil(values.length / per);
    for (let i = 0; i < total; i++) longs.push(0n);
    values.forEach((v, i) => {
      longs[Math.floor(i / per)] |= (BigInt(v) & mask) << BigInt((i % per) * bits);
    });
  }
  const buf = Buffer.alloc(longs.length * 8);
  longs.forEach((l, i) => buf.writeBigUInt64BE(BigInt.asUintN(64, l), i * 8));
  return buf;
}

function check(bits, straddling) {
  const n = 4096;
  const max = 2 ** bits;
  // Deterministic, covers 0 and max-1 at every position class.
  const values = Array.from({ length: n }, (_, i) => (i * 2654435761 + (i >> 3)) % max);
  values[0] = max - 1; values[n - 1] = max - 1;
  const buf = pack(values, bits, straddling);
  for (let i = 0; i < n; i++) {
    const got = unpack(buf, i, bits, straddling);
    if (got !== values[i]) assert.fail(`bits=${bits} straddling=${straddling} index ${i}: got ${got}, want ${values[i]}`);
  }
}

for (const bits of [4, 5, 6, 7, 9, 12, 13, 15, 16, 31]) {
  test(`1.16+ layout (no straddling), ${bits} bits`, () => check(bits, false));
  test(`1.13-1.15 layout (straddling), ${bits} bits`, () => check(bits, true));
}
