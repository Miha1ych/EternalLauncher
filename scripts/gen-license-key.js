// One-time: creates the key pair that proves "this launcher user has a subscription".
//   node scripts/gen-license-key.js
// The site's server (server.js → launcher.js) signs license tokens with the PRIVATE key;
// the launcher only checks them with the PUBLIC one built into it (electron/licensePublicKey.js).
// PRIVATE → <ETERNAL_KEYS_DIR>/license-private.b64 : one line of base64, to be pasted into the
// server's .env as LAUNCHER_SIGN_KEY=... (never into the launcher, never into git).
// It is NOT the update-signing key: a hacked website must not be able to ship launcher updates.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const dir = process.env.ETERNAL_KEYS_DIR;
if (!dir) { console.error('Не задана переменная окружения ETERNAL_KEYS_DIR: папка для приватных ключей (вне проекта и вне облака).'); process.exit(1); }
const privFile = path.join(dir, 'license-private.b64');
const pubFile = path.join(__dirname, '..', 'electron', 'licensePublicKey.js');

if (fs.existsSync(privFile) && !process.argv.includes('--force')) {
  console.error(`Ключ уже есть: ${privFile}\nНовый ключ сделает недействительными все выданные токены (всем придётся войти заново) и потребует новую сборку лаунчера. Если это точно нужно — с --force.`);
  process.exit(1);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(privFile, `${privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}\n`, { mode: 0o600 });
fs.writeFileSync(pubFile, `// Public half of the license-signing key (see scripts/gen-license-key.js). Safe to commit.\nmodule.exports = \`${publicKey.export({ type: 'spki', format: 'pem' })}\`;\n`);
console.log(`Приватный ключ: ${privFile}\nПубличный ключ: ${pubFile}`);
