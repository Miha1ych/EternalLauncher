// Loaded into the launcher's MAIN process before electron/main.js (required by netGuard.js): the E2E run never starts the HardMine
// starter (electron/mc/hardmine.js), even if the network guard ever let its download through. hardmine.js takes `spawn` from
// child_process when it is loaded, which is after this file, so it gets the guarded one. Every other program (tasklist, Java checks)
// goes to the real spawn untouched.
const childProcess = require('child_process');
const { EventEmitter } = require('events');

const realSpawn = childProcess.spawn;
const refused = []; // what the app tried to start, in order

childProcess.spawn = function guardedSpawn(file, ...rest) {
  if (/HardMine[^\\/]*\.exe$/i.test(String(file))) {
    refused.push(String(file));
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit('error', new Error('e2e: starting programs is off')));
    return child;
  }
  return realSpawn.call(this, file, ...rest);
};

globalThis.__e2eSpawn = { refused: () => [...refused] };
