import * as THREE from 'three';
import { shape, tessellate, toGeometry, worldTriangles } from './batch.js';

// ---------------------------------------------------------------------------
// Moon curvature.
// The surface is a sphere of radius MOON_R whose top is tangent to y=0, so a
// point at horizontal distance d from the origin sits slightly below zero.
// ---------------------------------------------------------------------------
export const MOON_R = 150;

// Hub hexagon radius. The health dome spans the full pad.
// Kept equal to TILE_R so the centre tile matches every other tile.
export const HUB_PAD_R = 3.3;

export function surfaceY(dist) {
  const r2 = MOON_R * MOON_R - dist * dist;
  return r2 <= 0 ? -MOON_R : Math.sqrt(r2) - MOON_R;
}

// Orient a flat object so it lies tangent to the curved surface at (x, z).
export function layOnSurface(obj, x, z) {
  const dist = Math.hypot(x, z);
  obj.rotation.set(-Math.PI / 2, 0, 0);
  if (dist < 1e-4) return;
  // Tilt away from the pole by the angle subtended at the moon's centre.
  const tilt = Math.asin(Math.min(1, dist / MOON_R));
  obj.rotateOnWorldAxis(new THREE.Vector3(-z / dist, 0, x / dist), tilt);
}

// Seat an upright object (a keeper, a habitat) on the curved surface.
export function seatOnSurface(obj, x, z) {
  const dist = Math.hypot(x, z);
  obj.position.set(x, surfaceY(dist), z);
  if (dist < 1e-4) { obj.rotation.x = 0; obj.rotation.z = 0; return; }
  const tilt = Math.asin(Math.min(1, dist / MOON_R));
  // Lean outward so "up" follows the sphere normal.
  obj.rotation.x = tilt * (z / dist);
  obj.rotation.z = -tilt * (x / dist);
}

// The moon base: ground, habitats, and connecting walkways.

