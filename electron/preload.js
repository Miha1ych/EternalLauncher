const {
  contextBridge, ipcRenderer, webUtils, webFrame,
} = require('electron');

// Files dropped on the window -> their paths on disk. Done HERE, in the preload, from the File objects the page passes: the page itself
// never hands a path string to the main process (an XSS could name any file, or \\host\share\x to leak the Windows login).
// getPathForFile gives a path only for a real file the person dropped or picked; a File made by script has none and is skipped.
function droppedPaths(files) {
  const out = [];
  for (const f of Array.from(files || []).slice(0, 500)) {
    let p = '';
    // Throws for anything that is not a File (a string the page made up included). No `instanceof File` check: an object that came
    // through contextBridge is not guaranteed to be an instance of THIS world's File class.
    try { p = webUtils.getPathForFile(f); } catch { /* not a real file */ }
    if (p) out.push(p);
  }
  return out;
}

function on(channel, callback) {
  const listener = (e, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  appearance: {
    pickBackground: () => ipcRenderer.invoke('appearance:pickBackground'),
    getBackground: () => ipcRenderer.invoke('appearance:getBackground'),
    clearBackground: () => ipcRenderer.invoke('appearance:clearBackground'),
    pickSceneBackground: () => ipcRenderer.invoke('appearance:pickSceneBackground'),
    getSceneBackground: () => ipcRenderer.invoke('appearance:getSceneBackground'),
    clearSceneBackground: () => ipcRenderer.invoke('appearance:clearSceneBackground'),
    // Interface size (Настройки → Оформление): the whole window is zoomed, titlebar included.
    setZoom: (factor) => { const f = Number(factor); if (f >= 0.8 && f <= 1.3) webFrame.setZoomFactor(f); },
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximizeToggle: () => ipcRenderer.invoke('window:maximizeToggle'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    refocus: () => ipcRenderer.invoke('window:refocus'),
    onMaximizedChange: (cb) => on('window:maximized', cb),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (partial) => ipcRenderer.invoke('settings:set', partial),
  },
  dataFolders: {
    info: () => ipcRenderer.invoke('dataFolders:info'),
    choose: (kind) => ipcRenderer.invoke('dataFolders:choose', kind),
    reset: (kind) => ipcRenderer.invoke('dataFolders:reset', kind),
    open: (kind) => ipcRenderer.invoke('dataFolders:open', kind),
  },
  java: {
    check: (path) => ipcRenderer.invoke('java:check', path),
    list: (mcVersion) => ipcRenderer.invoke('java:list', mcVersion),
    browse: () => ipcRenderer.invoke('java:browse'),
  },
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    // Launch requests from the Windows taskbar jump list (see main.js).
    takePendingLaunch: () => ipcRenderer.invoke('app:takePendingLaunch'),
    onLaunchRequest: (cb) => on('app:launchRequest', cb),
    createShortcut: (instanceId) => ipcRenderer.invoke('app:createShortcut', instanceId),
  },
  horizonNative: {
    status: (instanceId) => ipcRenderer.invoke('horizonNative:status', { instanceId }),
    setProfile: (profile) => ipcRenderer.invoke('horizonNative:setProfile', { profile }),
    setGithubToken: (token) => ipcRenderer.invoke('horizonNative:setGithubToken', { token }),
    clearGithubToken: () => ipcRenderer.invoke('horizonNative:clearGithubToken'),
    build: (instanceId, profile, allowMismatch) => ipcRenderer.invoke('horizonNative:build', { instanceId, profile, allowMismatch }),
    onProgress: (cb) => on('horizonNative:progress', cb),
    onDone: (cb) => on('horizonNative:done', cb),
  },
  horizonMods: {
    list: (instanceId) => ipcRenderer.invoke('horizonMods:list', { instanceId }),
    setEnabled: (instanceId, kind, file, on) => ipcRenderer.invoke('horizonMods:setEnabled', {
      instanceId, kind, file, on,
    }),
    remove: (instanceId, kind, file) => ipcRenderer.invoke('horizonMods:remove', { instanceId, kind, file }),
    pickFiles: (instanceId) => ipcRenderer.invoke('horizonMods:pickFiles', { instanceId }),
    installGithub: (instanceId, url, modId) => ipcRenderer.invoke('horizonMods:installGithub', { instanceId, url, modId }),
    // `files`: the File objects of a drop (see droppedPaths)
    installDropped: (instanceId, files) => ipcRenderer.invoke('horizonMods:installPaths', { instanceId, filePaths: droppedPaths(files) }),
    catalog: (instanceId, force) => ipcRenderer.invoke('horizonMods:catalog', { instanceId, force }),
    installProject: (instanceId, projectId) => ipcRenderer.invoke('horizonMods:installProject', { instanceId, projectId }),
  },
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    login: (username, password) => ipcRenderer.invoke('license:login', username, password),
    tgStart: () => ipcRenderer.invoke('license:tgStart'),
    tgStatus: (code) => ipcRenderer.invoke('license:tgStatus', code),
    tgFinish: (code) => ipcRenderer.invoke('license:tgFinish', code),
    refresh: () => ipcRenderer.invoke('license:refresh'),
    logout: () => ipcRenderer.invoke('license:logout'),
    onChanged: (cb) => on('license:changed', cb),
  },
  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    onAvailable: (cb) => on('updater:available', cb),
    onProgress: (cb) => on('updater:progress', cb),
  },
  system: {
    totalMemoryMb: () => ipcRenderer.invoke('system:totalMemoryMb'),
  },
  auth: {
    getAccount: () => ipcRenderer.invoke('auth:getAccount'),
    listAccounts: () => ipcRenderer.invoke('auth:listAccounts'),
    switchAccount: (id) => ipcRenderer.invoke('auth:switchAccount', id),
    login: () => ipcRenderer.invoke('auth:login'),
    loginOffline: (username) => ipcRenderer.invoke('auth:loginOffline', username),
    logout: (id) => ipcRenderer.invoke('auth:logout', id),
    onStatus: (cb) => on('auth:status', cb),
  },
  mc: {
    versionManifest: () => ipcRenderer.invoke('mc:versionManifest'),
    fabricLoaders: (mcVersion) => ipcRenderer.invoke('mc:fabricLoaders', mcVersion),
    quiltLoaders: (mcVersion) => ipcRenderer.invoke('mc:quiltLoaders', mcVersion),
    forgeLoaders: (mcVersion) => ipcRenderer.invoke('mc:forgeLoaders', mcVersion),
    neoforgeLoaders: (mcVersion) => ipcRenderer.invoke('mc:neoforgeLoaders', mcVersion),
  },
  instances: {
    list: () => ipcRenderer.invoke('instances:list'),
    create: (data) => ipcRenderer.invoke('instances:create', data),
    rename: (id, name) => ipcRenderer.invoke('instances:rename', { id, name }),
    delete: (id) => ipcRenderer.invoke('instances:delete', id),
    duplicate: (id) => ipcRenderer.invoke('instances:duplicate', id),
    export: (id) => ipcRenderer.invoke('instances:export', id),
    pickPack: () => ipcRenderer.invoke('instances:pickPack'),
    importPackFile: (filePath, installId) => ipcRenderer.invoke('instances:importPackFile', { filePath, installId }),
    onImportProgress: (cb) => on('instances:importProgress', cb),
    setIcon: (id) => ipcRenderer.invoke('instances:setIcon', id),
    iconPresets: () => ipcRenderer.invoke('instances:iconPresets'),
    pickDraftIcon: () => ipcRenderer.invoke('instances:pickDraftIcon'),
    setIconPreset: (id, presetId, wormId) => ipcRenderer.invoke('instances:setIconPreset', { id, presetId, wormId }),
    setFolder: (id, folderId) => ipcRenderer.invoke('instances:setFolder', { id, folderId }),
    setSection: (id, sectionId) => ipcRenderer.invoke('instances:setSection', { id, sectionId }),
    mergeIntoFolder: (aId, bId, name, { iconToken, iconLayers } = {}) => ipcRenderer.invoke('instances:mergeIntoFolder', { aId, bId, name, iconToken, iconLayers }),
    updateInstall: (id, data) => ipcRenderer.invoke('instances:updateInstall', { id, ...data }),
    updateJava: (id, data) => ipcRenderer.invoke('instances:updateJava', { id, ...data }),
    horizonReleases: (force) => ipcRenderer.invoke('horizon:releases', !!force),
    setHorizonVersion: (id, version) => ipcRenderer.invoke('instances:setHorizonVersion', { id, version: version || null }),
    updateMemory: (id, data) => ipcRenderer.invoke('instances:updateMemory', { id, ...data }),
    setPinned: (id, pinned) => ipcRenderer.invoke('instances:setPinned', { id, pinned }),
    repair: (id) => ipcRenderer.invoke('instances:repair', id),
    onRepairProgress: (cb) => on('instances:repairProgress', cb),
    getSize: (id) => ipcRenderer.invoke('instances:getSize', id),
    openFolder: (id, subpath) => ipcRenderer.invoke('instances:openFolder', { id, subpath }),
    listSaves: (id) => ipcRenderer.invoke('instances:listSaves', id),
    getSaveSizes: (id) => ipcRenderer.invoke('instances:getSaveSizes', id),
    deleteSave: (id, name) => ipcRenderer.invoke('instances:deleteSave', { id, name }),
    setWorldPinned: (id, name, pinned) => ipcRenderer.invoke('instances:setWorldPinned', { id, name, pinned }),
    listLogFiles: (id) => ipcRenderer.invoke('instances:listLogFiles', id),
    readLogFile: (id, name) => ipcRenderer.invoke('instances:readLogFile', { id, name }),
    isRunning: (id) => ipcRenderer.invoke('instances:isRunning', id),
    runningIds: () => ipcRenderer.invoke('instances:runningIds'),
    runningStartTimes: () => ipcRenderer.invoke('instances:runningStartTimes'),
    getLiveLog: (id) => ipcRenderer.invoke('instances:getLiveLog', id),
    launch: (id, quickPlay, forceRestart) => ipcRenderer.invoke('instances:launch', id, quickPlay, forceRestart),
    stop: (id) => ipcRenderer.invoke('instances:stop', id),
    onProgress: (cb) => on('launch:progress', cb),
    onLog: (cb) => on('launch:log', cb),
    onExit: (cb) => on('launch:exit', cb),
    onCrash: (cb) => on('launch:crash', cb),
    getLastCrash: (id) => ipcRenderer.invoke('instances:getLastCrash', id),
    clearCrash: (id) => ipcRenderer.invoke('instances:clearCrash', id),
    openCrashReport: (id) => ipcRenderer.invoke('instances:openCrashReport', id),
    resolveCrashMods: (id, needs) => ipcRenderer.invoke('crash:resolveMods', { instanceId: id, needs }),
    applyModFix: (id, fix) => ipcRenderer.invoke('crash:applyModFix', { instanceId: id, ...fix }),
    checkPackUpdate: (id) => ipcRenderer.invoke('instances:checkPackUpdate', id),
    updatePack: (id, installId) => ipcRenderer.invoke('instances:updatePack', { instanceId: id, installId }),
  },
  installs: {
    control: (installId, action) => ipcRenderer.invoke('installs:control', { installId, action }),
  },
  importers: {
    detect: () => ipcRenderer.invoke('importers:detect'),
    size: (launcherId, root, key) => ipcRenderer.invoke('importers:size', { launcherId, root, key }),
    import: (launcherId, root, key, installId, mode) => ipcRenderer.invoke('importers:import', {
      launcherId, root, key, installId, mode,
    }),
    addFolder: () => ipcRenderer.invoke('importers:addFolder'),
    onImportProgress: (cb) => on('importers:importProgress', cb),
  },
  translate: {
    texts: (texts, protect) => ipcRenderer.invoke('translate:texts', { texts, protect }),
  },
  presence: {
    set: (kind) => ipcRenderer.invoke('presence:set', kind),
  },
  worldmap: {
    info: (id, world) => ipcRenderer.invoke('worldmap:info', { id, world }),
    tile: (id, world, dimension, rx, rz) => ipcRenderer.invoke('worldmap:tile', { id, world, dimension, rx, rz }),
  },
  monitor: {
    history: (id) => ipcRenderer.invoke('monitor:history', id),
    onSample: (cb) => on('monitor:sample', cb),
  },
  stats: {
    get: () => ipcRenderer.invoke('stats:get'),
    clearInstance: (id) => ipcRenderer.invoke('stats:clearInstance', id),
  },
  genderMod: {
    detect: () => ipcRenderer.invoke('gender:detect'),
    look: (accountId) => ipcRenderer.invoke('gender:look', accountId),
    get: (instanceId, accountId) => ipcRenderer.invoke('gender:get', { instanceId, accountId }),
    set: (instanceIds, accountId, settings) => ipcRenderer.invoke('gender:set', { instanceIds, accountId, settings }),
  },
  freshMoves: {
    status: () => ipcRenderer.invoke('fresh:status'),
    apply: (instanceIds, enable) => ipcRenderer.invoke('fresh:apply', { instanceIds, enable }),
  },
  sharedServers: {
    get: () => ipcRenderer.invoke('sharedServers:get'),
    add: (entry) => ipcRenderer.invoke('sharedServers:add', entry),
    remove: (index) => ipcRenderer.invoke('sharedServers:remove', index),
    move: (index, dir) => ipcRenderer.invoke('sharedServers:move', index, dir),
    importFrom: (instanceId) => ipcRenderer.invoke('sharedServers:importFrom', instanceId),
    status: (instanceId) => ipcRenderer.invoke('sharedServers:status', instanceId),
    applyTo: (instanceId) => ipcRenderer.invoke('sharedServers:applyTo', instanceId),
  },
  masterOptions: {
    get: () => ipcRenderer.invoke('masterOptions:get'),
    set: (patch) => ipcRenderer.invoke('masterOptions:set', patch),
    clear: () => ipcRenderer.invoke('masterOptions:clear'),
    status: (instanceId) => ipcRenderer.invoke('masterOptions:status', instanceId),
    capture: (instanceId) => ipcRenderer.invoke('masterOptions:capture', instanceId),
    apply: (instanceId) => ipcRenderer.invoke('masterOptions:apply', instanceId),
  },
  recap: {
    saveCard: (dataUrl, name) => ipcRenderer.invoke('recap:saveCard', { dataUrl, name }),
  },
  modrinth: {
    installModpack: (project, version, installId) => ipcRenderer.invoke('modrinth:installModpack', { project, version, installId }),
    installMod: (instanceId, file, kind, versionId) => ipcRenderer.invoke('modrinth:installMod', { instanceId, file, kind, versionId }),
    onInstallProgress: (cb) => on('modrinth:installProgress', cb),
  },
  curseforge: {
    checkKey: (key) => ipcRenderer.invoke('curseforge:checkKey', key),
    search: (params) => ipcRenderer.invoke('curseforge:search', params),
    getCategories: (projectType) => ipcRenderer.invoke('curseforge:getCategories', projectType),
    getMod: (modId) => ipcRenderer.invoke('curseforge:getMod', modId),
    getModDetails: (modId) => ipcRenderer.invoke('curseforge:getModDetails', modId),
    getDescription: (modId) => ipcRenderer.invoke('curseforge:getDescription', modId),
    getChangelog: (modId, fileId) => ipcRenderer.invoke('curseforge:getChangelog', { modId, fileId }),
    getModFiles: (modId, opts) => ipcRenderer.invoke('curseforge:getModFiles', { modId, ...opts }),
    installMod: (instanceId, modId, fileId, kind) => ipcRenderer.invoke('curseforge:installMod', { instanceId, modId, fileId, kind }),
    installModpack: (project, file, installId) => ipcRenderer.invoke('curseforge:installModpack', { project, file, installId }),
    onInstallProgress: (cb) => on('curseforge:installProgress', cb),
  },
  technic: {
    search: (query) => ipcRenderer.invoke('technic:search', { query }),
    getModpack: (slug) => ipcRenderer.invoke('technic:getModpack', { slug }),
    getBuilds: (slug) => ipcRenderer.invoke('technic:getBuilds', { slug }),
    getBuild: (slug, build) => ipcRenderer.invoke('technic:getBuild', { slug, build }),
    installModpack: (project, version, installId) => ipcRenderer.invoke('technic:installModpack', { project, version, installId }),
    onInstallProgress: (cb) => on('technic:installProgress', cb),
  },
  modPresets: {
    list: () => ipcRenderer.invoke('modPresets:list'),
    save: (preset) => ipcRenderer.invoke('modPresets:save', preset),
    remove: (id) => ipcRenderer.invoke('modPresets:remove', { id }),
    preview: (instanceId, presetId, selected) => ipcRenderer.invoke('modPresets:preview', { instanceId, presetId, selected }),
    apply: (instanceId, token) => ipcRenderer.invoke('modPresets:apply', { instanceId, token }),
  },
  content: {
    list: (instanceId) => ipcRenderer.invoke('content:list', instanceId),
    toggle: (instanceId, filename, kind) => ipcRenderer.invoke('content:toggle', { instanceId, filename, kind }),
    delete: (instanceId, filename, kind) => ipcRenderer.invoke('content:delete', { instanceId, filename, kind }),
    addFiles: (instanceId, kind) => ipcRenderer.invoke('content:addFiles', { instanceId, kind }),
    addDropped: (instanceId, kind, files) => ipcRenderer.invoke('content:addFilePaths', { instanceId, kind, filePaths: droppedPaths(files) }),
    checkUpdate: (instanceId, item, mcVersion, loader) => ipcRenderer.invoke('content:checkUpdate', { instanceId, item, mcVersion, loader }),
    applyUpdate: (instanceId, item, update) => ipcRenderer.invoke('content:applyUpdate', { instanceId, item, update }),
  },
  files: {
    list: (instanceId, relPath) => ipcRenderer.invoke('files:list', { instanceId, relPath }),
    delete: (instanceId, relPath) => ipcRenderer.invoke('files:delete', { instanceId, relPath }),
    rename: (instanceId, relPath, newName) => ipcRenderer.invoke('files:rename', { instanceId, relPath, newName }),
    mkdir: (instanceId, relPath, name) => ipcRenderer.invoke('files:mkdir', { instanceId, relPath, name }),
    open: (instanceId, relPath) => ipcRenderer.invoke('files:open', { instanceId, relPath }),
    reveal: (instanceId, relPath) => ipcRenderer.invoke('files:reveal', { instanceId, relPath }),
    addFiles: (instanceId, relPath) => ipcRenderer.invoke('files:addFiles', { instanceId, relPath }),
    copyInDropped: (instanceId, relPath, files) => ipcRenderer.invoke('files:copyIn', { instanceId, relPath, filePaths: droppedPaths(files) }),
    search: (instanceId, relPath, query) => ipcRenderer.invoke('files:search', { instanceId, relPath, query }),
    createFile: (instanceId, relPath, name) => ipcRenderer.invoke('files:createFile', { instanceId, relPath, name }),
    readText: (instanceId, relPath) => ipcRenderer.invoke('files:readText', { instanceId, relPath }),
    writeText: (instanceId, relPath, data) => ipcRenderer.invoke('files:writeText', { instanceId, relPath, ...data }),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  },
  premium: {
    status: () => ipcRenderer.invoke('premium:status'),
    setNickColor: (id) => ipcRenderer.invoke('premium:setNickColor', id),
  },
  skins: {
    publishOffline: () => ipcRenderer.invoke('skins:publishOffline'),
    listCapes: () => ipcRenderer.invoke('skins:listCapes'),
    setCustomCape: (capeId) => ipcRenderer.invoke('skins:setCustomCape', capeId),
    setHearts: (enabled) => ipcRenderer.invoke('skins:setHearts', enabled === true),
    list: () => ipcRenderer.invoke('skins:list'),
    add: (variant) => ipcRenderer.invoke('skins:add', { variant }),
    delete: (id) => ipcRenderer.invoke('skins:delete', id),
    apply: (id) => ipcRenderer.invoke('skins:apply', id),
    applyOffline: (id) => ipcRenderer.invoke('skins:applyOffline', id),
    setVariant: (id, variant) => ipcRenderer.invoke('skins:setVariant', { id, variant }),
    setEquippedVariant: (variant) => ipcRenderer.invoke('skins:setEquippedVariant', variant),
    setCape: (capeId) => ipcRenderer.invoke('skins:setCape', capeId),
  },
  screenshots: {
    list: () => ipcRenderer.invoke('screenshots:list'),
    thumbnail: (instanceId, filename) => ipcRenderer.invoke('screenshots:thumbnail', { instanceId, filename }),
    full: (instanceId, filename) => ipcRenderer.invoke('screenshots:full', { instanceId, filename }),
    save: (instanceId, filename) => ipcRenderer.invoke('screenshots:save', { instanceId, filename }),
    saveMany: (items) => ipcRenderer.invoke('screenshots:saveMany', { items }),
    copy: (instanceId, filename) => ipcRenderer.invoke('screenshots:copy', { instanceId, filename }),
    original: (instanceId, filename) => ipcRenderer.invoke('screenshots:original', { instanceId, filename }),
    saveEdited: (instanceId, filename, bytes, mode) => ipcRenderer.invoke('screenshots:saveEdited', { instanceId, filename, bytes, mode }),
    copyBytes: (bytes) => ipcRenderer.invoke('screenshots:copyBytes', { bytes }),
    delete: (instanceId, filename) => ipcRenderer.invoke('screenshots:delete', { instanceId, filename }),
  },
  recents: {
    worlds: () => ipcRenderer.invoke('recents:worlds'),
    servers: () => ipcRenderer.invoke('recents:servers'),
    dismiss: (kind, instanceId, itemKey) => ipcRenderer.invoke('recents:dismiss', { kind, instanceId, itemKey }),
  },
  instanceServers: {
    list: (instanceId) => ipcRenderer.invoke('instanceServers:list', instanceId),
    add: (instanceId, address, name) => ipcRenderer.invoke('instanceServers:add', { instanceId, address, name }),
    delete: (instanceId, index) => ipcRenderer.invoke('instanceServers:delete', { instanceId, index }),
    setPinned: (instanceId, address, pinned) => ipcRenderer.invoke('instanceServers:setPinned', { instanceId, address, pinned }),
  },
  schematics: {
    list: () => ipcRenderer.invoke('schematics:list'),
    preview: (instanceId, filename) => ipcRenderer.invoke('schematics:preview', { instanceId, filename }),
    voxels: (instanceId, filename) => ipcRenderer.invoke('schematics:voxels', { instanceId, filename }),
    materials: (instanceId, filename) => ipcRenderer.invoke('schematics:materials', { instanceId, filename }),
    textures: (instanceId, blocks) => ipcRenderer.invoke('schematics:textures', { instanceId, blocks }),
    delete: (instanceId, filename) => ipcRenderer.invoke('schematics:delete', { instanceId, filename }),
    copyTo: (instanceId, filename, targetInstanceId) => ipcRenderer.invoke('schematics:copyTo', { instanceId, filename, targetInstanceId }),
    saveAs: (instanceId, filename) => ipcRenderer.invoke('schematics:saveAs', { instanceId, filename }),
    import: (instanceId) => ipcRenderer.invoke('schematics:import', { instanceId }),
  },
  folders: {
    list: () => ipcRenderer.invoke('folders:list'),
    create: (name, { iconToken, iconLayers } = {}) => ipcRenderer.invoke('folders:create', { name, iconToken, iconLayers }),
    rename: (id, name) => ipcRenderer.invoke('folders:rename', { id, name }),
    iconPresets: () => ipcRenderer.invoke('folders:iconPresets'),
    pickDraftIcon: () => ipcRenderer.invoke('folders:pickDraftIcon'),
    setIcon: (id) => ipcRenderer.invoke('folders:setIcon', id),
    setIconPreset: (id, iconLayers) => ipcRenderer.invoke('folders:setIconPreset', { id, iconLayers }),
    delete: (id) => ipcRenderer.invoke('folders:delete', id),
    setPinned: (id, pinned) => ipcRenderer.invoke('folders:setPinned', { id, pinned }),
    setSection: (id, sectionId) => ipcRenderer.invoke('folders:setSection', { id, sectionId }),
  },
  // «Мой сервер» (HardMine DTM): the window only asks to start; what is downloaded and run is fixed in the main process.
  hardmine: {
    status: () => ipcRenderer.invoke('hardmine:status'),
    // { busy, stage: idle|download|starting, completed, total, lastResult: { ok, error, at } | null }; onProgress gets the same on every change
    state: () => ipcRenderer.invoke('hardmine:state'),
    play: () => ipcRenderer.invoke('hardmine:play'),
    onProgress: (cb) => on('hardmine:progress', cb),
  },
  sections: {
    list: () => ipcRenderer.invoke('sections:list'),
    create: (name) => ipcRenderer.invoke('sections:create', { name }),
    rename: (id, name) => ipcRenderer.invoke('sections:rename', { id, name }),
    delete: (id) => ipcRenderer.invoke('sections:delete', id),
    reorder: (orderedIds) => ipcRenderer.invoke('sections:reorder', orderedIds),
  },
});
