import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRecap } from '../../src/utils/recap.js';

// Catches playtime on either side of New Year leaking into the wrong recap.
test('the recap counts only the part of each session inside its year', () => {
  const minute = 60_000;
  const instances = [{ id: 'before', mcVersion: '1.20.1' }, { id: 'after', mcVersion: '1.21.1' }];
  const sessions = [
    { instanceId: 'before', start: +new Date(2025, 11, 31, 23, 0), durationMs: 100 * minute },
    { instanceId: 'after', start: +new Date(2026, 11, 31, 23, 30), durationMs: 120 * minute },
  ];
  const r = computeRecap(sessions, instances, new Date(2027, 0, 2));
  assert.equal(r.year, 2026);
  assert.equal(r.total, 70 * minute);
  assert.equal(r.count, 2);
  assert.equal(r.longest.durationMs, 40 * minute);
  assert.equal(r.activeDays, 2);
  assert.deepEqual(r.bestDay, { key: '2026-01-01', ms: 40 * minute });
  assert.deepEqual(r.top.map(({ id, ms }) => [id, ms]), [['before', 40 * minute], ['after', 30 * minute]]);
  assert.equal(r.months[0], 40 * minute);
  assert.equal(r.months[11], 30 * minute);
});
