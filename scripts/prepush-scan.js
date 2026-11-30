// Pre-push check: nothing sensitive leaves this computer with a `git push`. Run by .githooks/pre-push (installed by `npm ci` / `npm install`
// through the "prepare" script), or by hand: `npm run prepush` (commits of HEAD not on any remote) or `npm run prepush -- --range main`
// (everything reachable from main). Procedure for whoever pushes - docs/howto/git.md.
//
// Looks only at what is being pushed: the lines ADDED by the outgoing commits, the files they add or change, and who made them.
//   stop (exit 1): private keys, tokens, passwords in code, personal absolute paths, key/log/dump files, binaries over 5 MB;
//   warning: an author/committer e-mail that is not GitHub's noreply address (it becomes public with the commit).
// A false alarm: `prepush-allow: <reason>` on the same line, or a line in .prepush-allow (path glob | rule | reason).
// No network, one `git log` and one `git cat-file` per pushed ref.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ZERO = /^0+$/;
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOW_FILE = '.prepush-allow';

// ---------- what is looked for in added lines ----------

// Words of a line: camelCase and snake_case split, lower case («privateKey» -> private, key; «RELEASE_KEYS» -> release, keys).
const wordsOf = (line) => line.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
// A value that only names a placeholder, not a real secret.
const PLACEHOLDER = /^(?:<.*>|\$\{?[A-Za-z_]|%[A-Za-z_]+%|x{4,}|\*{3,}|\.{3}|…|changeme|example|your[-_]|process\.env)/i;
const CODE_FILE = /\.(?:[cm]?jsx?|tsx?|java|kt|css|html)$/i;

const LINE_RULES = [
  { id: 'private-key', label: 'приватный ключ', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
  {
    id: 'raw-key',
    label: 'ключ в base64 (32/64 байта) рядом со словом private/secret/key',
    re: /(?<![A-Za-z0-9+/])(?:[A-Za-z0-9+/]{43}=|[A-Za-z0-9+/]{86}==)(?![A-Za-z0-9+/=])/,
    when: (line) => {
      // Words of the line outside long base64 runs: «...X8KEyMce...» inside a hash must not count as the word «key».
      const w = wordsOf(line.replace(/[A-Za-z0-9+/=]{20,}/g, ' '));
      return !w.includes('public') && ['private', 'secret', 'key'].some((k) => w.includes(k));
    },
  },
  { id: 'github-token', label: 'токен GitHub', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  // CurseForge's key: «$2a$10$» + 53 characters (see electron/mc/curseforge.js, checkKey).
  { id: 'curseforge-key', label: 'ключ API CurseForge', re: /\$2a\$10\$[./A-Za-z0-9]{53}/ },
  { id: 'discord-token', label: 'токен Discord', re: /\b[MNO][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}\b/ },
  { id: 'discord-webhook', label: 'вебхук Discord', re: /discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/i },
  {
    id: 'password-literal',
    label: 'пароль/секрет/токен строкой',
    // name = "value" / name: 'value' with a real-looking value (8+ characters, no spaces)
    re: /\b[\w-]*(?:password|passwd|secret|token|api[_-]?key)\b["']?\s*[:=]\s*(["'`])([^\s"'`]{8,})\1/i,
    value: (m) => m[2],
  },
  {
    id: 'password-assignment',
    label: 'пароль/секрет/токен в настройке',
    // KEY=value in .env/.ini/.properties/.txt and alike (not code: in code the right side is an expression)
    re: /^\s*(?:export\s+|set\s+)?[\w.-]*(?:password|passwd|secret|token|api[_-]?key)[\w.-]*\s*=\s*([^\s"'`]{6,})/i,
    value: (m) => m[1],
    when: (line, file) => !CODE_FILE.test(file),
  },
  { id: 'url-credentials', label: 'логин и пароль в адресе', re: /\b[a-z][a-z0-9+.-]*:\/\/([^\s/:@'"<>]+):([^\s/@'"<>]+)@[^\s'"]+/i, value: (m) => m[2] },
  {
    id: 'personal-path',
    label: 'личный путь (имя пользователя в пути)',
    re: /(?:\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}|(?<![\w.])\/(?:Users|home)\/)([^\\/\s'"`%$<>{}]+)[\\/]/i,
    value: (m) => m[1],
    keep: (name) => !/^(?:public|default|all users|shared|user|username|you|name|имя|runner|node)$/i.test(name),
  },
  {
    id: 'signing-key-path',
    label: 'путь к ключу подписи/SSH (ETERNAL_UPDATE_KEY / ETERNAL_SSH_KEY)',
    // only a value that is a path (C:\..., /..., ./..., ~/...): «ETERNAL_UPDATE_KEY: путь к файлу» in a message is not one
    re: /ETERNAL_(?:UPDATE|SSH)_KEY\s*[:=]\s*["']?((?:[A-Za-z]:[\\/]|~[\\/]|\.{0,2}[\\/])[^\s"']+)/,
    value: (m) => m[1],
  },
];

// ---------- what is looked for in file names ----------

const FILE_RULES = [
  { id: 'env-file', label: 'файл окружения .env', re: /(?:^|\/)\.env(?:\..*)?$/ },
  { id: 'key-file', label: 'файл ключа/сертификата', re: /\.(?:pem|key|p12|pfx|b64)$/i },
  { id: 'ssh-key', label: 'SSH-ключ', re: /(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)[^/]*$/ },
  { id: 'private-file', label: 'файл со словом private в имени', re: /(?:^|\/)[^/]*private[^/]*$/i },
  { id: 'launcher-data', label: 'данные лаунчера (аккаунты, токены)', re: /(?:^|\/)(?:launcher-config|settings)\.json$/ },
  { id: 'supporter-data', label: 'локальный список или аватар поддержавшего проект', re: /^src\/assets\/authors\/(?:supporters-local\/|supporter-[^/]+\.png$)/i },
  { id: 'private-cape', label: 'локальная текстура плаща', re: /^src\/assets\/(?:capes-local\/|(?:eternal|caaat|rose)-cape\.png$)/i },
  { id: 'log-or-dump', label: 'лог, профиль или дамп', re: /\.(?:log|cpuprofile|heapprofile|heapsnapshot|hprof|dmp|mdmp)(?:\.gz)?$/i },
];

// ---------- allow list ----------

function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i += glob[i + 2] === '/' ? 2 : 1; } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// .prepush-allow: `<path glob> | <rule id or *> | <reason>`, # comments. A line without a reason is an error, not a silent pass.
function parseAllow(text) {
  const rules = [];
  const errors = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const [glob, rule, ...rest] = line.split('|').map((s) => s.trim());
    const reason = rest.join('|').trim();
    if (!glob || !rule || !reason) { errors.push(`${ALLOW_FILE}:${i + 1}: нужно «путь | правило | причина», причина обязательна`); return; }
    rules.push({ re: globToRe(glob), rule, reason });
  });
  return { rules, errors };
}

const allowed = (allow, file, rule) => allow.rules.some((a) => (a.rule === '*' || a.rule === rule) && a.re.test(file));
// `prepush-allow: <reason>` with a real reason after it.
const MARKER = /prepush-allow:\s*\S/;

const mask = (v) => `${String(v).slice(0, 4)}***`;

// ---------- scanning ----------

// Findings of one added line: [{ rule, label, value }].
function scanLine(line, file = '') {
  if (MARKER.test(line)) return [];
  const out = [];
  for (const r of LINE_RULES) {
    if (r.when && !r.when(line, file)) continue;
    const m = line.match(r.re);
    if (!m) continue;
    const value = r.value ? r.value(m) : m[0];
    if (r.value && (PLACEHOLDER.test(value) || /\$\{|\{\{/.test(value))) continue; // a placeholder or a template, not a value
    if (r.keep && !r.keep(value)) continue;
    out.push({ rule: r.id, label: r.label, value });
  }
  return out;
}

const scanFileName = (file) => FILE_RULES.filter((r) => r.re.test(file)).map((r) => ({ rule: r.id, label: r.label }));

// `git log --raw -p -U0` output -> { commits: [{ sha, author, committer, files: [{ path, blob, status }], added: [{ path, line, text }] }] }
function parseLog(text) {
  const commits = [];
  let c = null;
  let file = null;
  let lineNo = 0;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('\u0001')) {
      const [sha, an, ae, cn, ce] = line.slice(1).split('\t');
      c = {
        sha, author: { name: an, email: ae }, committer: { name: cn, email: ce }, files: [], added: [],
      };
      commits.push(c);
      file = null;
      continue;
    }
    if (!c) continue;
    if (line.startsWith(':')) {
      // :100644 100644 <old> <new> M\tpath
      const [meta, p] = line.split('\t');
      const parts = meta.split(' ');
      const status = parts[4];
      if (status && status[0] !== 'D') c.files.push({ path: p, blob: parts[3], status: status[0] });
      continue;
    }
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; continue; }
    if (line.startsWith('--- ') || line.startsWith('diff --git')) continue;
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (file && line.startsWith('+')) { c.added.push({ path: file, line: lineNo, text: line.slice(1) }); lineNo++; }
  }
  return { commits };
}

const NOREPLY = /@users\.noreply\.github\.com$/i;

// Everything found in parsed commits. sizes: Map blob -> bytes.
function findings(log, sizes, allow) {
  const stops = [];
  const warns = [];
  const seenPeople = new Map(); // email -> { email, name, commits }
  // The same place found twice (in its own commit and again in a merge that brings it) is reported once.
  const reported = new Set();
  const stop = (s, value = '') => {
    const key = `${s.where}\u0000${s.rule}\u0000${value}`;
    if (reported.has(key)) return;
    reported.add(key);
    stops.push(s);
  };
  for (const c of log.commits) {
    for (const a of c.added) {
      for (const f of scanLine(a.text, a.path)) {
        if (allowed(allow, a.path, f.rule)) continue;
        stop({ where: `${a.path}:${a.line}`, commit: c.sha, label: f.label, rule: f.rule, sample: mask(f.value) }, f.value);
      }
    }
    for (const file of c.files) {
      for (const f of scanFileName(file.path)) {
        if (allowed(allow, file.path, f.rule)) continue;
        stop({ where: file.path, commit: c.sha, label: f.label, rule: f.rule });
      }
      const size = sizes.get(file.blob);
      if (size > MAX_BYTES && !allowed(allow, file.path, 'large-file')) {
        stop({ where: file.path, commit: c.sha, label: `файл больше 5 МБ (${(size / 1048576).toFixed(1)} МБ)`, rule: 'large-file' });
      }
    }
    // One warning per address, with how many outgoing commits carry it (as author or committer).
    for (const p of [c.author, c.committer]) {
      if (!p.email || NOREPLY.test(p.email)) continue;
      const w = seenPeople.get(p.email) || { email: p.email, name: p.name, commits: new Set() };
      w.commits.add(c.sha);
      seenPeople.set(p.email, w);
    }
  }
  for (const w of seenPeople.values()) {
    const first = [...w.commits][0];
    warns.push({ commit: first, text: `почта ${w.name} <${w.email}> в ${w.commits.size} уходящих коммитах (автор или коммиттер) станет публичной` });
  }
  return { stops, warns };
}

// ---------- git ----------

const runGit = (cwd) => (args, input) => execFileSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'pipe'],
});

