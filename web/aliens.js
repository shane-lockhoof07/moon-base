import * as THREE from 'three';
import { shape } from './batch.js';
import { seatOnSurface } from './base.js';
import { agentState } from './services.js';

// ---------------------------------------------------------------------------
// Visiting aliens.
//
// The keepers are the base's own crew, one per app. AI model endpoints are
// visitors: each arrives in a saucer and, while it works for an app, lands
// beside that app's habitat and steps out. agentPose (services.js) says where
// the saucer belongs; this file builds it and eases it there.
//
// Local models are green, cloud models violet. A red light blinks under the
// saucer while the agent has failed jobs nobody has rerun.
// ---------------------------------------------------------------------------

const SKIN = { local: 0x7fd67a, cloud: 0xa98be8 };
const GLOW = { local: 0x9dffb0, cloud: 0xd3c2ff };

export function createVisitor(agent) {
  const kind = agent.kind === 'cloud' ? 'cloud' : 'local';
  const group = new THREE.Group();

  // --- Saucer -------------------------------------------------------------
  const saucer = new THREE.Group();
  group.add(saucer);

  const hullMat = new THREE.MeshStandardMaterial({ color: 0xaab2c0, roughness: 0.35, metalness: 0.7 });
  const hull = new THREE.Mesh(shape(THREE.SphereGeometry, 1.25, 32, 16), hullMat);
  hull.scale.set(1, 0.24, 1);
  hull.castShadow = true;
  saucer.add(hull);

  const rim = new THREE.Mesh(
    shape(THREE.TorusGeometry, 1.22, 0.07, 8, 40),
    new THREE.MeshStandardMaterial({ color: 0x6f7787, roughness: 0.4, metalness: 0.8 })
  );
  rim.rotation.x = Math.PI / 2;
  saucer.add(rim);

  const domeMat = new THREE.MeshStandardMaterial({
    color: GLOW[kind], transparent: true, opacity: 0.32, roughness: 0.05, metalness: 0.1,
    emissive: GLOW[kind], emissiveIntensity: 0.25,
  });
  const dome = new THREE.Mesh(shape(THREE.SphereGeometry, 0.55, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
  dome.position.y = 0.2;
  saucer.add(dome);

  // Running lights around the rim; they chase while the saucer is awake.
  const lights = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const m = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: GLOW[kind], emissiveIntensity: 1 });
    const b = new THREE.Mesh(shape(THREE.SphereGeometry, 0.07, 8, 6), m);
    b.position.set(Math.cos(a) * 1.12, 0.02, Math.sin(a) * 1.12);
    saucer.add(b);
    lights.push(m);
  }

  // A red warning light underneath, for failed jobs.
  const alarmMat = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff3030, emissiveIntensity: 0 });
  const alarm = new THREE.Mesh(shape(THREE.SphereGeometry, 0.13, 10, 8), alarmMat);
  alarm.position.y = -0.3;
  saucer.add(alarm);

  // Tractor beam, on while working.
  const beamMat = new THREE.MeshBasicMaterial({
    color: GLOW[kind], transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(shape(THREE.CylinderGeometry, 0.35, 1.1, 1, 24, 1, true), beamMat);
  beam.visible = false;
  saucer.add(beam);

  // --- Alien --------------------------------------------------------------
  const alien = createAlien(kind);
  group.add(alien);

  const pick = new THREE.Mesh(
    shape(THREE.SphereGeometry, 1.6, 10, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  saucer.add(pick);
  pick.userData.agent = agent;

  group.userData = {
    agent, saucer, alien, hullMat, domeMat, lights, alarmMat, beam, beamMat, pick,
    pos: null, alt: 20, out: 0,
  };
  return group;
}

function createAlien(kind) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: SKIN[kind], roughness: 0.55 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0b0d12, roughness: 0.15, metalness: 0.3 });

  const body = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.17, 0.3, 5, 12), skin);
  body.position.y = 0.38;
  body.castShadow = true;
  g.add(body);

  // The big head is the point.
  const head = new THREE.Mesh(shape(THREE.SphereGeometry, 0.33, 22, 16), skin);
  head.scale.set(1, 1.12, 0.95);
  head.position.y = 0.92;
  head.castShadow = true;
  g.add(head);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(shape(THREE.SphereGeometry, 0.1, 14, 10), dark);
    eye.scale.set(1.3, 0.75, 0.6);
    eye.position.set(side * 0.13, 0.93, 0.26);
    eye.rotation.z = side * -0.45;
    g.add(eye);

    // Antennae with glowing tips.
    const stalk = new THREE.Mesh(shape(THREE.CylinderGeometry, 0.015, 0.015, 0.32, 6), skin);
    stalk.position.set(side * 0.13, 1.33, 0);
    stalk.rotation.z = side * -0.35;
    g.add(stalk);
    const tip = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.045, 8, 6),
      new THREE.MeshStandardMaterial({ color: GLOW[kind], emissive: GLOW[kind], emissiveIntensity: 1.2 })
    );
    tip.position.set(side * 0.19, 1.48, 0);
    g.add(tip);

    const arm = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.045, 0.3, 4, 8), skin);
    arm.position.set(side * 0.22, 0.42, 0);
    arm.rotation.z = side * 0.35;
    g.add(arm);
    const leg = new THREE.Mesh(shape(THREE.CapsuleGeometry, 0.055, 0.18, 4, 8), skin);
    leg.position.set(side * 0.09, 0.1, 0);
    g.add(leg);
  }
  return g;
}

