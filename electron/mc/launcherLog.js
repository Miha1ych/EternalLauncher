// launcher.log in the data folder (%APPDATA%\EternalLauncher): errors nobody caught, crashed helper processes, stalls, and causes of
// failures the player only sees as a short text - so a tester can send it along with a bug report. Kept under ~1 MB (one .old copy).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_BYTES = 1024 * 1024;

function logLine(kind, detail) {
  try {
    const file = path.join(app.getPath('userData'), 'launcher.log');
    try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.old`); } catch { /* no log yet */ }
    fs.appendFileSync(file, `${new Date().toISOString()} [${kind}] ${detail}\n`);
  } catch { /* logging must never be the thing that fails */ }
}

module.exports = { logLine };
