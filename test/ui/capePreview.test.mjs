import test from 'node:test';
import assert from 'node:assert/strict';
import { previewCape } from '../../src/utils/useCapePreview.js';

test('a selected Eternal cape prevents loading the Mojang texture while the catalog is pending', () => {
  const drawn = [];
  const viewer = { loadCape: (image) => drawn.push(image) };
  previewCape(viewer, 'eternal', undefined, 'mojang.png', () => {
    assert.fail('the Mojang cape must not be requested');
  });
  assert.deepEqual(drawn, [null]);
});

test('a slow Mojang texture cannot overwrite a newer Eternal cape', async () => {
  const drawn = [];
  const viewer = { loadCape: (image) => drawn.push(image) };
  const mojangImage = { src: 'mojang.png' };
  const eternalImage = { src: 'eternal.png' };
  let finishMojang;
  const mojang = new Promise((resolve) => { finishMojang = resolve; });
  const eternal = Promise.resolve(eternalImage);
  const readImage = (url) => (url === 'mojang.png' ? mojang : eternal);

  const cancelMojang = previewCape(viewer, null, undefined, 'mojang.png', readImage);
  cancelMojang();
  previewCape(viewer, 'eternal', 'eternal.png', 'mojang.png', readImage);

  await eternal;
  finishMojang(mojangImage);
  await mojang;
  assert.deepEqual(drawn, [null, null, eternalImage]);

  previewCape(viewer, null, undefined, 'mojang.png', readImage);
  await mojang;
  assert.deepEqual(drawn.slice(-2), [null, mojangImage]);
});
