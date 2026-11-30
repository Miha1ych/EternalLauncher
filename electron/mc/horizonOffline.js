const fs = require('fs/promises');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { downloadChecked } = require('./download');
const { entryData } = require('./zipExtract');

const isArm = process.arch === 'arm64';
const ASSET = `horizon-windows-${isArm ? 'arm64' : 'x64'}.zip`;
const BUNDLE = `Horizon-Offline-Windows-${isArm ? 'ARM64' : 'x64'}`;
const MIRROR = 'https://horizon-mirror.nikitagrimm.de';
const BUNDLE_URL = `${MIRROR}/${BUNDLE}.zip`;
const SIGNED_MANIFEST = `${MIRROR}/nightly`;
const OFFLINE_RELEASE = {
  tag: 'nightly-2026-11-22-f1bb66f',
  date: '2026-11-22',
  label: '2026-11-22 · резервное зеркало',
};
const BUNDLE_LIMIT = 160 * 1024 * 1024;
const CHECKSUMS_LIMIT = 16 * 1024;
const MIRROR_IDLE_MS = 60_000; // Long transfers from the mirror can pause between chunks.

function retryableTransfer(err) {
  const code = err.code || err.cause?.code;
  return ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(code) || [502, 503, 504].includes(err.status);
}

// The team's backup bundle carries an installer, a launcher and the original signed game release.
// Only the three game entries are read. The bundle's installer is never extracted or run.
async function readOfflineArchive(file, verifyChecksums) {
  const zip = new AdmZip(file);
  const read = (name, maxBytes) => {
    const entry = zip.getEntry(`${BUNDLE}/assets/${name}`);
    if (!entry || entry.isDirectory || entry.header.size > maxBytes || entry.header.compressedSize > maxBytes) {
      throw new Error(`В резервном архиве Horizon отсутствует или повреждён файл ${name}`);
    }
    return entryData(entry);
  };
  const sums = await read('game-SHA256SUMS', CHECKSUMS_LIMIT);
  const signatures = await read('game-SHA256SUMS.sig', CHECKSUMS_LIMIT);
  const sha256 = verifyChecksums(sums, signatures);
  if (!sha256) throw new Error(`${ASSET} нет в подписанном списке резервного релиза Horizon`);
  const archive = await read(ASSET, BUNDLE_LIMIT);
  if (crypto.createHash('sha256').update(archive).digest('hex') !== sha256) {
    throw new Error('Контрольная сумма резервной сборки Horizon не совпала');
  }
  return { sha256, archive };
}

async function downloadOfflineArchive(dest, onProgress, verifyChecksums) {
  let verified;
  try {
    const options = {
      maxBytes: BUNDLE_LIMIT,
      onProgress,
      redirect: 'error',
      idleMs: MIRROR_IDLE_MS,
      verify: async (part) => { verified = await readOfflineArchive(part, verifyChecksums); },
    };
    try {
      await downloadChecked(BUNDLE_URL, dest, null, options);
    } catch (err) {
      if (!retryableTransfer(err)) throw err;
      await downloadChecked(BUNDLE_URL, dest, null, options);
    }
    return verified;
  } finally {
    await fs.rm(dest, { force: true });
  }
}

module.exports = { ASSET, OFFLINE_RELEASE, SIGNED_MANIFEST, downloadOfflineArchive };
