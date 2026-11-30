// Ловит тихую порчу чужого конфига при правке в форме: лишние слэши в строках TOML, значения списков Forge,
// превращенные в «настройки», и обрезанные по « #» значения .properties.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfig, setConfigValue, decodeString, encodeString,
} from '../../src/utils/configParse.js';

const TOML = 'title = "My \\"pack\\""\r\n# Path\r\npath = "C:\\\\mods\\\\x"  # where\r\nnum = 5\r\nflag = true\r\n';
const CFG = '# comment\n"general" {\n    B:enabled=true\n    S:blacklist <\n        a=b\n        c:d\n     >\n    I:count=3\n}\n';
const PROPS = 'motd=Hello # not a comment\nname=a b\nquoted="x"\n';

for (const [label, text, ext] of [['toml', TOML, 'toml'], ['cfg', CFG, 'cfg'], ['properties', PROPS, 'properties']]) {
  for (const [bom, eol] of [['', '\n'], ['\uFEFF', '\r\n']]) {
    test(`round-trip ${label} bom=${!!bom} eol=${JSON.stringify(eol)}`, () => {
      const src = bom + text.replace(/\r?\n/g, eol);
      const items = parseConfig(src, { ext });
      assert.ok(items.length > 0);
      for (const it of items) assert.equal(setConfigValue(src, it, it.value), src);
    });
  }
}

test('TOML: строка со слэшем и кавычкой пишется с экранированием и читается обратно', () => {
  const [title, path] = parseConfig(TOML, { ext: 'toml' });
  assert.equal(title.type, 'string');
  assert.equal(decodeString(title.value), 'My "pack"');
  assert.equal(decodeString(path.value), 'C:\\mods\\x');
  const written = encodeString('D:\\a "b"', '"');
  assert.equal(written, '"D:\\\\a \\"b\\""');
  assert.equal(decodeString(written), 'D:\\a "b"');
  const next = setConfigValue(TOML, path, encodeString('C:\\new', '"'));
  assert.ok(next.includes('path = "C:\\\\new"  # where'));
  assert.equal(decodeString(parseConfig(next, { ext: 'toml' })[1].value), 'C:\\new');
});

test('TOML: строка с другими экранами (\\n, \\u) не правится как простой текст', () => {
  const [it] = parseConfig('s = "a\\nb"\n', { ext: 'toml' });
  assert.equal(it.type, 'text');
});

test('Forge cfg: элементы списка не становятся парами ключ=значение', () => {
  const keys = parseConfig(CFG, { ext: 'cfg' }).map((i) => i.key);
  assert.deepEqual(keys, ['enabled', 'count']);
});

test('.properties: значение не режется по " #"', () => {
  const items = parseConfig(PROPS, { ext: 'properties' });
  assert.equal(items[0].value, 'Hello # not a comment');
  assert.equal(items[0].suffix, '');
  assert.equal(items[2].type, 'text'); // кавычки тут часть значения
});
