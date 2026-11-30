// Small programs and libraries the launcher fetches from someone else's server but trusts only by a SHA-256 written into
// its own code (authlib-injector in skinServer.js). The hash never comes from the server the file comes from: a mirror that
// is broken into cannot hand out a different file. Every call re-hashes what is on disk, so a file changed after the
// download is fetched again instead of being used.
// Meant for small files that never change under their name (the whole file is read to hash it): a new version is a new
// name and a new hash in the code. A file updated in place on its server is checked differently (hardmine.js: Authenticode).
const fsp = require('fs').promises;
const crypto = require('crypto');
const { downloadFromAny, removeOrphanParts } = require('./download');

// Upper bound for a pinned file that does not state its exact size (authlib-injector is ~0.3 MB).
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

// file -> download in flight. An entry leaves when its download ends, so this never grows past the number of pinned files.
const pending = new Map();

async function matches(file, { sha256, size }) {
  try {
    if (size != null && (await fsp.stat(file)).size !== size) return false;
    return crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex') === sha256;
  } catch {
    return false; // not there yet
  }
}

// The checked file on disk: kept when it still matches, otherwise downloaded from `urls` in order (first that gives the
// right bytes wins; the .part file appears under its name only after the hash matched). Throws with every mirror's error
// (their own errors in `causes`).
async function ensurePinned({
  file, sha256, size, urls, onProgress,
}) {
  if (await matches(file, { sha256, size })) return file;
  if (pending.has(file)) return pending.get(file);
  const job = (async () => {
    await removeOrphanParts(file);
    await downloadFromAny(urls.map((url) => ({ url })), file, sha256, { onProgress, maxBytes: size ?? DEFAULT_MAX_BYTES });
    return file;
  })().finally(() => pending.delete(file));
  pending.set(file, job);
  return job;
}

module.exports = { ensurePinned };
