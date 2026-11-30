// Horizon: Minecraft Java Edition rewritten in Rust (github.com/horizon-rust/horizon). A "Rust" instance
// plays it through Horizon's own programs, the same way the "Minecraft RUST" launcher does:
//   1. the mirrored Horizon build: the archive's SHA-256 must be listed in SHA256SUMS, and SHA256SUMS must
//      carry an Ed25519 signature by one of Horizon's release keys (verified here, before anything is unpacked);
//   2. `horizon-prepare --launch-api` says which Minecraft version and Java it wants;
//   3. Mojang's files for that version (client, libraries, assets, the server jar horizon-prepare reads once),
//      every file checked against Mojang's SHA-1, and a JDK of the right major (Mojang or Microsoft);
//   4. `horizon-prepare --prepare ... --complete`, then `horizon-client`, the session going in through stdin only.
// Everything lives in <userData>/horizon, apart from the normal Minecraft folders.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const paths = require('./paths');
const javaLib = require('./java');
const {
  downloadAll, downloadFile, downloadChecked,
} = require('./download');
const { collectOverrideJobs, extractJobs } = require('./zipExtract');
const { ASSET, OFFLINE_RELEASE, SIGNED_MANIFEST, downloadOfflineArchive } = require('./horizonOffline');
const { rulesAllow } = require('./rules');
const { assertVersionString, safeJoin } = require('./safe');
const gameProc = require('./gameProc');

const fsp = fs.promises;
// crates/horizon-release-sign/release-keys.txt in the Horizon repository
const RELEASE_KEYS = ['MU4oiIQcCxkZvbwSjjXs7SySCuM6ywRQ3nGaJYZG0gw='];
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RESOURCES_URL = 'https://resources.download.minecraft.net';
const CLIENT_EXE = 'horizon-client.exe';
const PREPARE_EXE = 'horizon-prepare.exe';
// What Horizon implements (shown until the first launch tells the exact version).
const DEFAULT_MC_VERSION = '26.3';

const ua = () => `EternalLauncher/${app.getVersion()}`;
const root = () => paths.horizonRoot();
const versionsDir = () => paths.ensureDir(path.join(root(), 'versions'));
const javaDir = () => paths.ensureDir(path.join(root(), 'java'));
const minecraftDir = () => paths.ensureDir(path.join(root(), 'minecraft'));
const serverJarPath = (mc) => path.join(root(), 'servers', mc, 'server.jar');

function assertSupported() {
  if (process.platform !== 'win32') throw new Error('Horizon пока работает только на Windows');
}

// ---------- small helpers ----------

async function http(url, { redirect = 'follow', timeout = 25000 } = {}) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    redirect,
    headers: { 'User-Agent': ua() },
  });
  if (!res.ok) throw Object.assign(new Error(`${url} ответил ${res.status}`), { status: res.status });
  return res;
}

const httpJson = async (url, opts) => (await http(url, opts)).json();

// downloadChecked / downloadFromAny (pinned SHA-256, size cap, https only) live in download.js.

// MB-based progress for the launch screen ("Загрузка … 12 / 180").
const mbProgress = (stage, report) => (loaded, total) => report({
  stage, completed: Math.round(loaded / 1048576), total: total ? Math.max(2, Math.round(total / 1048576)) : 0,
});

function findDirWith(rootDir, file, depth) {
  if (fs.existsSync(path.join(rootDir, file))) return rootDir;
  if (depth <= 0) return null;
  let entries = [];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const found = findDirWith(path.join(rootDir, e.name), file, depth - 1);
    if (found) return found;
  }
  return null;
}

async function unzipTo(archive, dest, { onProgress } = {}) {
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  const zip = new AdmZip(archive);
  await extractJobs(collectOverrideJobs(zip, [''], dest), {
    onProgress: onProgress && (({ completed, total }) => onProgress(completed, total)),
  });
}

// ---------- Horizon builds ----------

// The archive checksum identifies the same build across sources.
function tagForBuild(sha256) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) throw new Error('Странная контрольная сумма Horizon');
  return `nightly-${sha256.slice(0, 12)}`;
}

