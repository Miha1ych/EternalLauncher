import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSkinFor } from '../../src/utils/defaultSkin.js';

test('adding starter skins to a library with imports does not select a vanilla preview', () => {
  const account = { id: 'test-account' };
  const vanilla = { vanilla: 'alex', dataUrl: 'alex.png' };
  const imported = { dataUrl: 'imported.png' };
  assert.equal(defaultSkinFor(account, [vanilla]), vanilla);
  assert.equal(defaultSkinFor(account, [imported, vanilla]), null);
});
