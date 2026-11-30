// Technic packs are downloaded from addresses the pack author typed (Solder server, mod zips). Silent holes caught here: the API fell back
// to plain http when https failed (anyone on the path could hand over a different pack), http Solder / zip addresses were taken as they
// are, and the md5 Solder gives for every zip was thrown away, so a swapped or cut zip was unpacked into the game.
const test = require('node:test');
const assert = require('node:assert/strict');
const technic = require('../../electron/mc/technic');

let seq = 0;
const uniqueSlug = () => `pack-${process.pid}-${seq += 1}`;

// routes: [[prefix, body | (url) => body]]; anything else: a network error. Every asked URL is recorded.
async function withRoutes(routes, fn) {
  const saved = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const hit = routes.find(([prefix]) => String(url).startsWith(prefix));
    if (!hit) throw new TypeError('fetch failed');
    const body = typeof hit[1] === 'function' ? hit[1](String(url)) : hit[1];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return { result: await fn(), asked }; } catch (err) { return { error: err, asked }; } finally { globalThis.fetch = saved; }
}

test('the API is never asked over plain http', async () => {
  const { error, asked } = await withRoutes([], () => technic.getModpack(uniqueSlug()));
  assert.ok(error);
  assert.ok(asked.length > 0);
  assert.ok(asked.every((u) => u.startsWith('https://')), asked.join(' '));
});

test('a Solder server on http is refused', async () => {
  const slug = uniqueSlug();
  const { error, asked } = await withRoutes([
    ['https://api.technicpack.net/modpack/', { name: slug, solder: 'http://solder.example/api/' }],
  ], () => technic.getBuilds(slug));
  assert.ok(error, 'expected a refusal');
  assert.ok(!asked.some((u) => u.startsWith('http://')));
});

test('a build keeps the md5 of every zip and refuses an http zip', async () => {
  const slug = uniqueSlug();
  const routes = [
    ['https://api.technicpack.net/modpack/', { name: slug, solder: 'https://solder.example/api/' }],
    ['https://solder.example/api/modpack/', {
      minecraft: '1.12.2',
      mods: [{
        name: 'a', version: '1', url: 'https://cdn.example/a.zip', md5: '900150983CD24FB0D6963F7D28E17F72', filesize: 3,
      }],
    }],
  ];
  const { result, error } = await withRoutes(routes, () => technic.getBuild(slug, '1.0'));
  assert.ifError(error);
  assert.equal(result.mods[0].md5, '900150983cd24fb0d6963f7d28e17f72');

  const slug2 = uniqueSlug();
  const bad = await withRoutes([
    ['https://api.technicpack.net/modpack/', { name: slug2, solder: 'https://solder.example/api/' }],
    ['https://solder.example/api/modpack/', { minecraft: '1.12.2', mods: [{ name: 'b', version: '1', url: 'http://cdn.example/b.zip' }] }],
  ], () => technic.getBuild(slug2, '1.0'));
  assert.ok(bad.error, 'an http zip must be refused');
});

test('a plain pack on http is refused', async () => {
  const slug = uniqueSlug();
  const { error } = await withRoutes([
    ['https://api.technicpack.net/modpack/', { name: slug, url: 'http://files.example/pack.zip', minecraft: '1.7.10' }],
  ], () => technic.getBuild(slug, '1'));
  assert.ok(error);
});
