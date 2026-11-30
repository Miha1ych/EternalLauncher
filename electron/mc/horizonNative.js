// Native mods of a Horizon instance (.hnmod or .hmod with [native]) only run in a
// game built together with it. Eternal doesn't carry a Rust toolchain and a copy of Horizon's source (that is gigabytes);
// It uses Horizon's native-build CLI. For SDK .hmod packages its executable, lock and cache live under Eternal's
// Horizon directory. The original installed launcher path remains for legacy .hnmod packages and their old builds.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const horizonMods = require('./horizonMods');
const githubToken = require('./githubToken');
const { stageNativeSources, clearNativeSources } = require('./horizonNativeSources');
const managed = require('./horizonCompiler');
const { openSdkMirror } = require('./horizonSdk');
const { addAbortListener } = require('node:events');

const PROFILES = {
  optimized: { label: 'Оптимизированная сборка', hint: 'Профиль компиляции нативных модов для текущего Horizon SDK' },
  performance: { label: 'Производительная сборка', hint: 'Повседневная сборка для игры с модами' },
  dev: { label: 'Dev-сборка', hint: 'Для разработки мода: правки мода пересобираются примерно в 6 раз быстрее, игровая логика работает до двух раз медленнее' },
  release: { label: 'Release-сборка', hint: 'Дольше собирается, игра немного быстрее' },
};
const SITE = 'https://playhorizon.dev';

const launcherDir = () => process.env.HORIZON_LAUNCHER_HOME || path.join(app.getPath('appData'), 'horizon-launcher');
const versionsDir = (home = launcherDir()) => path.join(home, 'versions');
const buildLogPath = (home = launcherDir()) => path.join(home, 'native', 'build.log');
const buildLockPath = (home = launcherDir()) => path.join(home, 'native', '.build.lock');
const IDLE_TIMEOUT_MS = 5 * 60_000;
const LOG_POLL_MS = 2000;
const PIPE_DRAIN_MS = 2000;
const QUIET_UPDATE_MS = 15_000;
const validTag = (t) => typeof t === 'string' && /^native-[A-Za-z0-9._-]{1,100}$/.test(t);
const pinnedBase = (t) => typeof t === 'string' && /^(nightly-|v)[A-Za-z0-9._-]{1,100}$/.test(t);
let cachedCompiler = null;

// Horizon Launcher's executable: from its uninstall entry, else the usual place.
function launcherExe() {
  if (process.platform !== 'win32') return null;
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  for (const root of roots) {
    let text = '';
    try {
      text = spawnSync('reg', ['query', root, '/s', '/f', 'Horizon Launcher', '/d'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }).stdout || '';
    } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const m = /^\s*(InstallLocation|DisplayIcon)\s+REG_SZ\s+(.+?)\s*$/.exec(raw);
      if (!m) continue;
      let value = m[2].split(',')[0].replace(/^"|"$/g, '');
      if (!/\.exe$/i.test(value)) value = path.join(value, 'horizon-launcher.exe');
      if (path.basename(value).toLowerCase() === 'horizon-launcher.exe' && fs.existsSync(value)) return value;
    }
  }
  const local = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Horizon Launcher', 'horizon-launcher.exe');
  return local && fs.existsSync(local) ? local : null;
}

function compiler(exe = launcherExe()) {
  if (!exe) return null;
  let stamp;
  try { stamp = fs.statSync(exe).mtimeMs; } catch { return null; }
  if (cachedCompiler?.exe === exe && cachedCompiler.stamp === stamp) return cachedCompiler;
  const help = spawnSync(exe, ['native-build', '--help'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (help.status !== 0) return null;
  const text = help.stdout || '';
  const modern = /possible values:[^\r\n\]]*\boptimized\b/.test(text);
  const profiles = modern ? { optimized: PROFILES.optimized } : {
    performance: PROFILES.performance, dev: PROFILES.dev, release: PROFILES.release,
  };
  cachedCompiler = { exe, stamp, modern, profiles, allowMismatch: text.includes('--allow-version-mismatch') };
  return cachedCompiler;
}

function compilerProfile(tool, profile) {
  return Object.hasOwn(tool.profiles, profile) ? profile : Object.keys(tool.profiles)[0];
}

// native-mods.json of a built version: what it was made from.
function buildOf(tag, home) {
  if (!validTag(tag)) return null;
  if (!home) return buildOf(tag, managed.compilerHome()) || buildOf(tag, launcherDir());
  const dir = path.join(versionsDir(home), tag);
  if (!fs.existsSync(path.join(dir, 'horizon-client.exe'))) return null;
  let v;
  try { v = JSON.parse(fs.readFileSync(path.join(dir, 'native-mods.json'), 'utf8')); } catch { return null; }
  const take = (k) => (Array.isArray(v[k]) ? v[k] : []).filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id, version: String(m.version ?? '') }));
  const omitted = take('left_out');
  const base = String(v.base || '');
  const baseDir = pinnedBase(base) ? path.join(versionsDir(home), base) : null;
  return { tag, dir, base, baseDir, mods: take('mods'), leftOut: omitted.map((m) => m.id), omitted };
}

