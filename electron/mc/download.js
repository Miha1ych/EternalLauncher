const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { addAbortListener } = require('node:events');
const { pipeline } = require('node:stream/promises');

// Thousands of small files: Node's network stack first (it is several times faster for that), Chromium's (system proxy, secure DNS) when Node cannot
// reach the host. See mc/netFetch.js. Loaded on first use, so this file still works where Electron is not there.
let bulkImpl = null;
function bulkFetch(url, init) {
  if (!bulkImpl) {
    try { bulkImpl = require('./netFetch').bulkFetch; } catch { bulkImpl = (u, i) => fetch(u, i); }
  }
  return bulkImpl(url, init);
}

function hashFile(filePath, algo) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algo);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}
const sha1File = (filePath) => hashFile(filePath, 'sha1');

// expectedSha1 is one hash or a list of accepted ones (legacy Forge profiles list several "checksums" for one library, any of them is valid).
function acceptedHashes(expected) {
  const list = Array.isArray(expected) ? expected : [expected];
  return list.filter((h) => typeof h === 'string' && h).map((h) => h.toLowerCase());
}

// Every call here goes through the async fs.promises API rather than the
// *Sync variants. This runs per-asset across thousands of files (a fresh
// instance's asset index alone can be 20k+ entries) with many concurrent
// workers — using the Sync fs calls was hammering Electron's single main-
// process JS thread with blocking disk I/O and freezing the whole app
// (including renderer IPC) for the duration of asset/library downloads.
// expectedMd5: Technic's Solder gives only md5 for its files.
async function fileNeedsDownload(destPath, expectedSize, expectedSha1, expectedMd5) {
  let stat;
  try {
    stat = await fsp.stat(destPath);
  } catch {
    return true;
  }
  if (expectedSize && stat.size !== expectedSize) return true;
  const sha1s = acceptedHashes(expectedSha1);
  const md5s = acceptedHashes(expectedMd5);
  // Nothing to check the file against: only its existence counts, and a 0-byte leftover of a failed write is not a file (it stayed forever).
  if (!expectedSize && !sha1s.length && !md5s.length) return stat.size === 0;
  try {
    if (sha1s.length && !sha1s.includes(await sha1File(destPath))) return true;
    if (md5s.length && !md5s.includes(await hashFile(destPath, 'md5'))) return true;
  } catch {
    return true;
  }
  return false;
}

const DOWNLOAD_RETRY_DELAYS_MS = [500, 1500, 3000];
// Give slower connections time to recover, but only while waiting for the next chunk.
const DOWNLOAD_IDLE_MS = 30_000;
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024; // nothing this launcher fetches is bigger

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readDownloadChunk(reader, url, idleMs) {
  let timer;
  const idle = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const host = URL.canParse(url) ? new URL(url).host : url;
      reject(Object.assign(new Error(`Сервер ${host} не прислал новых данных за ${idleMs / 1000} секунд.`), { code: 'ETIMEDOUT' }));
    }, idleMs);
  });
  try {
    return await Promise.race([reader.read(), idle]);
  } finally {
    clearTimeout(timer);
  }
}

// Time to receive headers is separate from the idle limit between body chunks.
async function fetchDownloadResponse(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(Object.assign(new Error('Сервер не начал загрузку за 30 секунд.'), { code: 'ETIMEDOUT' }));
  }, DOWNLOAD_IDLE_MS);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function* downloadChunks(response, url, signal, idleMs = DOWNLOAD_IDLE_MS) {
  const reader = response.body.getReader();
  const cancelReader = () => { reader.cancel().catch(() => {}); };
  const abort = addAbortListener(signal, cancelReader);
  try {
    for (;;) {
      const { done, value } = await readDownloadChunk(reader, response.url || url, idleMs);
      if (done) return;
      yield value;
    }
  } finally {
    abort[Symbol.dispose]();
    cancelReader();
    reader.releaseLock();
  }
}

// Outside Electron (plain-Node tests) require('electron') is only a path, so the version is unknown there.
function userAgent() {
  try { return `EternalLauncher/${require('electron').app.getVersion()}`; } catch { return 'EternalLauncher'; }
}

