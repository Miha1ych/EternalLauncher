// Реакции 3D-персонажа (skinview3d): мелкие «занятия» в простое и реакции на тык мышью.
// Общий код для страницы «Скины» и главного экрана «Игровой». belly: false — без удара по животу.
import { useEffect, useRef } from 'react';
import {
  Box3, Raycaster, Vector2, Vector3,
} from 'three';
import { parseEmote, makeEmoteAnimation } from './emotes.js';
import { easeInOutSine, idleGestures, jumpTwice, lerp, reactionEnvelope, smoothStep } from './skinMotion.js';

// Эмоции в формате Emotecraft (src/assets/emotes: руки за спиной, пожимает плечами, кивает, мотает головой, руки в стороны). Файлы
// подгружаются лениво, когда выпадает их очередь, и в основной бандл не входят.
const EMOTE_FILES = import.meta.glob('../assets/emotes/*.json');
const EMOTE_NAMES = ['hands-behind', 'shrug', 'yes', 'no', 'holding-hands'];
const emoteCache = new Map();
async function loadEmote(name) {
  if (emoteCache.has(name)) return emoteCache.get(name);
  const load = EMOTE_FILES[`../assets/emotes/${name}.json`];
  if (!load) return null;
  const parsed = parseEmote((await load()).default);
  emoteCache.set(name, parsed);
  return parsed;
}

// Every joint name the reaction/idle-fidget animations below touch — used to
// snapshot and to reset a pose (otherwise the model would freeze mid-pose
// when one animation ends or gets interrupted).
const REACTION_JOINTS = [
  ['body', 'x'], ['body', 'y'],
  ['head', 'x'], ['head', 'y'], ['head', 'z'],
  ['leftArm', 'x'], ['leftArm', 'z'],
  ['rightArm', 'x'], ['rightArm', 'z'],
  ['leftLeg', 'x'], ['rightLeg', 'x'],
];

function snapshotPose(player) {
  const pose = {};
  for (const [part, axis] of REACTION_JOINTS) pose[`${part}.${axis}`] = player.skin[part].rotation[axis];
  return pose;
}

function resetReactionPose(player, keepIdleArms = false) {
  for (const [part, axis] of REACTION_JOINTS) {
    if (keepIdleArms && axis === 'z' && part.endsWith('Arm')) continue;
    player.skin[part].rotation[axis] = 0;
  }
}

function clickedSkinPart(raycaster, player) {
  for (const { object } of raycaster.intersectObject(player, true)) {
    let part = null;
    let node = object;
    while (node !== player && node?.visible) {
      if (node.parent === player.skin) part = node;
      node = node.parent;
    }
    if (node === player) return part ?? player;
  }
  return null;
}

// A hump that's 0 at t=0 and t=1 and eases smoothly through the middle —
// used for the panic gesture while the head is in the air.
const smoothHump = (t) => easeInOutSine(Math.sin(Math.PI * Math.min(Math.max(t, 0), 1)));

function captureWaistPose(player) {
  const { skin, cape } = player;
  const waistY = (skin.leftLeg.position.y + skin.rightLeg.position.y) / 2;
  // skinview3d keeps these parts side by side in the scene graph. Move their
  // pivots together so the shoulders and cape follow the torso around the hips.
  const parts = [skin.body, skin.head, skin.leftArm, skin.rightArm, cape];
  const rest = parts.map((part) => ({
    part,
    y: part.position.y,
    z: part.position.z,
    height: part.position.y - waistY - (part === cape ? skin.position.y : 0),
  }));
  return {
    angle: 0,
    apply(angle) {
      const sin = Math.sin(angle);
      const cos = Math.cos(angle);
      for (const { part, y, z, height } of rest) {
        part.position.y = y + height * (cos - 1) - z * sin;
        part.position.z = z * cos + height * sin;
      }
      this.angle = angle;
    },
  };
}

