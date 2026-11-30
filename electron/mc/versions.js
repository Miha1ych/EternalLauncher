const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const paths = require('./paths');
const { downloadFile, downloadAll } = require('./download');
const { rulesAllow, currentOsName, currentArch } = require('./rules');
const { assertVersionString, safeJoin, safeFileName } = require('./safe');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

let manifestCache = null;

const manifestFile = () => path.join(paths.metaDir(), 'version_manifest_v2.json');

// The list of Minecraft versions. Mojang unreachable (blocked, no internet): the list saved at the last successful visit is used instead of an
// error (a stale list is enough to create a build; a version already downloaded needs no list at all).
async function getVersionManifest(force = false) {
  if (manifestCache && !force) return manifestCache;
  try {
    const res = await fetch(MANIFEST_URL);
    if (!res.ok) throw new Error(require('./netFetch').explainStatus('Не удалось получить список версий Minecraft', res.status, 'Mojang'));
    const fresh = await res.json();
    if (!fresh || !Array.isArray(fresh.versions)) throw new Error('Mojang вернул странный список версий');
    manifestCache = fresh;
    try { fs.writeFileSync(manifestFile(), JSON.stringify(fresh)); } catch { /* the list just is not saved */ }
    return manifestCache;
  } catch (err) {
    try {
      const saved = JSON.parse(fs.readFileSync(manifestFile(), 'utf8'));
      if (saved && Array.isArray(saved.versions) && saved.versions.length) return saved; // not kept in manifestCache: the next call tries the network again
    } catch { /* no saved list */ }
    throw err;
  }
}

async function getVersionJson(versionId) {
  assertVersionString(versionId, 'версия Minecraft'); // goes into a file path below
  const cachePath = path.join(paths.versionsDir(), versionId, `${versionId}.json`);
  if (fs.existsSync(cachePath)) {
    try {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {
      /* fall through and refetch */
    }
  }
  const manifest = await getVersionManifest();
  const entry = manifest.versions.find((v) => v.id === versionId);
  if (!entry) throw new Error(`Unknown Minecraft version: ${versionId}`);
  const res = await fetch(entry.url);
  if (!res.ok) throw new Error(require('./netFetch').explainStatus('Не удалось получить данные версии Minecraft', res.status, 'Mojang'));
  const json = await res.json();
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(json));
  return json;
}

function libraryRelPath(lib) {
  if (lib.downloads && lib.downloads.artifact && lib.downloads.artifact.path) {
    return lib.downloads.artifact.path;
  }
  // Fallback: build maven path from name "group:artifact:version[:classifier]"
  const [group, artifact, version, classifier] = lib.name.split(':');
  const dir = group.replace(/\./g, '/');
  const file = classifier
    ? `${artifact}-${version}-${classifier}.jar`
    : `${artifact}-${version}.jar`;
  return `${dir}/${artifact}/${version}/${file}`;
}

function nativeClassifierFor(lib) {
  if (!lib.natives) return null;
  const key = lib.natives[currentOsName()];
  if (!key) return null;
  // '32' only for a 32-bit system: arm64 is a 64-bit one (the old x64-or-32 test sent arm64 to the 32-bit natives)
  return key.replace('${arch}', process.arch === 'ia32' ? '32' : '64');
}

// Modern version jsons (1.19+) don't use the old lib.natives/classifiers
// scheme at all. Instead every OS+arch native variant is its own top-level
// library entry named "group:artifact:version:natives-<os>[-<arch>]" with a
// plain downloads.artifact. Crucially, Mojang's own `rules` on these entries
// only filter by OS name, not arch (e.g. windows, windows-x86 and
// windows-arm64 all carry the identical `{os:{name:"windows"}}` rule) — so
// without this, every arch variant passes the rule check and ends up on the
// classpath as a regular jar instead of being extracted, and the actually
// wrong-arch native jar can win, leaving LWJGL unable to find its native
// library at runtime (NoClassDefFoundError: MemoryUtil).
const NATIVES_ARCH_SUFFIXES = { '-x86': 'x86', '-arm64': 'arm64', '-x64': 'x64' };
const NATIVES_OS_MAP = { windows: 'windows', linux: 'linux', macos: 'osx' };