// SHA256SUMS.sig: one base64 signature per line over "horizon release <tag>\n" + SHA256SUMS;
// any line verifying with any release key is enough.
function verifySignature(tag, sums, sigs, keys = RELEASE_KEYS) {
  const message = Buffer.concat([Buffer.from(`horizon release ${tag}\n`), Buffer.from(sums)]);
  const publicKeys = keys.map((k) => {
    const raw = Buffer.from(k, 'base64');
    return raw.length === 32 ? crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' }) : null;
  }).filter(Boolean);
  for (const line of String(sigs).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const sig = Buffer.from(line, 'base64');
    if (sig.length !== 64) continue;
    if (publicKeys.some((k) => crypto.verify(null, message, k, sig))) return;
  }
  throw new Error('Подпись релиза Horizon не прошла проверку: файл не устанавливается');
}

function checksumFor(sums, file) {
  for (const line of String(sums).split(/\r?\n/)) {
    const [hash, name] = line.trim().split(/\s+/);
    if (hash && name && name.replace(/^\*/, '') === file && /^[0-9a-fA-F]{64}$/.test(hash)) return hash.toLowerCase();
  }
  return null;
}

// Keep recognising saved pins while Horizon releases are served from the mirror.
const RELEASE_TAG_RE = /^nightly(-\d{4}-\d{2}-\d{2}(-[A-Za-z0-9]{1,12})?)?$/;
const isReleaseTag = (t) => typeof t === 'string' && RELEASE_TAG_RE.test(t);

async function readOfflineChecksum() {
  const read = async (name) => (await http(`${SIGNED_MANIFEST}/${name}`, { timeout: 10000, redirect: 'error' })).text();
  const [sums, sigs] = await Promise.all([read('SHA256SUMS'), read('SHA256SUMS.v2.sig')]);
  // Bind the bundle to the exact dated release advertised by the mirror.
  verifySignature(OFFLINE_RELEASE.tag, sums, sigs);
  const sha256 = checksumFor(sums, ASSET);
  if (!sha256) throw new Error(`${ASSET} нет в подписанном списке резервного релиза Horizon`);
  return sha256;
}

async function listReleases() {
  await readOfflineChecksum();
  return [OFFLINE_RELEASE];
}

function readBuild(dir) {
  const tag = path.basename(dir);
  if (!fs.existsSync(path.join(dir, '.installed')) || !fs.existsSync(path.join(dir, CLIENT_EXE))) return null;
  return { tag, dir };
}

// Installed builds, newest first.
function listBuilds() {
  let names = [];
  try { names = fs.readdirSync(versionsDir()); } catch { return []; }
  return names.filter((n) => !n.startsWith('.')).map((n) => readBuild(path.join(versionsDir(), n))).filter(Boolean)
    .sort((a, b) => (a.tag < b.tag ? 1 : -1));
}

