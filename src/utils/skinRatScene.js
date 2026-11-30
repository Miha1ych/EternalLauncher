import {
  AnimationMixer, Euler, Group, LoadingManager, Mesh, MeshBasicMaterial,
  OctahedronGeometry, Quaternion, TextureLoader, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import ratAsset from '../assets/rat-scene/rat.glb?url&inline';
import catAsset from '../assets/rat-scene/cat.glb?url&inline';
import { lerp, smoothStep } from './skinMotion.js';

export const RAT_SCENE_DURATION = 5.05;
const STRIKE_START = 2;
const STRIKE_LENGTH = 0.53;
const STRIKE_COUNT = 3;
const STRIKE_END = STRIKE_START + STRIKE_LENGTH * STRIKE_COUNT;
const FLOOR = -14.3;
const CAT_SCALE = 7.1;
const TAIL_GRIP = new Vector3(-0.047, 0.36, 1.17);
const CAT_FORWARD = new Vector3(0, 0.13, -1).normalize();

let modelPromise;

export function loadRatSceneModels() {
  modelPromise ??= Promise.resolve().then(() => {
    const manager = new LoadingManager();
    // The packaged renderer allows inline PNGs in <img>. The default GLTF
    // bitmap loader would fetch the data URI, which the renderer CSP blocks.
    manager.addHandler(/^data:image\/png;/, new TextureLoader(manager));
    const loader = new GLTFLoader(manager);
    const parse = (asset) => loader.parseAsync(Uint8Array.from(atob(asset.split(',')[1]), (byte) => byte.charCodeAt(0)).buffer, '');
    return Promise.all([parse(ratAsset), parse(catAsset)]);
  }).catch((error) => { modelPromise = null; throw error; });
  return modelPromise;
}

function strikePhase(time) {
  if (time < STRIKE_START || time >= STRIKE_END) return 0;
  return ((time - STRIKE_START) % STRIKE_LENGTH) / STRIKE_LENGTH;
}

function pulse(t, start, peak, end) {
  return smoothStep(t, start, peak) * (1 - smoothStep(t, peak, end));
}

export function poseRatScene({ skin }, t) {
  const time = t * RAT_SCENE_DURATION;
  const fright = smoothStep(time, 0.26, 0.42) * (1 - smoothStep(time, 1.19, 1.46));
  const steps = Math.sin((time - 0.27) * Math.PI * 7);
  const pocket = pulse(time, 1.25, 1.47, 1.91);
  const reach = smoothStep(time, 1.22, 1.86) * (1 - smoothStep(time, 3.72, 4.38));
  const showCat = smoothStep(time, 1.5, 1.82) * (1 - smoothStep(time, 2.0, 2.22));
  const look = smoothStep(time, 0.18, 0.61) * (1 - smoothStep(time, 4.1, RAT_SCENE_DURATION));
  const phase = strikePhase(time);
  const windup = pulse(phase, 0, 0.31, 0.63);
  const downswing = pulse(phase, 0.31, 0.64, 1);
  skin.body.rotation.x = -0.09 * fright + 0.12 * reach + 0.18 * downswing;
  skin.body.rotation.y = -0.19 * reach - 0.22 * downswing + 0.13 * steps * fright;
  skin.head.rotation.x = 0.36 * look + 0.16 * downswing;
  skin.head.rotation.y = (0.43 - 0.84 * smoothStep(time, 0.42, 1.19)) * look;
  skin.head.rotation.z = 0.11 * steps * fright;
  skin.leftLeg.rotation.x = -0.44 * Math.max(0, steps) * fright;
  skin.rightLeg.rotation.x = -0.44 * Math.max(0, -steps) * fright;
  skin.leftArm.rotation.x = -0.76 * fright - 0.15 * reach;
  skin.leftArm.rotation.z += 0.29 * fright + 0.16 * downswing;
  skin.rightArm.rotation.x = -0.57 * fright - 0.50 * reach + 0.28 * pocket - 0.23 * showCat - 1.18 * windup + 0.68 * downswing;
  skin.rightArm.rotation.z += 0.36 * pocket - 0.27 * fright - 0.19 * reach - 0.19 * windup;
  return 0.67 * Math.abs(steps) * fright;
}

function catLegHinge(leg) {
  const paw = leg.children[0];
  paw.geometry.computeBoundingBox();
  const box = paw.geometry.boundingBox;
  const pivot = new Group();
  box.getCenter(pivot.position);
  pivot.position.y = box.max.y;
  pivot.position.add(paw.position);
  leg.add(pivot);
  pivot.attach(paw);
  return pivot;
}

export function makeRatScene(viewer, [ratModel, catModel], baseY) {
  const player = viewer.playerObject;
  const camera = viewer.camera;
  const stage = new Group();
  stage.name = 'rat-and-cat-scene';
  stage.position.copy(player.position);
  stage.position.y = baseY;
  const front = camera.getWorldDirection(new Vector3()).negate();
  // Run across the visible width, even after the user orbits the character.
  stage.rotation.y = Math.atan2(front.x, front.z) - player.parent.rotation.y;
  const restZoom = camera.zoom;
  const wideShot = Math.min(1, Math.max(0.68, camera.aspect / 0.63));
  const halfWidth = camera.position.distanceTo(viewer.controls.target)
    * Math.tan(camera.fov * Math.PI / 360) * camera.aspect / (restZoom * wideShot);
  const span = Math.min(13, Math.max(4.6, halfWidth - 2.2));
  const ratStop = -Math.min(6.2, span * 0.52);

  const rat = ratModel.scene.clone(true);
  rat.name = 'rat';
  rat.scale.setScalar(7.4);
  stage.add(rat);
  const mixer = new AnimationMixer(rat);
  const walk = mixer.clipAction(ratModel.animations.find((clip) => clip.name.endsWith('.walk'))).setEffectiveTimeScale(2.8).play();
  const idle = mixer.clipAction(ratModel.animations.find((clip) => clip.name.endsWith('.idle'))).play();

  const cat = new Group();
  cat.name = 'cat-held-by-tail';
  const catBody = catModel.scene.clone(true);
  catBody.scale.setScalar(CAT_SCALE);
  catBody.position.copy(TAIL_GRIP).multiplyScalar(-CAT_SCALE);
  cat.add(catBody);
  stage.add(cat);
  const legs = ['Front_Left', 'Back_Right', 'Front_Right', 'Back_Left'].map((name) => catLegHinge(catBody.getObjectByName(name)));

  const sparkGeometry = new OctahedronGeometry(0.36);
  const sparkMaterial = new MeshBasicMaterial({ color: 0xffd76a });
  const sparks = Array.from({ length: 5 }, () => new Mesh(sparkGeometry, sparkMaterial));
  stage.add(...sparks);
  const grip = new Vector3();
  const aim = new Vector3();
  const catGround = new Vector3();
  const hang = new Euler();
  const revealRotation = new Quaternion().setFromEuler(new Euler(-0.2, -2.05, 0.08));
  const strikeRotation = new Quaternion();
  const runningRotation = new Quaternion().setFromEuler(new Euler(0, -Math.PI / 2, 0));

  stage.visible = false;
  player.parent.add(stage);

  function setZoom(zoom) {
    if (camera.zoom === zoom) return;
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
  }

  return {
    frame(animatedPlayer, time) {
      stage.visible = true;
      const widen = smoothStep(time, 0, 0.28) * (1 - smoothStep(time, 4.36, RAT_SCENE_DURATION));
      setZoom(restZoom * lerp(1, wideShot, widen));
      const crossing = Math.min(time / 1.23, 1);
      const phase = strikePhase(time);
      const impact = pulse(phase, 0.59, 0.71, 0.99);
      const scatter = smoothStep(time, STRIKE_END + 0.02, 4.34);
      const travel = lerp(span + 5, ratStop, crossing);
      rat.visible = time < 4.34;
      rat.position.set(lerp(travel, -span - 6, scatter) - 0.65 * impact,
        FLOOR + 0.75 * impact + Math.abs(Math.sin(time * 23)) * 0.22 * (1 - smoothStep(time, 1.02, 1.25) + scatter), 3.4);
      rat.rotation.set(-0.34 * impact, Math.PI / 2 + 0.38 * impact, 0.23 * impact);
      const run = (1 - smoothStep(time, 1.03, 1.26)) + smoothStep(time, STRIKE_END, 3.78);
      walk.setEffectiveWeight(run);
      idle.setEffectiveWeight(1 - run);
      mixer.setTime(time);

      const draw = smoothStep(time, 1.42, 1.76);
      const letGo = smoothStep(time, 3.65, 4.13);
      const trot = smoothStep(time, 4.05, 4.93);
      cat.visible = draw > 0 && trot < 1;
      cat.scale.setScalar(Math.max(0.01, draw));
      // The grip on the cat's tail is the pivot. Sample the hand after the
      // character's pose and waist bend have both been applied.
      animatedPlayer.skin.rightArm.localToWorld(grip.set(-0.7, -9.55, 0.5));
      stage.worldToLocal(grip);
      catGround.set(lerp(ratStop, span + 11, trot), FLOOR + TAIL_GRIP.y * CAT_SCALE + 0.24 * Math.abs(Math.sin(time * 22)) * trot, 2.1);
      cat.position.lerpVectors(grip, catGround, letGo);
      const windup = pulse(phase, 0, 0.31, 0.63);
      const downswing = pulse(phase, 0.36, 0.65, 0.98);
      hang.set(-1.22 - 1.72 * windup, -0.18 - 0.72 * windup, 0.17 + 0.30 * windup);
      cat.quaternion.setFromEuler(hang);
      // Show the cat's face and side while it comes out of the pocket, then roll into the first swing.
      cat.quaternion.slerp(revealRotation, 1 - smoothStep(time, 2.0, 2.22));
      aim.copy(rat.position);
      aim.y += 0.8;
      aim.sub(grip).normalize();
      strikeRotation.setFromUnitVectors(CAT_FORWARD, aim);
      cat.quaternion.slerp(strikeRotation, downswing).slerp(runningRotation, letGo);
      const runLegs = Math.sin(time * 23) * 0.36 * smoothStep(time, 4.03, 4.23);
      for (const [index, leg] of legs.entries()) leg.rotation.x = index < 2 ? runLegs : -runLegs;

      for (const [index, spark] of sparks.entries()) {
        const angle = index * Math.PI * 2 / sparks.length;
        spark.visible = impact > 0;
        spark.position.set(rat.position.x + Math.cos(angle) * (0.7 + 1.45 * impact),
          rat.position.y + 1.7 + Math.sin(angle) * (0.5 + impact), 5.1);
        spark.scale.setScalar(impact);
        spark.rotation.z = angle + time * 6;
      }
    },
    dispose() {
      setZoom(restZoom);
      stage.removeFromParent();
      mixer.stopAllAction();
      mixer.uncacheRoot(rat);
      sparkGeometry.dispose();
      sparkMaterial.dispose();
    },
  };
}
