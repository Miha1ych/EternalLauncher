// Minimal read-only SQLite reader: just enough to list the rows of one table
// (used for the Modrinth App's app.db, which is the only place it keeps each
// profile's Minecraft version / loader). Pages are read on demand — the file
// can be hundreds of MB — and the -wal file is overlaid so rows the app hasn't
// checkpointed yet are still seen. No writes, no SQL: scan a table, that's it.
const fs = require('fs');

function varint(buf, pos) {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const b = buf[pos + i];
    value = value * 128 + (b & 0x7f);
    if (!(b & 0x80)) return [value, i + 1];
  }
  return [value * 256 + buf[pos + 8], 9];
}

class SqliteFile {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(100);
    fs.readSync(this.fd, head, 0, 100, 0);
    if (head.toString('latin1', 0, 15) !== 'SQLite format 3') throw new Error('Не файл SQLite');
    const ps = head.readUInt16BE(16);
    this.pageSize = ps === 1 ? 65536 : ps;
    this.usable = this.pageSize - head[20];
    this.cache = new Map();
    this.wal = new Map(); // page number -> Buffer (latest committed copy)
    this.loadWal(`${file}-wal`);
  }

  loadWal(walFile) {
    let buf;
    try { buf = fs.readFileSync(walFile); } catch { return; }
    if (buf.length < 32) return;
    const magic = buf.readUInt32BE(0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) return;
    if (buf.readUInt32BE(8) !== this.pageSize) return;
    const salt1 = buf.readUInt32BE(16);
    const salt2 = buf.readUInt32BE(20);
    const frameSize = 24 + this.pageSize;
    let pending = new Map();
    for (let off = 32; off + frameSize <= buf.length; off += frameSize) {
      if (buf.readUInt32BE(off + 8) !== salt1 || buf.readUInt32BE(off + 12) !== salt2) break;
      const pageNo = buf.readUInt32BE(off);
      pending.set(pageNo, buf.subarray(off + 24, off + frameSize));
      if (buf.readUInt32BE(off + 4) !== 0) { // commit frame
        for (const [n, p] of pending) this.wal.set(n, p);
        pending = new Map();
      }
    }
  }

  page(n) {
    if (this.wal.has(n)) return this.wal.get(n);
    let p = this.cache.get(n);
    if (!p) {
      p = Buffer.alloc(this.pageSize);
      fs.readSync(this.fd, p, 0, this.pageSize, (n - 1) * this.pageSize);
      if (this.cache.size > 256) this.cache.clear();
      this.cache.set(n, p);
    }
    return p;
  }

  payload(pg, pos, size) {
    const maxLocal = this.usable - 35;
    if (size <= maxLocal) return pg.subarray(pos, pos + size);
    const minLocal = Math.floor(((this.usable - 12) * 32) / 255) - 23;
    const k = minLocal + ((size - minLocal) % (this.usable - 4));
    const local = k <= maxLocal ? k : minLocal;
    const parts = [pg.subarray(pos, pos + local)];
    let next = pg.readUInt32BE(pos + local);
    let left = size - local;
    while (left > 0 && next) {
      const op = this.page(next);
      const take = Math.min(left, this.usable - 4);
      parts.push(op.subarray(4, 4 + take));
      left -= take;
      next = op.readUInt32BE(0);
    }
    return Buffer.concat(parts);
  }

  record(buf) {
    const [hdrSize, n0] = varint(buf, 0);
    const types = [];
    let pos = n0;
    while (pos < hdrSize) { const [t, n] = varint(buf, pos); types.push(t); pos += n; }
    const out = [];
    let dp = hdrSize;
    for (const t of types) {
      if (t === 0) out.push(null);
      else if (t >= 1 && t <= 6) {
        const len = [0, 1, 2, 3, 4, 6, 8][t];
        out.push(len === 8 ? Number(buf.readBigInt64BE(dp)) : buf.readIntBE(dp, len));
        dp += len;
      } else if (t === 7) { out.push(buf.readDoubleBE(dp)); dp += 8; }
      else if (t === 8) out.push(0);
      else if (t === 9) out.push(1);
      else {
        const len = t >= 12 && t % 2 === 0 ? (t - 12) / 2 : (t - 13) / 2;
        out.push(t % 2 === 0 ? buf.subarray(dp, dp + len) : buf.toString('utf8', dp, dp + len));
        dp += len;
      }
    }
    return out;
  }

  *scan(root) {
    const pg = this.page(root);
    const h = root === 1 ? 100 : 0;
    const type = pg[h];
    const cells = pg.readUInt16BE(h + 3);
    if (type === 0x0d) {
      for (let i = 0; i < cells; i++) {
        let pos = pg.readUInt16BE(h + 8 + i * 2);
        const [size, a] = varint(pg, pos); pos += a;
        const [rowid, b] = varint(pg, pos); pos += b;
        const rec = this.record(this.payload(pg, pos, size));
        rec.rowid = rowid;
        yield rec;
      }
    } else if (type === 0x05) {
      for (let i = 0; i < cells; i++) {
        const pos = pg.readUInt16BE(h + 12 + i * 2);
        yield* this.scan(pg.readUInt32BE(pos));
      }
      yield* this.scan(pg.readUInt32BE(h + 8));
    }
  }

  close() { try { fs.closeSync(this.fd); } catch { /* already closed */ } }
}

