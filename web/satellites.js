import * as THREE from 'three';
import { shape } from './batch.js';
import { surfaceY, MOON_R } from './base.js';

// ---------------------------------------------------------------------------
// Drive satellites.
//
// One satellite per physical disk, orbiting the moon and carrying a readout of
// capacity used and free space. Health is shown physically:
//
//   OK        clean orbit, steady panel lights
//   DEGRADED  throwing sparks, panels flickering
//   CRIT      on fire, trailing smoke, wobbling
//   DOWN      crashed into the surface, dark, smoking
// ---------------------------------------------------------------------------

export const ORBIT_BASE = 20;      // radius of the innermost orbit
export const ORBIT_GAP = 4.5;      // spacing between satellite orbits
export const ORBIT_ALT = 7.5;      // height above the surface; keeps them in view
const ALT_STEP = 2.2;              // altitude offset per satellite
const BODY = 1.05;                 // satellite body half-width

export function createSatellite(drive, index) {
  const group = new THREE.Group();

  // `craft` holds everything that tumbles when the satellite crashes, so the
  // group position stays a clean orbital coordinate.
  const craft = new THREE.Group();
  group.add(craft);

  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xc8ccd6, roughness: 0.45, metalness: 0.6,
  });
  const body = new THREE.Mesh(shape(THREE.BoxGeometry, BODY, BODY * 0.72, BODY * 0.72), hullMat);
  body.castShadow = true;
  craft.add(body);

  // Gold thermal blanket band, so it reads as a spacecraft.
  const band = new THREE.Mesh(
    shape(THREE.BoxGeometry, BODY * 0.36, BODY * 0.76, BODY * 0.76),
    new THREE.MeshStandardMaterial({ color: 0xd9a441, roughness: 0.3, metalness: 0.85 })
  );
  craft.add(band);

  // Solar panels either side, on booms.
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0x2b3550, roughness: 0.35, metalness: 0.4,
    emissive: 0x1b3a6b, emissiveIntensity: 0.5,
  });
  const panels = [];
  for (const side of [-1, 1]) {
    const boom = new THREE.Mesh(
      shape(THREE.CylinderGeometry, 0.045, 0.045, BODY * 0.6, 6), hullMat);
    boom.rotation.z = Math.PI / 2;
    boom.position.x = side * BODY * 0.8;
    craft.add(boom);

    const panel = new THREE.Mesh(
      shape(THREE.BoxGeometry, BODY * 1.5, 0.05, BODY * 0.92), panelMat.clone());
    panel.position.x = side * (BODY * 1.85);
    panel.castShadow = true;
    craft.add(panel);
    panels.push(panel);
  }

  // Dish, pointed back at the moon.
  const dish = new THREE.Mesh(
    shape(THREE.SphereGeometry, BODY * 0.42, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xe6e9ef, roughness: 0.5, metalness: 0.3,
                                     side: THREE.DoubleSide })
  );
  dish.rotation.x = Math.PI;
  dish.position.y = -BODY * 0.55;
  craft.add(dish);

  // Status lamp on top.
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0x5bc98a, emissiveIntensity: 2, roughness: 0.2,
  });
  const lamp = new THREE.Mesh(shape(THREE.SphereGeometry, 0.11, 12, 10), lampMat);
  lamp.position.y = BODY * 0.5;
  craft.add(lamp);

  // --- Effects -----------------------------------------------------------
  // Sparks: short bright streaks that fly off and die.
  const SPARKS = 26;
  const sparkGeo = new THREE.BufferGeometry();
  const sparkPos = new Float32Array(SPARKS * 3);
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  const sparks = new THREE.Points(sparkGeo, new THREE.PointsMaterial({
    color: 0xffd27a, size: 0.16, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  sparks.visible = false;
  craft.add(sparks);
  const sparkVel = Array.from({ length: SPARKS }, () => ({ x: 0, y: 0, z: 0, life: 0 }));

  // Fire: a cluster of additive blobs that flicker.
  const fire = new THREE.Group();
  const flames = [];
  for (let i = 0; i < 7; i++) {
    const f = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.3, 10, 8),
      new THREE.MeshBasicMaterial({
        color: i % 2 ? 0xff8c2a : 0xffc247,
        transparent: true, opacity: 0.75,
        blending: THREE.AdditiveBlending, depthWrite: false,
      })
    );
    fire.add(f);
    flames.push(f);
  }
  fire.visible = false;
  craft.add(fire);

  // Smoke: dark puffs that drift and fade, used by CRIT and DOWN.
  const SMOKE = 14;
  const smoke = new THREE.Group();
  const puffs = [];
  for (let i = 0; i < SMOKE; i++) {
    const s = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.34, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0x2a2a30, transparent: true, opacity: 0 })
    );
    s.visible = false;
    smoke.add(s);
    puffs.push({ mesh: s, life: 0 });
  }
  craft.add(smoke);

  const light = new THREE.PointLight(0xff7a2a, 0, 14, 2);
  light.visible = false;             // an unlit light costs as much as a lit one
  craft.add(light);

  group.userData = {
    drive, craft, body, panels, lamp, sparks, sparkPos, sparkVel,
    fire, flames, smoke, puffs, light,
    orbitR: ORBIT_BASE + index * ORBIT_GAP,
    // Flat circular orbit at a fixed altitude. Satellites are separated by
    // radius and height rather than by plane tilt, so neither ever passes
    // behind or below the moon.
    altitude: ORBIT_ALT + index * ALT_STEP,
    angle: index * Math.PI,
    speed: 0.16 - index * 0.03,
    crash: 0,              // 0 = orbiting, 1 = fully crashed
    crashSite: null,
    spin: new THREE.Vector3(0.4 + Math.random(), 0.6, 0.3),
  };
  return group;
}