async function unpackBuild(tag, archive, report) {
  const dir = path.join(versionsDir(), tag);
  const tmp = path.join(versionsDir(), `.${tag}.unpacking`);
  try {
    report({ stage: 'horizon-unpack' });
    await unzipTo(archive, tmp);
    const top = findDirWith(tmp, CLIENT_EXE, 3);
    if (!top) throw new Error(`В архиве Horizon нет ${CLIENT_EXE}`);
    await fsp.writeFile(path.join(top, '.installed'), '');
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rename(top, dir);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
  return readBuild(dir);
}

async function installOfflineBuild(report, expectedSha256) {
  if (expectedSha256) {
    const existing = readBuild(path.join(versionsDir(), tagForBuild(expectedSha256)));
    if (existing) return existing;
  }
  const bundle = path.join(versionsDir(), '.horizon-offline.zip');
  const { sha256, archive } = await downloadOfflineArchive(bundle, mbProgress('horizon-build', report), (sums, signatures) => {
    verifySignature('nightly', sums, signatures);
    const checksum = checksumFor(sums, ASSET);
    if (expectedSha256 && checksum !== expectedSha256) throw new Error('Резервный пакет содержит другую версию Horizon');
    return checksum;
  });
  const tag = tagForBuild(sha256);
  return readBuild(path.join(versionsDir(), tag)) || unpackBuild(tag, archive, report);
}

// ---------- Java ----------

function findJavaHome(rootDir) {
  const bin = findDirWith(rootDir, path.join('bin', 'java.exe'), 4);
  return bin;
}

async function unpackJava(link, sha256, home, report) {
  const archive = `${home}.zip`;
  await downloadChecked(link, archive, sha256, { onProgress: mbProgress('horizon-java', report) });
  const tmp = `${home}.unpacking`;
  await unzipTo(archive, tmp);
  await fsp.rm(home, { recursive: true, force: true });
  await fsp.rename(tmp, home);
  await fsp.rm(archive, { force: true });
  const found = findJavaHome(home);
  if (!found) throw new Error('В архиве Java нет bin/java.exe');
  return found;
}

// Reuse cached JDKs. New downloads use Mojang or Microsoft.

async function ensureJava(major, mojangComponent, report) {
  assertSupported();
  if (!Number.isInteger(major) || major < 8 || major > 99) throw new Error('Странная версия Java');
  // Mojang's own runtime for this Minecraft version comes first: it is the same Java the official launcher
  // uses, it has javac, and it can come from Mojang's CDN.
  if (typeof mojangComponent === 'string' && /^[a-z0-9-]{3,40}$/.test(mojangComponent)) {
    try {
      const exe = await javaLib.ensureManagedRuntime(mojangComponent, ({ completed, total }) => {
        report({ stage: 'horizon-java', completed, total });
      });
      return path.dirname(path.dirname(exe));
    } catch { /* the vendors below */ }
  }
  for (const vendor of ['temurin', 'microsoft']) {
    const found = findJavaHome(path.join(javaDir(), `${vendor}-${major}`));
    if (found) return found;
  }
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  try {
    const link = `https://aka.ms/download-jdk/microsoft-jdk-${major}-windows-${arch}.zip`;
    const text = await (await http(`${link}.sha256sum.txt`)).text();
    const sum = text.trim().split(/\s+/)[0];
    if (!/^[0-9a-fA-F]{64}$/.test(sum || '')) throw new Error('в ответе Microsoft нет SHA-256');
    return await unpackJava(link, sum.toLowerCase(), path.join(javaDir(), `microsoft-${major}`), report);
  } catch (microsoft) {
    throw new Error(`Не удалось скачать Java ${major} от Microsoft: ${microsoft.message}`);
  }
}

// ---------- Mojang's files for the version Horizon plays ----------

// The exact game files Horizon was built against (research-lock.json inside the build). Mojang republishes a
// version's JSON now and then (only the asset index changes), and horizon-prepare accepts just the ones it knows,
// so the pinned JSON is fetched by its SHA-1 — Mojang keeps every published file under its hash.
function readLock(buildDir, version) {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(buildDir, 'research-lock.json'), 'utf8'));
    const m = lock.minecraft;
    if (m?.version !== version || !/^[0-9a-f]{40}$/.test(String(m.manifest_sha1))) return null;
    return m;
  } catch { return null; }
}

