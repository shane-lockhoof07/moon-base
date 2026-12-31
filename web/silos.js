import * as THREE from 'three';
import { shape } from './batch.js';

// ---------------------------------------------------------------------------
// Storage silos.
//
// One tall tank per PersistentVolumeClaim, standing on its namespace's tiles
// and painted in that namespace's colour. Height scales with capacity, so a
// 10Gi claim visibly towers over a 1Gi one.
//
//   OK        clean tank, lit capacity band
//   DEGRADED  smoking, band flickering
//   DOWN      on fire — pending, lost, or stuck terminating
// ---------------------------------------------------------------------------

// Silos are deliberately taller than the keepers (~3.6) and the pad buildings
// (~1.2), so they read as landmarks rather than scenery.
const MIN_H = 3.4;
const MAX_H = 6.2;
const RADIUS = 0.72;

export function createSilo(volume, accent, rng) {
  const group = new THREE.Group();

  // Height by capacity, clamped so a huge claim cannot dwarf the scene and a
  // pending claim with no capacity still gets a visible tank.
  const gi = volume.capacityGi ?? volume.requestedGi ?? 1;
  const t = Math.min(1, Math.log2(1 + gi) / Math.log2(1 + 16));
  const h = MIN_H + t * (MAX_H - MIN_H);

  const color = new THREE.Color(accent);
  const shellMat = new THREE.MeshStandardMaterial({
    color: color.clone().lerp(new THREE.Color(0xffffff), 0.45),
    roughness: 0.55, metalness: 0.35,
  });
  const bandMat = new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0.9, roughness: 0.4, metalness: 0.2,
  });

  // Base skirt.
  const skirt = new THREE.Mesh(
    shape(THREE.CylinderGeometry, RADIUS * 1.25, RADIUS * 1.4, 0.22, 14), bandMat);
  skirt.position.y = 0.11;
  skirt.castShadow = true;
  group.add(skirt);

  // Main tank.
  const body = new THREE.Mesh(
    shape(THREE.CylinderGeometry, RADIUS, RADIUS, h, 16), shellMat);
  body.position.y = 0.22 + h / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Domed cap.
  const cap = new THREE.Mesh(
    shape(THREE.SphereGeometry, RADIUS, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), shellMat);
  cap.position.y = 0.22 + h;
  cap.castShadow = true;
  group.add(cap);

  // Hoop bands up the tank, so height is readable at a glance.
  const hoops = Math.max(2, Math.round(h / 1.3));
  for (let i = 1; i <= hoops; i++) {
    const hoop = new THREE.Mesh(
      shape(THREE.TorusGeometry, RADIUS * 1.03, 0.038, 6, 18), bandMat);
    hoop.position.y = 0.22 + (h * i) / (hoops + 1);
    hoop.rotation.x = Math.PI / 2;
    group.add(hoop);
  }

  // Capacity band near the top: the part that dims or flickers with state.
  const band = new THREE.Mesh(
    shape(THREE.CylinderGeometry, RADIUS * 1.04, RADIUS * 1.04, 0.3, 16), bandMat.clone());
  band.position.y = 0.22 + h * 0.82;
  band.userData.live = true;         // flickers, so not merged with the rest
  group.add(band);

  // Ladder, for scale.
  const rail = new THREE.MeshStandardMaterial({ color: 0x8d929e, roughness: 0.6, metalness: 0.4 });
  for (const dx of [-0.1, 0.1]) {
    const r = new THREE.Mesh(shape(THREE.CylinderGeometry, 0.022, 0.022, h, 6), rail);
    r.position.set(dx, 0.22 + h / 2, RADIUS * 1.02);
    group.add(r);
  }

  // --- Fire and smoke, for unhealthy volumes.
  const fire = new THREE.Group();
  const flames = [];
  for (let i = 0; i < 8; i++) {
    const f = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.34, 10, 8),
      new THREE.MeshBasicMaterial({
        color: i % 2 ? 0xff8c2a : 0xffc247, transparent: true, opacity: 0.8,
        blending: THREE.AdditiveBlending, depthWrite: false,
      })
    );
    fire.add(f);
    flames.push(f);
  }
  fire.position.y = 0.22 + h;
  fire.visible = false;
  group.add(fire);

  const puffs = [];
  const smoke = new THREE.Group();
  for (let i = 0; i < 10; i++) {
    const s = new THREE.Mesh(
      shape(THREE.SphereGeometry, 0.36, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0x2a2a30, transparent: true, opacity: 0 })
    );
    s.visible = false;
    smoke.add(s);
    puffs.push({ mesh: s, life: 0 });
  }
  smoke.position.y = 0.22 + h;
  group.add(smoke);

  const light = new THREE.PointLight(0xff7a2a, 0, 12, 2);
  light.position.y = 0.22 + h + 0.6;
  light.visible = false;             // an unlit light costs as much as a lit one
  group.add(light);

  group.userData = {
    volume, band, flames, fire, puffs, light, height: h,
    phase: rng ? rng() * Math.PI * 2 : Math.random() * Math.PI * 2,
  };
  return group;
}