// A build with omissions belongs to the requested set, but can't launch it in full.
function stateOf(enabled, built) {
  if (!enabled.length) return 'none';
  if (!built) return 'notBuilt';
  const key = (list) => [...new Set(list.map((m) => JSON.stringify([m.id, m.version])))].sort().join('\n');
  if (key(built.mods) === key(enabled) && !built.omitted?.length) return 'upToDate';
  if (built.omitted?.length && key([...built.mods, ...built.omitted]) === key(enabled)) return 'partial';
  return 'outdated';
}

function enabledNative(game) {
  return horizonMods.list(game).filter((m) => m.enabled && (m.kind === 'native' || m.hasNativeCode));
}

function status(instance, game) {
  const enabled = enabledNative(game);
  const built = instance.horizonNative ? buildOf(instance.horizonNative.tag) : null;
  const wrongBase = built && pinnedBase(instance.horizonVersion) && built.base !== instance.horizonVersion;
  const state = wrongBase && enabled.length ? 'outdated' : stateOf(enabled, built);
  return {
    state,
    enabled: enabled.map(({ id, version }) => ({ id, version })),
    sdk: enabled.some((mod) => mod.hasNativeCode),
    tag: built ? built.tag : null,
    dir: built ? built.dir : null,
    base: built ? built.base : null,
    baseDir: built ? built.baseDir : null,
    mods: built ? built.mods : [],
    leftOut: built ? built.leftOut : [],
  };
}

// ---- Horizon Launcher's instance list: which version its own default instance plays ----

