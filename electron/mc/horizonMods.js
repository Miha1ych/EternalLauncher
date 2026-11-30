// Mods, shader packs and resource packs of a Horizon ("Rust") instance, as Horizon reads them from the game folder:
//   content mod   <game>/horizon-mods/<id>.hmod         on/off: horizon-mods.txt   line "mod.<id>:true"
//   native mod    <game>/horizon-native-mods/<id>.hnmod  the same line; runs only in a game built with it
//   shader pack   <game>/shaderpacks/<name>              chosen one: horizon-graphics.txt  "pickedShaderPack:<name>"
//   resource pack <game>/resourcepacks/<name>            chosen in the game's own menu
// Plus the Horizon mod registry (index.json), and installing any file dropped in (the type is detected).
// A port of the "Minecraft RUST" launcher's mods.rs.
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const paths = require('./paths');
const { downloadChecked } = require('./download');
const { safeFileName } = require('./safe');
const { mirrorIcons } = require('./horizonModIcons');

const fsp = fs.promises;
const index = require('./horizonModIndex.json');

const MIRROR_FILE_ROOT = 'https://horizonmc.info/files/';
const MAX_FILE = 64 * 1024 * 1024;
const FOLDERS = {
  mod: 'horizon-mods', native: 'horizon-native-mods', shader: 'shaderpacks', resourcepack: 'resourcepacks',
};
const KIND_LABELS = {
  mod: 'Мод', native: 'Нативный мод', shader: 'Шейдер', resourcepack: 'Ресурспак',
};

// ---------- the game folder's switches ----------

const modsTxt = (game) => path.join(game, 'horizon-mods.txt');
const graphicsTxt = (game) => path.join(game, 'horizon-graphics.txt');

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l, i, a) => !(i === a.length - 1 && l === '')); } catch { return []; }
}

function writeLines(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

// A mod id is a file name and a line key ("mod.<id>:true"): lower-case letters, digits and _ only,
// so a manifest can't smuggle a new line or a path into either.
const validId = (id) => typeof id === 'string' && /^[a-z0-9_]+$/.test(id) && id.length <= 64;

function modEnabled(game, id) {
  const key = `mod.${id}:`;
  const line = [...readLines(modsTxt(game))].reverse().find((l) => l.startsWith(key));
  return line ? line.slice(key.length).trim() === 'true' : false;
}

function setModEnabled(game, id, on) {
  if (!validId(id)) throw new Error('Недопустимый id мода');
  const key = `mod.${id}:`;
  const lines = readLines(modsTxt(game)).filter((l) => !l.startsWith(key));
  lines.push(`${key}${on ? 'true' : 'false'}`);
  writeLines(modsTxt(game), lines);
}

function pickedShader(game) {
  const line = readLines(graphicsTxt(game)).find((l) => l.startsWith('pickedShaderPack:'));
  const v = line ? line.slice('pickedShaderPack:'.length).trim() : '';
  return v || null;
}

function setShader(game, name) {
  const lines = readLines(graphicsTxt(game)).filter((l) => !l.startsWith('pickedShaderPack:'));
  lines.push(`pickedShaderPack:${name || ''}`);
  writeLines(graphicsTxt(game), lines);
}

// ---------- manifests ----------

// The two forms of horizon-mod.toml: "[mod]\nid = ..." or the same keys at the top level. Strings only, which is all it needs.
function parseToml(text) {
  const root = {};
  let section = root;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sec = /^\[([A-Za-z0-9_.-]+)\]\s*(?:#.*)?$/.exec(line);
    if (sec) { section = root[sec[1]] = root[sec[1]] && typeof root[sec[1]] === 'object' ? root[sec[1]] : {}; continue; }
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (!kv) continue;
    if (kv[2] !== undefined) {
      let v;
      try { v = JSON.parse(`"${kv[2]}"`); } catch { v = kv[2]; }
      section[kv[1]] = v;
    } else section[kv[1]] = kv[3];
  }
  return root;
}

function contentManifest(text) {
  let v;
  try { v = parseToml(text); } catch { return null; }
  const table = v.mod && typeof v.mod === 'object' ? v.mod : v;
  if (!validId(table.id)) return null;
  return {
    id: table.id,
    name: typeof table.name === 'string' && table.name ? table.name : table.id,
    version: typeof table.version === 'string' ? table.version : '',
    hasNativeCode: !!(v.native && typeof v.native === 'object'),
  };
}

function nativeManifest(text) {
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || !validId(v.id)) return null;
  return { id: v.id, version: typeof v.version === 'string' ? v.version : '' };
}