export function updateSilo(g, t, dt) {
  const d = g.userData;
  const state = d.volume.state ?? 'OK';
  const burning = state === 'DOWN';
  const smouldering = state === 'DEGRADED';

  // Capacity band: steady when healthy, flickering when not, dark when down.
  d.band.material.emissiveIntensity =
    burning ? 0.15
    : smouldering ? (Math.sin(t * 13 + d.phase) > -0.3 ? 0.9 : 0.15)
    : 0.9;

  d.fire.visible = burning;
  d.light.visible = burning;
  if (burning) {
    d.flames.forEach((f, i) => {
      const ph = t * 6.5 + i * 1.6 + d.phase;
      const rise = (t * 1.4 + i * 0.35) % 1;
      f.position.set(Math.sin(ph) * 0.34, rise * 1.5, Math.cos(ph * 0.85) * 0.34);
      f.scale.setScalar(0.55 + Math.abs(Math.sin(ph)) * 0.7);
      f.material.opacity = 0.85 - rise * 0.7;
    });
    d.light.intensity = 6 + Math.abs(Math.sin(t * 9 + d.phase)) * 8;
  } else {
    d.light.intensity = 0;
  }

  // Smoke for both burning and smouldering volumes.
  const smoking = burning || smouldering;
  for (const p of d.puffs) {
    if (p.life <= 0) {
      if (!smoking || Math.random() > (burning ? 0.12 : 0.05)) {
        p.mesh.visible = false;
        continue;
      }
      p.mesh.position.set((Math.random() - 0.5) * 0.5, 0.4, (Math.random() - 0.5) * 0.5);
      p.mesh.scale.setScalar(0.35);
      p.mesh.material.opacity = 0;      // fades in from the next frame
      p.mesh.visible = true;
      p.life = 1.8 + Math.random();
    } else {
      p.life -= dt;
      p.mesh.position.y += dt * 1.2;
      p.mesh.position.x += dt * 0.3;
      p.mesh.scale.multiplyScalar(1 + dt * 0.85);
      p.mesh.material.opacity = Math.max(0, p.life / 2.8) * (burning ? 0.55 : 0.35);
    }
  }
}

// Place silos on the tiles belonging to their namespace, spread across the
// group so a namespace with several claims does not stack them in one spot.
export function placeSilos(volumes, plots, services) {
  const byNs = new Map();
  for (const p of plots) {
    const svc = services.find(s => s.id === p.id);
    const ns = svc?.namespace ?? svc?.blurb ?? p.namespace ?? '';
    if (!byNs.has(ns)) byNs.set(ns, []);
    byNs.get(ns).push(p);
  }

  const placed = [];
  const perNs = new Map();
  for (const vol of volumes) {
    const tiles = byNs.get(vol.namespace);
    // A claim in a namespace with no tiles (nothing running) has nowhere to
    // stand, so it is skipped rather than dropped at the origin.
    if (!tiles || !tiles.length) continue;

    const n = perNs.get(vol.namespace) ?? 0;
    perNs.set(vol.namespace, n + 1);
    const tile = tiles[n % tiles.length];

    // Offset around the tile centre so silos and keepers do not coincide.
    const a = (n / Math.max(1, tiles.length)) * Math.PI * 2 + Math.PI * 0.25;
    const r = tile.radius * 0.55;
    placed.push({
      volume: vol,
      x: tile.x + Math.cos(a) * r,
      z: tile.z + Math.sin(a) * r,
    });
  }
  return placed;
}
