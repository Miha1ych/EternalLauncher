// Async extraction of a modpack archive's "overrides" into an instance folder.
//
// The old code did `entry.getData()` + `mkdirSync` + `writeFileSync` in a plain
// loop. All of that is synchronous work on the main process, and `await
// control.gate()` on an already-resolved promise never lets the event loop
// breathe — a pack with a few thousand files froze the whole launcher window
// until the loop finished. Here inflating goes through async zlib (worker
// threads), writing through fs.promises, a few files at a time, so the UI keeps
// running and can show progress.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { safeRelPath } = require('./safe');

const inflateRaw = promisify(zlib.inflateRaw);
const fsp = fs.promises;
const WORKERS = 4;

// A few KB of zip can inflate to gigabytes. The size the archive declares is
// what we allow (its header can lie, so inflating is capped at it), and never
// more than this per file.
const MAX_ENTRY_BYTES = 1024 * 1024 * 1024;

async function entryData(entry) {
  const raw = entry.getCompressedData();
  if (raw.length === 0) return Buffer.alloc(0);
  const method = entry.header.method;
  const declared = Number(entry.header.size) || 0;
  if (declared > MAX_ENTRY_BYTES) throw new Error(`Файл в архиве слишком большой: ${entry.entryName}`);
  if (method === 0) return raw; // stored
  if (method === 8) {
    try {
      return await inflateRaw(raw, { maxOutputLength: Math.max(declared, 1) });
    } catch (err) {
      if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new Error(`Архив повреждён или это «бомба» (${entry.entryName})`);
      throw err;
    }
  }
  throw new Error(`Неподдерживаемый способ сжатия в архиве (${method})`);
}

// Entries under any of `prefixes` ('' = the whole archive) -> [{ entry, dest }].
// Where two entries map to the same file, a LATER PREFIX wins (.mrpack: client-overrides/ over overrides/ - decided by the order of
// `prefixes`, never by the order of entries in the zip); within one prefix the later entry wins. On Windows names differing only in case
// are one file. Anything that would land outside the instance folder is skipped, and `skip(rel)` can leave chosen paths out (rel uses '/').
function collectOverrideJobs(zip, prefixes, gameDir, { skip } = {}) {
  const root = path.resolve(gameDir) + path.sep;
  const keyOf = (dest) => (process.platform === 'win32' ? dest.toLowerCase() : dest);
  const byDest = new Map(); // key -> { entry, dest }
  const files = zip.getEntries().filter((e) => !e.isDirectory).map((entry) => ({ entry, name: entry.entryName.replace(/\\/g, '/') }));
  for (const prefix of prefixes) {
    for (const { entry, name } of files) {
      if (!name.startsWith(prefix)) continue;
      const rel = name.substring(prefix.length);
      if (!rel || (skip && skip(rel))) continue;
      let dest;
      try {
        dest = entry.writeTo ? safeRelPath(gameDir, rel) : path.resolve(gameDir, rel);
      } catch {
        continue;
      }
      if (!dest.startsWith(root)) continue;
      const key = keyOf(dest);
      byDest.delete(key); // re-inserted: the order of jobs follows the winner
      byDest.set(key, { entry, dest });
    }
  }
  return [...byDest.values()];
}

async function extractJobs(jobs, { control, onProgress } = {}) {
  const total = jobs.length;
  let next = 0;
  let done = 0;
  let lastReport = 0;
  onProgress?.({ completed: 0, total });

  async function worker() {
    for (;;) {
      if (control) await control.gate(); // pause / cancel (throws when cancelled)
      const job = jobs[next]; // eslint-disable-line no-plusplus
      next += 1;
      if (!job) return;
      if (job.entry.writeTo) {
        await fsp.mkdir(path.dirname(job.dest), { recursive: true });
        await job.entry.writeTo(job.dest);
      } else {
        const data = await entryData(job.entry);
        await fsp.mkdir(path.dirname(job.dest), { recursive: true });
        await fsp.writeFile(job.dest, data);
      }
      done += 1;
      const now = Date.now();
      if (now - lastReport > 120 || done === total) {
        lastReport = now;
        onProgress?.({ completed: done, total });
      }
    }
  }

  // Local imports write one file at a time so cancellation/error cleanup never races another write.
  const workers = jobs[0]?.entry.writeTo ? 1 : Math.min(WORKERS, Math.max(1, total));
  await Promise.all(Array.from({ length: workers }, worker));
}

module.exports = { collectOverrideJobs, extractJobs, entryData, MAX_ENTRY_BYTES };
