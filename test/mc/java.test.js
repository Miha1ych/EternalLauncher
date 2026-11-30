// Which Java runs the game is decided from text: the output of `java -version` and the Minecraft version. A miss is silent until the
// game crashes: a JAVA_TOOL_OPTIONS line ahead of the version left it unread, and Java 17/21 was taken for 1.16.5 and older, which need 8.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseJavaVersion, majorOf, requiredMajor, systemJavaFits,
} = require('../../electron/mc/java');

test('java -version output: the version wherever it is', () => {
  assert.equal(parseJavaVersion('java version "1.8.0_51"\nJava(TM) SE Runtime Environment (build 1.8.0_51-b16)\n'), '1.8.0_51');
  assert.equal(parseJavaVersion('openjdk version "17.0.15" 2025-04-15\nOpenJDK Runtime Environment'), '17.0.15');
  assert.equal(parseJavaVersion('openjdk version "21-ea" 2023-09-19\n'), '21-ea');
  assert.equal(parseJavaVersion('openjdk version "25" 2025-09-16\n'), '25');
  assert.equal(parseJavaVersion('Picked up JAVA_TOOL_OPTIONS: -Dfile.encoding=UTF8\r\nopenjdk version "21.0.4" 2024-07-16\r\n'), '21.0.4');
  assert.equal(parseJavaVersion('garbage'), null);
});

test('major versions', () => {
  assert.equal(majorOf('1.8.0_51'), 8);
  assert.equal(majorOf('17.0.15'), 17);
  assert.equal(majorOf('21-ea'), 21);
  assert.equal(majorOf('25'), 25);
});

test('required Java by Minecraft version', () => {
  assert.equal(requiredMajor('1.16.5'), 8);
  assert.equal(requiredMajor('1.17'), 16);
  assert.equal(requiredMajor('1.18'), 17);
  assert.equal(requiredMajor('1.20.4'), 17);
  assert.equal(requiredMajor('1.20.5'), 21);
});

test('the system Java as a fallback: exactly 8 for the legacy runtime, newer allowed otherwise', () => {
  assert.equal(systemJavaFits(8, 8), true);
  assert.equal(systemJavaFits(17, 8), false);
  assert.equal(systemJavaFits(21, 8), false);
  assert.equal(systemJavaFits(21, 17), true);
  assert.equal(systemJavaFits(16, 17), false);
  assert.equal(systemJavaFits(null, 17), false);
});
