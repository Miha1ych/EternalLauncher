const zlib = require('zlib');

const TAG = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12,
};

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }

  get remaining() { return this.buf.length - this.pos; }

  // Every read goes through here: a read past the end must throw (a plain buf[pos++] gives undefined and a
  // hostile length then loops/allocates forever), and a negative length must not move pos backwards.
  need(n) {
    if (!Number.isInteger(n) || n < 0 || n > this.remaining) throw new Error('NBT: unexpected end of data');
  }

  u8() { this.need(1); return this.buf[this.pos++]; }
  i8() { this.need(1); return this.buf.readInt8(this.pos++); }
  i16() { this.need(2); const v = this.buf.readInt16BE(this.pos); this.pos += 2; return v; }
  i32() { this.need(4); const v = this.buf.readInt32BE(this.pos); this.pos += 4; return v; }
  i64() { this.need(8); const v = this.buf.readBigInt64BE(this.pos); this.pos += 8; return v; }
  f32() { this.need(4); const v = this.buf.readFloatBE(this.pos); this.pos += 4; return v; }
  f64() { this.need(8); const v = this.buf.readDoubleBE(this.pos); this.pos += 8; return v; }
  bytes(n) { this.need(n); const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }

  // Array length prefix: non-negative and the elements must fit in what is left of the buffer.
  length(elementSize) {
    const len = this.i32();
    if (len < 0 || len * elementSize > this.remaining) throw new Error('NBT: bad array length');
    return len;
  }

  string() {
    this.need(2);
    const len = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    const s = decodeJavaUtf(this.bytes(len));
    return s;
  }
}

// Minimum encoded size of one list element, to reject a list whose declared length cannot fit the buffer.
const MIN_ELEMENT_SIZE = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 4, 6: 8, 7: 4, 8: 2, 9: 5, 10: 1, 11: 4, 12: 4 };
// Real worlds nest a few dozen levels; the cap only stops a stack-overflow bomb.
const MAX_DEPTH = 512;

// NBT strings are Java "modified UTF-8" (DataOutput.writeUTF), not plain UTF-8: U+0000 is the two bytes
// C0 80, and characters past U+FFFF (emoji) are two 3-byte surrogate halves. The game's readUTF throws on
// a 4-byte UTF-8 sequence - one emoji in a server name and the game drops the whole server list.
function encodeJavaUtf(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i); // UTF-16 code unit: surrogate pairs come out as two 3-byte halves, as Java does
    if (c >= 0x01 && c <= 0x7f) out.push(c);
    else if (c <= 0x7ff) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return Buffer.from(out);
}

function decodeJavaUtf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i];
    if (c < 0x80) { out += String.fromCharCode(c); i += 1; }
    else if ((c & 0xe0) === 0xc0) { out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2; }
    else if ((c & 0xf0) === 0xe0) {
      out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
      i += 3;
    } else {
      // A 4-byte plain UTF-8 sequence (written by an older launcher version): decode it as UTF-8 so the name survives.
      const n = (c & 0xf8) === 0xf0 ? 4 : 1;
      out += bytes.subarray(i, i + n).toString('utf8');
      i += n;
    }
  }
  return out;
}

function readPayload(r, type, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('NBT: nesting too deep');
  switch (type) {
    case TAG.BYTE: return r.i8();
    case TAG.SHORT: return r.i16();
    case TAG.INT: return r.i32();
    case TAG.LONG: return r.i64();
    case TAG.FLOAT: return r.f32();
    case TAG.DOUBLE: return r.f64();
    case TAG.BYTE_ARRAY: { const len = r.length(1); return r.bytes(len); }
    case TAG.STRING: return r.string();
    case TAG.LIST: {
      const itemType = r.u8();
      const len = r.i32();
      if (len <= 0) return [];
      const minSize = MIN_ELEMENT_SIZE[itemType];
      if (!minSize || len * minSize > r.remaining) throw new Error('NBT: bad list length');
      const items = [];
      for (let i = 0; i < len; i++) items.push(readPayload(r, itemType, depth + 1));
      return items;
    }
    case TAG.COMPOUND: {
      const obj = {};
      for (;;) {
        const t = r.u8();
        if (t === TAG.END) break;
        const name = r.string();
        obj[name] = readPayload(r, t, depth + 1);
      }
      return obj;
    }
    case TAG.INT_ARRAY: { const len = r.length(4); const arr = []; for (let i = 0; i < len; i++) arr.push(r.i32()); return arr; }
    case TAG.LONG_ARRAY: { const len = r.length(8); const arr = []; for (let i = 0; i < len; i++) arr.push(r.i64()); return arr; }
    default: throw new Error(`Unsupported NBT tag type ${type}`);
  }
}

