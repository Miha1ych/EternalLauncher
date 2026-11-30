const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const { signedMessage } = require('../../electron/mc/updateFormat');
const site = require('../../electron/mc/siteFetch');

// Catches a stalled installer leaving the updater stuck in the same download on retry.
test('a stalled installer is cancelled and a fresh download can succeed', { timeout: 2000 }, async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const payload = Buffer.from('test installer bytes');
  const manifest = {
    version: '0.1.14', file: 'test-update.exe', size: payload.length,
    sha256: crypto.createHash('sha256').update(payload).digest('hex'),
  };
  manifest.signature = crypto.sign(null, signedMessage(manifest), privateKey).toString('base64');
  let downloads = 0;
  let cancellations = 0;
  let pendingStream;
  t.after(() => { if (pendingStream && !cancellations) pendingStream.close(); });
  t.mock.method(site, 'siteFetch', async (url) => {
    if (url.pathname.endsWith('/latest.json')) return Response.json(manifest);
    if (++downloads > 1) return new Response(payload);
    return new Response(new ReadableStream({
      start(controller) { pendingStream = controller; controller.enqueue(payload.subarray(0, 1)); },
      cancel() { cancellations++; },
    }));
  });
  const keyMock = t.mock.method(crypto, 'createPublicKey', () => publicKey);
  const updater = require('../../electron/mc/updater');
  keyMock.mock.restore();
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => realSetTimeout(fn, ms === 30_000 ? 15 : ms, ...args));
  const feed = 'https://example.invalid/latest.json';
  const dir = path.join(app.getPath('userData'), 'updates');
  const failed = await Promise.race([updater.download(feed), delay(250, null)]);
  assert.ok(failed, 'the updater must return an error after a stalled stream');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /example\.invalid.*30 секунд/);
  assert.equal(cancellations, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(await updater.download(feed), { ok: true, version: manifest.version });
  assert.equal(downloads, 2);
  assert.deepEqual(fs.readFileSync(path.join(dir, manifest.file)), payload);
});
