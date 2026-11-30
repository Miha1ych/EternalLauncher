// Guards for values that come from outside the launcher: a modpack's file list,
// a server's API answer, an argument sent by the UI. Anything that ends up in a
// file path goes through one of these first.
const path = require('path');

// Minecraft / loader version strings ("1.21.1", "47.2.0", "0.16.9", "26.1.2-pre1",
// even Mojang's "1.14.3 - Combat Test"): letters, digits and a few separators — no slashes.
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,63}$/;

function assertVersionString(value, what = 'версия') {
  if (typeof value !== 'string' || !VERSION_RE.test(value)) throw new Error(`Некорректная ${what}`);
  return value;
}

// root + relative path, guaranteed to stay inside root (".." and absolute paths throw).
// It CAN return root itself (".", "", "a/..", and a non-string like ['.'] is String()-ed): never use it alone for a name from the window
// that is deleted, renamed or written — that is safeChild / safeRelPath.
function safeJoin(root, ...segments) {
  const base = path.resolve(root);
  const target = path.resolve(base, ...segments.map((s) => String(s ?? '')));
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('Недопустимый путь');
  return target;
}

// Windows device names: "NUL", "COM1.txt", "AUX .log" all open the device, not a file. COM¹-³ / LPT¹-³ are devices too.
const DEVICE_NAME_RE = /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$|CLOCK\$) *(\..*)?$/i;

// One path segment from outside, as Windows will really see it. Refused: a trailing dot or space (Windows and ShellExecute drop them, so
// "..." means the folder itself and "x.bat." runs x.bat), ':' (a drive or an NTFS stream: "a.txt:x.exe"), separators, control and
// wildcard characters, device names. Returns an error text or null.
function segmentProblem(name) {
  if (typeof name !== 'string' || !name || name.length > 255) return 'Недопустимое имя';
  if (name === '.' || name === '..' || /[. ]$/.test(name)) return 'Имя не может заканчиваться точкой или пробелом';
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name)) return 'Нельзя использовать символы \\ / : * ? " < > |';
  if (DEVICE_NAME_RE.test(name)) return 'Это имя зарезервировано Windows';
  return null;
}

// A direct child of root named by the window (a world to delete, a file to create): never root itself, never anything else.
function safeChild(root, name) {
  const problem = segmentProblem(name);
  if (problem) throw new Error(problem);
  const base = path.resolve(root);
  const target = path.join(base, name);
  if (path.dirname(target) !== base) throw new Error('Недопустимый путь');
  return target;
}

// A relative path from the window ("mods/a.jar", "" = root): every segment checked like safeChild, no "..", no absolute path or drive.
function safeRelPath(root, rel) {
  if (typeof rel !== 'string') throw new Error('Недопустимый путь');
  if (/^[\\/]/.test(rel) || path.isAbsolute(rel)) throw new Error('Недопустимый путь');
  const parts = rel.split(/[\\/]+/).filter((s) => s && s !== '.');
  for (const s of parts) {
    const problem = segmentProblem(s);
    if (problem) throw new Error(`${problem}: ${s}`);
  }
  return safeJoin(root, ...parts);
}

// A bare file name: no folders, nothing Windows refuses to create.
function safeFileName(name) {
  const n = path.basename(String(name ?? '').replace(/\\/g, '/'));
  if (!n || n === '.' || n === '..' || /[<>:"|?*\x00-\x1f]/.test(n) || /[. ]$/.test(n)) {
    throw new Error('Недопустимое имя файла');
  }
  return n;
}

// Only web links the OS may open on the user's behalf.
function isSafeExternalUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:';
  } catch {
    return false;
  }
}

const isUncPath = (p) => /^[\\/]{2}/.test(p);
const sameOrInside = (child, parent) => {
  const c = path.resolve(child).toLowerCase();
  const p = path.resolve(parent).replace(/[\\/]+$/, '').toLowerCase();
  return c === p || c.startsWith(p + path.sep);
};

// The Java the launcher runs (java:check spawns it at once, a launch runs it with the game): it must be a java(w)[.exe] by name, on a
// local disk (a \\host\share file would be code from somebody else's machine), and not inside a build (a modpack can carry any java.exe).
// Returns an error text or null. An empty value means "the java on PATH" and is checked by the caller.
function checkJavaExecutablePath(p, { forbiddenRoots = [] } = {}) {
  if (typeof p !== 'string' || !p || p.length > 500) return 'Некорректный путь к Java';
  if (isUncPath(p)) return 'Java из сетевой папки не запускается: выберите java.exe на своем диске.';
  if (!path.isAbsolute(p)) return 'Нужен полный путь к java.exe';
  if (!/^javaw?(\.exe)?$/i.test(path.basename(p))) return 'Нужен файл java.exe (или javaw.exe) из папки bin установленной Java.';
  if (forbiddenRoots.some((r) => r && sameOrInside(p, r))) return 'Java из папки сборки не запускается: выберите установленную Java.';
  return null;
}

// Quotes group whitespace in one argument. A backslash is the Windows path separator, never an escape.
function splitJvmArgs(text) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of String(text || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) out.push(cur); // An empty argument would be taken as the main class.
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Validate the same arguments launch.js passes to Java, including quote handling.
// Refused: the flags that make the JVM run an OS command (-XX:OnError,
// -XX:OnOutOfMemoryError) or read more flags from a file (@argfile, -XX:Flags, -XX:VMOptionsFile), and code loaded from a network share
// (\\host\... in -javaagent / -agentpath / -agentlib / -Xbootclasspath). -javaagent from a local disk stays: people use it, and code on
// the local disk can already run as a mod. Returns an error text or null.
function checkJavaArgs(args) {
  if (typeof args !== 'string') return 'Некорректные аргументы Java';
  for (const tok of splitJvmArgs(args)) {
    if (/^-XX:\+?On(OutOfMemory)?Error/i.test(tok)) return `Аргумент ${tok.slice(0, 40)} запрещен: он запускает команды системы.`;
    if (tok.startsWith('@') || /^-XX:(Flags|VMOptionsFile)=/i.test(tok)) return `Аргумент ${tok.slice(0, 40)} запрещен: он читает аргументы из файла.`;
    const m = /^(-javaagent:|-agentpath:|-agentlib:|-Xbootclasspath\/[ap]?:?)(.*)$/i.exec(tok);
    if (m && /(^|[=;,])[\\/]{2}/.test(m[2])) return `Аргумент ${tok.slice(0, 40)} запрещен: код из сетевой папки.`;
  }
  return null;
}

// Paths the main process handed to the window (a file picked in its own dialog) and accepts back exactly once. A page can't name an
// arbitrary file this way: \\host\share\x would leak the Windows login (NTLM), any other path reads a file the person never chose.
function createPathGrants(max = 32) {
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const granted = new Set();
  return {
    issue(p) {
      granted.add(key(p));
      while (granted.size > max) granted.delete(granted.values().next().value);
      return p;
    },
    take(p) {
      if (typeof p !== 'string' || !p) return false;
      return granted.delete(key(p));
    },
  };
}

module.exports = {
  VERSION_RE,
  assertVersionString,
  safeJoin,
  safeChild,
  safeRelPath,
  segmentProblem,
  safeFileName,
  isSafeExternalUrl,
  checkJavaExecutablePath,
  splitJvmArgs,
  checkJavaArgs,
  createPathGrants,
  DEVICE_NAME_RE,
};
