const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { checksumFor, verifySignature } = require('./horizon');
const { SDK_MIRROR } = require('./horizonCompiler');

const INDEX_LIMIT = 64 * 1024;
const MAX_ASSET = 512 * 1024 * 1024;
const BLOCK_BYTES = 16 * 1024;
const PARALLEL = 28;
const READ_AHEAD = 192 * BLOCK_BYTES;
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const withoutQuery = (url) => url.split('?')[0];
const timeLimit = (signal, ms) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
const runFile = promisify(execFile);

async function readBounded(response, limit) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} при загрузке SDK Horizon`);
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(parts, size);
      size += value.length;
      if (size > limit) throw new Error('Превышен ожидаемый размер файла SDK Horizon');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function small(release, file, signal) {
  const url = `${SDK_MIRROR}/${release}/${file}`;
  return readBounded(await fetch(url, { signal: timeLimit(signal, 25_000), redirect: 'error' }), INDEX_LIMIT);
}

async function signedIndex(home, release, subject, signature, signal) {
  const files = ['sdk.json', 'SHA256SUMS', signature];
  const dir = path.join(home, 'sdk-indexes', subject);
  function verify([bytes, sums, sig]) {
    verifySignature(subject, sums, sig);
    if (digest(bytes) !== checksumFor(sums, 'sdk.json')) throw new Error('Контрольная сумма sdk.json не совпала с подписанным списком Horizon');
    return { index: JSON.parse(bytes.toString('utf8')), files: new Map(files.map((file, i) => [file, [bytes, sums, sig][i]])) };
  }
  try { return verify(await Promise.all(files.map((file) => fsp.readFile(path.join(dir, file))))); }
  catch { /* incomplete or invalid local index, obtain the signed release again */ }
  const result = verify(await Promise.all(files.map((file) => small(release, file, signal))));
  await fsp.mkdir(dir, { recursive: true });
  await Promise.all(Array.from(result.files, ([file, bytes]) => fsp.writeFile(path.join(dir, file), bytes)));
  return result;
}

async function readRange(url, size, start, end, signal) {
  const expected = end - start + 1;
  for (let trial = 0; ; trial += 1) {
    try {
      if (trial % 2 && process.platform === 'win32') return await systemRange(url, size, start, end, signal);
      const response = await fetch(url, {
        headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity', Connection: 'close' },
        signal: timeLimit(signal, 3500), redirect: 'error',
      });
      if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${size}`) {
        await response.body?.cancel();
        const retryable = response.status === 429 || response.status >= 500;
        throw Object.assign(new Error(`Зеркало SDK вернуло неверный диапазон для ${url.split('/').at(-1)} (HTTP ${response.status})`), { retryable });
      }
      const bytes = await readBounded(response, expected);
      if (bytes.length !== expected) throw new Error('Зеркало SDK оборвало передачу');
      return bytes;
    } catch (error) {
      if (signal.aborted || error.retryable === false || trial === 8) throw error;
    }
  }
}

// Windows' system HTTP client can finish a range on connections where Node's HTTP client stalls.
async function systemRange(url, size, start, end, signal) {
  const expected = end - start + 1;
  const { stdout } = await runFile('curl.exe', [
    '--fail', '--silent', '--show-error', '--max-time', '7', '--connect-timeout', '4', '--proto', '=https',
    '--range', `${start}-${end}`, '--header', 'Accept-Encoding: identity', '--dump-header', '-', url,
  ], { encoding: 'buffer', windowsHide: true, maxBuffer: expected + 16_384, signal });
  // Dumped headers can include a proxy's CONNECT response. The last header must be the signed file's exact range.
  let body = stdout;
  for (;;) {
    const boundary = body.indexOf('\r\n\r\n');
    if (boundary < 0) throw new Error('Зеркало SDK не вернуло заголовки диапазона');
    const header = body.subarray(0, boundary).toString('latin1');
    body = body.subarray(boundary + 4);
    if (/^HTTP\/[^ ]+ 200 Connection established/i.test(header)) continue;
    const accepted = header.split('\r\n').some((line) => line.toLowerCase() === `content-range: bytes ${start}-${end}/${size}`);
    if (!/^HTTP\/[^ ]+ 206\b/.test(header) || !accepted || body.length !== expected) {
      throw new Error('Системная загрузка SDK вернула неверный диапазон');
    }
    return body;
  }
}

