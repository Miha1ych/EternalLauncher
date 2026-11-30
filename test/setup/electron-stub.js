// Loaded with `node --require` before every test file: main-process modules do
// `require('electron')`, which outside Electron returns only the path to electron.exe.
// This swaps in a small fake so pure logic in those modules can be tested under plain Node.
// The fake does nothing real: a test that needs real Electron behaviour does not belong here.
const Module = require('module');
const os = require('os');
const path = require('path');
const fs = require('fs');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'eternal-test-'));
process.on('exit', () => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch {} });

const noop = () => {};
// Handlers registered with ipcMain.handle and calls into shell are recorded so integration tests
// can drive the real electron/ipc.js like the window would and see what the OS was asked to do.
const handlers = new Map();
const shellCalls = [];
const electronStub = {
  __test: { handlers, shellCalls, userData },
  app: {
    getPath: (name) => path.join(userData, name === 'userData' ? 'EternalLauncher' : name),
    setPath: noop,
    getVersion: () => '0.0.0-test',
    getName: () => 'EternalLauncher',
    isPackaged: false,
    on: noop, once: noop, whenReady: () => Promise.resolve(),
  },
  ipcMain: {
    handle: (channel, fn) => { handlers.set(channel, fn); },
    on: noop,
    removeHandler: (channel) => { handlers.delete(channel); },
  },
  shell: {
    openExternal: async (url) => { shellCalls.push(['openExternal', url]); },
    openPath: async (p) => { shellCalls.push(['openPath', p]); return ''; },
    showItemInFolder: (p) => { shellCalls.push(['showItemInFolder', p]); },
    trashItem: async (p) => { shellCalls.push(['trashItem', p]); },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
    decryptString: (b) => {
      const s = Buffer.from(b).toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad ciphertext');
      return s.slice(4);
    },
  },
  BrowserWindow: class { static getAllWindows() { return []; } },
  net: { fetch: (...a) => fetch(...a) },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
  dialog: {},
  screen: {},
};

const origLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};