// litR: how far from the centre the habitats' lamps reach.
export function createGround(litR = 35) {
  const g = new THREE.Group();

  const regolith = new THREE.MeshStandardMaterial({ color: 0x8f8b85, roughness: 1 });

  // A round moon: a large sphere positioned so its north pole sits at y=0.
  // MOON_R controls how pronounced the curvature reads — small enough to see
  // the horizon fall away, large enough that the base still feels flat.
  //
  // Only the upper half: the camera never gets to see the rest. The part under
  // the base is split into small triangles, which carry the lamps' light.
  const sphere = worldTriangles(
    new THREE.SphereGeometry(MOON_R, 96, 32, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.Matrix4().makeTranslation(0, -MOON_R, 0));
  const near = v => Math.hypot(v[0], v[2]) < litR;
  const moon = new THREE.Mesh(
    toGeometry(tessellate(sphere, 2, (a, b) => near(a) || near(b))).geometry, regolith);
  moon.receiveShadow = true;
  moon.renderOrder = 2;         // last, so what stands on it hides it for free
  moon.userData.live = true;    // split as it should be already; don't merge it
  g.add(moon);

  // Faint hex lattice on the surface, densest near the base.
  const latticeMat = new THREE.MeshBasicMaterial({
    color: 0xa8a49d, transparent: true, opacity: 0.14,
  });
  const HEX_R = 1.5;
  const dx = HEX_R * Math.sqrt(3);
  const dz = HEX_R * 1.5;
  const hexes = [];
  for (let row = -8; row <= 8; row++) {
    for (let col = -8; col <= 8; col++) {
      const x = (col + (row % 2 ? 0.5 : 0)) * dx;
      const z = row * dz;
      const dist = Math.hypot(x, z);
      if (dist > 20) continue;
      const ring = new THREE.Mesh(shape(THREE.RingGeometry, HEX_R * 0.94, HEX_R, 6), latticeMat);
      ring.position.set(x, surfaceY(dist) + 0.008, z);
      layOnSurface(ring, x, z);
      ring.updateMatrix();
      for (const v of worldTriangles(ring.geometry, ring.matrix)) hexes.push(v);
    }
  }
  const lattice = new THREE.Mesh(toGeometry(hexes).geometry, latticeMat);
  lattice.renderOrder = -1;   // on the ground, so under anything see-through
  g.add(lattice);

  // Scatter craters so the surface is not a flat disc.
  const craterMat = new THREE.MeshStandardMaterial({ color: 0x817d78, roughness: 1 });
  for (let i = 0; i < 26; i++) {
    const r = 0.6 + Math.random() * 2.4;
    const ring = new THREE.Mesh(new THREE.RingGeometry(r * 0.55, r, 6), craterMat);
    const a = Math.random() * Math.PI * 2;
    const d = 7 + Math.random() * 17;
    const cx = Math.cos(a) * d, cz = Math.sin(a) * d;
    ring.position.set(cx, surfaceY(d) + 0.012, cz);
    layOnSurface(ring, cx, cz);
    ring.receiveShadow = true;
    g.add(ring);
  }
  return g;
}

// One habitat dome per service.
export function createHabitat(service, plot) {
  const g = new THREE.Group();
  g.position.set(plot.x, 0, plot.z);

  const lit = service.state !== 'OFFLINE';
  const tint = new THREE.Color(service.color);

  // Hexagonal base platform. `radialSegments: 6` on a cylinder gives a clean
  // hex prism; the half-segment rotation puts a flat edge toward the hub.
  // Straight-sided prism at exactly the tile radius, so neighbouring tiles
  // meet flush instead of their flared bases colliding.
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(TILE_R, TILE_R, 0.18, 6),
    new THREE.MeshStandardMaterial({ color: 0x5b5f6b, roughness: 0.85 })
  );
  pad.position.y = 0.09;
  pad.rotation.y = 0;   // flat edge toward each neighbour; see note in computePlots
  pad.receiveShadow = true;
  g.add(pad);

  // Border drawn edge by edge, not as one ring: edges shared with another
  // tile in the same namespace are omitted, so a group of tiles reads as a
  // single larger tile with one continuous outline.
  const rimMat = new THREE.MeshStandardMaterial({
    color: lit ? tint : 0x555963,
    emissive: lit ? tint : 0x000000,
    emissiveIntensity: lit ? 0.75 : 0,
    roughness: 0.4,
  });

  // A hex of circumradius R drawn at rotation.y = 0 has vertices at
  // 30, 90, 150... degrees, so edge i spans vertex i to vertex i+1 and its
  // midpoint faces 0, 60, 120... — the same directions as HEX_DIRS.
  const edgeLen = TILE_R;                       // side length == circumradius
  const inradius = TILE_R * Math.cos(Math.PI / 6);
  const shared = plot.shared ?? [false, false, false, false, false, false];

  for (let i = 0; i < 6; i++) {
    if (shared[i]) continue;                    // internal seam: leave it open
    const a = (i * Math.PI) / 3;                // edge normal direction
    const bar = new THREE.Mesh(
      shape(THREE.BoxGeometry, 0.09, 0.09, edgeLen + 0.09), rimMat);
    bar.userData.live = true;                   // keeps following rimMat
    bar.position.set(Math.cos(a) * inradius, 0.2, Math.sin(a) * inradius);
    bar.rotation.y = -a;                        // lie along the edge
    g.add(bar);
  }
  const rim = g;                                // kept for userData below

  // Mast with a lamp at the top, lighting the plot.
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.08, 2.6, 10),
    new THREE.MeshStandardMaterial({ color: 0x8d929e, roughness: 0.6, metalness: 0.35 })
  );
  mast.position.set(plot.radius * 0.62, 1.48, -plot.radius * 0.62);
  mast.castShadow = true;
  g.add(mast);

  const lampHead = new THREE.Mesh(
    shape(THREE.SphereGeometry, 0.15, 14, 10),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: lit ? tint : 0x22262e,
      emissiveIntensity: lit ? 2.2 : 0,
    })
  );
  lampHead.position.set(plot.radius * 0.62, 2.78, -plot.radius * 0.62);
  g.add(lampHead);
  lampHead.userData.live = true;
  g.userData.lampHead = lampHead;

  // Interior glow, so a healthy habitat looks inhabited. Not a real light:
  // main.js hands these to a LampField, with the position in the world.
  if (lit) {
    g.userData.lamp = {
      color: tint, intensity: 5, distance: plot.radius * 3.6,
      position: new THREE.Vector3(plot.radius * 0.62, 2.7, -plot.radius * 0.62),
    };
  }

  g.userData.service = service;

  return g;
}

