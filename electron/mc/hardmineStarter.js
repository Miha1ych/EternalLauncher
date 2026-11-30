// The HardMine starter on disk (userData/servers/hardmine/HardMine.exe): the same program as the WINDOWS button of hardmine.ru, taken
// from the same address. That file is UPDATED IN PLACE when HardMine releases a new starter, so no hash can be written into this code;
// what is trusted instead is its Authenticode signature (authenticode.js): valid in Windows' eyes and made by HardMine's organisation.
// The signature is checked on every downloaded file before it takes the name, and again before every start (hardmine.js).
//
// Freshness, once per «Играть»: a HEAD to the mirrors in order (the first that answers counts), compared with what was saved about
// the copy on disk (<file>.source.json: the mirror it came from, ETag, Last-Modified, size).
//   - the same ETag (and size, when both are known), or with no ETag on either side the same Last-Modified AND size -> keep. Which
//     mirror answered does not matter: both serve the file through nginx with the same ETag;
//   - anything else (a field changed, nothing to compare, no copy) -> download again (the file is small), starting with the mirror
//     that answered the HEAD;
//   - no mirror answers (offline) and there is a copy -> keep it: it is still checked by its signature before the start;
//   - the download fails and there is a copy -> keep it too (logged).
const fs = require('fs');
const path = require('path');
const { downloadFromAny, removeOrphanParts } = require('./download');
const { logLine } = require('./launcherLog');

const fsp = fs.promises;
const PROBE_TIMEOUT_MS = 8_000;
const VERIFY_CODE = 'EAUTHENTICODE';

const metaPathOf = (file) => `${file}.source.json`;

async function exists(file) {
  try { return (await fsp.stat(file)).isFile(); } catch { return false; }
}

async function readMeta(file) {
  try {
    const m = JSON.parse(await fsp.readFile(metaPathOf(file), 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch { return null; }
}

// Not fatal: without it the next start just downloads again.
async function writeMeta(file, meta) {
  try { await fsp.writeFile(metaPathOf(file), JSON.stringify(meta)); } catch (err) { logLine('hardmine', `cannot save ${metaPathOf(file)}: ${err.code || ''} ${err.message}`); }
}

// The file and what was saved about it, both gone: the next start downloads a fresh copy.
async function forget(file) {
  await fsp.rm(file, { force: true }).catch(() => {});
  await fsp.rm(metaPathOf(file), { force: true }).catch(() => {});
}

const versionOf = (url, headers) => ({
  source: url,
  etag: headers.get('etag'),
  lastModified: headers.get('last-modified'),
  size: Number(headers.get('content-length')) || null,
});

// What the first answering mirror says about the file now, or null when none answers (offline).
async function probe(urls, userAgent) {
  for (const url of urls) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: { 'User-Agent': userAgent } });
      if (res.ok && new URL(res.url || url).protocol === 'https:') return versionOf(url, res.headers);
    } catch { /* next mirror */ }
  }
  return null;
}

function sameVersion(saved, now) {
  if (!saved || !now) return false;
  const bothSizes = saved.size != null && now.size != null;
  // A compressing proxy weakens the GET's ETag to W/"x" while HEAD keeps "x": compare without the weak prefix.
  const strip = (e) => String(e).replace(/^W\//, '');
  if (saved.etag && now.etag) return strip(saved.etag) === strip(now.etag) && (!bothSizes || saved.size === now.size);
  // Without ETag: Last-Modified alone could be the same second for two uploads, the size alone the same for two builds - both together.
  if (saved.lastModified && now.lastModified && bothSizes) return saved.lastModified === now.lastModified && saved.size === now.size;
  return false;
}

const verifyError = (reason) => Object.assign(new Error(`Подпись не прошла проверку: ${reason}`), { code: VERIFY_CODE });

// -> { file, downloaded }. check(file) -> { ok, verdict?, failed?, reason }: the signature check (a fake in tests). A downloaded
// .part that fails it in any way (verdict or a check that could not run) is dropped: it never takes the name unchecked.
async function ensureStarter({
  dir, starter, check, onProgress, userAgent = 'EternalLauncher',
}) {
  const file = path.join(dir, starter.name);
  const local = await exists(file);
  const remote = await probe(starter.urls, userAgent);
  if (local && !remote) {
    logLine('hardmine', 'no mirror answered: starting the copy on disk');
    return { file, downloaded: false };
  }
  if (local && sameVersion(await readMeta(file), remote)) return { file, downloaded: false };
  try {
    await removeOrphanParts(file);
    // The mirror that just answered first; the rest in their order after it.
    const order = remote ? [remote.source, ...starter.urls.filter((u) => u !== remote.source)] : starter.urls;
    const got = await downloadFromAny(order.map((url) => ({ url })), file, null, {
      onProgress,
      maxBytes: starter.maxBytes,
      verify: async (part) => {
        const v = await check(part);
        if (!v.ok) throw verifyError(v.reason);
      },
    });
    await writeMeta(file, {
      source: got.url, etag: got.etag, lastModified: got.lastModified, size: got.size,
    });
    return { file, downloaded: true };
  } catch (err) {
    if (!local) throw err;
    logLine('hardmine', `update failed, starting the copy on disk: ${err.message.split('\n').join(' | ')}`);
    return { file, downloaded: false };
  }
}

module.exports = {
  ensureStarter, forget, verifyError, VERIFY_CODE, _test: { sameVersion },
};
