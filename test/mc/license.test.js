// Catches silent breaks of the sign-in gate:
//  - a PC clock that once ran ahead (a year) locking out every later license from the site for good, even after signing in again;
//  - the opposite: winding Windows back making an expired license valid again;
//  - a slow MachineGuid read (timeout) swapping the device id for a fallback one, which shows the license as "another computer" and
//    takes a second device slot on the site.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

// A development key is honoured outside an installed build (see license.js): the tests sign their own licenses with it.
const keys = crypto.generateKeyPairSync('ed25519');
process.env.ETERNAL_LICENSE_PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });
delete process.env.ETERNAL_NO_LICENSE;
const license = require('../../electron/mc/license');
const store = require('../../electron/store');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
const NOW = Date.now();

function sign(payload, privateKey = keys.privateKey) {
  const b64 = Buffer.from(JSON.stringify({ v: 1, u: 'player', d: 'dev-1', ...payload })).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(`eternal-launcher-license\n${b64}`), privateKey).toString('base64url');
  return `${b64}.${sig}`;
}

test('evaluateLicense: table of cases', () => {
  const fresh = sign({ iat: NOW, exp: NOW + 2 * DAY });
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  const base = { publicKey: keys.publicKey, deviceId: 'dev-1', now: NOW, clock: undefined };
  const cases = [
    ['fresh license', fresh, {}, true, undefined],
    ['signed by another key', sign({ iat: NOW, exp: NOW + DAY }, other), {}, false, 'invalid'],
    ['garbage', 'abc.def', {}, false, 'invalid'],
    ['another computer', fresh, { deviceId: 'dev-2' }, false, 'device'],
    ['device not known yet', fresh, { deviceId: null }, false, 'device_unknown'],
    ['expired', sign({ iat: NOW - 3 * DAY, exp: NOW - DAY }), {}, false, 'expired'],
    ['PC clock far behind the site', fresh, { now: NOW - DAY }, false, 'clock'],
    ['PC clock a bit behind the site (within slack)', fresh, { now: NOW - HOUR }, true, undefined],
    // regression: a clock that ran a year ahead before this license was issued must not expire it
    ['old seen number far in the future + fresh token', fresh, { clock: NOW + YEAR }, true, undefined],
    ['seen record of an older license far in the future + fresh token', fresh, { clock: { iat: NOW - 5 * DAY, seen: NOW + YEAR } }, true, undefined],
    // rollback guard: time seen while holding THIS license can't be undone by winding the clock back
    ['clock wound back after this license expired',
      sign({ iat: NOW - 3 * DAY, exp: NOW - DAY }), { now: NOW - 2 * DAY, clock: { iat: NOW - 3 * DAY, seen: NOW } }, false, 'expired'],
    ['clock wound back, still within this license', fresh, { now: NOW - HOUR, clock: { iat: NOW, seen: NOW + DAY } }, true, undefined],
    ['old seen number within slack still guards',
      sign({ iat: NOW - 2 * HOUR, exp: NOW - HOUR }), { now: NOW - 90 * 60 * 1000, clock: NOW - HOUR / 2 }, false, 'expired'],
  ];
  for (const [name, token, over, valid, reason] of cases) {
    const r = license.evaluateLicense(token, { ...base, ...over });
    assert.equal(r.valid, valid, name);
    assert.equal(r.reason, reason, name);
  }
});

test('stored state: a far-future seen from an earlier run does not lock out a fresh license', (t) => {
  const device = license.deviceId();
  if (!device) { t.skip('MachineGuid read timed out on this machine'); return; }
  store.set('license', { token: sign({ d: device, iat: NOW, exp: NOW + DAY }) });
  store.set('licenseSeen', NOW + YEAR);
  store.delete('licenseClock');
  assert.equal(license.isValid(), true);

  // ... and the same license, once the clock has moved past its expiry, stays expired when the clock is wound back.
  store.set('licenseClock', { iat: NOW, seen: NOW + 2 * DAY });
  assert.equal(license.isValid(), false);
  assert.equal(license.status().reason, 'expired');

  license.logout();
  assert.equal(store.get('licenseClock'), undefined);
  assert.equal(store.get('licenseSeen'), undefined);
});

test('device id: a timed-out MachineGuid read is retried, not replaced by a fallback id', () => {
  let t = 0;
  const reads = [{ transient: true }, { guid: 'guid-1' }];
  const kv = new Map();
  const get = license.makeDeviceId({ readGuid: () => reads.shift(), kv, hostname: () => 'pc', now: () => t });
  assert.equal(get(), null);
  assert.equal(kv.has('deviceSeed'), false, 'no fallback seed on a timeout');
  assert.equal(get(), null, 'not retried at once (a blocking read per IPC call)');
  t += 60_000;
  const id = get();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(get(), id, 'cached after success');
});

test('device id: a stable failure uses the fallback seed kept in the config', () => {
  const kv = new Map();
  const get = license.makeDeviceId({ readGuid: () => ({ missing: true }), kv, hostname: () => 'pc', now: () => 0 });
  const id = get();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.ok(kv.get('deviceSeed'));
  const again = license.makeDeviceId({ readGuid: () => ({ missing: true }), kv, hostname: () => 'pc', now: () => 0 })();
  assert.equal(again, id, 'same id on the next start');
});
