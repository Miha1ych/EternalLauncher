// buildArgs is the whole command line of the game. Two silent breakages caught here:
//  - Log4Shell: Mojang closes the JNDI lookup of 1.7-1.16.5 with its own log4j config (version json -> logging.client). Without the
//    -Dlog4j.configurationFile argument the game starts fine and is open to a chat message that runs code. Nothing on screen shows it.
//  - extra JVM arguments from settings: a quoted path with spaces was cut into pieces, and the JVM got a broken -javaagent.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const paths = require('../../electron/mc/paths');
const { buildArgs, splitJvmArgs } = require('../../electron/mc/launch');

const MAIN = 'net.minecraft.client.main.Main';

function vanillaFixture(extra = {}) {
  return {
    id: '1.12.2',
    type: 'release',
    mainClass: MAIN,
    minecraftArguments: '--username ${auth_player_name} --version ${version_name} --assetsDir ${assets_root}',
    ...extra,
  };
}

const LOGGING = {
  client: {
    argument: '-Dlog4j.configurationFile=${path}',
    file: {
      id: 'client-1.12.xml', sha1: 'bd65e7d2e3c237be76cfbef4c2405033d7f91521', size: 888, url: 'https://launcher.mojang.com/v1/objects/bd65e7d2e3c237be76cfbef4c2405033d7f91521/client-1.12.xml',
    },
    type: 'log4j2-xml',
  },
};

function run(vanillaJson, settings = {}, instanceExtra = {}) {
  const prepared = {
    vanillaJson,
    versionLabel: vanillaJson.id,
    classpathLibs: [],
    classpathNatives: [],
    clientJarPath: 'client.jar',
    nativesTarget: 'natives',
    assetIndexId: '1.12',
    mainClass: MAIN,
    javaExe: path.join(__dirname, 'no-such-java.exe'),
    loaderGameArgs: [],
    loaderJvmArgs: [],
  };
  const instance = {
    id: '0123456789abcdef', maxMemoryMb: 2048, minMemoryMb: 512, ...instanceExtra,
  };
  const account = {
    name: 'Player', id: 'uuid', minecraftAccessToken: 'token', type: 'offline',
  };
  return buildArgs(prepared, instance, account, settings).fullArgs;
}

test('a version with logging gets Mojang\'s log4j config, before the main class', () => {
  const args = run(vanillaFixture({ logging: LOGGING }));
  const expected = `-Dlog4j.configurationFile=${path.join(paths.assetsDir(), 'log_configs', 'client-1.12.xml')}`;
  const at = args.indexOf(expected);
  assert.ok(at >= 0, `no logging argument in ${JSON.stringify(args)}`);
  assert.ok(at < args.indexOf(MAIN));
  assert.ok(args.indexOf('-Dlog4j2.formatMsgNoLookups=true') >= 0);
  assert.ok(args.indexOf('-Dlog4j2.formatMsgNoLookups=true') < args.indexOf(MAIN));
});

test('a version without logging starts without the argument', () => {
  const args = run(vanillaFixture());
  assert.ok(!args.some((a) => a.startsWith('-Dlog4j.configurationFile')));
  assert.ok(args.includes(MAIN));
});

test('logging with a file id that climbs out of the folder is ignored', () => {
  const bad = { client: { ...LOGGING.client, file: { ...LOGGING.client.file, id: '../../evil.xml' } } };
  const args = run(vanillaFixture({ logging: bad }));
  assert.ok(!args.some((a) => a.startsWith('-Dlog4j.configurationFile')));
});

test('extra JVM args: quotes keep a path with spaces in one piece', () => {
  assert.deepEqual(
    splitJvmArgs('-javaagent:"C:\\Program Files\\x\\a.jar"   -Xss2M\t-Dfoo=\'a b\'  '),
    ['-javaagent:C:\\Program Files\\x\\a.jar', '-Xss2M', '-Dfoo=a b'],
  );
  assert.deepEqual(splitJvmArgs(''), []);
  assert.deepEqual(splitJvmArgs(undefined), []);
  assert.deepEqual(splitJvmArgs('"C:\\Program Files\\j"'), ['C:\\Program Files\\j']);
});

test('extra JVM args from settings reach the command line split by any whitespace', () => {
  const args = run(vanillaFixture(), { javaArgs: '-XX:+UseG1GC\n-javaagent:"C:\\Program Files\\x\\a.jar"' });
  assert.ok(args.includes('-javaagent:C:\\Program Files\\x\\a.jar'));
  assert.ok(args.includes('-XX:+UseG1GC'));
  assert.ok(!args.includes(''));
});
