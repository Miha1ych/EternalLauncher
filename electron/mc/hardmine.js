// «Мой сервер»: the DraconicTechnoMagic server of the HardMine project. Eternal does not install this game itself: «Играть»
// fetches HardMine's own starter program and runs it; the starter brings HardMine's launcher, which installs and starts the game.
// What Eternal hands over is two environment variables (the agreed contract with HardMine; the starter passes its environment on
// to their launcher): HARDMINE_PARTNER - where the player came from, HARDMINE_NICK - the active account's nick, only to fill in
// their sign-up form. No tokens, nothing else.
// The window only says «запусти»: the file, its addresses and the expected signer live here and nothing from the window reaches them.
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const { ensureStarter, forget, VERIFY_CODE } = require('./hardmineStarter');
const { checkSignature } = require('./authenticode');
const { pingServer } = require('./serverPing');
const { logLine } = require('./launcherLog');

// Who must have signed the starter: fields of the subject of HardMine's EV code-signing certificate, all required. SERIALNUMBER is the
// company's registration number (with C, its jurisdiction): a certificate renewed by the same company keeps all three (the current
// one runs until 19.06.2027, then the thumbprint changes - that is why it is not compared). A change of company or jurisdiction is a
// new Eternal release with new values here. CN is not compared: it is only a display name, O + C + SERIALNUMBER identify the company.
const SIGNER = { O: 'FUIX CLOUD SOFTWARE - FZCO', C: 'AE', SERIALNUMBER: '67998' };

// HardMine's ordinary starter - the WINDOWS button of hardmine.ru - from their two mirrors. The file is updated in place there, so it
// is trusted by its Authenticode signature (hardmineStarter.js), not by a hash in this code.
const STARTER = {
  name: 'HardMine.exe',
  urls: [
    'https://hardmine.ru/uploads/new-starter/HardMine.exe',
    'https://hardmine.space/uploads/new-starter/HardMine.exe',
  ],
  signer: SIGNER,
  maxBytes: 32 * 1024 * 1024, // the starter is ~0.3 MB; this only stops a mirror that streams without end
};

// TODO: address of the DTM game server ("host" or "host:port") - not known yet. While empty, the page shows no online count.
const SERVER_ADDRESS = '';

const PARTNER = 'eternal';
const NICK = /^[A-Za-z0-9_]{2,16}$/; // HardMine's nick rule: anything else is not passed at all

const DOWNLOAD_FAILED = 'Не удалось загрузить игру с серверов HardMine. Проверьте интернет';
const START_FAILED = 'Не удалось запустить игру HardMine. Попробуйте ещё раз';
const NO_SPACE = 'Недостаточно места на диске';
const NO_ACCESS = 'Нет доступа к папке лаунчера';
const SAVE_FAILED = 'Не удалось сохранить файлы игры';
const VERIFY_FAILED = 'Не удалось проверить файлы игры HardMine';
const ACCESS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
// Node's file-system error codes that can come out of a download into the data folder. A network failure has no code of its own on the
// error (undici keeps it in err.cause), a bad hash or HTTP status has none at all - both stay «check the internet».
const FS_CODES = new Set(['ENOSPC', 'EPERM', 'EACCES', 'EBUSY', 'EROFS', 'EIO', 'ENOENT', 'ENOTDIR', 'EISDIR', 'EEXIST', 'EMFILE', 'ENFILE', 'EDQUOT']);

const starterDir = () => path.join(app.getPath('userData'), 'servers', 'hardmine');

// The environment the starter gets: Eternal's own plus the two variables. A HARDMINE_NICK already in Eternal's environment is
// dropped - only the active account's nick may be passed.
function starterEnv(account, base = process.env) {
  const env = { ...base, HARDMINE_PARTNER: PARTNER };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'HARDMINE_NICK') delete env[key];
  const nick = account?.name;
  if (typeof nick === 'string' && NICK.test(nick)) env.HARDMINE_NICK = nick;
  return env;
}

// The failed download and every mirror's own error under it (downloadFromAny puts them in `causes`).
const allErrors = (err) => [err, ...(Array.isArray(err?.causes) ? err.causes : [])];

// The player's text for a failed download: a disk problem must not send them to check the internet. A full disk wins over the rest
// (it is the same on every mirror), then no access, then any other file-system error, then a file whose signature failed.
function downloadError(err) {
  const all = allErrors(err).map((e) => e?.code);
  const codes = all.filter((c) => FS_CODES.has(c));
  if (codes.includes('ENOSPC') || codes.includes('EDQUOT')) return NO_SPACE;
  if (codes.some((c) => ACCESS_CODES.has(c))) return NO_ACCESS;
  if (codes.length) return SAVE_FAILED;
  if (all.includes(VERIFY_CODE)) return VERIFY_FAILED;
  return DOWNLOAD_FAILED;
}

// For launcher.log: code and message of each error (addresses of the mirrors at most - nothing secret goes through here).
const describe = (err) => allErrors(err).map((e) => `${e?.code || '-'} ${String(e?.message || e).split('\n')[0]}`).join(' | ');