export function useSkinReactions(viewerRef, canvasRef, { belly = true, idleJump = false } = {}) {
  const reactionIdRef = useRef(null);
  const fallingRef = useRef(false);
  const bodyClicksRef = useRef(0);
  const lastBodyClickRef = useRef(0);
  const headClicksRef = useRef(0);
  const lastHeadClickRef = useRef(0);
  const emoteRef = useRef(null); // the emote that is playing now ({ fn, id }), if any
  const waistPoseRef = useRef(null);
  const bodyLiftRef = useRef(null);
  const legStreakRef = useRef({ count: 0, last: 0 });
  const ratSceneRef = useRef(null);

    function releaseWaistPose() {
      waistPoseRef.current?.apply(0);
      waistPoseRef.current = null;
    }

    function applyBodyLift(player, height) {
      if (height === 0 && !bodyLiftRef.current) return;
      const lift = bodyLiftRef.current ??= { player, restY: player.position.y, height: 0 };
      lift.player.position.y = lift.restY + height;
      lift.height = height;
      if (height === 0) bodyLiftRef.current = null;
    }

    // An emote that is cut short (a poke, another reaction): the parts go back to where they were before it began.
    function cancelEmote() {
      const cur = emoteRef.current;
      emoteRef.current = null;
      const viewer = viewerRef.current;
      if (cur && viewer) cur.fn.cancel(viewer.playerObject);
    }

    // Plays one of the Emotecraft emotes once (a looping one goes round twice when it is short), then eases back to rest.
    async function playEmote(name) {
      const viewer = viewerRef.current;
      const emote = await loadEmote(name).catch(() => null);
      if (!emote || !viewer || viewer !== viewerRef.current || reactionIdRef.current != null || fallingRef.current || ratSceneRef.current) return;
      const anim = viewer.animation;
      const fn = makeEmoteAnimation(emote, {
        loops: emote.loop && emote.seconds < 4 ? 2 : 1,
        onDone: () => {
          anim.removeAnimation(id);
          if (reactionIdRef.current === id) reactionIdRef.current = null;
          emoteRef.current = null;
        },
      });
      const id = anim.addAnimation(fn);
      reactionIdRef.current = id;
      emoteRef.current = { fn, id };
    }

    // Plays a short one-off pose layered on top of the idle animation, then
    // eases the joints back to rest. A new click blends smoothly out of
    // whatever reaction is currently playing instead of snapping to it —
    // the first `blendIn` seconds crossfade from the interrupted pose into
    // the new one.
    function playReaction(duration, poseFn, { blendIn = 0.35, bendAtWaist = false, afterPose, onDone } = {}) {
      const viewer = viewerRef.current;
      if (!viewer) return;
      const anim = viewer.animation;
      const startPose = snapshotPose(viewer.playerObject);
      cancelEmote();
      if (reactionIdRef.current != null) anim.removeAnimation(reactionIdRef.current);
      if (bendAtWaist) waistPoseRef.current ??= captureWaistPose(viewer.playerObject);
      const startBend = waistPoseRef.current?.angle ?? 0;
      const startLift = bodyLiftRef.current?.height ?? 0;

      const id = anim.addAnimation((player, progress) => {
        // IdleAnimation has already set the arm rolls for this frame. Start
        // the other joints at rest so an interrupted gesture cannot stick.
        resetReactionPose(player, true);
        if (progress >= duration) {
          releaseWaistPose();
          applyBodyLift(player, 0);
          anim.removeAnimation(id);
          reactionIdRef.current = null;
          onDone?.();
          return;
        }
        const blend = smoothStep(progress, 0, blendIn);
        const height = poseFn(player, progress / duration) ?? 0;
        // If a click cuts a jump short, finish coming down while the new gesture starts.
        applyBodyLift(player, height + startLift * (1 - smoothStep(progress, 0, 0.24)));
        if (waistPoseRef.current) {
          const bend = bendAtWaist ? player.skin.body.rotation.x : 0;
          waistPoseRef.current.apply(lerp(startBend, bend, blend));
          if (!bendAtWaist && blend === 1) releaseWaistPose();
        }
        if (blend < 1) {
          for (const [part, axis] of REACTION_JOINTS) {
            const key = `${part}.${axis}`;
            player.skin[part].rotation[axis] = lerp(startPose[key], player.skin[part].rotation[axis], blend);
          }
        }
        afterPose?.(player, progress);
      });
      reactionIdRef.current = id;
    }

    async function startRatScene(viewer) {
      const request = {};
      ratSceneRef.current = request;
      try {
        const { loadRatSceneModels, makeRatScene, poseRatScene, RAT_SCENE_DURATION } = await import('./skinRatScene.js');
        const models = await loadRatSceneModels();
        if (ratSceneRef.current !== request || viewerRef.current !== viewer) return;
        const baseY = bodyLiftRef.current?.restY ?? viewer.playerObject.position.y;
        const scene = makeRatScene(viewer, models, baseY);
        request.dispose = scene.dispose;
        playReaction(RAT_SCENE_DURATION, poseRatScene, {
          bendAtWaist: true,
          blendIn: 0.18,
          afterPose: scene.frame,
          onDone: () => {
            scene.dispose();
            ratSceneRef.current = null;
          },
        });
      } catch (error) {
        request.dispose?.();
        if (ratSceneRef.current === request) ratSceneRef.current = null;
        console.warn('Не удалось запустить сцену с крысой и котом.', error);
      }
    }

    // Poking the head rattles the whole character instead of a gentle pat —
    // the harder/more often it's poked in a row, the stronger the shake.
    function shakeHead(level = 1) {
      playReaction(0.7, ({ skin }, t) => {
        const snap = Math.sin(t * Math.PI * 6) * reactionEnvelope(t, 0, 0.08, 0.13);
        const follow = Math.sin(t * Math.PI * 5) * reactionEnvelope(t, 0.07, 0.2, 0.32);
        skin.head.rotation.y = 0.27 * level * snap;
        skin.head.rotation.x = -0.13 * level * reactionEnvelope(t, 0, 0.12, 0.22);
        skin.head.rotation.z = 0.12 * level * follow;
        skin.body.rotation.y = 0.065 * level * follow;
        skin.leftArm.rotation.x = 0.1 * level * follow;
        skin.rightArm.rotation.x = -0.1 * level * follow;
      }, { blendIn: 0.06 });
    }

    // Tenth poke in a row: the head pops off, flies out of the frame spinning,
    // the headless body panics for a moment, then a new head pops back on.
    function headOff() {
      const viewer = viewerRef.current;
      if (!viewer || fallingRef.current) return;
      const anim = viewer.animation;
      const head = viewer.playerObject.skin.head;

      cancelEmote();
      if (reactionIdRef.current != null) {
        anim.removeAnimation(reactionIdRef.current);
        reactionIdRef.current = null;
      }
      resetReactionPose(viewer.playerObject);
      releaseWaistPose();
      applyBodyLift(viewer.playerObject, 0);
      fallingRef.current = true;

      const pos0 = head.position.clone();
      const rot0 = head.rotation.clone();
      const scale0 = head.scale.clone();
      const dir = Math.random() < 0.5 ? 1 : -1;
      const TOTAL = 3.5;
      const easeOutBack = (t) => {
        const c1 = 1.70158;
        const c3 = c1 + 1;
        return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
      };

      const id = anim.addAnimation((player, s) => {
        // Start the arc at the neck, then build sideways speed as the head spins clear.
        if (s < 1.45) {
          const t = s / 1.45;
          head.position.set(pos0.x + dir * 90 * t * t, pos0.y + 42 * t - 33 * t * t, pos0.z);
          head.rotation.z = rot0.z + dir * 14 * t;
          head.rotation.x = rot0.x + 5 * t;
        } else if (s < 2.5) {
          head.visible = false;
        } else {
          const t = Math.min((s - 2.5) / 0.7, 1);
          head.visible = true;
          head.position.copy(pos0);
          head.rotation.copy(rot0);
          head.scale.setScalar(Math.max(easeOutBack(t), 0.001));
        }

        // Body: arms flail up and the torso jitters while the head is gone.
        const env = smoothHump((s - 0.3) / 2.1);
        player.skin.leftArm.rotation.x = -1.8 * env + 0.5 * Math.sin(s * 22) * env;
        player.skin.rightArm.rotation.x = -1.8 * env - 0.5 * Math.sin(s * 22 + 1) * env;
        player.skin.leftArm.rotation.z += 0.4 * env;
        player.skin.rightArm.rotation.z -= 0.4 * env;
        player.skin.body.rotation.y = 0.15 * Math.sin(s * 16) * env;

        if (s >= TOTAL) {
          head.visible = true;
          head.position.copy(pos0);
          head.rotation.copy(rot0);
          head.scale.copy(scale0);
          resetReactionPose(player, true);
          anim.removeAnimation(id);
          fallingRef.current = false;
        }
      });
    }

    function punchBelly() {
      playReaction(1.1, ({ skin }, t) => {
        // The torso takes the impact first. The head and hands follow, then
        // relax at slightly different times to give the recovery some weight.
        const bend = 0.43 * reactionEnvelope(t, 0, 0.19, 0.28);
        const headDip = reactionEnvelope(t, 0.035, 0.26, 0.4);
        const leftClutch = reactionEnvelope(t, 0.055, 0.32, 0.48);
        const rightClutch = reactionEnvelope(t, 0.025, 0.26, 0.42);
        skin.body.rotation.x = bend;
        skin.head.rotation.x = bend + 0.16 * headDip;
        skin.head.rotation.z = 0.045 * headDip;
        skin.leftArm.rotation.x = bend - 0.48 * leftClutch;
        skin.leftArm.rotation.z = lerp(skin.leftArm.rotation.z, -0.38, leftClutch);
        skin.rightArm.rotation.x = bend - 0.56 * rightClutch;
        skin.rightArm.rotation.z = lerp(skin.rightArm.rotation.z, 0.46, rightClutch);
      }, { blendIn: 0.07, bendAtWaist: true });
    }

    // Poked fifteen times in a row: the character loses their balance, falls onto
    // their side, lies there a moment, then gets back up and shakes it off.
    // Rotates the whole model around its own center (so it stays inside the
    // canvas while lying down) and lowers it so it lands on the same "floor"
    // it was standing on.
    function fallDown() {
      const viewer = viewerRef.current;
      if (!viewer || fallingRef.current) return;
      const anim = viewer.animation;
      const root = viewer.playerObject;

      cancelEmote();
      if (reactionIdRef.current != null) {
        anim.removeAnimation(reactionIdRef.current);
        reactionIdRef.current = null;
      }
      resetReactionPose(root);
      releaseWaistPose();
      applyBodyLift(root, 0);
      fallingRef.current = true;

      const pos0 = root.position.clone();
      const box = new Box3().setFromObject(root);
      const height = box.max.y - box.min.y;
      const halfWidth = 6; // half of the model's side-on thickness when lying down
      const center = new Vector3(pos0.x, (box.max.y + box.min.y) / 2, pos0.z);
      const zAxis = new Vector3(0, 0, 1);
      const dir = Math.random() < 0.5 ? 1 : -1;
      const TOTAL = 4.6;

      // Body tilt in degrees over time (before choosing a side).
      const tiltAt = (s) => {
        if (s < 0.7) return 6 * Math.sin(s * 14) * Math.sin((Math.PI * s) / 0.7); // wobbling
        if (s < 1.2) { const t = (s - 0.7) / 0.5; return 90 * t * t; } // toppling, speeding up
        if (s < 1.5) return 90 - 5 * smoothHump((s - 1.2) / 0.3); // small bounce
        return 90 * (1 - smoothStep(s, 2.7, 4.1));
      };
      const armsOutAt = (s) => {
        return smoothStep(s, 0.58, 1.2) * (1 - smoothStep(s, 2.7, 4.1));
      };

      const id = anim.addAnimation((player, progress) => {
        const s = Math.min(progress, TOTAL);
        const th = (tiltAt(s) * dir * Math.PI) / 180;

        player.rotation.z = th;
        const p = center.clone().add(pos0.clone().sub(center).applyAxisAngle(zAxis, th));
        const extent = Math.abs(Math.cos(th)) * (height / 2) + Math.abs(Math.sin(th)) * halfWidth;
        p.y -= height / 2 - extent;
        player.position.copy(p);

        // Limbs: flailing while losing balance, spread out on the ground,
        // pushing off while getting up, then a head shake at the end.
        const flail = smoothHump(s / 0.83);
        const armsOut = armsOutAt(s);
        const push = smoothHump((s - 2.7) / 1.4);
        player.skin.leftArm.rotation.x = Math.sin(s * 20) * 1.3 * flail - 0.9 * push;
        player.skin.rightArm.rotation.x = -Math.sin(s * 20) * 1.3 * flail - 0.9 * push;
        player.skin.leftArm.rotation.z += 0.9 * armsOut + 0.5 * flail;
        player.skin.rightArm.rotation.z -= 0.9 * armsOut + 0.5 * flail;
        player.skin.leftLeg.rotation.x = 0.35 * push;
        player.skin.rightLeg.rotation.x = -0.35 * push;
        player.skin.head.rotation.y = 0.24 * Math.sin((s - 4.02) * 17) * smoothHump((s - 4.02) / 0.58);

        if (progress >= TOTAL) {
          player.rotation.z = 0;
          player.position.copy(pos0);
          resetReactionPose(player, true);
          anim.removeAnimation(id);
          fallingRef.current = false;
        }
      });
    }

    function handleViewerClick(e) {
      const viewer = viewerRef.current;
      const canvas = canvasRef.current;
      if (!viewer || !canvas || !viewer.playerObject.skin.visible || fallingRef.current || ratSceneRef.current) return;
      const rect = canvas.getBoundingClientRect();
      const mouse = new Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = new Raycaster();
      raycaster.setFromCamera(mouse, viewer.camera);
      const now = performance.now();
      const skin = viewer.playerObject.skin;
      const part = clickedSkinPart(raycaster, viewer.playerObject);
      const legs = legStreakRef.current;
      if (part === skin.leftLeg || part === skin.rightLeg) {
        legs.count = now - legs.last > 2500 ? 1 : legs.count + 1;
        legs.last = now;
        if (legs.count === 3) {
          legs.count = 0;
          startRatScene(viewer);
        }
        return;
      }
      legs.count = 0;
      if (!part) return;

      // Head: rattles the character; ten pokes in a row (each within 2.5s of
      // the previous) and the head comes off.
      if (part === skin.head) {
        const streak = now - lastHeadClickRef.current > 2500 ? 1 : headClicksRef.current + 1;
        lastHeadClickRef.current = now;
        if (streak >= 10) {
          headClicksRef.current = 0;
          headOff();
          return;
        }
        headClicksRef.current = streak;
        shakeHead(0.7 + streak * 0.12);
        return;
      }

      // Anything else: fifteen pokes in a row (each within 2.5s of the
      // previous) and the character topples over; the earlier ones get the
      // usual belly-punch reaction.
      const bodyStreak = now - lastBodyClickRef.current > 2500 ? 1 : bodyClicksRef.current + 1;
      lastBodyClickRef.current = now;
      if (bodyStreak >= 15) {
        bodyClicksRef.current = 0;
        fallDown();
        return;
      }
      bodyClicksRef.current = bodyStreak;
      if (belly && part === skin.body) punchBelly();
    }

    useEffect(() => {
      let timeoutId;
      const fidgets = idleGestures.map((gesture) => () => gesture(playReaction));
      if (idleJump) fidgets.push(() => jumpTwice(playReaction));
      fidgets.push(...EMOTE_NAMES.map((n) => () => playEmote(n)));
      let last = -1;
      function scheduleNext(first = false) {
        // First one shortly after opening the page, then every ~4-8s.
        const delay = first ? 2000 : 4000 + Math.random() * 4000;
        timeoutId = setTimeout(() => {
          if (viewerRef.current?.playerObject.skin.visible && reactionIdRef.current == null && !fallingRef.current && !ratSceneRef.current) {
            // Never the same fidget twice in a row.
            let idx = Math.floor(Math.random() * (last < 0 ? fidgets.length : fidgets.length - 1));
            if (last >= 0 && idx >= last) idx++;
            last = idx;
            fidgets[idx]();
          }
          scheduleNext();
        }, delay);
      }
      scheduleNext(true);
      return () => {
        clearTimeout(timeoutId);
        ratSceneRef.current?.dispose?.();
        ratSceneRef.current = null;
        cancelEmote();
        releaseWaistPose();
        applyBodyLift(viewerRef.current?.playerObject, 0);
      };
    }, []);

  return { handleViewerClick };
}
