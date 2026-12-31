import * as THREE from 'three';
import { shape } from './batch.js';
import { TILE_R, TILE_PITCH } from './base.js';

// A "keeper" — one soft, rounded character per service.
// Built from primitives so there is no model pipeline to maintain.

const TAU = Math.PI * 2;

// Overall keeper size. 1.0 was the original; they read too small next to the
// hexes, so everything is scaled from one knob.
export const KEEPER_SCALE = 1.45;

// --- Roaming ---------------------------------------------------------------
// Keepers wander the whole base but are drawn back toward their home plot, so
// the map still reads as "this keeper belongs to that service".
// Roam bounds are derived from the tile layout so they stay correct if the
// board is resized. Keepers may walk over anything, but they aim for points
// on the tiles rather than the middle of the central dome.
const COS30 = Math.cos(Math.PI / 6);
export const HUB_CLEAR = TILE_R * COS30 + 0.55;      // clear the centre tile
export const ROAM_RADIUS = TILE_PITCH + TILE_R * COS30 - 0.55;  // stay on the board
export const HOME_BIAS = 0.6;       // 0 = free roam, 1 = never leaves home
// Conversation spacing. Keepers notice each other within CHAT_NOTICE, then
// walk to CHAT_DISTANCE apart before talking, so they neither overlap nor
// shout across the base.
const CHAT_NOTICE = 3.4;            // close enough to strike up a conversation
export const CHAT_DISTANCE = 1.9;   // the spacing they settle into

// ---------------------------------------------------------------------------
// Panic.
//
// Host health raises the whole cast's urgency. A yellow dome speeds them up;
// a red one sends them running with their arms over their heads, too alarmed
// to stop and talk.
// ---------------------------------------------------------------------------
// Panic wave, shaped like the talking gesture but much larger. RAISE is the
// baseline the arms hold; SWING is how far they oscillate around it.
const PANIC_ARM_RAISE = THREE.MathUtils.degToRad(90);   // straight up
const PANIC_ARM_SWING = THREE.MathUtils.degToRad(38);

export const PANIC = {
  OK:   { speed: 1.0, wave: false, chat: true  },
  WARN: { speed: 1.5, wave: false, chat: true  },
  CRIT: { speed: 2.0, wave: true,  chat: false },
};

let panic = PANIC.OK;

// Called from main.js each frame with the current host health level.
export function setPanicLevel(level) {
  panic = PANIC[level] ?? PANIC.OK;
}

export function getPanic() {
  return panic;
}
const CHAT_TOLERANCE = 0.18;        // how precisely they hold that spacing
const CHAT_MIN = 4, CHAT_MAX = 9;   // seconds a conversation lasts
const CHAT_COOLDOWN = 6;            // seconds before a keeper will chat again

