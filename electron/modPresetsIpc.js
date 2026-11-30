const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ipcMain } = require('electron');
const store = require('./store');
const content = require('./mc/content');
const { modStem } = require('./mc/dependencies');
const paths = require('./mc/paths');
const { downloadAll } = require('./mc/download');
const { safeChild } = require('./mc/safe');
const { CONTENT_KINDS, createCatalog, keyOf, usableId } = require('./mc/modPresetCatalog');

const MAX_PRESET_PROJECTS = 250;
const MAX_PLAN_PROJECTS = 500;
const SUPPORTED_LOADERS = new Set(['vanilla', 'fabric', 'quilt', 'forge', 'neoforge']);
const PREVIEW_LIFETIME_MS = 15 * 60 * 1000;
const validUuid = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const text = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

function normalizeProjects(projects) {
  if (!Array.isArray(projects) || projects.length > MAX_PRESET_PROJECTS) throw new Error('Слишком много проектов в пресете.');
  const entries = new Map();
  for (const ref of projects) {
    if (!ref || !usableId(ref.platform, ref.projectId)) throw new Error('Неизвестный проект.');
    const kind = ref.kind === undefined ? 'mod' : ref.kind;
    if (!CONTENT_KINDS.has(kind)) throw new Error('Неизвестный тип проекта.');
    entries.set(keyOf(ref), { platform: ref.platform, projectId: ref.projectId, kind, title: text(ref.title, 200) || ref.projectId });
  }
  return [...entries.values()];
}

function knownInstance(instanceId) {
  if (typeof instanceId !== 'string') throw new Error('Сборка не найдена.');
  const instance = store.get('instances').find((item) => item.id === instanceId);
  if (!instance || instance.loader === 'horizon') throw new Error('Выберите сборку Minecraft Java.');
  if (!SUPPORTED_LOADERS.has(instance.loader)) throw new Error('Неизвестный загрузчик сборки.');
  return instance;
}

function fingerprint(instance) {
  return JSON.stringify([instance.loader, instance.mcVersion, instance.loaderVersion, paths.knownInstanceGameDir(instance.id)]);
}

function snapshot(items) {
  return JSON.stringify(items.map((item) => [`${item.kind}:${item.filename}`, item.sha1]).sort(([a], [b]) => a.localeCompare(b)));
}

const baseName = (item) => item.filename.replace(/\.disabled$/i, '').toLowerCase();
const projectLocation = (item) => `${item.kind}:${keyOf(item.resolved || item)}`;
const fileLocation = (kind, filename) => `${kind}:${filename.toLowerCase()}`;
const bySha1 = (file, item) => !!file.sha1 && file.sha1.toLowerCase() === item.sha1?.toLowerCase();
const matchesVersion = (file, item) => file.sha1 && item.sha1 ? bySha1(file, item)
  : item.resolved && keyOf(item.resolved) === keyOf(file) && String(item.resolved.versionId) === file.versionId;
const displayName = (ref) => ref.title || ref.projectId || ref.versionId || 'неизвестный проект';

function existingByProject(items) {
  const installed = new Map();
  for (const item of items) {
    if (!item.resolved?.projectId) continue;
    const key = projectLocation(item);
    if (!installed.has(key)) installed.set(key, []);
    installed.get(key).push(item);
  }
  return installed;
}

