// Runs the real launcher (electron/main.js) against the LOCAL test site, in its own data folder: the real launcher data is never touched.
const { app, safeStorage } = require('electron');
const path = require('path'); const fs = require('fs');
const root = path.join(__dirname, '..');
const U = process.env.LOCALTEST_USERDATA;
fs.mkdirSync(U, { recursive: true });
const origSetPath = app.setPath.bind(app);
app.setPath = (name, p) => origSetPath(name, name === 'userData' ? U : p);
if (process.env.LOCALTEST_NOLOGIN !== '1') process.env.ETERNAL_NO_LICENSE = '1';  // dev only: no paid-subscription gate for the test window (not in the sign-in-window mode)
process.env.ETERNAL_LICENSE_URL = `http://127.0.0.1:${process.env.LOCALTEST_PORT}`;
if (process.env.LOCALTEST_DEBUG) process.env.ETERNAL_COSMETICS_DEBUG = process.env.LOCALTEST_DEBUG; // agent log (what it did, per player)
if (process.env.LOCALTEST_HIDDEN === '1') app.on('browser-window-created', (e, w) => w.hide());
app.whenReady().then(() => {
  const store = require(path.join(root, 'electron', 'store.js'));
  if (process.env.LOCALTEST_NOLOGIN === '1') { store.delete('licenseAuth'); store.delete('license'); } // the sign-in window: nobody is signed in
  else store.set('licenseAuth', safeStorage.encryptString(fs.readFileSync(process.env.LOCALTEST_TOKEN_FILE, 'utf8').trim()).toString('base64'));
  store.set('settings', { ...(store.get('settings') || {}), homeLayoutChosen: true });
});
require(path.join(root, 'electron', 'main.js'));