// Ease a visitor toward its pose and animate it. `pose` is agentPose's.
export function updateVisitor(v, pose, t, dt, index) {
  const u = v.userData;
  const st = agentState(u.agent);
  const awake = st === 'WORKING' || st === 'IDLE' || st === 'WAKING';

  // Hovering saucers drift in a slow circle around their spot.
  let tx = pose.x, tz = pose.z;
  if (pose.mode === 'hover') {
    tx += Math.cos(t * 0.25 + index * 2) * 2.2;
    tz += Math.sin(t * 0.25 + index * 2) * 2.2;
  }
  if (!u.pos) {
    // Arrive from the sky the first time.
    u.pos = new THREE.Vector3(tx, 0, tz);
    u.alt = pose.alt + 5;
  }
  const k = Math.min(1, dt * 0.9);
  u.pos.x += (tx - u.pos.x) * k;
  u.pos.z += (tz - u.pos.z) * k;
  u.alt += (pose.alt - u.alt) * Math.min(1, dt * 0.7);

  seatOnSurface(v, u.pos.x, u.pos.z);
  const bob = pose.mode === 'grounded' ? 0 : Math.sin(t * 1.6 + index) * 0.12;
  u.saucer.position.y = u.alt + bob;
  u.saucer.rotation.y += dt * (awake ? 0.6 : 0.08);
  // A grounded (broken) saucer sits tilted.
  u.saucer.rotation.z = pose.mode === 'grounded' ? 0.22 : Math.sin(t * 0.9 + index) * 0.04;

  // Colours by state.
  const dim = st === 'ASLEEP' || st === 'OFFLINE';
  u.hullMat.color.setHex(st === 'DOWN' ? 0x5b5f66 : 0xaab2c0);
  u.domeMat.emissiveIntensity = awake ? 0.35 + Math.sin(t * 2) * 0.1 : 0.02;
  u.domeMat.opacity = dim ? 0.18 : 0.32;
  u.lights.forEach((m, i) => {
    m.emissiveIntensity = !awake ? (dim ? 0.05 : 0)
      : st === 'WAKING' ? (Math.sin(t * 8) > 0 ? 1.4 : 0.1)
      : 0.4 + 1.2 * Math.max(0, Math.sin(t * 4 - i * 0.8));
  });
  u.alarmMat.emissiveIntensity = (u.agent.failed ?? 0) > 0 ? (Math.sin(t * 5) > 0 ? 2.2 : 0.15) : 0;

  // Beam: down to the ground while landed and working.
  const landed = pose.mode === 'landed' && Math.abs(u.alt - pose.alt) < 0.4;
  // Only once it is down near its working height, so it never shines up.
  const beamOn = st === 'WORKING' && Math.abs(u.alt - pose.alt) < 1.5;
  u.beam.visible = beamOn;
  if (beamOn) {
    const h = Math.max(0.3, u.alt);
    u.beam.scale.y = h;
    u.beam.position.y = -h / 2 - 0.05;
    u.beamMat.opacity = 0.12 + Math.sin(t * 3) * 0.05;
  }

  // The alien steps out when the saucer has landed to work; otherwise it
  // sits in the dome.
  u.out += ((landed ? 1 : 0) - u.out) * Math.min(1, dt * 1.5);
  const a = u.alien;
  if (u.out > 0.02) {
    a.scale.setScalar(0.65 + 0.35 * u.out);
    a.position.set(1.7 * u.out, u.alt * (1 - u.out), 0.4 * u.out);
    // Busy at the habitat: a little hop and waving arms.
    a.position.y += Math.abs(Math.sin(t * 3 + index)) * 0.08 * u.out;
    a.rotation.y = Math.sin(t * 0.7 + index) * 0.6;
    a.children.forEach(c => {
      if (c.geometry?.type === 'CapsuleGeometry' && Math.abs(c.position.y - 0.42) < 1e-6) {
        c.rotation.x = Math.sin(t * 6 + c.position.x * 10) * 0.7 * u.out;
      }
    });
  } else {
    a.scale.setScalar(0.45);
    a.position.set(0, u.saucer.position.y - 0.1, 0);
    a.rotation.y = u.saucer.rotation.y;
  }
  a.visible = st !== 'DOWN' || u.out > 0.02;
}
