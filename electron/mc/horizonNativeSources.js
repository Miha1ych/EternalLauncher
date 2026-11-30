const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openLocalPackZip } = require('./localPackZip');
const { safeChild, safeRelPath } = require('./safe');
const { collectOverrideJobs, extractJobs } = require('./zipExtract');

// Horizon's explicit FOLDER argument expects unpacked projects directly below it.
async function stageNativeSources(game, mods) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'eternal-horizon-native-'));
  try {
    for (const { id, file } of mods) {
      const source = safeChild(path.join(game, 'horizon-mods'), file);
      const dest = safeChild(root, id);
      const info = await fs.lstat(source);
      if (info.isDirectory()) {
        await fs.cp(source, dest, {
          recursive: true,
          force: false,
          errorOnExist: true,
          filter: async (entry) => {
            const info = await fs.lstat(entry);
            safeRelPath(dest, path.relative(source, entry));
            if (!info.isDirectory() && !info.isFile()) throw new Error('Папка мода содержит ссылку или специальный файл');
            return true;
          },
        });
      } else if (info.isFile()) {
        await fs.mkdir(dest);
        const zip = await openLocalPackZip(source);
        try {
          await extractJobs(collectOverrideJobs(zip, [''], dest));
        } finally {
          zip.close();
        }
      } else {
        throw new Error('Файл мода является ссылкой или специальным файлом');
      }
      for (const name of ['horizon-mod.toml', 'Cargo.toml']) {
        if (!(await fs.stat(path.join(dest, name)).catch(() => null))?.isFile()) {
          throw new Error(`В нативном моде ${id} отсутствует ${name}`);
        }
      }
    }
    return root;
  } catch (err) {
    await clearNativeSources(root);
    throw err;
  }
}

async function clearNativeSources(root) {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

module.exports = { stageNativeSources, clearNativeSources };
