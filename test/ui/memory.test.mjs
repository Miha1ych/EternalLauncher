// Ловит потолок памяти выше всей оперативной памяти машины (Math.max(4096, ...) на 2-4 ГБ).
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryCap } from '../../src/utils/memory.js';

test('memoryCap не превышает память машины', () => {
  assert.equal(memoryCap(2048), 2048);
  assert.equal(memoryCap(4096), 4096);
  assert.equal(memoryCap(8192), 6144);
  assert.equal(memoryCap(32768), 24576);
});
