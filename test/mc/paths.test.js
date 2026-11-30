// Ловит тихую поломку имени папки сборки: имя устройства Windows с расширением (NUL.txt, COM1.log,
// CONIN$) или хвостовая точка, оставшаяся после обрезки до 60 знаков, дает папку, которую Windows не
// создаст или создаст под другим именем, и сборка теряет свои файлы.
const test = require('node:test');
const assert = require('node:assert/strict');
const { slugifyInstanceName } = require('../../electron/mc/paths');

test('slugifyInstanceName: device names, with or without an extension, become the fallback name', () => {
  for (const name of ['NUL', 'nul.txt', 'COM1.log', 'lpt9.x.y', 'CONIN$', 'conout$', 'CLOCK$', 'AUX .txt', 'COM¹']) {
    assert.equal(slugifyInstanceName(name), 'Сборка', name);
  }
});

test('slugifyInstanceName: no trailing dot or space after cutting to 60 characters', () => {
  const name = `${'a'.repeat(58)}. .b`;
  const slug = slugifyInstanceName(name);
  assert.ok(slug.length <= 60);
  assert.doesNotMatch(slug, /[. ]$/);
  assert.equal(slug, 'a'.repeat(58));
});

test('slugifyInstanceName: ordinary names are kept', () => {
  assert.equal(slugifyInstanceName('Моя сборка 1.20.1'), 'Моя сборка 1.20.1');
  assert.equal(slugifyInstanceName('NULL world'), 'NULL world');
  assert.equal(slugifyInstanceName('a/b:c'), 'abc');
  assert.equal(slugifyInstanceName('...'), 'Сборка');
});
