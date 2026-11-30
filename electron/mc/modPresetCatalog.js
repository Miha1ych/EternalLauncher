const modrinth = require('./modrinth');
const curseforge = require('./curseforge');
const { explainStatus } = require('./netFetch');
const { safeFileName } = require('./safe');

const API = 'https://api.modrinth.com/v2';
const RELEASE_RANK = { release: 0, beta: 1, alpha: 2 };
const CF_RELEASE_RANK = { 1: 0, 2: 1, 3: 2 };
const CONTENT_KINDS = new Set(['mod', 'resourcepack', 'shader']);
const keyOf = ({ platform, projectId }) => `${platform}:${projectId}`;
const usableId = (platform, id) => typeof id === 'string' && (platform === 'modrinth'
  ? /^[A-Za-z0-9]{1,32}$/.test(id)
  : platform === 'curseforge' && /^[1-9][0-9]{0,14}$/.test(id));

async function mrGet(route) {
  const res = await fetch(`${API}${route}`, {
    signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'EternalLauncher/0.1' },
  });
  if (!res.ok) throw new Error(explainStatus('Modrinth недоступен', res.status, 'api.modrinth.com'));
  return res.json();
}

function downloadable(kind, filename, size, sha1, md5) {
  const extension = kind === 'mod' ? '.jar' : '.zip';
  if (typeof filename !== 'string' || !filename.toLowerCase().endsWith(extension)) return false;
  try {
    if (safeFileName(filename) !== filename) return false;
  } catch {
    return false;
  }
  return !/^EternalLauncher-(hearts|skin)\.zip$/i.test(filename)
    && Number.isSafeInteger(size) && size > 0
    && (/^[a-f0-9]{40}$/i.test(sha1 || '') || /^[a-f0-9]{32}$/i.test(md5 || ''));
}

function normalizeMr(version, kind) {
  const platform = 'modrinth';
  const files = (version.files || []).filter((file) => downloadable(kind, file.filename, file.size, file.hashes?.sha1)
    && modrinth.isModrinthCdnUrl(file.url));
  const file = files.find((candidate) => candidate.primary) || files[0];
  if (!file) return null;
  return {
    platform, kind, projectId: version.project_id, versionId: version.id, version: version.version_number,
    filename: file.filename, url: file.url, size: file.size, sha1: file.hashes.sha1,
    required: (version.dependencies || []).filter((dep) => dep.dependency_type === 'required')
      .map((dep) => ({ platform, projectId: dep.project_id, versionId: dep.version_id, title: dep.file_name })),
    incompatible: (version.dependencies || []).filter((dep) => dep.dependency_type === 'incompatible')
      .map((dep) => ({ platform, projectId: dep.project_id, versionId: dep.version_id })),
  };
}

function normalizeCf(file, kind) {
  const platform = 'curseforge';
  const sha1 = file.hashes?.find((hash) => hash.algo === 1)?.value;
  const md5 = file.hashes?.find((hash) => hash.algo === 2)?.value;
  if (!downloadable(kind, file.fileName, file.fileLength, sha1, md5)) return null;
  const url = curseforge.fileDownloadUrl(file);
  if (!/^https:\/\/(?:[a-z0-9-]+\.)?(?:forgecdn\.net|cursecdn\.com)\//i.test(url)) return null;
  return {
    platform, kind, projectId: String(file.modId), versionId: String(file.id), version: file.displayName || file.fileName,
    filename: file.fileName, url, size: file.fileLength, sha1, md5,
    required: (file.dependencies || []).filter((dep) => dep.relationType === 3)
      .map((dep) => ({ platform, projectId: String(dep.modId) })),
    incompatible: (file.dependencies || []).filter((dep) => dep.relationType === 5)
      .map((dep) => ({ platform, projectId: String(dep.modId) })),
  };
}

function order(versions, rank, getRank, getDate) {
  return [...versions].sort((a, b) => (rank[getRank(a)] ?? 9) - (rank[getRank(b)] ?? 9)
    || Date.parse(getDate(b)) - Date.parse(getDate(a)));
}

function createCatalog(instance, apiKey) {
  const loaders = instance.loader === 'quilt' ? ['quilt', 'fabric'] : [instance.loader];
  const cache = new Map();
  const kinds = new Map();

  function projectKind(ref) {
    const { platform, projectId } = ref;
    const key = keyOf(ref);
    if (!kinds.has(key)) {
      const promise = platform === 'modrinth' ? mrGet(`/project/${projectId}`).then((project) => project.project_type)
        : curseforge.getMod(apiKey, Number(projectId)).then((project) => project.kind);
      kinds.set(key, promise);
    }
    return kinds.get(key);
  }

  async function fetchOptions(ref) {
    const { platform, projectId, kind } = ref;
    const isMod = kind === 'mod';
    if (isMod && !Object.hasOwn(curseforge.MOD_LOADER_TYPE, instance.loader)) {
      throw new Error('Для этого мода нужен Fabric, Quilt, Forge или NeoForge.');
    }
    if (platform === 'curseforge' && !apiKey) throw new Error('Добавьте ключ API CurseForge в настройках.');
    if (!isMod && await projectKind(ref) !== kind) throw new Error('Тип проекта в каталоге изменился.');
    if (platform === 'modrinth') {
      const params = new URLSearchParams();
      if (isMod) params.set('loaders', JSON.stringify(loaders));
      params.set('game_versions', JSON.stringify([instance.mcVersion]));
      const versions = await mrGet(`/project/${projectId}/version?${params}`);
      return order(versions, RELEASE_RANK, (v) => v.version_type, (v) => v.date_published)
        .filter((v) => v.project_id === projectId && v.game_versions?.includes(instance.mcVersion)
          && (!isMod || v.loaders?.some((loader) => loaders.includes(loader))))
        .map((version) => normalizeMr(version, kind)).filter(Boolean);
    }
    const batches = await Promise.all((isMod ? loaders : [null]).map((loader) => curseforge.getModFiles(apiKey, Number(projectId), {
      gameVersion: instance.mcVersion, modLoaderType: loader === null ? undefined : curseforge.MOD_LOADER_TYPE[loader],
    })));
    const files = [...new Map(batches.flat().map((file) => [file.id, file])).values()];
    return order(files, CF_RELEASE_RANK, (f) => f.releaseType, (f) => f.fileDate)
      .filter((f) => String(f.modId) === projectId && f.isAvailable !== false)
      .filter((f) => curseforge.fileGameVersions(f).includes(instance.mcVersion)
        && (!isMod || curseforge.fileLoaders(f).some((loader) => loaders.includes(loader))))
      .map((file) => normalizeCf(file, kind)).filter(Boolean);
  }
  function options(ref) {
    const key = `${ref.kind}:${keyOf(ref)}`;
    if (!cache.has(key)) cache.set(key, fetchOptions(ref));
    return cache.get(key);
  }
  async function identify(ref) {
    if (!usableId(ref.platform, ref.projectId)
      && ref.platform === 'modrinth' && usableId(ref.platform, ref.versionId)) {
      const version = await mrGet(`/version/${ref.versionId}`);
      ref = { ...ref, projectId: version.project_id };
    }
    if (!usableId(ref.platform, ref.projectId) || ref.kind) return ref;
    return { ...ref, kind: await projectKind(ref) };
  }
  return { options, identify };
}

module.exports = { CONTENT_KINDS, createCatalog, keyOf, usableId };