// Central hub — a dome whose colour reports overall Pi health.
export function createHub() {
  const g = new THREE.Group();

  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(HUB_PAD_R, HUB_PAD_R, 0.3, 6),
    new THREE.MeshStandardMaterial({ color: 0x5b5f6b, roughness: 0.85 })
  );
  pad.position.y = 0.15;
  pad.rotation.y = 0;   // flat edge toward each neighbour; see note in computePlots
  pad.receiveShadow = true;
  g.add(pad);

  // The health dome. Colour and opacity are driven by updateHub().
  const domeMat = new THREE.MeshStandardMaterial({
    color: 0x5bc98a,
    emissive: 0x5bc98a,
    emissiveIntensity: 0.5,
    transparent: true,
    opacity: 0.34,
    roughness: 0.1,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  // Faceted hex dome: low-poly sphere segments read as panel facets, matching
  // the hexagonal language of the pads.
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(HUB_PAD_R, 6, 4, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
  dome.position.y = 0.3;
  dome.rotation.y = Math.PI / 6;   // sphere seams are offset a half-segment from the pad
  g.add(dome);

  // Wireframe over the facets, so the panel edges catch the light.
  const frame = new THREE.Mesh(
    new THREE.SphereGeometry(HUB_PAD_R + 0.02, 6, 4, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xc9cfdb, wireframe: true, transparent: true, opacity: 0.5 })
  );
  frame.position.y = 0.3;
  frame.rotation.y = Math.PI / 6;   // must match the dome
  g.add(frame);

  // Hex rim where the dome meets the core.
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(HUB_PAD_R, 0.05, 6, 6),
    new THREE.MeshStandardMaterial({ color: 0xc9cfdb, roughness: 0.45, metalness: 0.5 })
  );
  rim.position.y = 0.32;
  rim.rotation.x = Math.PI / 2;
  rim.rotation.z = Math.PI / 6;   // matches the pad
  g.add(rim);

  // Interior light, tinted to match health.
  const lamp = new THREE.PointLight(0x5bc98a, 6, 26, 2);
  lamp.position.y = 1.8;
  g.add(lamp);

  g.userData = { dome, frame, lamp };
  return g;
}

// Drive hub colour from an evaluateHost() result.
export function updateHub(hub, health, style, t) {
  const c = new THREE.Color(style[health.level].color);
  const { dome, frame, lamp } = hub.userData;

  dome.material.color.copy(c);
  dome.material.emissive.copy(c);
  frame.material.color.copy(c);
  lamp.color.copy(c);

  // Healthy: steady. Warn: slow breath. Crit: urgent pulse.
  if (health.level === 'CRIT') {
    const p = 0.5 + Math.abs(Math.sin(t * 3.1));
    dome.material.emissiveIntensity = 0.45 + p * 0.85;
    dome.material.opacity = 0.34 + p * 0.16;
    lamp.intensity = 6 + p * 7;
  } else if (health.level === 'WARN') {
    const p = 0.5 + Math.sin(t * 1.5) * 0.5;
    dome.material.emissiveIntensity = 0.4 + p * 0.4;
    dome.material.opacity = 0.32 + p * 0.07;
    lamp.intensity = 5.5 + p * 3;
  } else {
    dome.material.emissiveIntensity = 0.45 + Math.sin(t * 0.9) * 0.08;
    dome.material.opacity = 0.32;
    lamp.intensity = 6;
  }
}

export function createStarfield() {
  const count = 1400;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Distribute on a large sphere, biased above the horizon.
    const a = Math.random() * Math.PI * 2;
    const y = Math.random() * 0.85 + 0.05;
    const r = Math.sqrt(1 - y * y);
    pos[i * 3] = Math.cos(a) * r * 150;
    pos[i * 3 + 1] = y * 150;
    pos[i * 3 + 2] = Math.sin(a) * r * 150;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.55, sizeAttenuation: true }));
}

