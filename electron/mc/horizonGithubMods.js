const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const paths = require('./paths');
const { installCompiler } = require('./horizonCompiler');
const { get: getToken } = require('./githubToken');

const run = promisify(execFile);
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}$/;
const ID = /^[a-z0-9_]{1,64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;

function repository(owner, repo) {
  return OWNER.test(owner) && REPO.test(repo) && repo !== '.' && repo !== '..';
}

function githubUrl(input) {
  if (typeof input !== 'string' || input.length > 2048 || /[\\\x00-\x1f\x7f]/.test(input)) throw new Error('Вставьте ссылку на мод с GitHub');
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error('Вставьте ссылку на мод с GitHub'); }
  if (url.origin !== 'https://github.com' || url.username || url.password) throw new Error('Укажите HTTPS-ссылку на github.com');
  const [owner = '', rawRepo = '', ...ref] = url.pathname.slice(1).replace(/\/$/, '').split('/');
  const repo = rawRepo.replace(/\.git$/i, '');
  const validRef = !ref.length || (ref[0] === 'releases' && ref[1] === 'tag' && ref.length >= 3)
    || (ref[0] === 'tree' && ref.length >= 2) || (ref[0] === 'commit' && ref.length === 2 && /^[a-f0-9]{7,40}$/i.test(ref[1]));
  if (!repository(owner, repo) || !validRef || ref.some((part) => !part || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(part))) {
    throw new Error('Укажите репозиторий GitHub, релиз, ветку или коммит');
  }
  return ['https://github.com', owner, repo, ...ref].join('/');
}

async function readStagedMods(game) {
  const dir = path.join(game, 'horizon-native-mods');
  const files = await fs.readdir(dir).catch((err) => { if (err.code === 'ENOENT') return []; throw err; });
  const packages = files.filter((file) => /\.(?:hmod|hnmod)$/.test(file)).sort();
  if (!packages.length) throw new Error('Horizon не нашёл нативных модов по этой ссылке');
  const mods = [];
  for (const name of packages) {
    const id = path.parse(name).name;
    if (!ID.test(id)) throw new Error('Horizon вернул недопустимое имя мода');
    const file = path.join(dir, name);
    const origin = JSON.parse(await fs.readFile(path.join(dir, `${id}.origin.json`), 'utf8'));
    if (origin.id !== id || typeof origin.owner !== 'string' || typeof origin.repo !== 'string' || !repository(origin.owner, origin.repo)
      || typeof origin.commit !== 'string' || !COMMIT.test(origin.commit) || !/^[a-f0-9]{64}$/i.test(origin.sha256)) {
      throw new Error('Horizon не подтвердил источник мода');
    }
    const sha256 = createHash('sha256');
    const handle = await fs.open(file, 'r');
    for await (const chunk of handle.createReadStream()) sha256.update(chunk);
    if (sha256.digest('hex') !== origin.sha256.toLowerCase()) throw new Error('Файл мода не прошёл проверку SHA-256');
    mods.push({ file, origin, source: `https://github.com/${origin.owner}/${origin.repo}/tree/${origin.commit}` });
  }
  return mods;
}

async function withGithubMods(input, modId, useMods) {
  const url = githubUrl(input);
  if (typeof modId !== 'string' || (modId && !ID.test(modId))) throw new Error('Укажите ID мода из маленьких латинских букв, цифр и «_»');
  // Let Horizon validate and pack the source in a private instance. It must never write into an Eternal profile.
  const work = await fs.mkdtemp(path.join(paths.ensureDir(path.join(paths.horizonRoot(), 'downloads')), 'github-'));
  try {
    const game = path.join(work, 'game');
    const home = path.join(work, 'launcher');
    await Promise.all([fs.mkdir(game), fs.mkdir(home)]);
    const signal = AbortSignal.timeout(180_000);
    const exe = await installCompiler(null, signal);
    const env = { ...process.env, HORIZON_HOME: game, HORIZON_LAUNCHER_HOME: home };
    const token = getToken();
    if (token) env.HORIZON_GITHUB_TOKEN = token;
    try {
      const selection = modId ? ['--mod', modId] : ['--all'];
      await run(exe, ['mods', 'add-github', '--instance', 'horizon', '--trust-native-code', ...selection, '--', url], {
        cwd: work, env, windowsHide: true, signal, maxBuffer: 256 * 1024,
      });
    } catch (err) {
      if (signal.aborted) throw new Error('GitHub не ответил вовремя. Попробуйте ещё раз.');
      const output = String(err.stderr || err.stdout || '');
      let detail = output.split(/\r?\n/).filter((line) => /^error:/i.test(line)).map((line) => line.replace(/^error:\s*/i, '')).join('\n')
        || 'Инструмент Horizon завершился с ошибкой.';
      if (/unsupported package path/i.test(detail)) {
        throw new Error('Исходники в этой ревизии упакованы в формате, который Horizon не принимает. Если у мода есть готовый .hmod, укажите ссылку на его релиз.');
      }
      detail = detail.replaceAll(work, '<временная папка>');
      if (token) detail = detail.replaceAll(token, '[токен]');
      throw new Error(`Не удалось импортировать мод с GitHub. ${detail.trim().slice(0, 1200)}`);
    }
    return await useMods(await readStagedMods(game));
  } finally {
    await fs.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

module.exports = { withGithubMods };