// Parses an NBT file buffer (gzip-wrapped, as level.dat/servers.dat are)
// into a plain JS object — the root compound's own fields become the
// returned object's keys (the unnamed root wrapper itself is unwrapped).
// TAG_Long values come back as BigInt.
function parseNbtFile(buf) {
  // The cap keeps a gzip bomb disguised as a .litematic/level.dat from eating all memory.
  const data = (buf[0] === 0x1f && buf[1] === 0x8b) ? zlib.gunzipSync(buf, { maxOutputLength: 256 * 1024 * 1024 }) : buf;
  const r = new Reader(data);
  const rootType = r.u8();
  if (rootType !== TAG.COMPOUND) throw new Error('Expected root TAG_Compound');
  r.string(); // root name — normally empty
  return readPayload(r, TAG.COMPOUND);
}

class Writer {
  constructor() {
    this.chunks = [];
  }

  u8(v) { this.chunks.push(Buffer.from([v & 0xff])); }
  string(s) {
    const buf = encodeJavaUtf(String(s || ''));
    const len = Buffer.alloc(2);
    len.writeUInt16BE(buf.length, 0);
    this.chunks.push(len, buf);
  }
  i32(v) {
    const buf = Buffer.alloc(4);
    buf.writeInt32BE(v, 0);
    this.chunks.push(buf);
  }
  tagHeader(type, name) { this.u8(type); this.string(name); }
  buffer() { return Buffer.concat(this.chunks); }
}

// Not a general-purpose NBT writer — servers.dat's schema is small, fixed,
// and stable (unlike level.dat, it isn't part of Mojang's versioned world
// format), so this hand-writes exactly that shape rather than trying to
// serialize arbitrary values back from parseNbtFile()'s lossy plain-object
// representation (which discards the original int/short/byte tag types).
// servers.dat is also stored uncompressed on disk, unlike gzip-wrapped
// level.dat — parseNbtFile() auto-detects either way on read regardless.
function writeServersDat(servers) {
  const w = new Writer();
  w.tagHeader(TAG.COMPOUND, '');
  w.tagHeader(TAG.LIST, 'servers');
  w.u8(TAG.COMPOUND);
  w.i32(servers.length);
  for (const s of servers) {
    w.tagHeader(TAG.STRING, 'ip'); w.string(s.ip || '');
    w.tagHeader(TAG.STRING, 'name'); w.string(s.name || s.ip || '');
    if (s.icon) { w.tagHeader(TAG.STRING, 'icon'); w.string(s.icon); }
    // Absent in the file = the game asks about the server's resource pack. Keep it absent: writing 1 would silently turn "ask" into "accept".
    if (typeof s.acceptTextures === 'number') { w.tagHeader(TAG.BYTE, 'acceptTextures'); w.u8(s.acceptTextures); }
    // Newer games mark some entries "hidden"; rewriting the file must not lose that.
    if (s.hidden !== undefined && s.hidden !== null) { w.tagHeader(TAG.BYTE, 'hidden'); w.u8(s.hidden ? 1 : 0); }
    w.u8(TAG.END);
  }
  w.u8(TAG.END); // root compound end
  return w.buffer();
}

module.exports = { parseNbtFile, writeServersDat, TAG };