// Starts the program on its own (it outlives Eternal). Resolves once Windows has started it; a missing or blocked file
// (antivirus) comes as 'error' without 'spawn'. No windowsHide: this is a GUI program with no console to hide, and the hide flag
// would apply to its first window - the starter's own dialog («unsupported system») included.
function run(file, env, spawnImpl) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, [], {
      cwd: path.dirname(file), env, detached: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// What the page shows, kept here so a page opened again (or the other home layout) sees a download in progress and the last result.
// stage: idle | download (freshness check and download) | starting (signature check and start). completed/total: bytes of the download
// (total 0 = not known yet). lastResult: { ok, error?, at } of the last finished run.
let state = {
  busy: false, stage: 'idle', completed: 0, total: 0, lastResult: null,
};
let listener = null; // registerIpc's: sends every change to the window
let running = null; // one «Играть» at a time: a second click while it is downloading waits for the same run

const getState = () => state;

// -> { ok } | { ok: false, error } (error is for the player's eyes); the same goes to state.lastResult.
// onState/starter/dir/spawnImpl/checkImpl are for tests only: a test must never start a real program (PowerShell included) or
// download the real file. checkImpl(file) -> { ok, reason }.
function play({
  account, onState, starter = STARTER, dir = starterDir(), spawnImpl = spawn,
  checkImpl = (file) => checkSignature(file, starter.signer),
} = {}) {
  if (running) return running;
  const update = (patch) => {
    state = { ...state, ...patch };
    // A throwing listener (window half destroyed) must not leave state stuck at busy: the run goes on regardless.
    try { listener?.(state); } catch {}
    try { onState?.(state); } catch {}
  };
  const finish = (result) => {
    update({
      busy: false, stage: 'idle', lastResult: { ...result, at: Date.now() },
    });
    return result;
  };
  running = (async () => {
    update({
      busy: true, stage: 'download', completed: 0, total: 0,
    });
    let file = null;
    // Two rounds at most: a copy on disk that fails its check right before the start (changed since, a broken earlier download) is
    // removed and fetched once more; a file that fails right after being downloaded is not tried again.
    for (let round = 0; round < 2 && !file; round++) {
      let got;
      try {
        // eslint-disable-next-line no-await-in-loop
        got = await ensureStarter({
          dir,
          starter,
          check: checkImpl,
          userAgent: `EternalLauncher/${app.getVersion()}`,
          onProgress: (loaded, total) => update({ completed: loaded, total }),
        });
      } catch (err) {
        logLine('hardmine', `download failed: ${describe(err)}`);
        return finish({ ok: false, error: downloadError(err) });
      }
      update({ stage: 'starting' });
      // Checked before EVERY start, also when nothing was downloaded: the file on disk may have been changed since.
      // eslint-disable-next-line no-await-in-loop
      const v = await checkImpl(got.file).catch((err) => ({ ok: false, failed: true, reason: err.message }));
      if (v.ok) { file = got.file; break; }
      // The check could not be done (PowerShell timed out or is blocked): that says nothing about the file - it is kept and not
      // downloaded again (a re-download would hit the same broken check), only this start is refused. Only a verdict removes it.
      if (!v.verdict) {
        logLine('hardmine', `signature check could not run, file kept: ${v.reason}`);
        return finish({ ok: false, error: VERIFY_FAILED });
      }
      logLine('hardmine', `signature refused, file removed: ${v.reason}`);
      // eslint-disable-next-line no-await-in-loop
      await forget(got.file);
      if (got.downloaded) break;
      update({ stage: 'download', completed: 0, total: 0 });
    }
    if (!file) return finish({ ok: false, error: VERIFY_FAILED });
    try {
      await run(file, starterEnv(account), spawnImpl);
    } catch (err) {
      logLine('hardmine', `start failed: ${describe(err)}`);
      return finish({ ok: false, error: START_FAILED });
    }
    return finish({ ok: true });
  })().finally(() => { running = null; });
  return running;
}

// Online count of the server for the page. { configured: false } while SERVER_ADDRESS is not set.
async function status() {
  if (!SERVER_ADDRESS) return { ok: true, configured: false };
  const [host, port] = SERVER_ADDRESS.split(':');
  try {
    const s = await pingServer(host, Number(port) || 25565, 3000);
    return {
      ok: true, configured: true, reachable: true, online: s.online, max: s.max,
    };
  } catch {
    return { ok: true, configured: true, reachable: false };
  }
}

// Channels of the «Мой сервер» page. None takes arguments from the window: whatever it sends is ignored.
// hardmine:progress carries the same object as hardmine:state, on every change.
function registerIpc(ipcMain, { send, getActiveAccount }) {
  listener = (s) => send('hardmine:progress', s);
  ipcMain.handle('hardmine:status', () => status());
  ipcMain.handle('hardmine:state', () => getState());
  ipcMain.handle('hardmine:play', () => play({ account: getActiveAccount() }));
}

module.exports = {
  registerIpc,
  // exposed for tests
  play,
  getState,
  starterEnv,
  downloadError,
  STARTER,
};