// Distant earth, for scale and a bit of colour in the sky.
export function createEarth() {
  const g = new THREE.Group();
  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 32, 24),
    new THREE.MeshStandardMaterial({ color: 0x2b5fa8, emissive: 0x16304f, emissiveIntensity: 0.6, roughness: 0.9 })
  );
  g.add(earth);
  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(4.6, 32, 24),
    new THREE.MeshBasicMaterial({ color: 0x6fa8dc, transparent: true, opacity: 0.13, side: THREE.BackSide })
  );
  g.add(halo);
  g.position.set(-34, 20, -46);
  return g;
}

// Catan-style hex tiling.
//
// Every tile is the same size and shares full edges with its neighbours: the
// hub in the centre, six plots ringed around it. All hexes are drawn with
// rotation.y = PI/6 so their flat edges face 0, 60, 120... degrees; on that
// orientation neighbouring centres are exactly 2 * inradius apart, where
// inradius = circumradius * cos(30). Using one radius everywhere means the
// ring spacing and the neighbour spacing come out identical automatically.
const COS30 = Math.cos(Math.PI / 6);

// Shared outer radius of every hex tile (hub and plots alike).
export const TILE_R = 3.3;

// Centre-to-centre distance between two touching tiles.
export const TILE_PITCH = 2 * TILE_R * COS30;

// Axial hex coordinates spiralling outward from the centre, so any number of
// plots packs into a compact honeycomb. Ring 0 is the hub itself, so plots
// start at ring 1.
function hexSpiral(count) {
  const out = [];
  const DIRS = [[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
  for (let ring = 1; out.length < count; ring++) {
    // Step out to the ring, then walk its six sides. Starting on DIRS[4] and
    // walking from side 0 keeps every cell distinct.
    let q = DIRS[4][0] * ring, r = DIRS[4][1] * ring;
    for (let side = 0; side < 6 && out.length < count; side++) {
      for (let step = 0; step < ring && out.length < count; step++) {
        out.push({ q, r });
        q += DIRS[side][0];
        r += DIRS[side][1];
      }
    }
  }
  return out;
}

// Axial (q,r) -> world XZ for pointy-top hexes drawn with rotation.y = PI/6.
function axialToWorld(q, r) {
  return {
    x: TILE_PITCH * (q + r / 2),
    z: TILE_PITCH * (r * COS30),
  };
}

// Neighbours of an axial cell, in the six hex-edge directions.
const HEX_DIRS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];

const key = (q, r) => `${q},${r}`;

// Lay services out so every namespace occupies a CONTIGUOUS block of tiles.
// Shared borders inside a namespace are then drawn faintly (see createHabitat),
// which makes each group read as one larger tile.
//
// Namespaces are placed largest-first, each growing outward from the free cell
// nearest the centre, so big groups sit in the middle and singletons fill the
// rim.
export function computePlots(services) {
  const order = [];
  const byNs = new Map();
  for (const s of services) {
    const ns = s.namespace ?? s.blurb ?? '';
    if (!byNs.has(ns)) { byNs.set(ns, []); order.push(ns); }
    byNs.get(ns).push(s);
  }

  // Largest namespace first; ties broken by name so layout is stable.
  const groups = order
    .map(ns => ({ ns, items: byNs.get(ns) }))
    .sort((a, b) => b.items.length - a.items.length || a.ns.localeCompare(b.ns));

  const taken = new Map();          // "q,r" -> service id
  const placed = new Map();         // service id -> {q, r}

  // Candidate cells, cheapest (nearest the origin) first.
  const dist2 = c => {
    const { x, z } = axialToWorld(c.q, c.r);
    return x * x + z * z;
  };

  for (const { items } of groups) {
    // Seed: the free cell closest to the centre that touches an existing tile
    // (or the centre itself for the first group), so the board stays compact.
    let seed = null;
    if (taken.size === 0) {
      seed = { q: 0, r: 0 };
    } else {
      const frontier = [];
      for (const k of taken.keys()) {
        const [q, r] = k.split(',').map(Number);
        for (const [dq, dr] of HEX_DIRS) {
          const n = { q: q + dq, r: r + dr };
          if (!taken.has(key(n.q, n.r))) frontier.push(n);
        }
      }
      frontier.sort((a, b) => dist2(a) - dist2(b));
      seed = frontier[0];
    }

    // Grow the group outward from its seed, always taking the free neighbour
    // nearest the seed, so the block stays clustered rather than snaking.
    const cells = [seed];
    taken.set(key(seed.q, seed.r), items[0].id);
    while (cells.length < items.length) {
      const options = [];
      for (const c of cells) {
        for (const [dq, dr] of HEX_DIRS) {
          const n = { q: c.q + dq, r: c.r + dr };
          if (taken.has(key(n.q, n.r))) continue;
          if (options.some(o => o.q === n.q && o.r === n.r)) continue;
          options.push(n);
        }
      }
      if (!options.length) break;       // board is full; should not happen
      options.sort((a, b) => dist2(a) - dist2(b));
      const next = options[0];
      cells.push(next);
      taken.set(key(next.q, next.r), items[cells.length - 1].id);
    }

    items.forEach((svc, i) => {
      if (cells[i]) placed.set(svc.id, cells[i]);
    });
  }

  // Emit in the caller's original order, and record which neighbours share a
  // namespace so the renderer can hide those internal borders.
  return services.map(svc => {
    const cell = placed.get(svc.id) ?? { q: 0, r: 0 };
    const { x, z } = axialToWorld(cell.q, cell.r);
    const ns = svc.namespace ?? svc.blurb ?? '';

    // Which of the six edges face a tile in the same namespace?
    const shared = HEX_DIRS.map(([dq, dr]) => {
      const id = taken.get(key(cell.q + dq, cell.r + dr));
      if (!id) return false;
      const other = services.find(o => o.id === id);
      return !!other && (other.namespace ?? other.blurb ?? '') === ns;
    });

    return { id: svc.id, x, z, q: cell.q, r: cell.r, radius: TILE_R - 0.65, namespace: ns, shared };
  });
}

// How far the board extends, for camera framing and roam bounds.
export function boardRadius(count) {
  let maxR = TILE_PITCH;
  for (const c of hexSpiral(Math.max(count, 1))) {
    const { x, z } = axialToWorld(c.q, c.r);
    maxR = Math.max(maxR, Math.hypot(x, z));
  }
  return maxR + TILE_R;
}

// ---------------------------------------------------------------------------
// Floating problem text above the hub dome.
// Drawn to a canvas texture on a sprite so it always faces the camera.
// ---------------------------------------------------------------------------

const LINE_H = 46;
const PAD = 20;

export function createHubLabel() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;

  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false,
  }));
  sprite.position.set(0, 5.4, 0);
  sprite.renderOrder = 10;
  sprite.visible = false;
  sprite.userData = { canvas, ctx: canvas.getContext('2d'), tex, sig: null };
  return sprite;
}

