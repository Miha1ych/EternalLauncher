// Ловит тихую поломку запрета запуска файлов из сборки: Windows (ShellExecute) обрезает хвостовые
// точки и пробелы, поэтому "x.bat." и "x.bat " запускаются как x.bat, а черный список расширений
// всегда неполон (.msc, .application, .settingcontent-ms ...). Системой открывается только белый список.
const test = require('node:test');
const assert = require('node:assert/strict');
const files = require('../../electron/mc/filemanager');

test('isOpenable: text, configs and pictures open in their program', () => {
  for (const p of ['C:\\g\\logs\\latest.log', 'C:\\g\\options.txt', 'C:\\g\\config\\a.TOML', 'C:\\g\\x.json', 'C:\\g\\s.png',
    'C:\\g\\a.JPEG', 'C:\\g\\pack.mcmeta', 'C:\\g\\server.properties', 'C:\\g\\a.yml', 'C:\\g\\r.md', 'C:\\g\\x.snbt']) {
    assert.equal(files.isOpenable(p), true, p);
  }
});

test('isOpenable: everything else, including names Windows rewrites, is only shown in Explorer', () => {
  for (const p of ['C:\\g\\x.bat', 'C:\\g\\x.bat.', 'C:\\g\\x.bat ', 'C:\\g\\x.txt.', 'C:\\g\\x.exe', 'C:\\g\\x.msc', 'C:\\g\\x.application',
    'C:\\g\\x.settingcontent-ms', 'C:\\g\\x.html', 'C:\\g\\x.htm', 'C:\\g\\x.svg', 'C:\\g\\x.jar', 'C:\\g\\x.lnk', 'C:\\g\\x.url',
    'C:\\g\\x.txt:evil.exe', 'C:\\g\\noext', 'C:\\g\\x.ps1', 'C:\\g\\x.chm', 'C:\\g\\x.library-ms']) {
    assert.equal(files.isOpenable(p), false, p);
  }
});