// Limit read-ahead to keep memory and mirror connections bounded, even for the engine archive.
async function* ranges(url, size, from, signal) {
  const controller = new AbortController();
  const transfer = AbortSignal.any([signal, controller.signal]);
  const jobs = new Map();
  const fetching = new Set();
  let next = from;
  let consumed = from;
  function fill() {
    while (!transfer.aborted && fetching.size < PARALLEL && next < size && next - consumed < READ_AHEAD) {
      const start = next;
      next += BLOCK_BYTES;
      const job = readRange(url, size, start, Math.min(next, size) - 1, transfer)
        .then((value) => ({ value }), (error) => ({ error }));
      jobs.set(start, job);
      fetching.add(job);
      void job.then(() => { fetching.delete(job); fill(); });
    }
  }
  try {
    fill();
    for (let start = from; start < size; start += BLOCK_BYTES) {
      const { value, error } = await jobs.get(start);
      if (error) throw error;
      jobs.delete(start);
      consumed += value.length;
      fill();
      yield value;
    }
  } finally {
    controller.abort();
    await Promise.all(fetching);
  }
}

async function serveAsset(response, dir, url, name, asset, onStep, signal) {
  if (!Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_ASSET || !/^[0-9a-f]{64}$/.test(asset.sha256)) {
    throw new Error(`Неверная запись SDK для ${name}`);
  }
  await fsp.mkdir(dir, { recursive: true });
  const dest = path.join(dir, name);
  const local = await fsp.stat(dest).catch(() => null);
  response.setHeader('Content-Length', asset.size);
  async function verified(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
    return hash.digest('hex') === asset.sha256;
  }
  if (local?.isFile() && local.size === asset.size) {
    if (await verified(dest)) {
      await pipeline(fs.createReadStream(dest), response, { signal });
      return;
    }
  }
  const tmp = `${dest}.partial`;
  const partial = await fsp.stat(tmp).catch(() => null);
  if (partial?.isFile() && partial.size === asset.size && await verified(tmp)) {
    await fsp.rename(tmp, dest);
    await pipeline(fs.createReadStream(dest), response, { signal });
    return;
  }
  const prefix = partial?.isFile() && partial.size < asset.size ? partial.size : 0;
  const file = await fsp.open(tmp, prefix ? 'a' : 'w');
  const hash = crypto.createHash('sha256');
  let loaded = 0;
  let last = 0;
  let badHash = false;
  const mib = (value) => (value / 1048576).toFixed(1);
  async function* verifiedStream() {
    if (prefix) {
      for await (const data of fs.createReadStream(tmp, { end: prefix - 1, signal })) {
        hash.update(data);
        loaded += data.length;
        yield data;
      }
    }
    for await (const bytes of ranges(url, asset.size, prefix, signal)) {
      hash.update(bytes);
      await file.writeFile(bytes);
      loaded += bytes.length;
      if (loaded === asset.size && hash.digest('hex') !== asset.sha256) {
        badHash = true;
        throw new Error(`SHA-256 файла ${name} не совпала с подписанным SDK`);
      }
      if (loaded === asset.size || Date.now() - last >= 500) {
        last = Date.now();
        onStep?.(`SDK Horizon · ${name} · ${mib(loaded)} / ${mib(asset.size)} МБ`);
      }
      yield bytes;
    }
  }
  try {
    await pipeline(verifiedStream(), response, { signal });
    await file.close();
    await fsp.rename(tmp, dest);
  } finally {
    await file.close().catch(() => {});
    if (badHash) await fsp.rm(tmp, { force: true });
  }
}

