// A Fabric/Quilt build must start without the internet once it has started with it: the loader profile used to be fetched on every launch
// and never kept, so a dead meta.fabricmc.net (or no network) made an already installed build unplayable.
const test = require('node:test');
const assert = require('node:assert/strict');
const fabric = require('../../electron/mc/fabric');

const PROFILE = {
  id: 'fabric-loader-0.16.9-1.21.1', inheritsFrom: '1.21.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', libraries: [],
};

async function withFetch(impl, fn) {
  const saved = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = saved; }
}

test('the profile is kept and used when the meta server is out of reach', async () => {
  const got = await withFetch(async () => new Response(JSON.stringify(PROFILE), { status: 200 }), () => fabric.getFabricProfile('1.21.1', '0.16.9'));
  assert.equal(got.mainClass, PROFILE.mainClass);
  const offline = await withFetch(async () => { throw new TypeError('fetch failed'); }, () => fabric.getFabricProfile('1.21.1', '0.16.9'));
  assert.equal(offline.mainClass, PROFILE.mainClass);
});

test('no saved profile and no network: the network error', async () => {
  await withFetch(async () => { throw new TypeError('fetch failed'); }, () => assert.rejects(fabric.getQuiltProfile('1.20.1', '0.29.0')));
});

test('a version string with a path in it is refused before anything is written', async () => {
  let asked = false;
  await withFetch(async () => { asked = true; throw new TypeError('fetch failed'); }, () => assert.rejects(fabric.getFabricProfile('../../x', '0.16.9')));
  assert.equal(asked, false);
});
