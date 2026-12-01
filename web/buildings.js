import * as THREE from 'three';
import { TILE_R } from './base.js';

// ---------------------------------------------------------------------------
// Pad structures.
//
// Each pad gets a small cluster of low buildings — habitat modules, tanks and
// equipment boxes — that come up to roughly a keeper's shoulder. Some stand
// alone; others are joined into terraces by short connector tunnels, so a pad
// reads as a little settlement rather than scattered blocks.
// ---------------------------------------------------------------------------

// Keeper shoulder sits at ~1.20 world units, so buildings top out just under it.
export const SHOULDER = 1.2;
const H_MIN = SHOULDER * 0.45;
const H_MAX = SHOULDER * 0.92;   // tallest modules stop just below the shoulder

// Keep structures off the pad rim and out of the keeper's walking area.
const PLACE_MIN = 1.15;
const PLACE_MAX = TILE_R - 0.72;

// Deterministic per-pad RNG, so a pad looks the same on every reload.
function makeRng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5;  x >>>= 0;
    return x / 4294967296;
  };
}

function hashId(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// The four module shapes a settlement is built from.
function makeModule(kind, w, h, dpt, mats, rng) {
  const g = new THREE.Group();

  if (kind === 'dome') {
    const r = Math.min(w, dpt) * 0.5;
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, h * 0.55, 10), mats.shell);
    body.position.y = h * 0.275;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mats.shell);
    cap.position.y = h * 0.55;
    cap.castShadow = true;
    g.add(cap);
    g.userData.footprint = r;

  } else if (kind === 'tank') {
    const r = Math.min(w, dpt) * 0.42;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h * 0.8, 12), mats.metal);
    body.position.y = h * 0.4 + h * 0.1;
    body.castShadow = true;
    g.add(body);
    // Legs, so tanks sit off the ground.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, h * 0.2, 6), mats.metal);
      leg.position.set(Math.cos(a) * r * 0.7, h * 0.1, Math.sin(a) * r * 0.7);
      g.add(leg);
    }
    const capTop = new THREE.Mesh(
      new THREE.SphereGeometry(r, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), mats.metal);
    capTop.position.y = h * 0.9;
    g.add(capTop);
    g.userData.footprint = r;

  } else if (kind === 'block') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, dpt), mats.shell);
    body.position.y = h / 2;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    // A trim band in the pad colour.
    const band = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, h * 0.12, dpt * 1.02), mats.accent);
    band.position.y = h * 0.72;
    g.add(band);
    g.userData.footprint = Math.hypot(w, dpt) * 0.5;

  } else { // 'crate' — low equipment box
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, dpt), mats.metal);
    body.position.y = h / 2;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    g.userData.footprint = Math.hypot(w, dpt) * 0.5;
  }

  // Most modules get a lit window strip, so the settlement glows.
  if (kind !== 'crate' && rng() < 0.8) {
    const win = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.42, h * 0.16, 0.02),
      mats.window
    );
    win.position.set(0, h * 0.45, dpt * 0.5 + 0.012);
    g.add(win);
  }
  return g;
}

// A short tunnel joining two modules.
function makeConnector(a, b, mats) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const span = Math.hypot(dx, dz);
  const gap = span - a.r - b.r;
  if (gap <= 0.05) return null;      // already touching; nothing to bridge

  const h = Math.min(a.h, b.h) * 0.5;
  const tube = new THREE.Mesh(
    new THREE.CylinderGeometry(h * 0.42, h * 0.42, gap + 0.12, 8), mats.metal);
  tube.rotation.order = 'YXZ';
  tube.rotation.y = Math.atan2(dx, dz);
  tube.rotation.x = Math.PI / 2;
  tube.position.set(
    (a.x + b.x) / 2,
    h * 0.55,
    (a.z + b.z) / 2
  );
  tube.castShadow = true;
  return tube;
}

// Build the settlement for one pad.
export function createPadStructures(service, plot) {
  const g = new THREE.Group();
  const rng = makeRng(hashId(service.id));
  const lit = service.state !== 'OFFLINE';
  const accent = new THREE.Color(service.color);

  const mats = {
    shell: new THREE.MeshStandardMaterial({ color: 0xd7dbe3, roughness: 0.7, metalness: 0.05 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x9aa0ac, roughness: 0.55, metalness: 0.45 }),
    accent: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.5, metalness: 0.2 }),
    window: new THREE.MeshStandardMaterial({
      color: lit ? 0xfff3d4 : 0x2a2e36,
      emissive: lit ? accent.clone().lerp(new THREE.Color(0xffe9b8), 0.6) : 0x000000,
      emissiveIntensity: lit ? 1.6 : 0,
      roughness: 0.3,
    }),
  };

  // 4-8 buildings per pad.
  const count = 4 + Math.floor(rng() * 5);
  const kinds = ['dome', 'block', 'tank', 'crate'];
  const placed = [];

  // Reject-sample positions so nothing overlaps.
  let guard = 0;
  while (placed.length < count && guard++ < 400) {
    const kind = kinds[Math.floor(rng() * kinds.length)];
    const scale = 0.55 + rng() * 0.6;
    const w = (kind === 'crate' ? 0.42 : 0.6) * scale;
    const dpt = w * (0.75 + rng() * 0.6);
    const h = (kind === 'crate' ? H_MIN * 0.65 : H_MIN + rng() * (H_MAX - H_MIN));

    const a = rng() * Math.PI * 2;
    const r = PLACE_MIN + rng() * (PLACE_MAX - PLACE_MIN);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const foot = Math.hypot(w, dpt) * 0.5;

    // Clear of everything already placed.
    let ok = true;
    for (const p of placed) {
      if (Math.hypot(x - p.x, z - p.z) < foot + p.r + 0.12) { ok = false; break; }
    }
    if (!ok) continue;

    const mod = makeModule(kind, w, h, dpt, mats, rng);
    mod.position.set(x, 0, z);
    mod.rotation.y = rng() * Math.PI * 2;
    g.add(mod);
    placed.push({ x, z, r: foot, h, kind });
  }

  // Join some neighbours into terraces; leave the rest standing alone.
  // Each module links at most once, so clusters stay small and legible.
  const linked = new Set();
  for (let i = 0; i < placed.length; i++) {
    if (linked.has(i)) continue;
    if (rng() < 0.3) continue;               // this one stays solo
    let best = -1, bestD = Infinity;
    for (let j = 0; j < placed.length; j++) {
      if (i === j || linked.has(j)) continue;
      const dd = Math.hypot(placed[i].x - placed[j].x, placed[i].z - placed[j].z);
      if (dd < bestD && dd < 2.0) { bestD = dd; best = j; }
    }
    if (best < 0) continue;
    const tube = makeConnector(placed[i], placed[best], mats);
    if (tube) {
      g.add(tube);
      linked.add(i); linked.add(best);
    }
  }

  g.userData.placed = placed;
  return g;
}