function zipEntries(file) {
  try { return new AdmZip(file).getEntries(); } catch { return null; }
}

function zipText(file, entry) {
  const entries = zipEntries(file);
  const e = entries && entries.find((x) => x.entryName === entry);
  if (!e || e.header.size > 1024 * 1024) return null;
  try { return e.getData().toString('utf8'); } catch { return null; }
}

function zipHasPrefix(file, prefix) {
  const entries = zipEntries(file);
  return !!entries && entries.some((e) => {
    const n = e.entryName;
    return n.startsWith(prefix) || (n.includes('/') && n.slice(n.indexOf('/') + 1).startsWith(prefix));
  });
}

// ---------- reading what is installed ----------

function listDir(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => !n.startsWith('.') && !n.endsWith('.txt') && !n.endsWith('.part')).sort();
}

function githubSource(dir, id) {
  try {
    const file = path.join(dir, `${id}.origin.json`);
    if (fs.statSync(file).size > 4096) return null;
    const { owner, repo, tag, commit } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof owner !== 'string' || typeof repo !== 'string' || typeof commit !== 'string' || !/^[a-z0-9-]{1,39}$/i.test(owner)
      || !/^[a-z0-9_.-]{1,100}$/i.test(repo) || ['.', '..'].includes(repo) || !/^[a-f0-9]{40}$/i.test(commit)) return null;
    return { url: `https://github.com/${owner}/${repo}/tree/${commit}`, label: typeof tag === 'string' ? tag.slice(0, 100) : commit.slice(0, 7) };
  } catch { return null; }
}

// -> [{ kind, id, name, version, file, enabled }]; `file` is the name inside the kind's folder
function list(game) {
  const out = [];
  for (const file of listDir(path.join(game, FOLDERS.mod))) {
    if (file.endsWith('.origin.json')) continue;
    const full = path.join(game, FOLDERS.mod, file);
    let text = null;
    try { text = fs.statSync(full).isDirectory() ? fs.readFileSync(path.join(full, 'horizon-mod.toml'), 'utf8') : zipText(full, 'horizon-mod.toml'); } catch { /* unreadable */ }
    const m = text && contentManifest(text);
    if (!m) continue;
    const github = m.hasNativeCode && file === `${m.id}.hmod` ? githubSource(path.dirname(full), m.id) : null;
    out.push({ kind: 'mod', ...m, file, enabled: modEnabled(game, m.id), ...(github && { github }) });
  }
  for (const file of listDir(path.join(game, FOLDERS.native))) {
    if (!file.endsWith('.hnmod')) continue;
    const text = zipText(path.join(game, FOLDERS.native, file), 'horizon-native.json');
    const m = text && nativeManifest(text);
    if (!m) continue;
    const github = file === `${m.id}.hnmod` ? githubSource(path.join(game, FOLDERS.native), m.id) : null;
    out.push({ kind: 'native', id: m.id, name: m.id, version: m.version, file, enabled: modEnabled(game, m.id), ...(github && { github }) });
  }
  const picked = pickedShader(game);
  for (const file of listDir(path.join(game, FOLDERS.shader))) {
    out.push({ kind: 'shader', id: file, name: file, version: '', file, enabled: picked === file });
  }
  for (const file of listDir(path.join(game, FOLDERS.resourcepack))) {
    out.push({ kind: 'resourcepack', id: file, name: file, version: '', file, enabled: true });
  }
  return out;
}

// An item named by the UI, found among what is really installed — never a path from the UI.
function find(game, kind, file) {
  const item = list(game).find((i) => i.kind === kind && i.file === file);
  if (!item) throw new Error('Этого файла уже нет в сборке');
  safeFileName(item.file);
  return { item, full: path.join(game, FOLDERS[kind], item.file) };
}

function setEnabled(game, kind, file, on) {
  const { item } = find(game, kind, file);
  if (kind === 'mod' || kind === 'native') setModEnabled(game, item.id, on);
  else if (kind === 'shader') setShader(game, on ? item.file : null);
  else throw new Error('Ресурспаки включаются в самой игре (меню паков)');
}

