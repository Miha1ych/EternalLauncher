// Ловит два тихих сбоя журнала игры: сдвиг ключей строк при переполнении буфера и потерю уже пришедших строк
// при позднем ответе getLiveLog.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLogBuffer, pushLog, mergeInitialLog, logSnapshot,
} from '../../src/utils/logBuffer.js';

test('base считает выпавшие строки: номер строки на экране не меняется при переполнении', () => {
  const buf = createLogBuffer();
  const all = Array.from({ length: 10 }, (_, i) => `line ${i}\n`);
  pushLog(buf, all, 4);
  const { text, base } = logSnapshot(buf);
  assert.equal(base, 6);
  assert.equal(text.split('\n')[0], 'line 6');
  pushLog(buf, ['line 10\n'], 4);
  const s2 = logSnapshot(buf);
  assert.equal(s2.base, 7);
  assert.equal(s2.text.split('\n')[0], 'line 7'); // «line 7» было под номером 7 и осталось 7
});

test('начальный журнал склеивается с уже пришедшими строками без дублей и потерь', () => {
  const buf = createLogBuffer();
  pushLog(buf, ['c\n', 'd\n']);
  mergeInitialLog(buf, ['a\n', 'b\n', 'c\n']);
  assert.equal(logSnapshot(buf).text, 'a\nb\nc\nd\n');

  const buf2 = createLogBuffer();
  pushLog(buf2, ['x\n']);
  mergeInitialLog(buf2, ['a\n', 'b\n']);
  assert.equal(logSnapshot(buf2).text, 'a\nb\nx\n');

  const buf3 = createLogBuffer();
  mergeInitialLog(buf3, ['a\n']);
  assert.equal(logSnapshot(buf3).text, 'a\n');
});