async function buildPlan(projects, offProjects, items, catalog) {
  const installed = existingByProject(items);
  const turnOff = new Map();
  const offRows = [];
  for (const project of offProjects) {
    const key = keyOf(project);
    const files = installed.get(projectLocation(project)) || [];
    if (files.length > 1 || (files[0]?.enabled && items.some((item) => item.kind === project.kind && item !== files[0] && baseName(item) === baseName(files[0])))) {
      offRows.push({ ...project, action: 'blocked', reason: 'У проекта несколько файлов. Проверьте их во вкладке «Контент».' });
    } else if (files[0]?.enabled) {
      turnOff.set(key, { ...project, action: 'disable', existingName: files[0].filename, resolved: files[0].resolved });
    } else {
      offRows.push({ ...project, action: 'off' });
    }
  }
  const active = new Map(items.filter((item) => item.enabled && item.resolved?.projectId)
    .filter((item) => turnOff.get(keyOf(item.resolved))?.kind !== item.kind)
    .map((item) => [keyOf(item.resolved), item.resolved]));
  const jobs = new Map();
  const rows = [];

  async function walk(input, pending, visits) {
    const ref = await catalog.identify(input);
    if (!usableId(ref.platform, ref.projectId)) throw new Error(`Не удалось определить зависимость «${displayName(ref)}».`);
    if (!CONTENT_KINDS.has(ref.kind)) throw new Error(`Тип проекта «${displayName(ref)}» не поддерживается.`);
    const key = keyOf(ref);
    const existingJob = pending.get(key) || jobs.get(key);
    if (existingJob) {
      if (ref.versionId && ref.versionId !== existingJob.versionId) {
        throw new Error(`Для «${displayName(ref)}» требуются разные версии.`);
      }
      return existingJob;
    }
    if (++visits.count > MAX_PLAN_PROJECTS) throw new Error('Слишком много зависимостей.');
    const versions = (await catalog.options(ref)).filter((file) => !ref.versionId || ref.versionId === file.versionId);
    if (!versions.length) {
      throw new Error(`Для «${displayName(ref)}» нет подходящего файла.`);
    }
    const installedFiles = installed.get(projectLocation(ref)) || [];
    if (installedFiles.length > 1) throw new Error(`В сборке несколько файлов «${displayName(ref)}». Проверьте их во вкладке «Контент».`);
    const installedFile = installedFiles[0];
    const file = installedFile ? versions.find((v) => matchesVersion(v, installedFile)) : versions[0];
    if (!file) throw new Error(`Установленная версия «${displayName(ref)}» несовместима с выбранным набором.`);
    const filename = file.filename.toLowerCase();
    const sameKind = items.filter((item) => item.kind === ref.kind);
    const sameNames = sameKind.filter((item) => baseName(item) === filename);
    if (sameNames.length > 1) throw new Error(`В сборке уже есть включённая и выключенная копии «${file.filename}».`);
    const sameName = sameNames[0];
    if (sameName && sameName !== installedFile && !bySha1(file, sameName)) {
      throw new Error(`В сборке уже есть другой файл «${file.filename}».`);
    }
    const existing = installedFile || sameName || sameKind.find((item) => bySha1(file, item));
    if (!existing && ref.kind === 'mod') {
      const similar = sameKind.find((item) => modStem(item.filename) === modStem(filename));
      if (similar) throw new Error(`В сборке уже есть похожий мод «${similar.displayName}». Проверьте его версию.`);
    }
    const job = {
      ...file, title: displayName(ref), action: existing ? (existing.enabled ? 'have' : 'enable') : 'add',
      existingName: existing?.filename, resolved: existing?.resolved,
      incompatible: [],
    };
    pending.set(key, job);
    for (const dep of file.required) {
      await walk(dep, pending, visits);
    }
    for (const dep of file.incompatible) {
      const identified = usableId(dep.platform, dep.projectId) ? dep : await catalog.identify(dep);
      if (usableId(identified.platform, identified.projectId)) job.incompatible.push(identified);
    }
    return job;
  }

  for (const project of projects) {
    const pending = new Map();
    try {
      const job = await walk(project, pending, { count: jobs.size });
      const combined = new Map([...jobs, ...pending]);
      const plannedFiles = new Map();
      for (const current of combined.values()) {
        const filename = (current.existingName || current.filename).replace(/\.disabled$/i, '');
        const location = fileLocation(current.kind, filename);
        const other = plannedFiles.get(location);
        if (other && keyOf(current) !== keyOf(other)) throw new Error(`«${current.title}» и «${other.title}» используют имя «${filename}».`);
        plannedFiles.set(location, current);
        for (const ref of current.incompatible) {
          const target = combined.get(keyOf(ref)) || active.get(keyOf(ref));
          if (target && (!ref.versionId || ref.versionId === String(target.versionId))) {
            throw new Error(`«${current.title}» несовместим с «${displayName(target)}».`);
          }
        }
      }
      for (const [key, value] of pending) jobs.set(key, value);
      rows.push({ ...project, action: job.action, version: job.version });
    } catch (err) {
      rows.push({ ...project, action: 'blocked', reason: err.message });
    }
  }
  // Catalog dependency references often carry only an ID. Use any friendly
  // title already available from a preset, or the actual file as a fallback.
  const titles = new Map(projects.map((ref) => [keyOf(ref), ref.title]));
  const actions = [...jobs.values()].filter((job) => job.action !== 'have')
    .map((job) => ({ ...job, title: titles.get(keyOf(job)) || job.filename }));
  const inUse = new Set([...jobs.values()].filter((job) => job.existingName)
    .map((job) => fileLocation(job.kind, job.existingName)));
  for (const [key, job] of turnOff) {
    const { platform, projectId, kind, title } = job;
    if (jobs.has(key) || inUse.has(fileLocation(kind, job.existingName))) {
      offRows.push({ platform, projectId, kind, title, action: 'blocked', reason: 'Этот проект нужен одному из включённых проектов.' });
    } else {
      offRows.push({ platform, projectId, kind, title, action: 'disable' });
      actions.push(job);
    }
  }
  return { rows: [...rows, ...offRows], actions };
}