// Redraw only when the message set changes — canvas work is not free.
export function updateHubLabel(sprite, health, style) {
  const { canvas, ctx, tex } = sprite.userData;

  if (health.level === 'OK') {
    if (sprite.visible) sprite.visible = false;
    return;
  }

  const sig = health.level + '|' + health.problems.join('|');
  if (sig === sprite.userData.sig) { sprite.visible = true; return; }
  sprite.userData.sig = sig;

  const lines = health.problems;
  const h = PAD * 2 + LINE_H * lines.length + 8;
  canvas.height = Math.max(96, h);

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Rounded plate behind the text, tinted by severity.
  const accent = '#' + style[health.level].color.toString(16).padStart(6, '0');
  const w = canvas.width, r = 22;
  ctx.beginPath();
  ctx.moveTo(r, 0); ctx.lineTo(w - r, 0); ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, canvas.height - r); ctx.quadraticCurveTo(w, canvas.height, w - r, canvas.height);
  ctx.lineTo(r, canvas.height); ctx.quadraticCurveTo(0, canvas.height, 0, canvas.height - r);
  ctx.lineTo(0, r); ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fillStyle = 'rgba(12,14,20,0.86)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = accent;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    const y = PAD + LINE_H * (i + 0.5) + 4;
    ctx.font = '600 34px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillStyle = i === 0 ? accent : '#e7ebf3';
    ctx.fillText(line, w / 2, y);
  });

  tex.image = canvas;
  tex.needsUpdate = true;

  // Keep the sprite's aspect ratio matched to the canvas.
  const scale = 6.2;
  sprite.scale.set(scale, scale * (canvas.height / canvas.width), 1);
  sprite.position.y = 5.1 + (canvas.height / canvas.width) * scale * 0.5;
  sprite.visible = true;
}
