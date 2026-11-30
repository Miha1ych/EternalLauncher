import assert from 'node:assert/strict';
import test from 'node:test';
import { PlayerObject } from 'skinview3d';
import { attachBreasts } from '../../src/utils/breasts.js';

const settings = {
  gender: 'female', bust_size: 0.6, breast_physics: true, breasts_uniboob: true,
  bounce_multiplier: 0.333, floppy_multiplier: 0.75,
};

function preview(t, options) {
  let now = 0;
  t.mock.method(globalThis.performance, 'now', () => now);
  const playerObject = new PlayerObject();
  const render = () => {};
  const viewer = { playerObject, render };
  const controller = attachBreasts(viewer, options);
  const mesh = playerObject.getObjectByName('eternal-breasts');
  function frame() {
    now += 25;
    viewer.render();
    return mesh.children[0];
  }
  return { controller, viewer, render, playerObject, mesh, frame };
}

// A preview can look correct in a still frame even when none of the animated
// changes reach the springs, or when they still run after physics is disabled.
test('animated movement drives the springs only with physics enabled', (t) => {
  const { controller, viewer, render, playerObject, mesh, frame } = preview(t);
  controller.update(settings);
  const standing = frame().position.clone();
  for (let i = 0; i < 6; i++) {
    playerObject.position.y = i;
    frame();
  }
  assert.ok(frame().position.y > standing.y + 0.03, 'jump drives vertical spring');

  const pivot = frame().children[0];
  playerObject.skin.body.rotation.y = 0.4;
  playerObject.skin.rightArm.rotation.x = -1;
  for (let i = 0; i < 4; i++) frame();
  assert.ok(Math.abs(pivot.rotation.y) > 0.002, 'turn drives rotation spring');
  assert.ok(Math.abs(frame().position.x - standing.x) > 0.02, 'swing drives lateral spring');

  controller.update({ ...settings, gender: 'other', breast_physics: false });
  const still = frame().position.clone();
  playerObject.position.y -= 8;
  playerObject.skin.body.rotation.y = -0.4;
  for (let i = 0; i < 8; i++) frame();
  assert.deepEqual(frame().position, still);
  assert.equal(frame().children[0].rotation.y, 0);

  controller.update({ ...settings, gender: 'male' });
  assert.equal(mesh.visible, false);
  controller.update(null);
  assert.equal(mesh.children.length, 0);
  controller.dispose();
  assert.equal(viewer.render, render);
  assert.equal(mesh.parent, null);
});

test('the settings preview still runs and lands its test jump', (t) => {
  let height = 0;
  const { controller, frame } = preview(t, { onHeight: (next) => { height = next; } });
  controller.update(settings);
  controller.jump();
  let peak = 0;
  for (let i = 0; i < 32; i++) {
    frame();
    peak = Math.max(peak, height);
  }
  assert.ok(peak > 0.5);
  assert.equal(height, 0);
});
