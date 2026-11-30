// One-time: creates the key pair that signs launcher updates.
//   node scripts/gen-update-key.js
// The PRIVATE key goes to the folder named by the environment variable ETERNAL_KEYS_DIR (outside the
// project and outside cloud-synced folders) — whoever has it can publish updates that
// every installed launcher will accept. Back it up somewhere safe; never commit it.
// The PUBLIC key is written into electron/updatePublicKey.js and ships inside the app.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const dir = process.env.ETERNAL_KEYS_DIR;
if (!dir) { console.error('Не задана переменная окружения ETERNAL_KEYS_DIR: папка для приватных ключей (вне проекта и вне облака).'); process.exit(1); }
const privFile = path.join(dir, 'update-private.pem');
const pubFile = path.join(__dirname, '..', 'electron', 'updatePublicKey.js');

if (fs.existsSync(privFile) && !process.argv.includes('--force')) {
  console.error(`Ключ уже есть: ${privFile}\nНовый ключ сделает недействительными все уже выпущенные версии (они не примут обновления). Если это точно нужно — запустите с --force.`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(privFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
fs.writeFileSync(pubFile, `// Public half of the update-signing key (see scripts/gen-update-key.js). Safe to commit.\nmodule.exports = \`${pubPem}\`;\n`);
console.log(`Приватный ключ: ${privFile}\nПубличный ключ: ${pubFile}\nСохраните копию приватного ключа в надёжном месте.`);
