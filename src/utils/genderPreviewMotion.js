import { Quaternion, Vector3 } from 'three';

const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
const lerp = (a, b, t) => a + (b - a) * t;
const BLOCK = 16; // model pixels per Minecraft block
const clampMotion = (delta) => Math.min(0.75, Math.max(-0.75, delta / BLOCK));
const swingStrength = (angle) => Math.min(1, Math.max(0, (angle - 0.015) / 0.35));

export function createGenderPreviewMotion(player) {
  const { body, leftArm, rightArm } = player.skin;
  const makeSample = () => ({ chest: new Vector3(), heading: 0, left: new Quaternion(), right: new Quaternion() });
  let previous = makeSample();
  let current = makeSample();
  const next = makeSample();
  const tick = makeSample();
  const movement = { y: 0, x: 0, turn: 0, leftSwing: 0, rightSwing: 0 };

  return {
    sample(reset) {
      const buffer = previous;
      previous = current;
      current = buffer;
      // Follow the chest anchor even when the torso is bent or the whole player tips over.
      body.localToWorld(current.chest.set(0, 4, 2));
      current.heading = player.rotation.y + body.rotation.y;
      current.left.copy(leftArm.quaternion);
      current.right.copy(rightArm.quaternion);
      if (reset) {
        tick.chest.copy(current.chest);
        tick.heading = current.heading;
        tick.left.copy(current.left);
        tick.right.copy(current.right);
      }
    },
    atTick(fraction) {
      // Sample each 50 ms boundary between the two rendered poses. A slow frame
      // may cover several boundaries, and a fast one may cover none.
      next.chest.lerpVectors(previous.chest, current.chest, fraction);
      next.heading = lerp(previous.heading, previous.heading + wrapAngle(current.heading - previous.heading), fraction);
      next.left.slerpQuaternions(previous.left, current.left, fraction);
      next.right.slerpQuaternions(previous.right, current.right, fraction);
      movement.y = clampMotion(next.chest.y - tick.chest.y);
      movement.x = clampMotion((next.chest.x - tick.chest.x) * Math.cos(next.heading) - (next.chest.z - tick.chest.z) * Math.sin(next.heading));
      movement.turn = wrapAngle(next.heading - tick.heading);
      movement.leftSwing = swingStrength(tick.left.angleTo(next.left));
      movement.rightSwing = swingStrength(tick.right.angleTo(next.right));
      tick.chest.copy(next.chest);
      tick.heading = next.heading;
      tick.left.copy(next.left);
      tick.right.copy(next.right);
      return movement;
    },
  };
}
