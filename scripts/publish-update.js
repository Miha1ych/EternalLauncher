// Turns a freshly built installer into an update ready to upload.
//   npm run dist                       (builds release/Eternal-Launcher-Setup-<version>.exe)
//   npm run update:publish             ("что нового" — из файла release-notes.txt в корне проекта)
// Result: release/update/ with the installer and latest.json (signed with your private
// key). Upload BOTH files to the folder your FEED_URL points at (see docs/UPDATES.md).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { signedMessage, validateManifest } = require('../electron/mc/updateFormat');

const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const file = `Eternal-Launcher-Setup-${version}.exe`;
const installer = path.join(root, 'release', file);
// Where the private signing key lives is never written into the repository: it comes from the environment (ETERNAL_UPDATE_KEY).
const keyFile = process.env.ETERNAL_UPDATE_KEY;

if (!fs.existsSync(installer)) { console.error(`Нет установщика ${installer}. Сначала: npm run dist`); process.exit(1); }
if (!keyFile) { console.error('Не задана переменная окружения ETERNAL_UPDATE_KEY: путь к файлу приватного ключа подписи (см. docs/UPDATES.md).'); process.exit(1); }
if (!fs.existsSync(keyFile)) { console.error(`Нет приватного ключа по пути из ETERNAL_UPDATE_KEY. Сначала: node scripts/gen-update-key.js`); process.exit(1); }

// "What's new": release-notes.txt in the project root (UTF-8; typing Cyrillic on the command
// line gets garbled by the Windows console), or the first command-line argument.
function notesText() {
  const file = path.join(root, 'release-notes.txt');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  return process.argv[2] || '';
}

const data = fs.readFileSync(installer);
const manifest = {
  version,
  file,
  size: data.length,
  sha256: crypto.createHash('sha256').update(data).digest('hex'),
  notes: notesText().slice(0, 2000),
  date: new Date().toISOString(),
};
const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
manifest.signature = crypto.sign(null, signedMessage(manifest), privateKey).toString('base64');
validateManifest(manifest);

// Self-check against the public key that is baked into the app: catches a key mix-up before you upload.
const publicKey = crypto.createPublicKey(require('../electron/updatePublicKey'));
if (!crypto.verify(null, signedMessage(manifest), publicKey, Buffer.from(manifest.signature, 'base64'))) {
  console.error('Подпись не сходится с публичным ключом в electron/updatePublicKey.js — ключи от разных пар.');
  process.exit(1);
}

const out = path.join(root, 'release', 'update');
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(out)) fs.rmSync(path.join(out, f), { force: true });
fs.copyFileSync(installer, path.join(out, file));
fs.writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const feed = new URL(require('../electron/updateConfig').FEED_URL || 'https://example.com/latest.json');
const folder = feed.pathname.split('/').slice(0, -1).join('/').replace(/^\/+|\/+$/g, '');
const q = (p) => `"${p}"`;
// The SSH key and the server address are not in the repository either: set ETERNAL_SSH_KEY (path to the key) and ETERNAL_SSH_TARGET (user@server)
// on your computer and the commands below come out ready to paste.
const sshKey = process.env.ETERNAL_SSH_KEY || '<путь-к-SSH-ключу>';
const sshTarget = process.env.ETERNAL_SSH_TARGET || '<пользователь>@<сервер>';
console.log([
  `Готово: ${out}`,
  `  ${file}  (${(data.length / 1048576).toFixed(1)} МБ)`,
  `  latest.json  → версия ${version}`,
  '',
  'Один раз на сервере (PuTTY):  mkdir -p ~/eternal-upload',
  'Залить (PowerShell на компьютере) — установщик первым, latest.json последним:',
  `  scp -i ${q(sshKey)} ${q(path.join(out, file))} ${sshTarget}:~/eternal-upload/`,
  `  scp -i ${q(sshKey)} ${q(path.join(out, 'latest.json'))} ${sshTarget}:~/eternal-upload/`,
  'Потом на сервере (PuTTY):',
  `  ROOT=$(sudo nginx -T 2>/dev/null | grep -m1 -E '^\\s*root /var/www/' | awk '{print $2}' | tr -d ';'); D="$ROOT/${folder}"; sudo mkdir -p "$D" && sudo cp ~/eternal-upload/${file} "$D/" && sudo cp ~/eternal-upload/latest.json "$D/" && sudo chmod 755 "$D" && sudo chmod 644 "$D"/* && sudo rm -rf ~/eternal-upload; echo "$D"`,
  `Проверка: откройте ${feed.href} в браузере — там должна быть версия ${version}.`,
].join('\n'));
