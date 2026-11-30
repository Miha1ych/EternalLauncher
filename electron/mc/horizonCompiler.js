const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const paths = require('./paths');
const { downloadChecked } = require('./download');
const { openLocalPackZip } = require('./localPackZip');
const { safeRelPath } = require('./safe');

const VERSION = '0.2.107';
const RELEASE_TAG = `launcher@${VERSION}`;
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const ASSET = `horizon-launcher-windows-${ARCH}.zip`;
// From the publisher's Ed25519-signed SHA256SUMS for launcher@0.2.107.
const SHA256 = {
  x64: '68bcbc1bd32a5913a43988b08a10d9ff2348ab45097a6c241a257c9610e3f465',
  arm64: '0d81f7bc85030e86719b6bd6afc35754d7e470523dd744cb362c891362efc8bd',
}[ARCH];
const SOURCES = [
  `https://master.dl.sourceforge.net/project/horizon-rust.mirror/${encodeURIComponent(RELEASE_TAG)}/${ASSET}`,
  `https://github.com/horizon-rust/horizon/releases/download/${RELEASE_TAG}/${ASSET}`,
];
const SDK_MIRROR = 'https://horizon-mirror.nikitagrimm.de';
const MAX_ARCHIVE = 64 * 1024 * 1024;
const SUFFIX = `${VERSION}-${ARCH}`;
const compilerRoot = () => path.join(paths.horizonRoot(), 'compiler');
const compilerHome = () => path.join(compilerRoot(), 'data');
const binFolder = () => path.join(compilerRoot(), SUFFIX);
const exePath = () => path.join(binFolder(), 'horizon-launcher.exe');
const installedExe = () => fs.existsSync(exePath()) ? exePath() : null;
const datedTag = (tag) => typeof tag === 'string' && /^nightly-\d{4}-\d{2}-\d{2}-[0-9a-f]{7,12}$/i.test(tag);

async function installCompiler(onStep, signal) {
  const installed = installedExe();
  if (installed) return installed;
  await fsp.mkdir(compilerRoot(), { recursive: true });
  const work = await fsp.mkdtemp(path.join(compilerRoot(), '.install-'));
  try {
    const zipFile = path.join(work, 'tool.zip');
    const errors = [];
    for (const url of SOURCES) {
      signal?.throwIfAborted();
      onStep?.('Загрузка инструмента сборки Horizon…');
      try {
        await downloadChecked(url, zipFile, SHA256, {
          maxBytes: MAX_ARCHIVE, idleMs: 30_000, signal,
          onProgress: (loaded, total) => {
            const mib = (bytes) => (bytes / 1024 ** 2).toFixed(1);
            onStep?.(`Инструмент Horizon: ${mib(loaded)}${total ? ` / ${mib(total)}` : ''} МБ`);
          },
        });
        break;
      } catch (error) {
        errors.push(error.message);
      }
    }
    signal?.throwIfAborted();
    if (!fs.existsSync(zipFile)) throw new Error(`Не удалось загрузить инструмент Horizon.\n${errors.join('\n')}`);
    const unpacked = path.join(work, 'program');
    await fsp.mkdir(unpacked);
    const zip = await openLocalPackZip(zipFile);
    try {
      const files = zip.getEntries().filter((entry) => !entry.isDirectory);
      const launcher = files.find((entry) => path.posix.basename(entry.entryName) === 'horizon-launcher.exe');
      if (!launcher) throw new Error('В архиве Horizon нет исполняемого файла');
      const prefix = launcher.entryName.slice(0, -'horizon-launcher.exe'.length);
      for (const entry of files) {
        signal?.throwIfAborted();
        if (!entry.entryName.startsWith(prefix)) continue;
        const dest = safeRelPath(unpacked, entry.entryName.slice(prefix.length));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await entry.writeTo(dest);
      }
    } finally {
      zip.close();
    }
    try { await fsp.rename(unpacked, binFolder()); }
    catch (error) { if (!installedExe()) throw error; }
    return exePath();
  } finally {
    await fsp.rm(work, { force: true, recursive: true, maxRetries: 3 });
  }
}

// Use the exact game already prepared by Eternal. The isolated CLI must see its original signed release tag.
async function stageBase({ tag, dir, resources }, onStep, signal) {
  if (!datedTag(tag)) throw new Error('Для компиляции нужна датированная версия Horizon с подписанным SDK.');
  const versions = path.join(compilerHome(), 'versions');
  const final = path.join(versions, tag);
  if (fs.existsSync(path.join(final, '.eternal-prepared'))) return tag;
  await fsp.mkdir(versions, { recursive: true });
  const work = await fsp.mkdtemp(path.join(versions, '.base-'));
  try {
    onStep?.(`Переношу подготовленные ресурсы ${tag} в папку компилятора…`);
    const copy = (source, dest) => fsp.cp(source, dest, {
      recursive: true,
      filter: () => { signal?.throwIfAborted(); return true; },
    });
    for (const name of await fsp.readdir(dir)) {
      if (name === '.local' || name === 'Minecraft Rust (H).exe' || name.startsWith('.minecraft-rust-h')) continue;
      await copy(path.join(dir, name), path.join(work, name));
    }
    const sharedResources = path.join(work, '.local', 'horizon-client', path.basename(resources));
    await fsp.mkdir(path.dirname(sharedResources), { recursive: true });
    await copy(resources, sharedResources);
    await fsp.writeFile(path.join(work, '.eternal-prepared'), '');
    try { await fsp.rename(work, final); }
    catch (error) { if (!fs.existsSync(path.join(final, '.eternal-prepared'))) throw error; }
    return tag;
  } finally {
    await fsp.rm(work, { force: true, recursive: true, maxRetries: 3 });
  }
}

module.exports = { compilerHome, installedExe, installCompiler, stageBase, SDK_MIRROR };
