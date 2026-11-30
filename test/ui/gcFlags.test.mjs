// Ловит тихую потерю чужих JVM-флагов при переключении G1/ZGC (-XX:+UnlockExperimentalVMOptions нужен и для JVMCI).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setGc, detectGc } from '../../src/utils/gcFlags.js';

const BASE = '-Xmx4G -Dfoo=bar -XX:+UnlockExperimentalVMOptions -XX:+EnableJVMCI -XX:MaxGCPauseMillis=100';

test('переключение на ZGC не срезает UnlockExperimentalVMOptions и чужие флаги', () => {
  const z = setGc(BASE, 'zgc');
  assert.equal(detectGc(z), 'zgc');
  for (const f of ['-Xmx4G', '-Dfoo=bar', '-XX:+UnlockExperimentalVMOptions', '-XX:+EnableJVMCI']) assert.ok(z.split(' ').includes(f), f);
  assert.ok(!z.includes('MaxGCPauseMillis'));
});

test('g1 -> zgc -> g1 устойчиво', () => {
  const g1 = setGc(BASE, 'g1');
  const back = setGc(setGc(g1, 'zgc'), 'g1');
  assert.equal(detectGc(back), 'g1');
  assert.equal(setGc(back, 'g1'), back);
  for (const f of ['-Xmx4G', '-Dfoo=bar', '-XX:+UnlockExperimentalVMOptions', '-XX:+EnableJVMCI']) assert.ok(back.split(' ').includes(f), f);
});
