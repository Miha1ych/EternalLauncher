const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGameLogFormatter } = require('../../electron/mc/gameLog');

test('Mojang log records split across file reads render as text alongside plain output', () => {
  const formatter = createGameLogFormatter();
  const chunks = [
    'Picked up JAVA_TOOL_OPTIONS\r\n<log4',
    'j:Event logger="FabricLoader/Mixin" level="INFO" thread="main">\r\n',
    '  <log4j:Message><![CDATA[Initializing <Mixin> & friends]]></log4j:Message>\r\n</log4j:',
    'Event>\r\n<log4j:Event level="WARN" thread="Render thread">\n',
    '  <log4j:Message>2 &lt; 3 &amp; &#x2713;</log4j:Message>\n',
    '  <log4j:Throwable><![CDATA[Error\n\tat example.Game.run]]></log4j:Throwable>\n',
    '</log4j:Event>\nplain tail',
  ];
  const output = chunks.map((chunk) => formatter.write(chunk)).join('') + formatter.end();
  assert.equal(output, 'Picked up JAVA_TOOL_OPTIONS\r\n[main/INFO]: Initializing <Mixin> & friends\n'
    + '[Render thread/WARN]: 2 < 3 & ✓\nError\n\tat example.Game.run\nplain tail');
});

test('closing markup in CDATA stays in the message and unfinished records remain available', () => {
  const formatter = createGameLogFormatter();
  const message = '<log4j:Event>\n<log4j:Message><![CDATA[a\n</log4j:Event>\nb]]></log4j:Message>\n</log4j:Event>\n';
  const unfinished = '<log4j:Event>\n<log4j:Message><![CDATA[partial';
  assert.equal(formatter.write(message + unfinished), 'a\n</log4j:Event>\nb\n');
  assert.equal(formatter.end(), unfinished);
});
