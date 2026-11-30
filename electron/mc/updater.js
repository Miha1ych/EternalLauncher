// Self-update from your own server. Flow:
//   check()    fetch latest.json, verify its Ed25519 signature, compare versions
//   download() fetch the installer next to it, verify size + SHA-256
//   install()  re-verify the file, run it silently, quit (the installer restarts the app)
// Trust comes from the signature, not from the connection: the public key is inside the
// app (electron/updatePublicKey.js), the private key never leaves the publisher, so a
// hacked server or a man in the middle can't hand out a program the launcher accepts.
const { app } = require('electron');
const { siteFetch } = require('./siteFetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('child_process');
const publicKeyPem = require('../updatePublicKey');
const { FEED_URL } = require('../updateConfig');
const { signedMessage, compareVersions, validateManifest } = require('./updateFormat');
const { fetchDownloadResponse, downloadChunks } = require('./download');

const publicKey = crypto.createPublicKey(publicKeyPem);
let ready = null; // { manifest, file } once an installer is downloaded and verified
let downloading = null;

function feedUrl(override) {
  // The configured feed distributes Windows NSIS installers only. Tests can supply a local feed.
  if (process.platform !== 'win32' && !override) return null;
  const url = String(override || FEED_URL || '').trim();
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { throw new Error('Некорректный адрес обновлений'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Адрес обновлений должен быть https');
  return u;
}

async function fetchManifest(feed) {
  const res = await siteFetch(feed, () => ({ signal: AbortSignal.timeout(12000), cache: 'no-store', headers: { 'User-Agent': `EternalLauncher/${app.getVersion()}` } }));
  if (!res.ok) {
    const err = new Error(`Сервер обновлений ответил ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  if (text.length > 64 * 1024) throw new Error('Слишком большой latest.json');
  const manifest = validateManifest(JSON.parse(text));
  const ok = crypto.verify(null, signedMessage(manifest), publicKey, Buffer.from(manifest.signature, 'base64'));
  if (!ok) throw new Error('Подпись обновления неверна — оно не от автора лаунчера. Установка отменена.');
  return manifest;
}

// -> { ok, configured, current, latest?, hasUpdate?, notes?, size?, error? }
async function check(override) {
  const current = app.getVersion();
  try {
    const feed = feedUrl(override);
    if (!feed) return { ok: true, configured: false, current, hasUpdate: false };
    const m = await fetchManifest(feed);
    const hasUpdate = compareVersions(m.version, current) > 0;
    return {
      ok: true, configured: true, current, latest: m.version, hasUpdate, size: m.size, notes: String(m.notes || '').slice(0, 2000), date: m.date || null,
    };
  } catch (err) {
    // Nothing published there yet: nothing newer, not an error.
    if (err.status === 404) return { ok: true, configured: true, current, hasUpdate: false };
    return { ok: false, configured: true, current, error: err.message };
  }
}

function updatesDir() {
  const dir = path.join(app.getPath('userData'), 'updates');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

// Downloads and verifies the installer; onProgress({ loaded, total }).
function download(override, onProgress) {
  if (downloading) return downloading;
  downloading = (async () => {
    try {
      const feed = feedUrl(override);
      if (!feed) throw new Error('Адрес обновлений не настроен');
      const manifest = await fetchManifest(feed);
      if (compareVersions(manifest.version, app.getVersion()) <= 0) throw new Error('Обновление не новее установленной версии');
      if (ready && ready.manifest.sha256 === manifest.sha256 && fs.existsSync(ready.file)) return { ok: true, version: manifest.version };

      const dir = updatesDir();
      ready = null;
      for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true }); // earlier leftovers
      const file = path.join(dir, manifest.file);
      const part = `${file}.part`;
      const url = new URL(manifest.file, feed); // the installer must sit next to latest.json

      const res = await fetchDownloadResponse((signal) => siteFetch(url, () => ({ signal, headers: { 'User-Agent': `EternalLauncher/${app.getVersion()}` } })));
      if (!res.ok) throw new Error(`Не удалось скачать обновление (${res.status})`);
      const hash = crypto.createHash('sha256');
      let loaded = 0;
      let lastReport = 0;
      try {
        await pipeline(async function* ({ signal }) {
          for await (const value of downloadChunks(res, url, signal)) {
            loaded += value.length;
            if (loaded > manifest.size) throw new Error('Файл больше, чем заявлено в latest.json');
            hash.update(value);
            const now = Date.now();
            if (onProgress && now - lastReport > 150) { lastReport = now; onProgress({ loaded, total: manifest.size }); }
            yield value;
          }
        }, fs.createWriteStream(part));
        if (loaded !== manifest.size || hash.digest('hex') !== manifest.sha256) {
          throw new Error('Скачанный файл повреждён или подменён (не совпала контрольная сумма). Установка отменена.');
        }
        await fs.promises.rename(part, file);
      } catch (err) {
        await fs.promises.rm(part, { force: true });
        throw err;
      }
      ready = { manifest, file };
      onProgress?.({ loaded, total: manifest.size });
      return { ok: true, version: manifest.version };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  })().finally(() => { downloading = null; });
  return downloading;
}

// Resolves on 'spawn' (the process exists), rejects on 'error'. An 'error' after 'spawn' still needs a listener, or it would be uncaught.
function startDetached(file, args, spawnImpl = spawn) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(file, args, { detached: true, stdio: 'ignore' });
    } catch (err) { reject(err); return; }
    child.once('error', (err) => reject(new Error(`Не удалось запустить установщик обновления: ${err.message}`)));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// Runs the downloaded installer and quits so it can replace the files.
async function install() {
  if (process.platform !== 'win32') return { ok: false, error: 'Автообновление доступно только на Windows' };
  const candidate = ready;
  if (!candidate || downloading) return { ok: false, error: 'Обновление ещё не скачано' };
  if (!app.isPackaged) return { ok: false, error: 'Установка обновлений работает только в установленной версии лаунчера' };
  try {
    // The file sat in a user-writable folder for a while: check it once more right before running it.
    const st = fs.statSync(candidate.file);
    if (st.size !== candidate.manifest.size || (await sha256File(candidate.file)) !== candidate.manifest.sha256) {
      if (ready === candidate) ready = null;
      return { ok: false, error: 'Файл обновления изменился после скачивания — скачайте его заново' };
    }
    if (ready !== candidate || downloading) return { ok: false, error: 'Обновление ещё не скачано' };
    // /S silent, --updated tells the installer this is an update, --force-run starts the app again afterwards.
    // The launcher quits only once Windows has really started the installer ('spawn'). A start that fails (antivirus took the file,
    // no rights, SmartScreen block) comes as 'error': then the launcher stays open and says so, instead of vanishing with nothing updated.
    await startDetached(candidate.file, ['/S', '--updated', '--force-run']);
    setTimeout(() => app.quit(), 400);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  check, download, install, isReady: () => !!ready,
};