async function installMinecraftFiles(version, buildDir, report) {
  assertVersionString(version, 'версия Minecraft');
  const mc = minecraftDir();
  report({ stage: 'horizon-minecraft' });
  const pinned = readLock(buildDir, version);
  const versionDir = path.join(mc, 'versions', version);
  const versionJsonPath = path.join(versionDir, `${version}.json`);
  const candidates = [];
  if (pinned) candidates.push({ url: `https://piston-meta.mojang.com/v1/packages/${pinned.manifest_sha1}/${version}.json`, sha1: pinned.manifest_sha1 });
  try {
    const manifest = await httpJson(MANIFEST_URL);
    const entry = (manifest.versions || []).find((v) => v.id === version);
    if (entry) candidates.push({ url: entry.url, sha1: entry.sha1 });
  } catch (err) { if (!candidates.length) throw err; }
  if (!candidates.length) throw new Error(`Mojang не знает версию ${version}`);
  let fetched = false;
  const failures = [];
  for (const c of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await downloadFile(c.url, versionJsonPath, { expectedSha1: c.sha1 });
      fetched = true;
      break;
    } catch (err) { failures.push(err.message); }
  }
  if (!fetched) throw new Error(`Не удалось получить описание версии ${version}: ${failures.join('; ')}`);
  const meta = JSON.parse(await fsp.readFile(versionJsonPath, 'utf8'));
  if (pinned && (meta.downloads?.client?.sha1 !== pinned.client_sha1 || meta.downloads?.server?.sha1 !== pinned.server_sha1)) {
    throw new Error('Файлы Minecraft у Mojang не совпадают с теми, под которые собран Horizon. Дождитесь новой сборки Horizon.');
  }

  const tasks = [];
  const add = (url, dest, sha1, size, label) => { if (url && sha1) tasks.push({ url, dest, sha1, size, label }); };
  add(meta.downloads?.client?.url, path.join(versionDir, `${version}.jar`), meta.downloads?.client?.sha1, meta.downloads?.client?.size, 'client');
  add(meta.downloads?.server?.url, serverJarPath(version), meta.downloads?.server?.sha1, meta.downloads?.server?.size, 'server');
  for (const lib of meta.libraries || []) {
    if (!rulesAllow(lib.rules)) continue;
    const art = lib.downloads?.artifact;
    if (!art?.path || !art.url || !art.sha1) continue;
    let dest;
    try { dest = safeJoin(path.join(mc, 'libraries'), art.path); } catch { continue; } // a path from the metadata must stay inside
    add(art.url, dest, art.sha1, art.size, art.path);
  }
  const idx = meta.assetIndex;
  if (!idx?.id) throw new Error('У версии нет assetIndex');
  assertVersionString(String(idx.id), 'индекс ресурсов');
  const indexPath = path.join(mc, 'assets', 'indexes', `${idx.id}.json`);
  await downloadFile(idx.url, indexPath, { expectedSha1: idx.sha1, expectedSize: idx.size });
  const assets = JSON.parse(await fsp.readFile(indexPath, 'utf8'));
  for (const obj of Object.values(assets.objects || {})) {
    // An asset's file name is its SHA-1: 40 hex digits, nothing else may become a path.
    if (!/^[0-9a-f]{40}$/.test(String(obj.hash))) continue;
    const prefix = obj.hash.slice(0, 2);
    add(`${RESOURCES_URL}/${prefix}/${obj.hash}`, path.join(mc, 'assets', 'objects', prefix, obj.hash), obj.hash, obj.size, obj.hash);
  }
  report({ stage: 'horizon-minecraft', completed: 0, total: tasks.length });
  await downloadAll(tasks, {
    concurrency: 16,
    onProgress: ({ completed, total }) => report({ stage: 'horizon-minecraft', completed, total }),
  });
  return meta;
}

// ---------- horizon-prepare / horizon-client ----------

const quiet = { windowsHide: true };

function runCollect(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { ...quiet, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.length > 1024 * 1024) child.kill(); });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
  });
}

// What `horizon-prepare --launch-api` says: the Minecraft version and the Java it wants.
async function prepareInfo(prepareExe) {
  const { code, out } = await runCollect(prepareExe, ['--launch-api']);
  if (code !== 0) throw new Error(`horizon-prepare --launch-api: код ${code}`);
  let v;
  try { v = JSON.parse(out); } catch { throw new Error('Неожиданный ответ horizon-prepare --launch-api'); }
  if (!String(v.launch_api || '').startsWith('0.1.')) {
    throw new Error(`Эта сборка Horizon говорит на Launch API ${v.launch_api}, а лаунчер знает 0.1.x: обновите Eternal Launcher`);
  }
  if (typeof v.minecraft !== 'string') throw new Error('horizon-prepare не назвал версию Minecraft');
  assertVersionString(v.minecraft, 'версия Minecraft');
  const javaMajor = Number(v.java_major);
  if (!Number.isInteger(javaMajor)) throw new Error('horizon-prepare не назвал версию Java');
  return { minecraft: v.minecraft, javaMajor };
}

async function resourcesReady(prepareExe, resources) {
  const { code } = await runCollect(prepareExe, ['--check', '--output', resources]);
  return code === 0;
}

function runPrepare(prepareExe, serverJar, mcDir, javaHome, resources, onFraction) {
  return new Promise((resolve, reject) => {
    const child = spawn(prepareExe, [
      '--prepare', '--server-jar', serverJar, '--minecraft-dir', mcDir, '--java-home', javaHome,
      '--output', resources, '--complete', '--progress', 'json',
    ], { ...quiet, stdio: ['ignore', 'pipe', 'ignore'] });
    let buffer = '';
    let lastError = null;
    let fraction = null;
    const onLine = (line) => {
      let v;
      try { v = JSON.parse(line); } catch { return; }
      if (typeof v.fraction === 'number') fraction = v.fraction;
      if (typeof v.error === 'string') lastError = v.error;
      onFraction(fraction, typeof v.message === 'string' ? v.message : '');
    };
    child.stdout.on('data', (d) => {
      buffer += d;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      lines.forEach(onLine);
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (buffer.trim()) onLine(buffer);
      if (code === 0) resolve();
      else reject(new Error(`Подготовка ресурсов не удалась: ${lastError || `код ${code}`}`));
    });
  });
}