// Position on a flat circular orbit, held at a constant height above the
// curved surface so the satellite never dips out of view.
function orbitPoint(d, angle, out) {
  const x = Math.cos(angle) * d.orbitR;
  const z = Math.sin(angle) * d.orbitR;
  out.set(x, surfaceY(d.orbitR) + d.altitude, z);
  return out;
}

const _tmp = new THREE.Vector3();

export function updateSatellite(g, t, dt) {
  const d = g.userData;
  const state = d.drive.state ?? 'OK';
  const crashed = state === 'DOWN';

  // --- Crash / recover
  const want = crashed ? 1 : 0;
  const rate = want > d.crash ? 0.55 : 0.5;
  d.crash += Math.sign(want - d.crash) * Math.min(Math.abs(want - d.crash), rate * dt);

  if (crashed && !d.crashSite) {
    // Fall to the surface directly beneath the current orbital position.
    const a = Math.atan2(g.position.z, g.position.x);
    const r = Math.min(14, d.orbitR * 0.55);
    d.crashSite = new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    d.crashSite.y = surfaceY(r) + 0.5;
  }
  if (!crashed && d.crash < 0.01) d.crashSite = null;

  if (d.crash > 0 && d.crashSite) {
    // Arc down to the impact point, then lie there tumbled.
    orbitPoint(d, d.angle, _tmp);
    const k = d.crash * d.crash;               // accelerate into the ground
    g.position.lerpVectors(_tmp, d.crashSite, k);
    d.craft.rotation.x += d.spin.x * dt * (1 - d.crash) * 4;
    d.craft.rotation.z += d.spin.z * dt * (1 - d.crash) * 4;
    if (d.crash > 0.98) d.craft.rotation.set(1.2, d.craft.rotation.y, 0.5);
  } else {
    d.angle += d.speed * dt;
    orbitPoint(d, d.angle, g.position);
    // Keep the dish roughly moon-facing.
    d.craft.rotation.set(0, -d.angle, 0);
    // CRIT satellites wobble as they burn.
    if (state === 'CRIT') {
      d.craft.rotation.x = Math.sin(t * 5) * 0.22;
      d.craft.rotation.z = Math.cos(t * 4.2) * 0.18;
    }
  }

  // --- Status lamp + panels
  const lampColor = crashed ? 0x000000
                  : state === 'CRIT' ? 0xe05f5f
                  : state === 'DEGRADED' ? 0xe0a13a
                  : 0x5bc98a;
  d.lamp.material.emissive.setHex(lampColor);
  d.lamp.material.emissiveIntensity =
    crashed ? 0
    : state === 'CRIT' ? 1.2 + Math.abs(Math.sin(t * 8)) * 2
    : state === 'DEGRADED' ? 0.9 + Math.abs(Math.sin(t * 3.5)) * 1.4
    : 2;

  for (const p of d.panels) {
    // Panels flicker when the drive is unwell, and go dark when it is down.
    p.material.emissiveIntensity =
      crashed ? 0
      : state === 'OK' ? 0.5
      : (Math.sin(t * 17 + p.position.x) > -0.2 ? 0.5 : 0.05);
  }

  // --- Sparks (DEGRADED and CRIT)
  const sparking = !crashed && (state === 'DEGRADED' || state === 'CRIT');
  d.sparks.visible = sparking;
  if (sparking) {
    const rateSpark = state === 'CRIT' ? 3 : 1;
    for (let i = 0; i < d.sparkVel.length; i++) {
      const v = d.sparkVel[i];
      v.life -= dt;
      if (v.life <= 0) {
        if (Math.random() > 0.12 * rateSpark) continue;   // stagger emission
        // Emit from a random point on the hull.
        d.sparkPos[i * 3] = (Math.random() - 0.5) * BODY;
        d.sparkPos[i * 3 + 1] = (Math.random() - 0.5) * BODY * 0.6;
        d.sparkPos[i * 3 + 2] = (Math.random() - 0.5) * BODY * 0.6;
        const sp = 1.6 + Math.random() * 2.4;
        v.x = (Math.random() - 0.5) * sp;
        v.y = (Math.random() - 0.5) * sp;
        v.z = (Math.random() - 0.5) * sp;
        v.life = 0.3 + Math.random() * 0.45;
      } else {
        d.sparkPos[i * 3] += v.x * dt;
        d.sparkPos[i * 3 + 1] += v.y * dt;
        d.sparkPos[i * 3 + 2] += v.z * dt;
      }
    }
    d.sparks.geometry.attributes.position.needsUpdate = true;
  }

  // --- Fire (CRIT, and a smouldering wreck when DOWN)
  const burning = state === 'CRIT' || (crashed && d.crash > 0.5);
  d.fire.visible = burning;
  d.light.visible = burning;
  if (burning) {
    const scale = crashed ? 0.75 : 1;
    d.flames.forEach((f, i) => {
      const ph = t * 7 + i * 1.7;
      f.position.set(
        Math.sin(ph) * 0.3,
        BODY * 0.4 + ((t * 1.5 + i * 0.4) % 1) * 0.9,
        Math.cos(ph * 0.8) * 0.3
      );
      const grow = 0.5 + Math.abs(Math.sin(ph)) * 0.6;
      f.scale.setScalar(grow * scale);
      f.material.opacity = (0.75 - ((t * 1.5 + i * 0.4) % 1) * 0.6) * scale;
    });
    d.light.intensity = (6 + Math.abs(Math.sin(t * 9)) * 8) * scale;
    d.light.color.setHex(0xff7a2a);
  } else {
    d.light.intensity = 0;
  }

  // --- Smoke (CRIT and DOWN)
  const smoking = burning;
  for (const p of d.puffs) {
    if (p.life <= 0) {
      if (!smoking || Math.random() > 0.1) { p.mesh.visible = false; continue; }
      p.mesh.position.set((Math.random() - 0.5) * 0.5, BODY * 0.5, (Math.random() - 0.5) * 0.5);
      p.mesh.scale.setScalar(0.4);
      p.mesh.material.opacity = 0;      // fades in from the next frame
      p.mesh.visible = true;
      p.life = 1.6 + Math.random();
    } else {
      p.life -= dt;
      p.mesh.position.y += dt * 1.1;
      p.mesh.position.x += dt * 0.35;
      p.mesh.scale.multiplyScalar(1 + dt * 0.9);
      p.mesh.material.opacity = Math.max(0, p.life / 2.6) * 0.5;
    }
  }
}

