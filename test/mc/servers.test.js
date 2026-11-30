// Ловит тихую потерю списка серверов игрока: addServer/deleteServer при нечитаемом servers.dat принимали его
// за пустой список и затирали файл одним сервером; addServer ещё молча соглашался на ресурспак сервера.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const servers = require('../../electron/mc/servers');
const { parseNbtFile } = require('../../electron/mc/nbt');

const ID = 'cccccccc-0001';

function resetFile() {
  const file = servers.serversDatPath(ID);
  fs.rmSync(file, { force: true });
  return file;
}

test('addServer refuses to overwrite an unreadable servers.dat', () => {
  const file = resetFile();
  const junk = Buffer.from('this is not nbt at all');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, junk);
  assert.throws(() => servers.addServer(ID, 'mc.example.org', 'X'));
  assert.deepEqual(fs.readFileSync(file), junk);
});

test('deleteServer refuses to overwrite an unreadable servers.dat', () => {
  const file = resetFile();
  const junk = Buffer.from('0a00000900', 'hex'); // truncated NBT
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, junk);
  assert.throws(() => servers.deleteServer(ID, 0));
  assert.deepEqual(fs.readFileSync(file), junk);
});

test('addServer appends to the existing list and leaves the resource pack question to the game', () => {
  const file = resetFile();
  servers.addServer(ID, 'a.example.org', 'A');
  servers.addServer(ID, 'b.example.org', 'B');
  const list = parseNbtFile(fs.readFileSync(file)).servers;
  assert.deepEqual(list.map((s) => s.ip), ['a.example.org', 'b.example.org']);
  assert.equal(list.some((s) => 'acceptTextures' in s), false);
});