// Drops `-- ...` and `/* ... */` comments that sit outside quoted text.
function stripSqlComments(sql) {
  let out = '';
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
    } else if (ch === '[') {
      quote = ']';
      out += ch;
    } else if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && sql[i + 1] === '*') {
      const close = sql.indexOf('*/', i + 2);
      i = close < 0 ? sql.length : close + 1;
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out;
}

// Splits the column list at top-level commas, ignoring commas inside quotes and parentheses.
function splitColumnDefs(body) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '[') {
      quote = ']';
    } else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0 && !quote) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

// First token of a column definition: a bare word or a quoted identifier ("a b", `a`, [a], 'a').
function takeName(def) {
  const open = def[0];
  const close = { '"': '"', '`': '`', "'": "'", '[': ']' }[open];
  if (close) {
    let name = '';
    for (let i = 1; i < def.length; i++) {
      if (def[i] === close) {
        if (def[i + 1] === close && close !== ']') { name += close; i++; continue; }
        return { name, rest: def.slice(i + 1).trim() };
      }
      name += def[i];
    }
    return { name, rest: '' };
  }
  const m = /^(\S+)\s*(.*)$/s.exec(def);
  return { name: m[1], rest: m[2] };
}

// DEFAULT literal of a column definition (number, string, NULL, TRUE/FALSE); expressions such as
// CURRENT_TIMESTAMP are not evaluated and read as null.
function defaultOf(rest) {
  const m = /\bDEFAULT\s+('(?:[^']|'')*'|\(\s*[-+]?\d+(?:\.\d+)?\s*\)|[-+]?\d+(?:\.\d+)?|NULL|TRUE|FALSE)/i.exec(rest);
  if (!m) return null;
  const lit = m[1];
  if (lit[0] === "'") return lit.slice(1, -1).replace(/''/g, "'");
  if (/^null$/i.test(lit)) return null;
  if (/^true$/i.test(lit)) return 1;
  if (/^false$/i.test(lit)) return 0;
  return Number(lit.replace(/[()\s]/g, ''));
}

// Column list of a CREATE TABLE: [{ name, rowid, def }]. `rowid` marks an INTEGER PRIMARY KEY, which SQLite
// stores as the row id and writes into the record as NULL; `def` is the column's DEFAULT, which old rows
// (written before ALTER TABLE ADD COLUMN) get implicitly because their record is shorter than the column list.
function parseColumns(sqlText) {
  const sql = stripSqlComments(sqlText);
  const body = sql.slice(sql.indexOf('(') + 1, sql.lastIndexOf(')'));
  const cols = [];
  let pkColumn = null;
  for (const d of splitColumnDefs(body)) {
    const pk = /^primary\s+key\s*\(\s*([^),]+?)\s*\)/i.exec(d);
    if (pk) { pkColumn = takeName(pk[1].trim()).name; continue; }
    if (/^(primary|unique|foreign|constraint|check)\b/i.test(d)) continue;
    const { name, rest } = takeName(d);
    const integer = /^integer\b/i.test(rest);
    cols.push({ name, integer, rowid: integer && /\bprimary\s+key\b/i.test(rest), def: defaultOf(rest) });
  }
  // Table-level PRIMARY KEY(col) is a rowid alias too, when col is declared INTEGER.
  const pkCol = cols.find((c) => c.name === pkColumn);
  if (pkCol && pkCol.integer) pkCol.rowid = true;
  return cols;
}

// All rows of `table` as objects keyed by column name.
function readTable(file, table) {
  const db = new SqliteFile(file);
  try {
    const master = [...db.scan(1)].find((r) => r[0] === 'table' && r[1] === table);
    if (!master) return [];
    const cols = parseColumns(master[4]);
    return [...db.scan(master[3])].map((r) => Object.fromEntries(cols.map((c, i) => {
      if (i >= r.length) return [c.name, c.def]; // column added later: old rows read its default
      if (c.rowid && r[i] === null) return [c.name, r.rowid];
      return [c.name, r[i] ?? null];
    })));
  } finally {
    db.close();
  }
}

module.exports = { readTable };