// pre-push stdin -> git log range arguments for each pushed ref (deleting a ref pushes nothing).
function rangesFromStdin(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const [, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO.test(localSha)) continue;
    out.push(!remoteSha || ZERO.test(remoteSha) ? [localSha, '--not', '--remotes'] : [`${remoteSha}..${localSha}`]);
  }
  return out;
}

const LOG_FORMAT = '--format=%x01%H%x09%an%x09%ae%x09%cn%x09%ce';

function collect(git, range) {
  let text;
  try {
    // --diff-merges=first-parent: a merge commit shows its diff against the first parent, so lines written while resolving a conflict
    // (they exist in no other commit) are scanned too; plain commits come out as before. Lines the merge only brings in from the
    // other branch show up twice (there and in their own commit) - findings() folds them.
    text = git(['log', '--no-color', '--no-ext-diff', '--no-renames', '--diff-merges=first-parent', '--raw', '--no-abbrev', '-p', '-U0',
      LOG_FORMAT, ...range]);
  } catch (err) {
    if (/diff-merges/.test(String(err.stderr || err.message))) throw new Error('нужен git 2.31 или новее (git --version); обновите git');
    // `<remote>..<local>` with a remote commit this clone does not have (someone pushed meanwhile): fall back to «not on any remote».
    if (range.length === 1 && range[0].includes('..')) return collect(git, [range[0].split('..')[1], '--not', '--remotes']);
    throw err;
  }
  const log = parseLog(text);
  const blobs = [...new Set(log.commits.flatMap((c) => c.files.map((f) => f.blob)).filter((b) => b && !ZERO.test(b)))];
  const sizes = new Map();
  if (blobs.length) {
    for (const line of git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], `${blobs.join('\n')}\n`).split('\n')) {
      const [sha, size] = line.split(' ');
      if (sha && size) sizes.set(sha, Number(size));
    }
  }
  return { log, sizes };
}

