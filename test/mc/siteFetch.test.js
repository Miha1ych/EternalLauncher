// Catches a silent break: a POST to the site (the one-time Telegram code, login) sent a second time through Node after Chromium had already
// delivered it, which spends the code and makes the sign-in fail with "code expired". Only a failure before the connection may be retried.
const test = require('node:test');
const assert = require('node:assert/strict');
const electron = require('electron');

// Both stacks are swapped for fakes before siteFetch (and netFetch, which captures Node's fetch on load) is required.
const calls = [];
let netBehaviour = null;
electron.app.isReady = () => true;
electron.net.fetch = async (href, init) => { calls.push(['net', init.method || 'GET']); return netBehaviour(); };
globalThis.fetch = async (href, init) => { calls.push(['node', (init && init.method) || 'GET']); return { ok: true, status: 200, via: 'node' }; };
const { siteFetch } = require('../../electron/mc/siteFetch');

const fail = (msg) => () => { throw new Error(msg); };

async function run(method, netError) {
  calls.length = 0;
  netBehaviour = fail(netError);
  try {
    const res = await siteFetch('https://example.invalid/api', () => ({ method }));
    return { res, calls: calls.map((c) => c[0]) };
  } catch (err) {
    return { err, calls: calls.map((c) => c[0]) };
  }
}

test('GET falls back to Node on any Chromium failure', async () => {
  for (const e of ['net::ERR_CONNECTION_RESET', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_EMPTY_RESPONSE']) {
    const r = await run('GET', e);
    assert.deepEqual(r.calls, ['net', 'node'], e);
    assert.equal(r.res.via, 'node');
  }
});

test('POST is retried through Node only when Chromium never connected', async () => {
  const before = ['net::ERR_NAME_NOT_RESOLVED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_PROXY_CONNECTION_FAILED',
    'net::ERR_TUNNEL_CONNECTION_FAILED', 'net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_CONNECTION_TIMED_OUT'];
  for (const e of before) {
    const r = await run('POST', e);
    assert.deepEqual(r.calls, ['net', 'node'], e);
  }
  const after = ['net::ERR_CONNECTION_RESET', 'net::ERR_EMPTY_RESPONSE', 'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_CLOSED', 'The operation was aborted'];
  for (const e of after) {
    const r = await run('POST', e);
    assert.deepEqual(r.calls, ['net'], `${e}: must not be sent twice`);
    assert.ok(r.err, e);
    assert.match(r.err.chromium, /ERR_|aborted/, 'the reason is kept for the error text');
  }
});