// One checked file: streamed to disk with a size cap; the file appears under its name only when the check passed. The check is a
// SHA-256 pinned in the code (Horizon, its Java and mods, authlib-injector - see pinnedFile.js), or, for a file that is updated in place
// on its server, `verify(partPath)` that throws when the downloaded bytes must not be used (the HardMine starter: its Authenticode
// signature); sha256 is then null. Exactly one of the two must be given. Redirects are followed, but the answer must come over https:
// on plain http the bytes could be read and swapped on the way (refused before the body is read).
// -> { url, etag, lastModified, size } of the answer (for a later freshness check).
async function downloadChecked(url, dest, sha256, {
  accept, onProgress, maxBytes = MAX_DOWNLOAD_BYTES, redirect = 'follow', verify, idleMs, signal,
} = {}) {
  if ((typeof sha256 === 'string') === (typeof verify === 'function')) throw new Error('downloadChecked: give either sha256 or verify');
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const headers = { 'User-Agent': userAgent(), ...(accept ? { Accept: accept } : {}) };
  const res = await fetchDownloadResponse((headersSignal) => fetch(url, {
    signal: signal ? AbortSignal.any([signal, headersSignal]) : headersSignal, redirect, headers,
  }));
  // A Response made by hand (tests, the E2E network guard) has no url: then it is the address asked for.
  const landed = res.url || url;
  if (new URL(landed).protocol !== 'https:') {
    res.body?.cancel().catch(() => {});
    throw new Error(`Загрузка ушла с https на незащищённый адрес: ${new URL(landed).host}`);
  }
  if (!res.ok) throw Object.assign(new Error(`Не удалось скачать (${res.status}): ${new URL(url).host}`), { status: res.status });
  const total = Number(res.headers.get('content-length')) || 0;
  if (total > maxBytes) throw new Error('Файл слишком большой');
  const part = `${dest}.${crypto.randomUUID()}.part`;
  const hash = crypto.createHash('sha256');
  let loaded = 0;
  let last = 0;
  try {
    await pipeline(async function* ({ signal }) {
      for await (const chunk of downloadChunks(res, url, signal, idleMs)) {
        loaded += chunk.length;
        if (loaded > maxBytes) throw new Error('Файл слишком большой');
        hash.update(chunk);
        const now = Date.now();
        if (onProgress && now - last > 150) { last = now; onProgress(loaded, total); }
        yield chunk;
      }
    }, fs.createWriteStream(part), { signal });
    if (verify) await verify(part);
    else if (hash.digest('hex') !== sha256.toLowerCase()) {
      throw new Error('Скачанный файл повреждён или подменён (не совпала контрольная сумма SHA-256)');
    }
    await fsp.rename(part, dest);
  } catch (err) {
    await fsp.rm(part, { force: true });
    throw err;
  }
  onProgress?.(loaded, total || loaded);
  return {
    url, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified'), size: loaded,
  };
}

// A .part this old is left by a download that died with the launcher (killed, power off): no live download of a small checked file
// takes this long, so it is safe to remove. Younger ones may belong to a download running right now (another window of the launcher).
const ORPHAN_PART_AGE_MS = 10 * 60 * 1000;

// Leftovers of downloadChecked (`<name>.<uuid>.part`) for THIS file only; anything that cannot be read or removed is left alone.
async function removeOrphanParts(file) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  const now = Date.now();
  await Promise.all(names
    .filter((n) => n.startsWith(prefix) && /^[0-9a-f-]{36}\.part$/i.test(n.slice(prefix.length)))
    .map(async (n) => {
      try {
        const p = path.join(dir, n);
        if (now - (await fsp.stat(p)).mtimeMs > ORPHAN_PART_AGE_MS) await fsp.rm(p, { force: true });
      } catch { /* in use or gone */ }
    }));
}

// Tries each place a file can be fetched from, in order. When all fail: one error with every message, and the errors themselves in
// `causes` (a caller can tell a full disk from a dead mirror by their codes). -> what downloadChecked returned for the one that worked.
async function downloadFromAny(sources, dest, sha256, opts) {
  const errors = [];
  for (const s of sources) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await downloadChecked(s.url, dest, sha256, { ...opts, accept: s.accept });
    } catch (err) { errors.push(err); }
  }
  throw Object.assign(new Error(errors.map((e) => e.message).join('\n')), { causes: errors });
}