function parseModernNativesClassifier(name) {
  if (!name) return null;
  const parts = name.split(':');
  const classifier = parts[3];
  if (!classifier || !classifier.startsWith('natives-')) return null;
  const rest = classifier.slice('natives-'.length);
  for (const [suffix, arch] of Object.entries(NATIVES_ARCH_SUFFIXES)) {
    if (rest.endsWith(suffix)) {
      return { osToken: rest.slice(0, -suffix.length), arch };
    }
  }
  return { osToken: rest, arch: null };
}

function modernNativesMatchesPlatform(parsed) {
  if (NATIVES_OS_MAP[parsed.osToken] !== currentOsName()) return false;
  // No arch suffix = the generic/default build, which Mojang only ships for
  // the common 64-bit desktop architecture.
  return parsed.arch === null ? currentArch() === 'x64' : parsed.arch === currentArch();
}

// Resolves a raw libraries[] array (from a version json or fabric profile json)
// into { classpathLibs, nativeLibs } applicable to the current OS.
function resolveLibraries(libraries) {
  const classpathLibs = [];
  const nativeLibs = [];

  for (const lib of libraries || []) {
    if (!rulesAllow(lib.rules)) continue;

    const modernNatives = parseModernNativesClassifier(lib.name);
    if (modernNatives) {
      if (!modernNativesMatchesPlatform(modernNatives)) continue;
      const art = lib.downloads && lib.downloads.artifact;
      if (art) {
        nativeLibs.push({
          path: art.path, url: art.url, sha1: art.sha1, size: art.size, modern: true,
        });
      }
      continue;
    }

    const classifier = nativeClassifierFor(lib);
    if (classifier && lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[classifier]) {
      const art = lib.downloads.classifiers[classifier];
      nativeLibs.push({
        path: art.path,
        url: art.url,
        sha1: art.sha1,
        size: art.size,
      });
      continue;
    }

    // Regular classpath artifact
    const relPath = libraryRelPath(lib);
    let url = null;
    // Without a hash a library was accepted by its mere presence, so an empty or cut-off jar stayed for good. Profiles without
    // downloads.artifact still often carry one: Fabric/Quilt put sha1 and size on the library itself, legacy Forge a "checksums" list
    // (any one of them is valid).
    let sha1 = /^[0-9a-f]{40}$/i.test(String(lib.sha1 || '')) ? lib.sha1 : null;
    if (!sha1 && Array.isArray(lib.checksums)) {
      const sums = lib.checksums.filter((c) => /^[0-9a-f]{40}$/i.test(String(c || '')));
      if (sums.length) sha1 = sums;
    }
    let size = Number(lib.size) > 0 ? Number(lib.size) : null;
    if (lib.downloads && lib.downloads.artifact) {
      url = lib.downloads.artifact.url;
      sha1 = lib.downloads.artifact.sha1;
      size = lib.downloads.artifact.size;
    } else if (lib.url) {
      url = `${lib.url.replace(/\/$/, '')}/${relPath}`;
    } else {
      url = `https://libraries.minecraft.net/${relPath}`;
    }
    classpathLibs.push({ path: relPath, url, sha1, size, name: lib.name });
  }

  return { classpathLibs, nativeLibs };
}

async function downloadLibraries(libs, onProgress) {
  const tasks = libs.map((lib) => ({
    url: lib.url,
    dest: safeJoin(paths.librariesDir(), lib.path),
    sha1: lib.sha1,
    size: lib.size,
    label: lib.path,
  }));
  await downloadAll(tasks, { concurrency: 10, onProgress });
  return tasks.map((t) => t.dest);
}

