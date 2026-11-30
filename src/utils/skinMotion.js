export const lerp = (a, b, t) => a + (b - a) * t;
export const easeInOutSine = (t) => (1 - Math.cos(Math.PI * t)) / 2;

export function smoothStep(t, start, end) {
  return easeInOutSine(Math.min(Math.max((t - start) / (end - start), 0), 1));
}

export function reactionEnvelope(t, start, peak, release) {
  return smoothStep(t, start, peak) * (1 - smoothStep(t, release, 1));
}

function examineArm(play) {
  const left = Math.random() < 0.5;
  const arm = left ? 'leftArm' : 'rightArm';
  const side = left ? 1 : -1;
  play(2.3, ({ skin }, t) => {
    const glance = reactionEnvelope(t, 0, 0.23, 0.63);
    const lift = reactionEnvelope(t, 0.08, 0.36, 0.59);
    skin.head.rotation.y = side * 0.36 * glance;
    skin.head.rotation.x = 0.25 * glance;
    skin[arm].rotation.x = -1.15 * lift;
    skin[arm].rotation.z -= side * 0.18 * lift;
  });
}

function examineLeg(play) {
  const leg = Math.random() < 0.5 ? 'leftLeg' : 'rightLeg';
  play(2.35, ({ skin }, t) => {
    const bend = 0.17 * reactionEnvelope(t, 0.04, 0.32, 0.58);
    skin.body.rotation.x = bend;
    skin.head.rotation.x = bend + 0.36 * reactionEnvelope(t, 0, 0.24, 0.63);
    skin[leg].rotation.x = -0.33 * reactionEnvelope(t, 0.13, 0.43, 0.54);
  }, { bendAtWaist: true });
}

function dustOff(play) {
  play(1.9, ({ skin }, t) => {
    const lift = reactionEnvelope(t, 0, 0.25, 0.65);
    const leftStroke = Math.sin(smoothStep(t, 0.24, 0.72) * Math.PI * 4);
    const rightStroke = Math.sin(smoothStep(t, 0.29, 0.77) * Math.PI * 4);
    skin.leftArm.rotation.x = -(0.6 + 0.24 * leftStroke) * lift;
    skin.rightArm.rotation.x = -(0.56 + 0.24 * rightStroke) * lift;
    skin.leftArm.rotation.z -= 0.32 * lift;
    skin.rightArm.rotation.z += 0.30 * lift;
    skin.head.rotation.x = 0.23 * reactionEnvelope(t, 0.04, 0.3, 0.7);
  });
}

function lookAround(play) {
  const side = Math.random() < 0.5 ? 1 : -1;
  play(2.45, ({ skin }, t) => {
    const turn = smoothStep(t, 0, 0.25) - 1.7 * smoothStep(t, 0.33, 0.68) + 0.7 * smoothStep(t, 0.77, 1);
    skin.head.rotation.y = side * 0.65 * turn;
    skin.head.rotation.x = -0.09 * reactionEnvelope(t, 0, 0.28, 0.72);
  });
}

function wave(play) {
  play(2.1, ({ skin }, t) => {
    const raise = reactionEnvelope(t, 0, 0.26, 0.68);
    const swing = Math.sin(smoothStep(t, 0.21, 0.73) * Math.PI * 4);
    skin.rightArm.rotation.x = -2.35 * raise;
    skin.rightArm.rotation.z += (-0.48 + 0.22 * swing) * raise;
    skin.head.rotation.y = -0.14 * reactionEnvelope(t, 0.03, 0.35, 0.68);
  });
}

export const idleGestures = [examineArm, examineLeg, dustOff, lookAround, wave];

export function jumpTwice(play) {
  const duration = 1.35;
  play(duration, ({ skin }, t) => {
    const time = t * duration;
    const first = Math.min(Math.max((time - 0.19) / 0.36, 0), 1);
    const second = Math.min(Math.max((time - 0.67) / 0.39, 0), 1);
    // The first landing loads the next jump, and the second jump is slightly higher.
    const lift = 4 * (2.5 * first * (1 - first) + 2.75 * second * (1 - second));
    const brace = smoothStep(time, 0, 0.13) - smoothStep(time, 0.13, 0.25)
      + smoothStep(time, 0.53, 0.60) - smoothStep(time, 0.60, 0.72)
      + smoothStep(time, 1.04, 1.12) - smoothStep(time, 1.12, duration);
    const tuck = Math.sin(Math.PI * first) + Math.sin(Math.PI * second);
    skin.body.rotation.x = 0.13 * brace;
    skin.head.rotation.x = 0.11 * brace - 0.10 * tuck;
    skin.leftArm.rotation.x = 0.23 * brace - 0.50 * tuck;
    skin.rightArm.rotation.x = 0.18 * brace - 0.58 * tuck;
    skin.leftArm.rotation.z += 0.14 * tuck;
    skin.rightArm.rotation.z -= 0.17 * tuck;
    skin.leftLeg.rotation.x = -0.16 * tuck;
    skin.rightLeg.rotation.x = 0.10 * tuck;
    return lift;
  }, { bendAtWaist: true });
}