// url: where to download from. With a Forge/NeoForge maven address the Eternal site's mirror is the way out when that address is blocked
// (mavenMirror.js): it is tried when the official one fails at the network level (or is cut with 403/451/5xx), or first with mirrorFirst.
// The checksum (expectedSha1) is checked on every path, so a file from the mirror must be the same as the repository's.
// onBytes(received, total): for ONE big file, called about every 0.2 s while it arrives (so the window can show a real progress bar).
async function downloadFile(url, destPath, {
  expectedSize, expectedSha1, expectedMd5, signal, mirrorFirst, onBytes,
} = {}) {
  const needs = await fileNeedsDownload(destPath, expectedSize, expectedSha1, expectedMd5);
  if (!needs) return { skipped: true };

  await fsp.mkdir(path.dirname(destPath), { recursive: true });

  const mirror = require('./mavenMirror').mirrorFor(url);
  const opts = {
    expectedSha1, expectedMd5, signal, onBytes, expectedSize,
  };
  if (mirror && mirrorFirst) return { ...(await downloadFrom(mirror.url, destPath, { ...opts, headers: mirror.headers })), viaMirror: true };
  try {
    return await downloadFrom(url, destPath, { ...opts, quick: !!mirror });
  } catch (err) {
    if (!mirror || signal?.aborted || !require('./mavenMirror').worthMirror(err)) throw err;
    try {
      return { ...(await downloadFrom(mirror.url, destPath, { ...opts, headers: mirror.headers })), viaMirror: true };
    } catch {
      throw err; // the first failure is the informative one (the official host and why)
    }
  }
}

// quick: for an address that has a fallback — no retries on a network failure and a 20 s wait for the server's first answer
async function downloadFrom(url, destPath, {
  expectedSha1, expectedMd5, signal, headers, quick, onBytes, expectedSize,
} = {}) {
  const sha1s = acceptedHashes(expectedSha1);
  const md5s = acceptedHashes(expectedMd5);
  // A single dropped connection to a CDN under load (e.g. many parallel
  // downloads from CurseForge/Forge mirrors) surfaces as a generic "fetch
  // failed" network error, not an HTTP status — retrying the individual
  // file a few times clears the vast majority of these without aborting
  // the whole batch install over a transient blip.
  let lastErr;
  for (let attempt = 0; ; attempt++) {
    try {
      let res;
      if (quick || headers) {
        const wait = new AbortController();
        const timer = setTimeout(() => wait.abort(), 20000);
        try {
          res = await bulkFetch(url, { signal: signal ? AbortSignal.any([signal, wait.signal]) : wait.signal, ...(headers ? { headers } : {}) });
        } finally { clearTimeout(timer); }
      } else {
        res = await bulkFetch(url, signal ? { signal } : undefined);
      }
      if (!res.ok) {
        let host = url;
        try { host = new URL(url).host; } catch { /* keep the address as is */ }
        const e = new Error(require('./netFetch').explainStatus('Не удалось скачать файл', res.status, host));
        e.httpStatus = res.status;
        throw e;
      }
      if (Number(res.headers.get('content-length')) > MAX_DOWNLOAD_BYTES) throw new Error(`Файл слишком большой (${url})`);
      // Streamed to disk (not held in memory) with a hard size cap even when the server sends no
      // Content-Length, so a hostile host can't make the launcher swallow gigabytes of RAM.
      // A temp name of its own per download: two downloads of one file at once (the same asset hash under two names, two installs of one
      // version) used to write into one shared "<file>.part" and cut each other's bytes.
      const tmp = `${destPath}.${process.pid}.${crypto.randomUUID()}.part`;
      const sha1 = crypto.createHash('sha1');
      const md5 = md5s.length ? crypto.createHash('md5') : null;
      let bytes = 0;
      const total = Number(res.headers.get('content-length')) || expectedSize || 0;
      let lastEmit = 0;
      try {
        await pipeline(async function* ({ signal: transferSignal }) {
          for await (const value of downloadChunks(res, url, transferSignal)) {
            bytes += value.length;
            if (bytes > MAX_DOWNLOAD_BYTES) throw new Error(`Файл слишком большой (${url})`);
            if (onBytes) {
              const now = Date.now();
              if (now - lastEmit >= 200) { lastEmit = now; try { onBytes(bytes, total); } catch { /* progress display only */ } }
            }
            sha1.update(value);
            if (md5) md5.update(value);
            yield value;
          }
        }, fs.createWriteStream(tmp), { signal });
      } catch (err) {
        await fsp.rm(tmp, { force: true });
        throw err;
      }
      // The hash was only ever checked on files already on disk: a download that
      // arrived corrupted or swapped on the way was kept (and trusted next time).
      if ((sha1s.length && !sha1s.includes(sha1.digest('hex'))) || (md5 && !md5s.includes(md5.digest('hex')))) {
        await fsp.rm(tmp, { force: true });
        throw new Error(`Контрольная сумма не совпала: ${url}`);
      }
      // A file cut short with no hash to catch it (libraries of loader profiles without sha1): the size, when known, still tells.
      if (expectedSize && bytes !== Number(expectedSize)) {
        await fsp.rm(tmp, { force: true });
        throw new Error(`Файл скачался не целиком (${bytes} из ${expectedSize} байт): ${url}`);
      }
      try {
        await fsp.rename(tmp, destPath);
      } catch (err) {
        await fsp.rm(tmp, { force: true });
        // Windows refuses to replace a file another download of the same file has just put there and still holds: that one is as good.
        if (!(await fileNeedsDownload(destPath, expectedSize, expectedSha1, expectedMd5))) return { skipped: false, bytes };
        throw err;
      }
      return { skipped: false, bytes };
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || attempt >= DOWNLOAD_RETRY_DELAYS_MS.length) {
        // a connection that broke in the middle of the file says only "terminated" / "fetch failed": say what it means
        if (/^(terminated|fetch failed|other side closed|socket hang up)$/i.test(String(lastErr && lastErr.message)) || /UND_ERR|ECONNRESET/.test(String(lastErr && lastErr.cause && lastErr.cause.code))) {
          const e = new Error('Соединение оборвалось во время загрузки. Проверьте интернет; если сайт блокируется провайдером, включите VPN на весь компьютер, и повторите. Недокачанные файлы докачаются при следующем запуске.');
          e.cause = lastErr;
          throw e;
        }
        throw lastErr;
      }
      if (quick && !lastErr.httpStatus) throw lastErr; // an address with a fallback: go there at once instead of waiting through the retries
      await sleep(DOWNLOAD_RETRY_DELAYS_MS[attempt]);
    }
  }
}