// ---------- report ----------

function report({ stops, warns, allowErrors, commitCount }) {
  const lines = [];
  for (const e of allowErrors) lines.push(`ОШИБКА ${e}`);
  for (const w of warns) {
    lines.push(`Предупреждение (${w.commit.slice(0, 8)}): ${w.text}.`);
  }
  if (warns.length) {
    lines.push('  Чтобы не светить почту: git config user.email "<id>+<ник>@users.noreply.github.com" (адрес - на GitHub: Settings -> Emails),');
    lines.push('  а для своего последнего незапушенного коммита: git commit --amend --reset-author --no-edit');
    lines.push('  (более ранние коммиты - только с согласия автора, это переписывание истории).');
  }
  for (const s of stops) {
    lines.push(`СТОП ${s.where} (${s.commit.slice(0, 8)}): ${s.label} [${s.rule}]${s.sample ? `: ${s.sample}` : ''}`);
  }
  if (stops.length || allowErrors.length) {
    lines.push('');
    lines.push('Пуш остановлен: в уходящих коммитах есть то, что не должно попасть в интернет.');
    lines.push('Что делать - docs/howto/git.md («Хук остановил пуш»). Ложное срабатывание: в той же строке');
    lines.push('«prepush-allow: <причина>» или строка в .prepush-allow «путь | правило | причина».');
  } else {
    lines.push(`prepush: проверено коммитов: ${commitCount}, чувствительного не найдено.`);
  }
  return lines.join('\n');
}