// Horizon still verifies its release with its own code. The local transport handles the mirror's
// short-range workaround and serves only the requested signed game release and its SDK.
async function openSdkMirror(home, tag, onStep, signal) {
  if (process.env.HORIZON_SDK_BASE) return null;
  const game = /^(nightly-\d{4}-\d{2}-\d{2})-([0-9a-f]{7,12})$/.exec(tag);
  if (!game) return null;
  const lifetime = new AbortController();
  const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  let releaseRequest;
  let sdkRequest;
  let failure;
  const serving = new Map();
  let activity = 0;
  const release = () => (releaseRequest ??= signedIndex(home, game[1], tag, 'SHA256SUMS.v2.sig', active).catch((error) => {
    if (active.aborted) throw error;
    return signedIndex(home, 'nightly', tag, 'SHA256SUMS.v2.sig', active);
  }));
  const sdk = () => (sdkRequest ??= (async () => {
    const { index } = await release();
    const commit = index.build?.commit;
    if (!/^[0-9a-f]{40}$/.test(commit) || !commit.startsWith(game[2])) throw new Error('Подпись SDK указывает на другую версию игры');
    const name = `sdk-${commit}`;
    const checked = await signedIndex(home, name, name, 'SHA256SUMS.sig', active);
    if (checked.index.build?.commit !== commit) throw new Error('SDK не соответствует выбранной версии Horizon');
    return { ...checked, name };
  })());
  async function serve(request, response) {
    const [empty, requested, file, other] = withoutQuery(request.url || '').split('/');
    if (request.method !== 'GET' || empty !== '' || other !== undefined || !/^[a-zA-Z0-9._-]+$/.test(file || '') || file === '.' || file === '..') {
      response.writeHead(404).end();
      return;
    }
    if (requested === 'nightly' || requested === game[1]) {
      const bytes = (await release()).files.get(file);
      if (bytes) response.end(bytes); else response.writeHead(404).end();
      return;
    }
    if (!/^sdk-[0-9a-f]{40}$/.test(requested || '') || !requested.startsWith(`sdk-${game[2]}`)) {
      response.writeHead(404).end();
      return;
    }
    const available = await sdk();
    if (requested !== available.name) { response.writeHead(404).end(); return; }
    const bytes = available.files.get(file);
    if (bytes) { response.end(bytes); return; }
    if (!Object.hasOwn(available.index.assets, file)) { response.writeHead(404).end(); return; }
    const cancelled = new AbortController();
    response.once('close', () => { if (!response.writableFinished) cancelled.abort(); });
    const requestSignal = AbortSignal.any([active, cancelled.signal]);
    while (serving.has(file)) await serving.get(file);
    requestSignal.throwIfAborted();
    let done;
    serving.set(file, new Promise((resolve) => { done = resolve; }));
    try {
      await serveAsset(response, path.join(home, 'sdk-downloads', requested), `${SDK_MIRROR}/${requested}/${file}`,
        file, available.index.assets[file], (step) => { activity = performance.now(); onStep?.(step); }, requestSignal);
    } finally {
      serving.delete(file);
      done();
    }
  }
  const server = http.createServer((request, response) => {
    void serve(request, response).catch((error) => {
      if (!active.aborted && error.name !== 'AbortError') {
        failure = error;
      }
      if (response.headersSent || response.destroyed) response.destroy();
      else response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Horizon SDK download failed');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    error: () => failure?.message,
    retryInterrupted: () => {
      const retry = failure?.retryable || failure?.name === 'TimeoutError' || failure instanceof TypeError;
      failure = undefined;
      return retry;
    },
    lastActivity: () => activity,
    close: () => { lifetime.abort(); server.close(); server.closeAllConnections(); },
  };
}

module.exports = { openSdkMirror };