// Which build an instance plays: use the installed copy or install the verified mirror release.
// At most once a day it also looks for a newer nightly (a failed look never blocks starting an installed build).
// A build pinned by an instance ("play exactly this release") stays on disk and is not what "the latest" falls back to.
const pinnedTags = (store) => new Set(Object.values((store.get('horizon') || {}).pins || {}).filter((t) => typeof t === 'string'));

// The build of a release the instance is pinned to: installed once, then used as it is (a dated release does not change, so
// there is no daily check). `releaseTag` is a tag from listReleases().
async function resolvePinned(store, report, releaseTag) {
  const state = store.get('horizon') || {};
  const pins = state.pins || {};
  const known = pins[releaseTag] && listBuilds().find((b) => b.tag === pins[releaseTag]);
  if (known) return known;
  report({ stage: 'horizon-check' });
  if (releaseTag !== OFFLINE_RELEASE.tag) {
    throw new Error('Этой версии Horizon нет на зеркале. Чтобы скачать доступную сборку, выберите «Последняя» в настройках сборки.');
  }
  const build = await installOfflineBuild(report, await readOfflineChecksum());
  store.set('horizon', { ...(store.get('horizon') || {}), pins: { ...pins, [releaseTag]: build.tag } });
  return build;
}

async function resolveSharedBuild(store, report, pinTag = null) {
  if (pinTag) {
    if (!isReleaseTag(pinTag)) throw new Error('Некорректная версия Horizon у этой сборки');
    if (pinTag !== 'nightly') return resolvePinned(store, report, pinTag);
  }
  const state = store.get('horizon') || {};
  const pinned = pinnedTags(store);
  const builds = listBuilds();
  let played = builds.find((b) => b.tag === state.played) || builds.find((b) => !pinned.has(b.tag));
  // The mirror offers one dated release. Keep an installed build, which may be newer.
  if (!played) {
    report({ stage: 'horizon-check' });
    played = await installOfflineBuild(report, await readOfflineChecksum());
    store.set('horizon', { ...state, played: played.tag, pins: { ...state.pins, [OFFLINE_RELEASE.tag]: played.tag } });
  } else if (state.played !== played.tag) {
    store.set('horizon', { ...state, played: played.tag });
  }
  return played;
}

// Launch and repair of any instance can write the same release, JDK or Minecraft resources.
let preparation = Promise.resolve();
function queuePreparation(prepare) {
  const pending = preparation.then(prepare);
  preparation = pending.catch(() => {});
  return pending;
}

// Everything up to the moment the game can start: build, Java, Mojang files, prepared resources.
// `nativeBuild` ({ tag, dir }): a game built with this instance's native mods (see horizonNative.js) plays instead of the nightly.
// `pinTag`: a specific release, or null / 'nightly' for the shared build.
function prepareInstance(store, report, nativeBuild, pinTag = null) {
  return queuePreparation(() => prepareSharedInstance(store, report, nativeBuild, pinTag));
}

async function prepareCompilerBase(store, report, pinTag) {
  const prepared = await prepareInstance(store, report, null, pinTag);
  const aliases = store.get('horizon')?.pins || {};
  const tag = Object.keys(aliases).find((name) => aliases[name] === prepared.build.tag) || prepared.build.tag;
  return { ...prepared.build, tag, resources: prepared.resources };
}