// One whole run. -> { code, text }. git(args, input) is injectable for tests.
function run({ git, root, stdinText, range }) {
  const allowText = fs.existsSync(path.join(root, ALLOW_FILE)) ? fs.readFileSync(path.join(root, ALLOW_FILE), 'utf8') : '';
  const allow = parseAllow(allowText);
  const ranges = range ? [range] : rangesFromStdin(stdinText);
  if (!ranges.length && !stdinText) ranges.push(['HEAD', '--not', '--remotes']); // by hand, no stdin: what HEAD would push
  const stops = [];
  const warns = [];
  const seen = new Set();
  let commitCount = 0;
  for (const r of ranges) {
    const { log, sizes } = collect(git, r);
    const fresh = { commits: log.commits.filter((c) => !seen.has(c.sha)) };
    fresh.commits.forEach((c) => seen.add(c.sha));
    commitCount += fresh.commits.length;
    const f = findings(fresh, sizes, allow);
    stops.push(...f.stops);
    warns.push(...f.warns);
  }
  const code = stops.length || allow.errors.length ? 1 : 0;
  return { code, text: report({ stops, warns, allowErrors: allow.errors, commitCount }) };
}

function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--range');
  const range = i >= 0 ? args.slice(i + 1) : null;
  if (range && !range.length) { console.error('--range: укажите, что проверить (например: --range main)'); process.exit(2); }
  const root = path.resolve(__dirname, '..');
  const stdinText = range || process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
  try {
    const { code, text } = run({ git: runGit(root), root, stdinText, range });
    (code ? console.error : console.log)(text);
    process.exit(code);
  } catch (err) {
    console.error(`prepush: проверка не выполнилась (${err.message.split('\n')[0]}). Пуш остановлен; см. docs/howto/git.md.`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = {
  scanLine, scanFileName, parseLog, parseAllow, findings, rangesFromStdin, run, runGit, globToRe, mask, LINE_RULES, FILE_RULES,
};
