// The update announcement is the one thing between the internet and "run this .exe".
// These pin what is signed and what shapes are refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { signedMessage, compareVersions, validateManifest } = require('../../electron/mc/updateFormat');

const good = () => ({
  version: '0.2.0', file: 'Eternal-Launcher-Setup-0.2.0.exe', size: 85123456,
  sha256: 'a'.repeat(64), signature: 'sig',
});

test('compareVersions is numeric, not string order', () => {
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0'), 1);
});

test('a valid manifest passes', () => {
  assert.doesNotThrow(() => validateManifest(good()));
});

test('bad shapes are refused', () => {
  const cases = {
    version: ['', '1', '1.0.0-beta', '../1.0'],
    file: ['setup.msi', '../evil.exe', 'a b.exe', 'C:\\x.exe'],
    size: [0, -1, 1.5, '100', 2 * 1024 * 1024 * 1024],
    sha256: ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)],
    signature: ['', undefined],
  };
  for (const [field, values] of Object.entries(cases)) {
    for (const v of values) {
      const m = { ...good(), [field]: v };
      assert.throws(() => validateManifest(m), undefined, `${field}=${JSON.stringify(v)} should be refused`);
    }
  }
  assert.throws(() => validateManifest(null));
});

test('the signature covers version, file, size and sha256', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const m = good();
  const sig = crypto.sign(null, signedMessage(m), privateKey);
  assert.ok(crypto.verify(null, signedMessage(m), publicKey, sig));
  for (const [field, v] of [['version', '9.9.9'], ['file', 'Other.exe'], ['size', 1], ['sha256', 'b'.repeat(64)]]) {
    assert.equal(crypto.verify(null, signedMessage({ ...m, [field]: v }), publicKey, sig), false, `changing ${field} must break the signature`);
  }
});

test('fields cannot be shifted across the separator', () => {
  // "1.0\nx.exe" style ambiguity is blocked by validateManifest's patterns; the message must also differ.
  const a = signedMessage({ version: '1.0', file: 'a.exe', size: 12, sha256: 'c'.repeat(64) });
  const b = signedMessage({ version: '1.0', file: 'a.exe', size: 1, sha256: '2' + 'c'.repeat(63) });
  assert.notDeepEqual(a, b);
});