export function createKeeper(service) {
  const group = new THREE.Group();
  // `rig` holds everything that tips over when the keeper falls, so the
  // group's own position stays a clean ground-plane coordinate.
  const rig = new THREE.Group();
  group.add(rig);

  const accent = new THREE.Color(service.color);

  // Grey EVA suit. The service colour is carried by the gear instead — the
  // backpack, chest pack and collar — so the keeper still reads as belonging
  // to its pad without the whole body being tinted.
  const suitMat = new THREE.MeshStandardMaterial({
    color: 0xb9bec9, roughness: 0.62, metalness: 0.04,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: accent, roughness: 0.5, metalness: 0.15,
  });

  const body = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.32, 0.34, 6, 18), suitMat);
  body.position.y = 0.52;
  body.castShadow = true;
  rig.add(body);

  // Helmet: a clear bubble over an inner head.
  const head = new THREE.Mesh(shape(THREE.SphereGeometry, 0.265, 24, 18), suitMat);
  head.position.y = 1.06;
  head.castShadow = true;
  rig.add(head);

  const helmet = new THREE.Mesh(
    shape(THREE.SphereGeometry, 0.315, 26, 20),
    new THREE.MeshStandardMaterial({
      color: 0xdfe8f5, transparent: true, opacity: 0.24,
      roughness: 0.06, metalness: 0.1,
    })
  );
  helmet.position.y = 1.07;
  rig.add(helmet);

  // Collar ring joining helmet to suit.
  const collar = new THREE.Mesh(shape(THREE.TorusGeometry, 0.27, 0.075, 10, 26), trimMat);
  collar.position.y = 0.83;
  collar.rotation.x = Math.PI / 2;
  rig.add(collar);

  // Chest control panel.
  const chest = new THREE.Mesh(shape(THREE.BoxGeometry, 0.28, 0.2, 0.1), trimMat);
  chest.position.set(0, 0.6, 0.29);
  chest.castShadow = true;
  rig.add(chest);

  // Arms hang from shoulder pivots, so gestures rotate about the shoulder
  // rather than sliding the whole limb.
  const arms = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.3, 0.74, 0);
    const arm = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.083, 0.3, 5, 12), suitMat);
    arm.position.y = -0.19;          // hang below the pivot
    arm.castShadow = true;
    pivot.add(arm);
    pivot.rotation.z = side * 0.3;   // resting splay
    pivot.userData.rest = side * 0.3;
    pivot.userData.side = side;
    rig.add(pivot);
    arms.push(pivot);
  }

  // Two eyes, so state can be read from the face at a glance.
  const eyeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0xdff1ff, emissiveIntensity: 0.9, roughness: 0.3,
  });
  const eyes = [];
  for (const dx of [-0.088, 0.088]) {
    const eye = new THREE.Mesh(shape(THREE.SphereGeometry, 0.048, 14, 12), eyeMat.clone());
    eye.position.set(dx, 1.1, 0.235);
    rig.add(eye);
    eyes.push(eye);
  }

  // Antenna with a status bulb — the part that changes color with state.
  const stalkMat = new THREE.MeshStandardMaterial({ color: 0x2c313c, roughness: 0.6 });
  const stalk = new THREE.Mesh(shape(THREE.CylinderGeometry, 0.018, 0.018, 0.3, 8), stalkMat);
  stalk.position.y = 1.46;
  rig.add(stalk);

  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2, roughness: 0.2,
  });
  const bulb = new THREE.Mesh(shape(THREE.SphereGeometry, 0.062, 16, 12), bulbMat);
  bulb.position.y = 1.64;
  rig.add(bulb);

  // PLSS life-support backpack.
  const pack = new THREE.Mesh(
    shape(THREE.BoxGeometry, 0.38, 0.46, 0.2),
    new THREE.MeshStandardMaterial({ color: accent, roughness: 0.68 })
  );
  pack.position.set(0, 0.6, -0.32);
  pack.castShadow = true;
  rig.add(pack);

  // Feet, animated as a simple two-beat waddle.
  const feet = [];
  for (const dx of [-0.17, 0.17]) {
    const foot = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.13, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0x8b909b, roughness: 0.75 })
    );
    foot.scale.set(1, 0.66, 1.32);
    foot.position.set(dx, 0.12, 0.02);
    foot.castShadow = true;
    rig.add(foot);
    feet.push(foot);
  }

  // Alert marker: a red "!" that appears above a keeper that has gone down,
  // so a fallen one is easy to spot from across the base. Sits on `group`
  // rather than `rig`, so it stays upright when the keeper topples over.
  const alertMat = new THREE.MeshStandardMaterial({
    color: 0x8f1414, emissive: 0xb01818, emissiveIntensity: 1.1, roughness: 0.45,
  });
  const alert = new THREE.Group();
  const alertBar = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.17, 0.58, 6, 12), alertMat);
  alertBar.position.y = 0.46;
  alertBar.castShadow = true;
  alert.add(alertBar);
  const alertDot = new THREE.Mesh(shape(THREE.SphereGeometry, 0.195, 14, 12), alertMat);
  alertDot.position.y = -0.1;
  alert.add(alertDot);
  alert.position.y = 2.7;
  alert.visible = false;
  group.add(alert);

  // Scale the whole keeper up — reads better against the base at this size.
  rig.scale.setScalar(KEEPER_SCALE);

  group.userData = {
    service, rig, body, head, eyes, bulb, feet, arms, alert,
    fall: 0,          // 0 = upright, 1 = fully collapsed
    phase: Math.random() * TAU,
    // Wander target within the character's home plot.
    target: null,
    speed: 0.95 + Math.random() * 0.4,
  };
  return group;
}