// The natives folder is shared by every instance of a version, and a running game keeps its DLLs open (Windows won't let
// them be overwritten). So a file that is already there with the same content is left alone — a second game of the same
// version then starts while the first runs; a locked file of the same size is taken to be the same one.
async function writeNativeFile(file, data) {
  let existing = null;
  try { existing = await fs.promises.stat(file); } catch { /* not there yet */ }
  if (existing && existing.size === data.length) {
    try {
      if (Buffer.compare(await fs.promises.readFile(file), data) === 0) return;
    } catch { return; } // can't even be read: the running game has it, and the size matches
  }
  try {
    await fs.promises.writeFile(file, data);
  } catch (err) {
    if (existing && existing.size === data.length && ['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) return;
    throw err;
  }
}

async function extractNatives(nativeLibs, targetDir) {
  await fs.promises.mkdir(targetDir, { recursive: true });
  for (const lib of nativeLibs) {
    const jarPath = path.join(paths.librariesDir(), lib.path);
    if (!fs.existsSync(jarPath)) continue;
    const zip = new AdmZip(jarPath);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      if (entry.entryName.startsWith('META-INF/')) continue;
      if (entry.entryName.endsWith('.git') || entry.entryName.endsWith('.sha1')) continue;
      let outPath;
      try { outPath = safeJoin(targetDir, entry.entryName); } catch { continue; } // a jar entry must not climb out of natives/
      // eslint-disable-next-line no-await-in-loop
      await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
      // eslint-disable-next-line no-await-in-loop
      const data = entry.getData();
      // eslint-disable-next-line no-await-in-loop
      await writeNativeFile(outPath, data);
      // Newer LWJGL native jars keep their libraries in nested folders
      // (windows/x64/org/lwjgl/lwjgl.dll), but java.library.path only looks
      // at the top level of the natives dir — without a flat copy LWJGL
      // dies with "Failed to locate library: lwjgl.dll".
      if (/\.(dll|so|dylib|jnilib)$/i.test(entry.entryName) && path.dirname(outPath) !== targetDir) {
        // eslint-disable-next-line no-await-in-loop
        await writeNativeFile(path.join(targetDir, path.basename(entry.entryName)), data);
      }
    }
  }
}

async function downloadClient(versionJson, onProgress) {
  const dl = versionJson.downloads && versionJson.downloads.client;
  if (!dl) throw new Error('Version json has no client download entry');
  const dest = path.join(paths.versionsDir(), versionJson.id, `${versionJson.id}.jar`);
  // The client is ONE file of about 40 MB: a bar that stayed empty until it was all there looked like a freeze. Bytes and speed are reported while it arrives.
  let from = Date.now();
  let fromBytes = 0;
  let speed = 0;
  const onBytes = onProgress ? (received, total) => {
    const now = Date.now();
    if (now - from >= 1000) { speed = ((received - fromBytes) * 1000) / (now - from); from = now; fromBytes = received; }
    onProgress({ bytes: true, completed: received, total: total || dl.size || 0, speed, label: 'client.jar' });
  } : undefined;
  await downloadFile(dl.url, dest, { expectedSize: dl.size, expectedSha1: dl.sha1, onBytes });
  if (onProgress) onProgress({ completed: 1, total: 1, label: 'client.jar' });
  return dest;
}

// Mojang's log4j config for the version (logging.client of the VANILLA json; a Forge/Fabric profile does not repeat it, launch.js keeps the
// vanilla json apart). For 1.7-1.16.5 it is the Log4Shell fix: the config switches off the JNDI lookup in chat messages, and without it the
// game runs open to code sent by any server or player. -> { url, sha1, size, path, argument } or null. Kept in <assets>/log_configs/<id>
// like the official launcher does.
function loggingConfigOf(versionJson) {
  const client = versionJson && versionJson.logging && versionJson.logging.client;
  const file = client && client.file;
  if (!file || typeof file.id !== 'string' || typeof client.argument !== 'string' || !client.argument.includes('${path}')) return null;
  let configPath;
  try {
    if (safeFileName(file.id) !== file.id) return null;
    configPath = safeJoin(path.join(paths.assetsDir(), 'log_configs'), file.id);
  } catch { return null; } // an id that is not a plain file name: not used
  return {
    url: file.url, sha1: file.sha1, size: file.size, path: configPath, argument: client.argument.split('${path}').join(configPath),
  };
}

async function downloadLoggingConfig(versionJson) {
  const cfg = loggingConfigOf(versionJson);
  if (!cfg) return null;
  await downloadFile(cfg.url, cfg.path, { expectedSha1: cfg.sha1, expectedSize: cfg.size });
  return cfg.path;
}

// Indexes of 1.6-1.7.2 ("legacy", virtual: true) and older ("pre-1.6", map_to_resources: true): the game reads assets by their real
// names from a folder, not from objects/<hash>. That folder is rebuilt from the object store: <assets>/virtual/<index id> for a
// virtual index, <game dir>/resources for map_to_resources. Without it those versions start with no sounds and no language files.
// Copies only what is missing or of another size. -> the folder that ${game_assets} must point at.
async function reconstructAssets(indexJson, objectsDir, targetDir) {
  const tasks = [];
  for (const [name, obj] of Object.entries((indexJson && indexJson.objects) || {})) {
    if (!obj || !/^[0-9a-f]{40}$/i.test(String(obj.hash || ''))) continue;
    let dest;
    try { dest = safeJoin(targetDir, name); } catch { continue; } // a name must not climb out of the folder
    tasks.push({ src: path.join(objectsDir, obj.hash.slice(0, 2), obj.hash), dest, size: obj.size });
  }
  let next = 0;
  async function worker() {
    for (;;) {
      const t = tasks[next];
      next += 1;
      if (!t) return;
      try {
        if ((await fs.promises.stat(t.dest)).size === t.size) continue;
      } catch { /* not there yet */ }
      await fs.promises.mkdir(path.dirname(t.dest), { recursive: true });
      try { await fs.promises.copyFile(t.src, t.dest); } catch { /* object not downloaded: the game goes without that one file */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, tasks.length)) }, worker));
  return targetDir;
}