// ---------------------------------------------------------------------------
// Capacity readout, drawn to a canvas sprite so it always faces the camera.
// ---------------------------------------------------------------------------

export function createSatelliteLabel() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 200;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;

  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false,
  }));
  sprite.scale.set(4.2, 1.64, 1);
  sprite.position.y = 2.4;
  sprite.renderOrder = 12;
  sprite.userData = { canvas, ctx: canvas.getContext('2d'), tex, sig: null };
  return sprite;
}

const STATE_ACCENT = {
  OK: '#5bc98a', DEGRADED: '#e0a13a', CRIT: '#e05f5f', DOWN: '#9aa0ac',
};

export function updateSatelliteLabel(sprite, drive) {
  const { canvas, ctx, tex } = sprite.userData;
  const pct = drive.usedPct;
  const free = drive.freeGB;

  // Only redraw when the displayed values change — canvas work is not free.
  const sig = `${drive.name}|${drive.state}|${pct}|${free}`;
  if (sig === sprite.userData.sig) return;
  sprite.userData.sig = sig;

  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const accent = STATE_ACCENT[drive.state] ?? '#9aa0ac';
  const r = 18;
  ctx.beginPath();
  ctx.moveTo(r, 0); ctx.lineTo(w - r, 0); ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, h - r); ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.lineTo(r, h); ctx.quadraticCurveTo(0, h, 0, h - r);
  ctx.lineTo(0, r); ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fillStyle = 'rgba(12,14,20,0.86)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = accent;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  ctx.font = '600 32px ui-sans-serif, system-ui, sans-serif';
  ctx.fillStyle = '#e7ebf3';
  ctx.fillText(drive.name, 26, 36);

  if (pct == null) {
    ctx.font = '600 30px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(drive.detail || 'unavailable', 26, 105);
  } else {
    // Capacity bar.
    const bx = 26, by = 74, bw = w - 52, bh = 26;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = accent;
    ctx.fillRect(bx, by, bw * Math.min(1, pct / 100), bh);

    ctx.font = '700 34px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(`${pct.toFixed(0)}%`, 26, 145);

    ctx.font = '500 27px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = '#c3cad6';
    ctx.textAlign = 'right';
    const freeTxt = free >= 1000 ? `${(free / 1000).toFixed(2)} TB free` : `${free.toFixed(0)} GB free`;
    ctx.fillText(freeTxt, w - 26, 145);
  }

  tex.needsUpdate = true;
}