// Per-state visual + behavioral tuning. This is the heart of the "aliveness".
export const BEHAVIOR = {
  RUNNING:  { bulb: 0x5bc98a, bob: 0.055, wander: true,  eye: 1.0,  slump: 0,    fallen: false },
  DEGRADED: { bulb: 0xe0a13a, bob: 0.028, wander: true,  eye: 0.55, slump: 0.1,  fallen: false },
  // Down and offline keepers lie on the ground.
  DOWN:     { bulb: 0xe05f5f, bob: 0.012, wander: false, eye: 0.18, slump: 0.26, fallen: true },
  OFFLINE:  { bulb: 0x4b5563, bob: 0.0,   wander: false, eye: 0.05, slump: 0.34, fallen: true },
};

export function updateKeeper(keeper, t, dt, plot) {
  const d = keeper.userData;
  const b = BEHAVIOR[d.service.state] ?? BEHAVIOR.OFFLINE;



  // Ease toward fallen/upright. Collapsing is quicker than standing back up.
  const want = b.fallen ? 1 : 0;
  const rate = want > d.fall ? 2.2 : 1.5;
  d.fall += Math.sign(want - d.fall) * Math.min(Math.abs(want - d.fall), rate * dt);
  const f = d.fall < 0.5                    // ease-out on the way down
    ? 2 * d.fall * d.fall
    : 1 - Math.pow(-2 * d.fall + 2, 2) / 2;

  // Status bulb.
  d.bulb.material.color.setHex(b.bulb);
  d.bulb.material.emissive.setHex(b.bulb);
  // Down/degraded characters pulse; healthy ones glow steadily.
  const pulse = d.service.state === 'DOWN' ? 0.6 + Math.abs(Math.sin(t * 2.2)) * 1.6
              : d.service.state === 'DEGRADED' ? 1.1 + Math.sin(t * 3.4) * 0.5
              : 1.7;
  d.bulb.material.emissiveIntensity = b.bulb === 0x4b5563 ? 0.12 : pulse;

  // Eyes dim as health degrades — the clearest at-a-glance signal.
  for (const eye of d.eyes) eye.material.emissiveIntensity = b.eye;

  // Alert marker: visible once the keeper is down, bobbing and pulsing so it
  // catches the eye. Kept upright and camera-agnostic on the outer group.
  d.alert.visible = b.fallen && d.fall > 0.35;
  if (d.alert.visible) {
    d.alert.position.y = 2.6 + Math.sin(t * 2.4 + d.phase) * 0.14;
    d.alert.rotation.y = t * 1.1;
    const glow = 0.8 + Math.abs(Math.sin(t * 3)) * 0.9;
    d.alert.children[0].material.emissiveIntensity = glow;
  }

  // Tip over, pivoting about the feet. Rotating about the rig origin (ground
  // level) already lays the body down along +z, so the only correction needed
  // is a small lift that keeps the fallen silhouette resting ON the surface
  // rather than intersecting it. Dropping here is what buried the keeper.
  d.rig.rotation.x = f * (Math.PI / 2) * 0.92;
  d.rig.position.y = f * 0.3;
  d.rig.position.z = f * 0.12;

  // Idle bob + a forward slump for unhappy characters. Both fade as it falls.
  const bob = Math.sin(t * 2 + d.phase) * b.bob * (1 - f);
  keeper.position.y = bob;
  const slump = b.slump * (1 - f);
  d.body.rotation.x = slump;
  d.head.rotation.x = slump * 1.3;

  if (!b.wander) {
    // Stand still; feet settle. A fallen keeper cannot hold a conversation.
    for (const foot of d.feet) foot.position.y = 0.12;
    keeper.rotation.z = 0;
    for (const pivot of d.arms) {
      pivot.rotation.z = pivot.userData.rest;
      pivot.rotation.x = 0;
    }
    if (d.chatWith) {
      if (d.chatWith.userData.chatWith === keeper) d.chatWith.userData.chatWith = null;
      d.chatWith = null;
    }
    return;
  }

  // --- Social: if talking, face the partner and animate the conversation.
  if (d.chatWith && !panic.chat) d.chatWith = null;
  if (d.chatWith && d.chatUntil > t) {
    const o = d.chatWith;
    const ax = o.position.x - keeper.position.x;
    const az = o.position.z - keeper.position.z;
    const gap = Math.hypot(ax, az);
    const face = Math.atan2(ax, az);
    let fd = ((face - keeper.rotation.y + Math.PI) % TAU) - Math.PI;
    keeper.rotation.y += fd * Math.min(1, dt * 5);

    // Close to (or back off to) the agreed spacing before settling in. Each
    // partner moves half the error, so they meet in the middle.
    const err = gap - CHAT_DISTANCE;
    if (Math.abs(err) > CHAT_TOLERANCE && gap > 1e-4) {
      // Back apart faster than they close in, so they never interpenetrate.
      const rate = (err < 0 ? d.speed * 2.2 : d.speed) * panic.speed;
      const move = Math.sign(err) * Math.min(Math.abs(err) * 0.5, rate * dt);
      keeper.position.x += (ax / gap) * move;
      keeper.position.z += (az / gap) * move;
      // Walk animation while closing the distance.
      const stride = t * 9 * d.speed * panic.speed;
      d.feet[0].position.y = 0.12 + Math.max(0, Math.sin(stride)) * 0.11;
      d.feet[1].position.y = 0.12 + Math.max(0, Math.sin(stride + Math.PI)) * 0.11;
      for (const pivot of d.arms) {
        pivot.rotation.z = pivot.userData.rest;
        pivot.rotation.x = Math.sin(stride + (pivot.userData.side > 0 ? Math.PI : 0)) * 0.3;
      }
      return;
    }

    // Partners alternate: one talks while the other listens.
    const speaking = Math.sin(t * 1.7 + d.chatPhase) > 0;
    const g = t * 7 + d.phase;          // gesture clock

    // Wobble side to side — the whole body leans, listener more subtly.
    keeper.rotation.z = Math.sin(g * 0.55) * (speaking ? 0.11 : 0.05);

    // Bounce on the spot, with a small counter-lift of the feet.
    const bounce = Math.abs(Math.sin(g * 0.75)) * (speaking ? 0.11 : 0.05);
    keeper.position.y = bounce;
    d.feet[0].position.y = 0.12 + Math.max(0, Math.sin(g * 0.75)) * 0.05;
    d.feet[1].position.y = 0.12 + Math.max(0, Math.sin(g * 0.75 + Math.PI)) * 0.05;

    // Arms: the speaker gestures broadly, the listener keeps them low.
    for (const pivot of d.arms) {
      const side = pivot.userData.side;
      const swing = speaking
        ? Math.sin(g + (side > 0 ? 0 : Math.PI * 0.6)) * 0.5 + 0.45
        : Math.sin(g * 0.4 + side) * 0.1;
      pivot.rotation.z = pivot.userData.rest + side * swing;
      pivot.rotation.x = speaking ? Math.sin(g * 1.3 + side) * 0.28 : 0;
    }

    // Nodding, and a slight lean in toward the partner.
    d.head.rotation.x = speaking ? Math.sin(g * 0.9) * 0.1 : Math.sin(g * 0.3) * 0.04;
    d.body.rotation.x = 0.05;
    return;
  }
  if (d.chatWith && d.chatUntil <= t) {
    d.chatWith = null;
    d.chatCooldown = t + CHAT_COOLDOWN;
    d.target = null;      // wander somewhere new after the conversation
  }

  // Pick a new roam target when needed.
  if (!d.target) d.target = pickRoamTarget(plot);
  const dx = d.target.x - keeper.position.x;
  const dz = d.target.z - keeper.position.z;
  const dist = Math.hypot(dx, dz);

  if (dist < 0.14) {
    d.target = Math.random() < 0.3 ? null : pickRoamTarget(plot);
    return;
  }

  const speed = d.speed * panic.speed;
  const step = Math.min(speed * dt, dist);
  keeper.position.x += (dx / dist) * step;
  keeper.position.z += (dz / dist) * step;

  // Face travel direction, smoothly.
  const heading = Math.atan2(dx, dz);
  let diff = ((heading - keeper.rotation.y + Math.PI) % TAU) - Math.PI;
  keeper.rotation.y += diff * Math.min(1, dt * 6);

  // Waddle: alternate feet, and lean into the walk.
  const gait = t * 9 * speed;
  d.feet[0].position.y = 0.12 + Math.max(0, Math.sin(gait)) * 0.11;
  d.feet[1].position.y = 0.12 + Math.max(0, Math.sin(gait + Math.PI)) * 0.11;
  keeper.rotation.z = Math.sin(gait) * 0.045;

  if (panic.wave) {
    // Same outward gesture the keepers use when talking, but bigger: the arms
    // swing up past the head rather than out to the side. `+ side * swing`
    // rotates away from the body — negating it folds the arms inward and only
    // the shoulders stay visible.
    const g = t * 9 + d.phase;
    for (const pivot of d.arms) {
      const side = pivot.userData.side;
      const swing = Math.sin(g + (side > 0 ? 0 : Math.PI * 0.5)) * PANIC_ARM_SWING
                  + PANIC_ARM_RAISE;
      // Anchored at vertical, not at `rest` — the resting splay would push the
      // whole wave past straight-up.
      pivot.rotation.z = side * swing;
      pivot.rotation.x = Math.sin(g * 1.3 + side) * 0.3;
    }
  } else {
    // Arms swing opposite the legs.
    for (const pivot of d.arms) {
      const side = pivot.userData.side;
      pivot.rotation.z = pivot.userData.rest;
      pivot.rotation.x = Math.sin(gait + (side > 0 ? Math.PI : 0)) * 0.3;
    }
  }
}