function putFile(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (err) {
    if (!['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS'].includes(err.code)) throw err;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
}

function resultingFilename(job) {
  if (job.action === 'enable') return job.existingName.slice(0, -'.disabled'.length);
  if (job.action === 'disable') return `${job.existingName}.disabled`;
  return job.filename;
}

async function installPlan(gameDir, actions, verify) {
  const dirs = new Map();
  for (const kind of new Set(actions.map((job) => job.kind))) {
    if (!CONTENT_KINDS.has(kind)) throw new Error('Неизвестный тип проекта.');
    const dir = path.join(gameDir, content.KIND_DIRS[kind]);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Папка контента недоступна.');
    dirs.set(kind, dir);
  }
  const scratch = fs.mkdtempSync(path.join(gameDir, '.eternal-preset-'));
  const files = actions.filter((job) => job.action === 'add').map((job, index) => ({
    job, stage: path.join(scratch, String(index)),
  }));
  const written = [];
  try {
    await downloadAll(files.map(({ job, stage }) => ({
      url: job.url, dest: stage, size: job.size, sha1: job.sha1, md5: job.md5, label: job.title,
    })));
    await verify();
    for (const { job, stage } of files) {
      const to = safeChild(dirs.get(job.kind), job.filename);
      putFile(stage, to);
      written.push({ to });
    }
    for (const job of actions.filter((action) => action.action !== 'add')) {
      const dir = dirs.get(job.kind);
      const from = safeChild(dir, job.existingName);
      const to = safeChild(dir, resultingFilename(job));
      putFile(from, to);
      try {
        fs.unlinkSync(from);
      } catch (err) {
        fs.unlinkSync(to);
        throw err;
      }
      written.push({ from, to });
    }
  } catch (err) {
    for (const { from, to } of written.reverse()) {
      if (from) putFile(to, from);
      fs.unlinkSync(to);
    }
    throw err;
  } finally {
    for (const { stage } of files) {
      try { fs.unlinkSync(stage); } catch { /* omitted or already cleaned */ }
    }
    try { fs.rmdirSync(scratch); } catch { /* leave uncommitted files outside the mod list */ }
  }
}

function reply(fn) {
  return async (_event, args) => {
    try {
      return { ok: true, ...(await fn(args && typeof args === 'object' ? args : {})) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  };
}

module.exports = function registerModPresetHandlers({ busyReason, installing }) {
  const previews = new Map();
  const getPresets = () => store.get('modPresets') || [];
  const apiKey = () => store.get('settings').curseforgeApiKey;
  const getPreset = (id) => {
    if (!validUuid(id)) throw new Error('Пресет не найден.');
    const found = getPresets().find((preset) => preset.id === id);
    if (!found) throw new Error('Пресет не найден.');
    return found;
  };
  const requireIdle = (id) => {
    const busy = busyReason(id);
    if (busy) throw new Error(busy);
  };

  ipcMain.handle('modPresets:list', reply(() => ({ presets: getPresets() })));
  ipcMain.handle('modPresets:save', reply(({ id, name, projects }) => {
    const previous = id == null ? null : getPreset(id);
    const title = text(name, 80);
    if (!title) throw new Error('Введите название пресета.');
    const entries = normalizeProjects(projects);
    if (!entries.length) throw new Error('Добавьте хотя бы один проект.');
    const preset = { id: previous?.id || randomUUID(), name: title, projects: entries };
    const presets = getPresets();
    store.set('modPresets', previous ? presets.map((item) => item.id === id ? preset : item) : [...presets, preset]);
    return { preset };
  }));
  ipcMain.handle('modPresets:remove', reply(({ id }) => {
    getPreset(id);
    store.set('modPresets', getPresets().filter((item) => item.id !== id));
  }));
  ipcMain.handle('modPresets:preview', reply(async ({ instanceId, presetId, selected }) => {
    const instance = knownInstance(instanceId);
    requireIdle(instanceId);
    const preset = getPreset(presetId);
    if (!Array.isArray(selected) || selected.length > MAX_PRESET_PROJECTS || selected.some((key) => typeof key !== 'string' || key.length > 60)) {
      throw new Error('Некорректный список включённых проектов.');
    }
    const keys = new Set(selected);
    const allProjects = normalizeProjects(preset.projects);
    const projects = allProjects.filter((item) => keys.has(keyOf(item)));
    if (projects.length !== keys.size) throw new Error('Обновите состав пресета.');
    const target = fingerprint(instance);
    const installed = await content.listContent(instanceId);
    const { rows, actions } = await buildPlan(
      projects, allProjects.filter((item) => !keys.has(keyOf(item))), installed, createCatalog(instance, apiKey()),
    );
    if (fingerprint(knownInstance(instanceId)) !== target) throw new Error('Выбранная сборка изменилась. Проверьте совместимость ещё раз.');
    const token = randomUUID();
    const now = Date.now();
    for (const [id, preview] of previews) {
      if (preview.expires < now) previews.delete(id);
    }
    previews.set(instanceId, { token, target, preset, snapshot: snapshot(installed), actions, expires: now + PREVIEW_LIFETIME_MS });
    return { token, rows, actions: actions.map(({ platform, projectId, kind, version, title, action }) => ({ platform, projectId, kind, version, title, action })) };
  }));
  ipcMain.handle('modPresets:apply', reply(async ({ instanceId, token }) => {
    const instance = knownInstance(instanceId);
    requireIdle(instanceId);
    const preview = previews.get(instanceId);
    if (!preview || !validUuid(token) || preview.token !== token || preview.expires < Date.now()) {
      throw new Error('Обновите предварительный список изменений.');
    }
    if (!preview.actions.length) throw new Error('Нет изменений для применения.');
    previews.delete(instanceId);
    installing.add(instanceId);
    try {
      const verify = async () => {
        const current = snapshot(await content.listContent(instanceId));
        if (fingerprint(knownInstance(instanceId)) !== preview.target
          || JSON.stringify(getPreset(preview.preset.id)) !== JSON.stringify(preview.preset)
          || current !== preview.snapshot) {
          throw new Error('Сборка или пресет изменились. Проверьте совместимость ещё раз.');
        }
      };
      await verify();
      await installPlan(paths.knownInstanceGameDir(instance.id), preview.actions, verify);
      for (const job of preview.actions) {
        try {
          const filename = resultingFilename(job);
          content.recordResolved(instanceId, filename, job.resolved || {
            platform: job.platform, projectId: job.projectId, versionId: job.versionId,
            versionNumber: job.version, title: job.title,
          }, job.kind);
        } catch { /* the file changes have already been applied */ }
      }
      return {
        installed: preview.actions.filter((job) => job.action === 'add').length,
        enabled: preview.actions.filter((job) => job.action === 'enable').length,
        disabled: preview.actions.filter((job) => job.action === 'disable').length,
      };
    } finally {
      installing.delete(instanceId);
    }
  }));
};
