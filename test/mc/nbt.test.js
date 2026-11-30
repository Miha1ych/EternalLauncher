// servers.dat is the player's own file: the launcher rewrites it when servers are added, pinned or shared.
// The game reads NBT strings with Java's DataInput.readUTF ("modified UTF-8"), which REJECTS
// 4-byte UTF-8 sequences (emoji) and raw zero bytes. If the file fails to load, the game shows an
// empty list and overwrites the file on next save - the player's servers are gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { parseNbtFile, writeServersDat } = require('../../electron/mc/nbt');

// Minimal strict reader of a Java modified-UTF-8 string, as DataInputStream.readUTF does it.
function readJavaUtf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i];
    if (c === 0) throw new Error('raw 0x00 byte is not allowed in modified UTF-8');
    if (c < 0x80) { out += String.fromCharCode(c); i += 1; continue; }
    if ((c & 0xe0) === 0xc0) { out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; continue; }
    if ((c & 0xf0) === 0xe0) {
      out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
      i += 3; continue;
    }
    throw new Error(`malformed input around byte ${i}`);
  }
  return out;
}

// Walks the servers.dat shape writeServersDat produces and returns the strings as Java would read them.
function javaReadServers(buf) {
  let p = 0;
  const u8 = () => buf[p++];
  const i32 = () => { const v = buf.readInt32BE(p); p += 4; return v; };
  const str = () => { const n = buf.readUInt16BE(p); p += 2; const s = readJavaUtf(buf.subarray(p, p + n)); p += n; return s; };
  assert.equal(u8(), 10); str();
  assert.equal(u8(), 9); assert.equal(str(), 'servers'); assert.equal(u8(), 10);
  const n = i32();
  const servers = [];
  for (let k = 0; k < n; k++) {
    const s = {};
    for (;;) {
      const t = u8();
      if (t === 0) break;
      const name = str();
      if (t === 8) s[name] = str();
      else if (t === 1) s[name] = u8();
      else throw new Error(`unexpected tag ${t}`);
    }
    servers.push(s);
  }
  return servers;
}

test('round trip: what we write we read back', () => {
  const servers = [
    { ip: 'mc.example.org', name: 'Пример', acceptTextures: 1, hidden: false },
    { ip: 'play.test:25566', name: '', icon: 'iVBORw0KGgo=' },
  ];
  const back = parseNbtFile(writeServersDat(servers)).servers;
  assert.equal(back.length, 2);
  assert.equal(back[0].ip, 'mc.example.org');
  assert.equal(back[0].name, 'Пример');
  assert.equal(back[0].acceptTextures, 1);
  assert.equal(back[0].hidden, 0);
  assert.equal(back[1].name, 'play.test:25566', 'empty name falls back to the address');
  assert.equal(back[1].icon, 'iVBORw0KGgo=');
  assert.equal('acceptTextures' in back[1], false, 'absent acceptTextures must stay absent (= "ask")');
});

test('the game can read what we write: Cyrillic', () => {
  const s = javaReadServers(writeServersDat([{ ip: 'a', name: 'Сервер «Вечность»' }]));
  assert.equal(s[0].name, 'Сервер «Вечность»');
});

test('the game can read what we write: emoji in a server name', () => {
  const name = 'Мой сервер 🎮';
  const buf = writeServersDat([{ ip: 'a', name }]);
  const s = javaReadServers(buf);
  assert.equal(s[0].name, name);
  // Bytes DataOutputStream.writeUTF("🎮") produces on JDK 25 (checked by hand).
  assert.ok(buf.includes(Buffer.from([0xed, 0xa0, 0xbc, 0xed, 0xbe, 0xae])));
});

test('a name the game wrote with an emoji is read back intact, not as \\uFFFD', () => {
  const name = 'Мой сервер 🎮';
  const back = parseNbtFile(writeServersDat([{ ip: 'a', name }])).servers[0].name;
  assert.equal(back, name);
  // and survives a rewrite unchanged
  assert.equal(javaReadServers(writeServersDat([{ ip: 'a', name: back }]))[0].name, name);
});

test('gzip-wrapped files are read too', () => {
  const raw = writeServersDat([{ ip: 'x', name: 'y' }]);
  assert.equal(parseNbtFile(zlib.gzipSync(raw)).servers[0].ip, 'x');
});

test('a string over 65535 bytes is refused instead of writing a corrupt length', () => {
  assert.throws(() => writeServersDat([{ ip: 'a', name: 'n', icon: 'A'.repeat(70000) }]));
});