const instancesFile = (home) => path.join(home, 'instances.json');
function readInstances(home) { try { return JSON.parse(fs.readFileSync(instancesFile(home), 'utf8')); } catch { return null; } }
function playedTag(home) { return readInstances(home)?.instances?.horizon?.version ?? null; }
function setPlayedTag(home, tag) {
  const v = readInstances(home);
  if (!v || !v.instances || typeof v.instances !== 'object') return;
  if (!v.instances.horizon || typeof v.instances.horizon !== 'object') v.instances.horizon = {};
  if (tag == null) delete v.instances.horizon.version; else v.instances.horizon.version = tag;
  const tmp = `${instancesFile(home)}.eternal.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, instancesFile(home));
}

// The compiler's environment: the game folder, and the GitHub token when the player has set one (see githubToken.js).
function compilerEnv(game, home, sdkMirror) {
  const env = { ...process.env, HORIZON_HOME: game, HORIZON_LAUNCHER_HOME: home, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
  if (sdkMirror) {
    env.HORIZON_SDK_BASE = sdkMirror.url;
    env.NO_PROXY = ['127.0.0.1', env.NO_PROXY].filter(Boolean).join(',');
    env.no_proxy = env.NO_PROXY;
  }
  const token = githubToken.get();
  if (token) { env.HORIZON_GITHUB_TOKEN = token; env.GITHUB_TOKEN = token; }
  return env;
}

// On Windows an open Horizon build lock can wait in the CLI without ever writing to stdout or the build log.
// Node opens files with sharing enabled, so ask Windows for an exclusive read handle without changing the file.
function compilerLockBusy(lockFile = buildLockPath()) {
  if (process.platform !== 'win32' || !fs.existsSync(lockFile)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const script = [
      'try {',
      '  $f = [IO.File]::Open($env:ETERNAL_HORIZON_BUILD_LOCK, "Open", "Read", "None")',
      '  $f.Dispose(); exit 0',
      '} catch {',
      '  $errorCode = $_.Exception.GetBaseException().HResult -band 65535',
      '  if ($errorCode -in 32,33) { exit 31 }; exit 0',
      '}',
    ].join('\n');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, ETERNAL_HORIZON_BUILD_LOCK: lockFile }, windowsHide: true, stdio: 'ignore',
    });
    const timer = setTimeout(() => { child.kill(); resolve(false); }, 4000);
    const finish = (busy) => { clearTimeout(timer); resolve(busy); };
    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 31));
  });
}

// Runs the build. onStep(text) gets each step ("[ 1:23] Compiling…" -> "Compiling…").
// Resolves { ok:true, tag, line } | { ok:false, mismatch?, error }.
async function build({ game, profile, pinTag, allowMismatch, onStep, signal, prepareBase }) {
  const enabled = enabledNative(game);
  if (!enabled.length) return { ok: false, error: 'Включите хотя бы один нативный мод' };
  const sdkMods = enabled.filter((mod) => mod.hasNativeCode);
  if (sdkMods.length && sdkMods.length !== enabled.length) {
    return { ok: false, error: 'Включены нативные моды двух поколений. Для сборки .hmod отключите старые .hnmod или установите их версии для нового SDK.' };
  }
  let sourceDir;
  let sdkMirror;
  try {
    const useManaged = sdkMods.length > 0;
    const home = useManaged ? managed.compilerHome() : launcherDir();
    const tool = useManaged ? compiler(await managed.installCompiler(onStep, signal)) : compiler();
    if (!tool) return { ok: false, error: 'Не удалось запустить инструмент компиляции Horizon.', noLauncher: true };
    profile = compilerProfile(tool, profile);
    onStep?.('Проверяю, свободен ли компилятор Horizon…');
    if (await compilerLockBusy(buildLockPath(home))) {
      return { ok: false, error: 'Компилятор Horizon занят другой сборкой. Дождитесь её окончания. Если сборка зависла, завершите процесс Horizon Launcher в Диспетчере задач Windows и повторите.' };
    }
    signal?.throwIfAborted();
    const args = ['native-build', '--instance', 'horizon', '--trust-native-code'];
    if (useManaged) {
      if (!tool.modern) throw new Error('Этот инструмент Horizon не поддерживает сборку .hmod.');
      const basePromise = prepareBase();
      const base = await withAbort(basePromise, signal);
      pinTag = await managed.stageBase(base, onStep, signal);
      sdkMirror = await openSdkMirror(home, pinTag, onStep, signal);
      onStep?.('Подготовка исходников нативных модов…');
      sourceDir = await stageNativeSources(game, sdkMods);
      args.push('--version', pinTag, sourceDir);
    } else {
      if (!tool.modern) args.push('--profile', profile);
      if (pinnedBase(pinTag)) {
        if (!fs.existsSync(path.join(versionsDir(home), pinTag, 'horizon-client.exe'))) {
          return { ok: false, error: `Установите ${pinTag} в Horizon Launcher или выберите «Последняя» в настройках сборки Eternal.` };
        }
        args.push('--version', pinTag);
      } else if (tool.modern) args.push('--update');
      if (allowMismatch && tool.allowMismatch) args.push('--allow-version-mismatch');
    }
    if (signal?.aborted) return { ok: false, error: 'Сборка остановлена при выходе из Eternal Launcher.' };
    const run = { tool, args, game, home, sdkMirror, profile, pinTag, enabled, onStep, signal };
    let first = await runCompiler(run);
    if (!first.ok && !signal?.aborted && sdkMirror?.retryInterrupted()) {
      onStep?.('Связь с зеркалом оборвалась. Продолжаю скачивание с сохранённого места…');
      first = await runCompiler(run);
    }
    if (first.ok || !tool.modern || signal?.aborted) return first;
    const prepareTag = /\bhorizon-launcher(?:\.exe)?\s+prepare\s+--version\s+([A-Za-z0-9._-]+)/i
      .exec(`${first.error || ''}\n${first.log || ''}`)?.[1];
    if (!pinnedBase(prepareTag) || (pinnedBase(pinTag) && pinTag !== prepareTag)) return first;
    if (!fs.existsSync(path.join(versionsDir(home), prepareTag, 'horizon-prepare.exe'))) return first;
    onStep?.(`Подготовка ресурсов ${prepareTag}…`);
    const prepared = await runCompiler({
      ...run, args: ['prepare', '--version', prepareTag], preparing: true,
    });
    if (!prepared.ok) return { ...prepared, error: `Не удалось подготовить ${prepareTag}.\n${prepared.error}` };
    if (signal?.aborted) return { ok: false, error: 'Сборка остановлена при выходе из Eternal Launcher.' };
    const retryArgs = args.includes('--update') ? args.flatMap((arg) => (
      arg === '--update' ? ['--version', prepareTag] : [arg]
    )) : args;
    return await runCompiler({ ...run, args: retryArgs, pinTag: prepareTag });
  } catch (err) {
    return { ok: false, error: signal?.aborted ? 'Сборка остановлена при выходе из Eternal Launcher.' : err.message };
  } finally {
    sdkMirror?.close();
    if (sourceDir) await clearNativeSources(sourceDir);
  }
}

function withAbort(promise, signal) {
  if (!signal) return promise;
  let subscription;
  const cancelled = new Promise((_, reject) => {
    subscription = addAbortListener(signal, () => reject(signal.reason));
  });
  return Promise.race([promise, cancelled]).finally(() => subscription[Symbol.dispose]());
}

function runCompiler({ tool, args, game, home, sdkMirror, profile, pinTag, enabled, onStep, signal, preparing = false }) {
  return new Promise((resolve) => {
    const before = playedTag(home);
    const env = compilerEnv(game, home, sdkMirror);
    const secret = env.HORIZON_GITHUB_TOKEN || env.GITHUB_TOKEN;
    const clean = (line) => cleanOutput(line, secret);
    let child;
    try {
      child = spawn(tool.exe, args, {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) { resolve({ ok: false, error: `Не удалось запустить Horizon Launcher: ${err.message}` }); return; }
    let lastActivity = performance.now();
    let lastShown = 0;
    let lastQuietUpdate = lastActivity;
    let stopReason = '';
    let finished = false;
    let queuedStep = '';
    let stepTimer;
    let drain;
    let stop;
    let stamp = logStamp(home);
    let outLine = '';
    const errors = [];
    const emitStep = (line, force = false) => {
      if (!line || finished) return;
      const remaining = 250 - (performance.now() - lastShown);
      if (!force && remaining > 0) {
        queuedStep = line;
        stepTimer ??= setTimeout(() => { stepTimer = undefined; emitStep(queuedStep, true); }, remaining);
        return;
      }
      clearTimeout(stepTimer);
      stepTimer = undefined;
      lastShown = performance.now();
      onStep?.(line.slice(0, 400));
    };
    const watchStream = (stream, isError) => {
      let pending = '';
      const line = (text) => {
        const t = clean(text);
        if (!t) return;
        const step = /^\[\s*\d+:\d+\]\s*(.*)$/.exec(t);
        if (isError && !step) {
          errors.push(t.slice(-2000));
          if (errors.length > 40) errors.shift();
        } else if (!isError) outLine = t.slice(-2000);
        emitStep(step ? step[1].trim() : t);
      };
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        lastActivity = performance.now();
        const lines = (pending + chunk).split(/[\r\n]+/);
        pending = lines.pop().slice(-8192);
        lines.forEach(line);
      });
      return () => line(pending);
    };
    emitStep(preparing ? 'Horizon готовит ресурсы Minecraft…' : 'Запускаю компилятор Horizon. Ожидаю его вывод…', true);
    const flushOut = watchStream(child.stdout, false);
    const flushErr = watchStream(child.stderr, true);
    const poll = setInterval(() => {
      lastActivity = Math.max(lastActivity, sdkMirror?.lastActivity() || 0);
      const nextStamp = logStamp(home);
      if (nextStamp && stamp !== nextStamp) {
        stamp = nextStamp;
        lastActivity = performance.now();
        const latest = logTail(1, secret, home);
        if (latest) emitStep(latest);
      }
      const now = performance.now();
      if (now - lastActivity >= IDLE_TIMEOUT_MS) {
        stopCompiler('Horizon Launcher пять минут не выдавал сообщений и не обновлял журнал. Сборка остановлена.');
      } else if (now - Math.max(lastActivity, lastQuietUpdate) >= QUIET_UPDATE_MS) {
        lastQuietUpdate = now;
        emitStep(`Horizon без новых сообщений ${Math.floor((now - lastActivity) / 1000)} сек. Ожидаю ответа…`, true);
      }
    }, LOG_POLL_MS);
    const onAbort = () => stopCompiler('Сборка остановлена при выходе из Eternal Launcher.');
    const abort = signal && addAbortListener(signal, onAbort);

    function stopCompiler(reason) {
      if (stopReason || finished) return;
      stopReason = reason;
      emitStep('Останавливаю компилятор Horizon…', true);
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        const fallback = () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
        killer.once('error', fallback);
        killer.once('exit', (code) => { if (code !== 0) fallback(); });
      }
      stop = setTimeout(() => { finish(null); child.stdout.destroy(); child.stderr.destroy(); }, 10_000);
    }
    child.once('error', (err) => finish(null, `Не удалось запустить Horizon Launcher: ${err.message}`));
    // A subprocess can keep the pipes open even after Horizon Launcher has exited.
    child.once('exit', (code) => {
      drain = setTimeout(() => { finish(code); child.stdout.destroy(); child.stderr.destroy(); }, PIPE_DRAIN_MS);
    });
    child.once('close', (code) => finish(code));

    function finish(code, spawnError) {
      if (finished) return;
      finished = true;
      abort?.[Symbol.dispose]();
      clearInterval(poll);
      clearTimeout(drain);
      clearTimeout(stop);
      clearTimeout(stepTimer);
      flushOut();
      flushErr();
      // The build made Horizon Launcher's own default instance play the new version; give it back what it had.
      const after = preparing ? null : playedTag(home);
      const newTag = after && after !== before && validTag(after) ? after : null;
      if (newTag) { try { setPlayedTag(home, before); } catch { /* best effort */ } }
      if (stopReason) {
        resolve({ ok: false, error: stopReason, log: errors.slice(-12).join('\n') });
        return;
      }
      if (spawnError) { resolve({ ok: false, error: clean(spawnError) }); return; }
      if (code === 0) {
        if (preparing) { resolve({ ok: true }); return; }
        const tag = newTag || (validTag(after) ? after : null);
        const built = buildOf(tag, home);
        if (!built) { resolve({ ok: false, error: 'Сборка завершилась, но новая версия не найдена в Horizon Launcher' }); return; }
        const state = stateOf(enabled, built);
        if ((state !== 'upToDate' && state !== 'partial') || (pinnedBase(pinTag) && built.base !== pinTag)) {
          resolve({ ok: false, error: 'Компилятор Horizon вернул сборку с другим набором модов. Обновите Horizon Launcher и повторите сборку.' });
          return;
        }
        resolve({ ok: true, tag, profile, leftOut: built.leftOut, line: outLine });
        return;
      }
      const text = errors.join('\n');
      if (text.includes('allow-version-mismatch')) {
        const list = text.split('\n').map((l) => l.replace(/^Error:\s*/, '').split(' They often still build')[0]).join('\n');
        resolve({ ok: false, mismatch: list, error: 'Моды сделаны для разных версий Horizon' });
        return;
      }
      const last = text.split('\n').slice(-6).join('\n');
      const remoteError = sdkMirror?.error();
      resolve({ ok: false, error: remoteError || last || outLine || `Компиляция не удалась (код ${code})`, log: text });
    }
  });
}

function cleanOutput(line, secret) {
  return (secret ? line.split(secret).join('[скрыто]') : line)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/gi, '[скрыто]').trim();
}

function logStamp(home) {
  try {
    const stat = fs.statSync(buildLogPath(home));
    return `${stat.size}:${stat.mtimeMs}`;
  } catch { return null; }
}

// Read just the tail. Cargo's output can grow beyond what is reasonable to read in the main process.
function logTail(lines = 60, secret = githubToken.get(), home = launcherDir()) {
  let file;
  try {
    file = fs.openSync(buildLogPath(home), 'r');
    const size = fs.fstatSync(file).size;
    const buf = Buffer.alloc(Math.min(size, 64 * 1024));
    const read = fs.readSync(file, buf, 0, buf.length, size - buf.length);
    return cleanOutput(buf.toString('utf8', 0, read), secret).split(/\r?\n/).slice(-lines).join('\n');
  } catch { return ''; } finally { if (file !== undefined) fs.closeSync(file); }
}

module.exports = {
  PROFILES, SITE, launcherExe, compiler, compilerProfile, compilerLockBusy, status, build, buildOf, logTail, validTag, versionsDir, stateOf, compilerEnv,
};
