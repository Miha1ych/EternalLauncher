// Ловит тихую поломку парсеров NBT: вредный level.dat/.litematic/чанк с отрицательной или огромной длиной
// массива вешал главный процесс вечным циклом или съедал всю память. Разбор гоняется в worker_threads с
// потолком времени и памяти, чтобы красный тест не вешал весь прогон.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { Worker } = require('worker_threads');
const { parseNbtFile, writeServersDat } = require('../../electron/mc/nbt');

const NBT_JS = path.resolve(__dirname, '../../electron/mc/nbt.js');
const NBT_LITE_JS = path.resolve(__dirname, '../../electron/mc/worldmap/nbtLite.js');

const WORKER_CODE = `
const { parentPort, workerData } = require('worker_threads');
const { module: mod, fn, hex } = workerData;
try {
  const m = require(mod);
  m[fn](Buffer.from(hex, 'hex'));
  parentPort.postMessage('parsed');
} catch (e) {
  parentPort.postMessage('threw');
}
`;

// 'threw' - parser refused quickly; 'parsed' - accepted; 'hung'/'died' - the bug.
function runHostile(mod, fn, hex, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const w = new Worker(WORKER_CODE, {
      eval: true,
      workerData: { module: mod, fn, hex },
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    const timer = setTimeout(() => { w.terminate(); resolve('hung'); }, timeoutMs);
    w.once('message', (m) => { clearTimeout(timer); w.terminate(); resolve(m); });
    w.once('error', () => { clearTimeout(timer); resolve('died'); });
    w.once('exit', () => { clearTimeout(timer); resolve('died'); });
  });
}

// Root compound with one tag named "" of the given payload.
const BYTE_ARRAY_NEGATIVE = '0a0000' + '070000' + 'fffffff9' + '00';
const LIST_HUGE = '0a0000' + '090000' + '01' + '7fffffff' + '00';
const INT_ARRAY_NEGATIVE = '0a0000' + '0b0000' + 'fffffff0' + '00';
const LONG_ARRAY_HUGE = '0a0000' + '0c0000' + '7fffffff' + '00';
const TRUNCATED_INT = '0a0000' + '030000' + '0001';

function deepNbt(levels) {
  // root compound -> nested lists-of-lists, `levels` deep
  return '0a0000' + '090000' + ('09' + '00000001').repeat(levels) + '00';
}

for (const [name, mod, fn] of [['nbt.js', NBT_JS, 'parseNbtFile'], ['nbtLite.js', NBT_LITE_JS, 'readNbt']]) {
  for (const [label, hex] of [
    ['negative byte array length', BYTE_ARRAY_NEGATIVE],
    ['huge list length over a tiny buffer', LIST_HUGE],
    ['negative int array length', INT_ARRAY_NEGATIVE],
    ['huge long array length', LONG_ARRAY_HUGE],
    ['truncated payload', TRUNCATED_INT],
    ['absurd nesting depth', deepNbt(20000)],
  ]) {
    test(`${name}: ${label} is refused fast`, async () => {
      assert.equal(await runHostile(mod, fn, hex), 'threw');
    });
  }
}

test('nbt.js reads TAG_Byte as signed', () => {
  // root compound { b: byte -1 }
  const buf = Buffer.from('0a0000' + '0100' + '0162' + 'ff' + '00', 'hex');
  assert.equal(parseNbtFile(buf).b, -1);
});

test('servers.dat flags 0/1 survive the signed byte read', () => {
  const back = parseNbtFile(writeServersDat([{ ip: 'a', name: 'b', acceptTextures: 1, hidden: true }])).servers[0];
  assert.equal(back.acceptTextures, 1);
  assert.equal(back.hidden, 1);
});

test('sane nested data still parses', () => {
  const buf = Buffer.from('0a0000' + '090001' + '6c' + '03' + '00000002' + '00000007' + 'fffffffe' + '00', 'hex');
  assert.deepEqual(parseNbtFile(buf).l, [7, -2]);
});
