// Mojang's library/argument rules: the LAST matching rule decides, and no matching rule means "deny".
// A mistake here silently drops natives or adds the wrong OS's libraries to the classpath.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rulesAllow, currentOsName } = require('../../electron/mc/rules');

const os = currentOsName();
const otherOs = os === 'windows' ? 'osx' : 'windows';

test('no rules = allowed', () => {
  assert.equal(rulesAllow(undefined), true);
  assert.equal(rulesAllow([]), true);
});

test('rules but none match = denied', () => {
  assert.equal(rulesAllow([{ action: 'allow', os: { name: otherOs } }]), false);
});

test('allow everywhere, then disallow on this OS (lwjgl 2 on osx shape)', () => {
  const rules = [{ action: 'allow' }, { action: 'disallow', os: { name: os } }];
  assert.equal(rulesAllow(rules), false);
  const forOther = [{ action: 'allow' }, { action: 'disallow', os: { name: otherOs } }];
  assert.equal(rulesAllow(forOther), true);
});

test('the last matching rule wins, not the first', () => {
  const rules = [{ action: 'disallow' }, { action: 'allow', os: { name: os } }];
  assert.equal(rulesAllow(rules), true);
});

test('features: argument rules only apply when the feature is on', () => {
  const rules = [{ action: 'allow', features: { is_demo_user: true } }];
  assert.equal(rulesAllow(rules, {}), false);
  assert.equal(rulesAllow(rules, { is_demo_user: true }), true);
  const custom = [{ action: 'allow', features: { has_custom_resolution: true } }];
  assert.equal(rulesAllow(custom, { has_custom_resolution: true }), true);
  assert.equal(rulesAllow(custom, undefined), false);
});