function remove(game, kind, file) {
  const { item, full } = find(game, kind, file);
  fs.rmSync(full, { recursive: true, force: true });
  if (kind === 'mod' || kind === 'native') {
    if (item.github) fs.rmSync(path.join(path.dirname(full), `${item.id}.origin.json`), { force: true });
    const key = `mod.${item.id}:`;
    writeLines(modsTxt(game), readLines(modsTxt(game)).filter((l) => !l.startsWith(key)));
  } else if (kind === 'shader' && item.enabled) setShader(game, null);
}

// ---------- installing a file ----------

function detect(file) {
  const name = path.basename(file).toLowerCase();
  if (name.endsWith('.hnmod')) return 'native';
  if (name.endsWith('.hmod')) return 'mod';
  if (name.endsWith('.hshader')) return 'shader';
  if (name.endsWith('.jar')) throw new Error(`${name}: это Java-мод (Fabric/Forge). Horizon написан на Rust и Java-моды не запускает.`);
  if (name.endsWith('.zip')) {
    if (zipText(file, 'horizon-native.json') !== null) return 'native';
    if (zipText(file, 'horizon-mod.toml') !== null) return 'mod';
    if (zipHasPrefix(file, 'shaders/') || zipText(file, 'horizon-shaders.toml') !== null) return 'shader';
    if (zipHasPrefix(file, 'pack.mcmeta')) return 'resourcepack';
  }
  throw new Error(`${name}: не похоже ни на мод Horizon, ни на шейдер, ни на ресурспак`);
}

// Copies a file into the right folder and turns it on. Returns a line to show.
function installFile(game, src, { githubOrigin = null, installed = null } = {}) {
  const kind = detect(src);
  const size = fs.statSync(src).size;
  if (size > MAX_FILE * 8) throw new Error(`${path.basename(src)}: слишком большой файл`);
  let name = safeFileName(path.basename(src));
  let id = null;
  const manifest = kind === 'mod' ? contentManifest(zipText(src, 'horizon-mod.toml') || '') : null;
  if (manifest) id = manifest.id;
  if (kind === 'native') id = (nativeManifest(zipText(src, 'horizon-native.json') || '') || {}).id || null;
  if ((kind === 'mod' || kind === 'native') && !id) throw new Error(`${name}: в манифесте мода нет допустимого id (a–z, 0–9, _)`);
  const isNative = kind === 'native' || manifest?.hasNativeCode;
  if (githubOrigin && (!isNative || id !== githubOrigin.id)) throw new Error(`${name}: пакет GitHub не соответствует манифесту нативного мода`);
  if (githubOrigin && installed.has(id)) throw new Error(`${id} уже установлен в этой сборке`);
  // A mod's file is named after its id, as Horizon Launcher names it.
  if (id) name = `${id}.${kind === 'native' ? 'hnmod' : 'hmod'}`;
  const dir = path.join(game, FOLDERS[kind]);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name);
  const originFile = id && path.join(dir, `${id}.origin.json`);
  if (githubOrigin) {
    const realFolder = path.relative(fs.realpathSync(game), fs.realpathSync(dir));
    if ((process.platform === 'win32' ? realFolder.toLowerCase() : realFolder) !== FOLDERS[kind]) throw new Error('Папка модов находится вне сборки');
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    let writtenOrigin = false;
    try {
      fs.writeFileSync(originFile, `${JSON.stringify(githubOrigin, null, 2)}\n`, { flag: 'wx' });
      writtenOrigin = true;
      setModEnabled(game, id, true);
      installed.add(id);
    } catch (err) {
      if (writtenOrigin) fs.rmSync(originFile, { force: true });
      fs.rmSync(dest, { force: true });
      throw err;
    }
  } else {
    if (path.resolve(dest) !== path.resolve(src)) {
      fs.copyFileSync(src, dest);
      if (originFile) fs.rmSync(originFile, { force: true });
    }
    if (id) setModEnabled(game, id, true);
    else if (kind === 'shader') setShader(game, name);
  }
  const note = isNative ? ' — соберите игру с модом на вкладке «Моды»' : '';
  return `Установлено: ${name} (${KIND_LABELS[isNative ? 'native' : kind]})${note}`;
}

// ---------- the registry ----------

