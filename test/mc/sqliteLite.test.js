// Ловит тихие поломки чтения app.db Modrinth App: INTEGER PRIMARY KEY читался как null (SQLite пишет его
// в запись как NULL, настоящее значение - rowid), колонки из ALTER TABLE ADD COLUMN у старых строк давали
// null вместо DEFAULT, а комментарии и кавычки в DDL сдвигали имена колонок. Эталон - встроенный node:sqlite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readTable } = require('../../electron/mc/sqliteLite');

let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* old Node: the tests below are skipped */ }
const opts = { skip: !DatabaseSync && 'node:sqlite is unavailable' };

function withDb(setup, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-lite-'));
  const file = path.join(dir, 'app.db');
  const db = new DatabaseSync(file);
  try {
    setup(db);
  } finally {
    db.close();
  }
  try {
    fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function reference(file, sql) {
  const db = new DatabaseSync(file);
  try {
    return db.prepare(sql).all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

test('INTEGER PRIMARY KEY comes back as the row id', opts, () => {
  withDb((db) => {
    db.exec('CREATE TABLE profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)');
    db.exec("INSERT INTO profiles (name) VALUES ('a'), ('b'), ('c')");
    db.exec('DELETE FROM profiles WHERE id = 2');
    db.exec("INSERT INTO profiles (name) VALUES ('d')");
  }, (file) => {
    assert.deepEqual(readTable(file, 'profiles'), reference(file, 'SELECT id, name FROM profiles'));
  });
});

test('table-level PRIMARY KEY(id) on an INTEGER column is the row id too', opts, () => {
  withDb((db) => {
    db.exec('CREATE TABLE t (id INTEGER, v TEXT, PRIMARY KEY (id))');
    db.exec("INSERT INTO t (v) VALUES ('x'), ('y')");
  }, (file) => {
    assert.deepEqual(readTable(file, 't'), reference(file, 'SELECT id, v FROM t'));
  });
});

test('columns added with ALTER TABLE ... DEFAULT give old rows the default', opts, () => {
  withDb((db) => {
    db.exec('CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT)');
    db.exec("INSERT INTO p (name) VALUES ('old')");
    db.exec('ALTER TABLE p ADD COLUMN ram INTEGER DEFAULT 2048');
    db.exec("ALTER TABLE p ADD COLUMN loader TEXT DEFAULT 'it''s vanilla'");
    db.exec('ALTER TABLE p ADD COLUMN note TEXT');
    db.exec("INSERT INTO p (name, ram, loader, note) VALUES ('new', 4096, 'fabric', 'n')");
  }, (file) => {
    assert.deepEqual(readTable(file, 'p'), reference(file, 'SELECT id, name, ram, loader, note FROM p'));
  });
});

test('quoted column names and -- comments in the DDL do not shift columns', opts, () => {
  withDb((db) => {
    db.exec(`CREATE TABLE q (
      id INTEGER PRIMARY KEY, -- the key, with a comma, and (parens)
      "display name" TEXT, /* block, comment */
      \`java,path\` TEXT DEFAULT 'a,b',
      [mem] INTEGER
    )`);
    db.exec("INSERT INTO q (\"display name\", `java,path`, mem) VALUES ('n', 'p', 3)");
  }, (file) => {
    assert.deepEqual(
      readTable(file, 'q'),
      reference(file, 'SELECT id, "display name", `java,path`, mem FROM q'),
    );
  });
});