async function prepareSharedInstance(store, report, nativeBuild, pinTag) {
  assertSupported();
  const build = nativeBuild || await resolveSharedBuild(store, report, pinTag);
  const prepareExe = path.join(build.dir, PREPARE_EXE);
  const clientExe = path.join(build.dir, CLIENT_EXE);
  const info = await prepareInfo(prepareExe);
  const resourcesPath = (dir) => path.join(dir, '.local', 'horizon-client', info.minecraft);
  let resources = resourcesPath(build.dir);
  report({ stage: 'horizon-resources' });
  // The SDK-built client needs the original prepared assets. Eternal owns this copy outside the
  // private CLI store, so it needs no registration in the CLI's separate filesystem lease registry.
  const baseTag = nativeBuild?.base && (store.get('horizon')?.pins?.[nativeBuild.base] || nativeBuild.base);
  const eternalBase = baseTag && listBuilds().find((entry) => entry.tag === baseTag);
  let ready = false;
  if (eternalBase) {
    const baseResources = resourcesPath(eternalBase.dir);
    ready = await resourcesReady(prepareExe, baseResources);
    if (ready) resources = baseResources;
  }
  if (!ready) ready = await resourcesReady(prepareExe, resources);
  if (!ready && nativeBuild?.baseDir && !eternalBase) {
    const baseResources = resourcesPath(nativeBuild.baseDir);
    ready = await resourcesReady(prepareExe, baseResources);
    if (ready) resources = baseResources;
  }
  if (!ready) {
    const meta = await installMinecraftFiles(info.minecraft, build.dir, report);
    const component = meta.javaVersion?.majorVersion === info.javaMajor ? meta.javaVersion.component : null;
    const javaHome = await ensureJava(info.javaMajor, component, report);
    await runPrepare(prepareExe, serverJarPath(info.minecraft), minecraftDir(), javaHome, resources, (fraction, message) => {
      report({
        stage: 'horizon-prepare', completed: fraction == null ? 0 : Math.round(fraction * 100), total: fraction == null ? 0 : 100, message,
      });
    });
  }
  report({ stage: 'ready' });
  return { build, clientExe, resources, minecraft: info.minecraft };
}

const OFFLINE_NAME = /^[A-Za-z0-9_]{3,16}$/;

// Starts horizon-client as a separate process that outlives the launcher (output goes to a file, see gameProc.js — a Rust
// println! into a closed pipe would panic). A Microsoft account goes in through stdin only (never the command line or disk),
// an offline one as --name. onLine gets each output line, onExit({ code, signal }). `prepared.clientExe` may be the branded
// copy "Minecraft Rust (H).exe" (see horizonBrand.js).
function launchProcess(prepared, gameDir, account, settings, quickPlay, onLine, onExit, instanceId = 'horizon', extraEnv = null, controlFile = null) {
  const online = account.type === 'microsoft';
  if (!online && !OFFLINE_NAME.test(String(account.name || ''))) {
    throw new Error(`Ник ${account.name} не подходит для Horizon: 3–16 латинских букв, цифр или _`);
  }
  fs.mkdirSync(gameDir, { recursive: true });
  const width = Math.min(Math.max(Number(settings.windowWidth) || 854, 320), 7680);
  const height = Math.min(Math.max(Number(settings.windowHeight) || 480, 240), 4320);
  const args = [
    '--resources', prepared.resources, '--game-dir', gameDir, '--home', gameDir,
    '--width', String(width), '--height', String(height),
    ...(online ? ['--session-stdin'] : ['--name', account.name]),
  ];
  if (quickPlay?.type === 'server' && quickPlay.target) args.push('--quickPlayMultiplayer', String(quickPlay.target));
  // The game's control socket (a .json file means a local TCP port behind a token, written there by the game): the overlay reads FPS from it
  if (controlFile && /\.json$/i.test(controlFile)) args.push('--control-socket', controlFile);
  const child = gameProc.startDetached({
    exe: prepared.clientExe,
    args,
    cwd: path.dirname(prepared.clientExe),
    stdin: online ? 'pipe' : 'ignore',
    instanceId,
    env: extraEnv,
    onLine,
    onExit,
    onError: (err) => onLine?.(`[launcher] Не удалось запустить Horizon: ${err.message}\n`),
  });
  if (online) {
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({
      name: account.name, uuid: account.id, access_token: account.minecraftAccessToken, user_type: 'msa',
    }));
  }
  return child;
}
module.exports = {
  DEFAULT_MC_VERSION,
  prepareInstance,
  prepareCompilerBase,
  launchProcess,
  // exposed for tests
  tagForBuild,
  verifySignature,
  checksumFor,
  listReleases,
  isReleaseTag,
  listBuilds,
  resolveBuild: (...args) => queuePreparation(() => resolveSharedBuild(...args)),
};