// Choose somewhere to walk to: usually near home, sometimes anywhere on the
// base. HOME_BIAS sets how homebound a keeper is.
function pickRoamTarget(plot) {
  if (Math.random() < HOME_BIAS) {
    const a = Math.random() * TAU;
    const r = Math.sqrt(Math.random()) * plot.radius;
    return { x: plot.x + Math.cos(a) * r, z: plot.z + Math.sin(a) * r };
  }
  // A trip out into the wider base, biased toward the ring the plots sit on
  // so keepers mingle between neighbours rather than drifting to the edge.
  const a = Math.random() * TAU;
  const r = HUB_CLEAR + Math.random() * (ROAM_RADIUS - HUB_CLEAR);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
}

// Pair up nearby keepers into conversations. Called once per frame for the
// whole cast, so each pair is considered exactly once.
export function updateSocial(keepers, t) {
  // Too alarmed to talk: end any conversation in progress and pair nobody new.
  if (!panic.chat) {
    for (const k of keepers) {
      if (k.userData.chatWith) {
        k.userData.chatWith = null;
        k.userData.target = null;
      }
    }
    return;
  }

  for (let i = 0; i < keepers.length; i++) {
    const a = keepers[i], da = a.userData;
    if (da.chatWith || BEHAVIOR[da.service.state].fallen) continue;
    if (t < (da.chatCooldown ?? 0)) continue;

    for (let j = i + 1; j < keepers.length; j++) {
      const b = keepers[j], db = b.userData;
      if (db.chatWith || BEHAVIOR[db.service.state].fallen) continue;
      if (t < (db.chatCooldown ?? 0)) continue;

      const gap = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
      if (gap > CHAT_NOTICE || gap < CHAT_DISTANCE * 0.75) continue;

      const dur = CHAT_MIN + Math.random() * (CHAT_MAX - CHAT_MIN);
      da.chatWith = b; db.chatWith = a;
      da.chatUntil = db.chatUntil = t + dur;
      // Offset phases so they take turns "speaking" rather than talking over
      // each other.
      da.chatPhase = 0;
      db.chatPhase = Math.PI;
      break;
    }
  }
}