// One task per destination file: an asset index names the same object under several names, a pack can list a file twice. Two
// downloads of one file at once only waste the bandwidth and race on the result. The first task for a file is kept.
function uniqueByDest(tasks) {
  const seen = new Set();
  return tasks.filter((t) => {
    const resolved = path.resolve(t.dest);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function downloadAll(allTasks, { concurrency = 8, onProgress, control } = {}) {
  const tasks = uniqueByDest(allTasks);
  let completed = 0;
  const total = tasks.length;
  let idx = 0;
  let failed = [];

  async function worker() {
    for (;;) {
      if (control) {
        try { await control.gate(); } catch { return; } // cancelled: stop taking new files
      }
      // Taken only after the gate: workers that waited out a pause together must not all take a task they saw before it.
      const myIdx = idx++;
      if (myIdx >= tasks.length) return;
      const task = tasks[myIdx];
      try {
        await downloadFile(task.url, task.dest, {
          expectedSize: task.size,
          expectedSha1: task.sha1,
          expectedMd5: task.md5,
          signal: control?.signal,
        });
      } catch (err) {
        if (control?.cancelled) return;
        failed.push({ task, error: err.message });
      }
      completed++;
      if (onProgress) onProgress({ completed, total, label: task.label });
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, tasks.length)) }, worker);
  await Promise.all(workers);
  if (control?.cancelled) { const e = new Error('Загрузка отменена'); e.code = 'CANCELLED'; throw e; }

  if (failed.length) {
    const msg = failed.slice(0, 5).map((f) => `${f.task.label || f.task.url}: ${f.error}`).join('; ');
    throw new Error(`${failed.length} file(s) failed to download: ${msg}`);
  }
}

// Downloads a whole file into memory, chunk by chunk, so a pause/cancel can
// take effect mid-download. onProgress(loaded, total|0).
async function fetchBuffer(url, { control, onProgress } = {}) {
  const res = await fetch(url, control ? { signal: control.signal } : undefined);
  if (!res.ok) throw new Error(`Не удалось скачать (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    if (control) await control.gate();
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    loaded += value.length;
    if (loaded > MAX_DOWNLOAD_BYTES) { reader.cancel().catch(() => {}); throw new Error('Файл слишком большой'); }
    if (onProgress) onProgress(loaded, total);
  }
  return Buffer.concat(chunks);
}

module.exports = {
  downloadFile, downloadAll, sha1File, fileNeedsDownload, fetchBuffer, fetchDownloadResponse, downloadChunks, downloadChecked, downloadFromAny,
  removeOrphanParts,
};