const INSTALLABLE = ['mod', 'native-mod', 'shader', 'shaderpack', 'resourcepack'];
const KIND_OF = {
  mod: 'mod', 'native-mod': 'native', shader: 'shader', shaderpack: 'shader', resourcepack: 'resourcepack',
};

// The registry source links to the mod itself, including its folder in a shared repository.
function githubRepository(source) {
  let url;
  try { url = new URL(source); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') return null;
  const [owner, repo] = url.pathname.split('/').filter(Boolean);
  if (url.username || url.password || url.port || !/^[A-Za-z0-9_-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return url.href;
}

// What the UI shows: only what this launcher can install, and only plain fields.
function catalog(index, gameVersion, icons = null) {
  return (index.projects || []).filter((p) => INSTALLABLE.includes(p.kind) && Array.isArray(p.versions) && p.versions.length).map((p) => {
    const v = p.versions.find((x) => !x.game || x.game === gameVersion) || null;
    return {
      id: String(p.id),
      kind: KIND_OF[p.kind],
      name: String(p.name || p.id),
      summary: typeof p.summary === 'string' ? p.summary.trim().slice(0, 300) : '',
      description: typeof p.description === 'string' ? p.description.trim().slice(0, 12_000) : '',
      icon: icons?.get(p.id) || null,
      authors: (p.authors || []).map(String).slice(0, 5),
      downloads: Number.isFinite(p.downloads) ? p.downloads : null,
      fileNames: p.versions.flatMap((item) => (typeof item.file?.name === 'string' ? [registryFileName(item.file.name).toLowerCase()] : [])),
      version: v ? String(v.version) : null,
      compatible: !!v,
      githubUrl: githubRepository(p.source),
    };
  });
}

const registryFileName = (name) => String(name || 'mod').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);

async function loadCatalog(gameVersion, force) {
  return catalog(index, gameVersion, await mirrorIcons(force));
}

async function downloadProjectFile(file, dest, id, version) {
  const unavailable = () => Object.assign(new Error('Эта версия временно недоступна на зеркале Horizon'), {
    code: 'HORIZON_MIRROR_UNAVAILABLE',
  });
  if (!validId(id) || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(String(version))) throw unavailable();
  const mirror = `${MIRROR_FILE_ROOT}${id}/${encodeURIComponent(version)}/`;
  try {
    // Some catalogue entries are links to the author's host instead of files on the mirror.
    await downloadChecked(mirror, dest, file.sha256, { maxBytes: MAX_FILE, redirect: 'manual' });
  } catch (err) {
    if (err.status === 0 || (err.status >= 300 && err.status < 400) || err.status === 404 || err.status === 410) throw unavailable();
    throw err;
  }
}

async function installProject(game, projectId, gameVersion, beforeInstall) {
  const project = (index.projects || []).find((p) => String(p.id) === String(projectId));
  if (!project || !INSTALLABLE.includes(project.kind)) throw new Error('Такого проекта нет в каталоге');
  const version = (project.versions || []).find((v) => !v.game || v.game === gameVersion);
  if (!version) throw new Error(`${project.name}: нет версии для Minecraft ${gameVersion}`);
  const file = version.file || {};
  const revoked = (index.revoked || []).find((r) => String(r.id) === String(project.id)
    && (!r.sha256 || String(r.sha256).toLowerCase() === String(file.sha256).toLowerCase()));
  if (revoked) throw new Error(`${project.name} отозван из каталога: ${revoked.reason || 'без причины'}`);
  if (!Number.isFinite(file.size) || file.size > MAX_FILE) throw new Error(`${project.name}: файл больше 64 МБ`);
  if (!/^[0-9a-fA-F]{64}$/.test(String(file.sha256))) throw new Error(`${project.name}: в каталоге нет контрольной суммы`);
  const safe = safeFileName(registryFileName(file.name));
  const tmpDir = paths.ensureDir(path.join(paths.horizonRoot(), 'downloads'));
  const staging = await fsp.mkdtemp(path.join(tmpDir, 'mod-'));
  const tmp = path.join(staging, safe);
  try {
    await downloadProjectFile(file, tmp, project.id, version.version);
    beforeInstall?.();
    return `${installFile(game, tmp)} · ${project.name} ${version.version}`;
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }
}

module.exports = {
  list, setEnabled, remove, installFile, loadCatalog, installProject, parseToml, contentManifest, nativeManifest, detect,
  FOLDERS, catalog,
};