// For a version whose asset index is virtual / map_to_resources: rebuilds the named copy and returns its folder; otherwise null.
async function prepareLegacyAssets(assetIndexId, gameDir) {
  if (!assetIndexId) return null;
  let indexJson;
  try {
    indexJson = JSON.parse(await fs.promises.readFile(path.join(paths.assetIndexesDir(), `${safeFileName(assetIndexId)}.json`), 'utf8'));
  } catch { return null; }
  if (indexJson.map_to_resources) return reconstructAssets(indexJson, paths.assetObjectsDir(), path.join(gameDir, 'resources'));
  if (indexJson.virtual) return reconstructAssets(indexJson, paths.assetObjectsDir(), safeJoin(paths.assetsDir(), 'virtual', safeFileName(assetIndexId)));
  return null;
}

async function downloadAssets(versionJson, onProgress) {
  const assetIndexMeta = versionJson.assetIndex;
  if (!assetIndexMeta) return null;
  const indexPath = path.join(paths.assetIndexesDir(), `${assetIndexMeta.id}.json`);
  await downloadFile(assetIndexMeta.url, indexPath, {
    expectedSize: assetIndexMeta.size,
    expectedSha1: assetIndexMeta.sha1,
  });
  const indexJson = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  const objects = indexJson.objects || {};
  // Once, not per file: an asset index has 3000-30000 entries, and each lookup of the folder used to read the whole settings file.
  const objectsDir = paths.assetObjectsDir();
  const tasks = Object.entries(objects).map(([name, obj]) => {
    const hash = obj.hash;
    const sub = hash.substring(0, 2);
    return {
      url: `https://resources.download.minecraft.net/${sub}/${hash}`,
      dest: path.join(objectsDir, sub, hash),
      sha1: hash,
      size: obj.size,
      label: name,
    };
  });
  await downloadAll(tasks, { concurrency: 16, onProgress });
  return assetIndexMeta.id;
}

module.exports = {
  getVersionManifest,
  getVersionJson,
  resolveLibraries,
  downloadLibraries,
  extractNatives,
  downloadClient,
  downloadAssets,
  libraryRelPath,
  loggingConfigOf,
  downloadLoggingConfig,
  reconstructAssets,
  prepareLegacyAssets,
};
