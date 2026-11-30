const fs = require('fs');
const path = require('path');
const { explainStatus } = require('./netFetch');
const paths = require('./paths');
const { assertVersionString } = require('./safe');

const FABRIC_META = 'https://meta.fabricmc.net/v2/versions';
const QUILT_META = 'https://meta.quiltmc.org/v3/versions';

async function getFabricLoaderVersions(mcVersion, meta = FABRIC_META) {
  const res = await fetch(`${meta}/loader/${encodeURIComponent(mcVersion)}`);
  if (!res.ok) throw new Error(explainStatus('Не удалось получить список версий Fabric', res.status, 'meta.fabricmc.net'));
  const list = await res.json();
  return list.map((entry) => ({
    loaderVersion: entry.loader.version,
    stable: entry.loader.stable,
  }));
}

// The loader profile is fetched at every launch (so a fixed profile reaches the player), and kept as versions/<id>/<id>.json like the
// official launcher does. When the meta server is out of reach (no internet, blocked) the kept copy is used: before, an installed
// Fabric/Quilt build could not start offline at all. id = "<kind>-loader-<loader>-<mc>", the name the meta server itself gives.
async function profileWithCache(kind, mcVersion, loaderVersion, url, what, host) {
  assertVersionString(String(mcVersion), 'версия Minecraft'); // both go into a file path below
  assertVersionString(String(loaderVersion), 'версия загрузчика');
  const id = `${kind}-loader-${loaderVersion}-${mcVersion}`;
  const file = path.join(paths.versionsDir(), id, `${id}.json`);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(explainStatus(what, res.status, host));
    const profile = await res.json();
    if (!profile || typeof profile.mainClass !== 'string') throw new Error(`${what}: сервер вернул не профиль`);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(profile));
    } catch { /* not kept: the next offline start will say so */ }
    return profile;
  } catch (err) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved && typeof saved.mainClass === 'string') return saved;
    } catch { /* never fetched on this computer */ }
    throw err;
  }
}

function getFabricProfile(mcVersion, loaderVersion, meta = FABRIC_META) {
  return profileWithCache(
    'fabric', mcVersion, loaderVersion,
    `${meta}/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`,
    'Не удалось получить профиль Fabric', 'meta.fabricmc.net',
  );
}

// Orders versions like 0.30.1, 0.30.1-beta.4 by semver (a release is newer
// than its own betas).
function compareSemver(a, b) {
  const parse = (v) => {
    const [core, pre] = v.split('-');
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || null };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d;
  }
  if (!x.pre && y.pre) return 1;
  if (x.pre && !y.pre) return -1;
  if (!x.pre && !y.pre) return 0;
  const num = (p) => parseInt((/(\d+)$/.exec(p) || [0, 0])[1], 10);
  return num(x.pre) - num(y.pre);
}

// Quilt's meta API does NOT return versions newest-first (it looked like
// 0.20.0-beta.9, ..., 0.24.0 up top), so "first stable" used to pick an old
// loader whose bundled ASM can't read newer Java class files ("Unsupported
// class file major version 69"). Sort properly so newest stable comes first.
async function getQuiltLoaderVersions(mcVersion) {
  const res = await fetch(`${QUILT_META}/loader/${encodeURIComponent(mcVersion)}`);
  if (!res.ok) throw new Error(explainStatus('Не удалось получить список версий Quilt', res.status, 'meta.quiltmc.org'));
  const list = await res.json();
  return list
    .map((entry) => ({
      loaderVersion: entry.loader.version,
      stable: !entry.loader.version.includes('beta'),
    }))
    .sort((a, b) => compareSemver(b.loaderVersion, a.loaderVersion));
}

function getQuiltProfile(mcVersion, loaderVersion) {
  return profileWithCache(
    'quilt', mcVersion, loaderVersion,
    `${QUILT_META}/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`,
    'Не удалось получить профиль Quilt', 'meta.quiltmc.org',
  );
}

module.exports = {
  getFabricLoaderVersions,
  getFabricProfile,
  getQuiltLoaderVersions,
  getQuiltProfile,
};
