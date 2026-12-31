import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Drawing many small meshes in few draw calls.
//
// The scene is modelled as ordinary groups of small meshes, which is easy to
// write and animate but costs one draw call per mesh, and one more in the
// shadow pass. These helpers keep the model and change only how it is drawn:
//
//   batchStatic   meshes that never move, merged into one mesh
//   LiveBatch     meshes that move or change colour, drawn as instances that
//                 are copied from the originals before each frame
//
// Both use one material that takes colour, glow, roughness and metalness from
// the geometry instead of from the material, so parts with different
// materials still go in one call. Only plain opaque MeshStandardMaterials are
// batched; glass, flames and smoke are drawn as they are, because their order
// matters.
// ---------------------------------------------------------------------------

// Identical geometries are shared, so 25 keepers have one head between them.
const cache = new Map();
export function shape(Geometry, ...args) {
  if (!cache.has(Geometry)) cache.set(Geometry, new Map());
  const made = cache.get(Geometry), key = args.join();
  if (!made.has(key)) made.set(key, new Geometry(...args));
  return made.get(key);
}

export function batchable(o) {
  const m = o.material;
  return !!o.isMesh && !o.isInstancedMesh && !!m.isMeshStandardMaterial &&
    !m.transparent && !m.map && m.side === THREE.FrontSide && !m.userData.batch;
}

function batchMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true });
  m.userData.batch = true;
  m.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 glow; attribute vec2 surface;
        varying vec3 vGlow; varying vec2 vSurface;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vGlow = glow; vSurface = surface;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vGlow; varying vec2 vSurface;`)
      .replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = vGlow;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurface.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurface.y;');
  };
  return m;
}

// Split long edges at their midpoint until none is longer than maxEdge. The
// shape stays exactly the same; there are just enough vertices to carry
// lighting that is worked out per vertex (lamps.js). Neighbours agree on
// every split, because it depends only on the edge itself.
// `verts` is a flat list of triangles, 6 numbers a vertex: position, normal.
// `where(a, b)` can limit the splitting to some edges.
export function tessellate(verts, maxEdge, where = () => true) {
  const out = [];
  // Squared length, or 0 for an edge that isn't to be split.
  const len2 = (a, b) => {
    const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    return d > maxEdge * maxEdge && where(a, b) ? d : 0;
  };
  const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  const stack = [];
  for (let i = 0; i < verts.length; i += 18) {
    stack.push([verts.slice(i, i + 6), verts.slice(i + 6, i + 12), verts.slice(i + 12, i + 18)]);
    while (stack.length) {
      const [a, b, c] = stack.pop();
      const ab = len2(a, b), bc = len2(b, c), ca = len2(c, a);
      const long = Math.max(ab, bc, ca);
      if (!long) { out.push(...a, ...b, ...c); continue; }
      if (long === ab) { const m = mid(a, b); stack.push([a, m, c], [m, b, c]); }
      else if (long === bc) { const m = mid(b, c); stack.push([a, b, m], [a, m, c]); }
      else { const m = mid(c, a); stack.push([a, b, m], [m, b, c]); }
    }
  }
  return out;
}

// A geometry's triangles in world space, 6 numbers a vertex.
export function worldTriangles(geometry, matrix) {
  const pos = geometry.attributes.position, nor = geometry.attributes.normal, idx = geometry.index;
  const nm = new THREE.Matrix3().getNormalMatrix(matrix);
  const p = new THREE.Vector3(), n = new THREE.Vector3(), out = [];
  for (let i = 0, count = idx ? idx.count : pos.count; i < count; i++) {
    const v = idx ? idx.getX(i) : i;
    p.fromBufferAttribute(pos, v).applyMatrix4(matrix);
    n.fromBufferAttribute(nor, v).applyMatrix3(nm).normalize();
    out.push(p.x, p.y, p.z, n.x, n.y, n.z);
  }
  return out;
}

// Triangles back to an indexed geometry: equal vertices are stored once.
// `extra` is `extraSize` more numbers for each vertex, returned to match.
export function toGeometry(verts, extra = [], extraSize = 0) {
  const seen = new Map(), index = [], pos = [], nor = [], ext = [];
  const q = new Int32Array(6);
  const known = [];                     // the rounded numbers of each stored vertex
  const same = (at, v) => {
    for (let k = 0; k < 6; k++) if (known[at * 6 + k] !== q[k]) return false;
    for (let k = 0; k < extraSize; k++) if (ext[at * extraSize + k] !== extra[v * extraSize + k]) return false;
    return true;
  };
  for (let i = 0, v = 0; i < verts.length; i += 6, v++) {
    let hash = 0;
    for (let k = 0; k < 6; k++) {
      q[k] = Math.round(verts[i + k] * 1e5);
      hash = Math.imul(hash ^ q[k], 0x5bd1e995);
      hash ^= hash >>> 15;
    }
    let at = seen.get(hash);
    while (at !== undefined && !same(at, v)) at = seen.get(hash = (hash + 1) | 0);
    if (at === undefined) {
      seen.set(hash, at = pos.length / 3);
      known.push(q[0], q[1], q[2], q[3], q[4], q[5]);
      pos.push(verts[i], verts[i + 1], verts[i + 2]);
      nor.push(verts[i + 3], verts[i + 4], verts[i + 5]);
      for (let k = 0; k < extraSize; k++) ext.push(extra[v * extraSize + k]);
    }
    index.push(at);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(index);
  return { geometry: g, extra: ext };
}

// Merge every batchable mesh under `roots` that isn't marked userData.live,
// and take the originals out of the scene. Returns the meshes to add: at most
// one for each combination of casting and receiving shadows.
export function batchStatic(roots, { maxEdge = 1.2 } = {}) {
  const groups = new Map();
  const taken = [];
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    root.traverse(o => {
      if (!batchable(o) || o.userData.live) return;
      const key = `${o.castShadow}|${o.receiveShadow}`;
      if (!groups.has(key)) groups.set(key, { cast: o.castShadow, receive: o.receiveShadow, verts: [], look: [] });
      const g = groups.get(key), m = o.material;
      const verts = tessellate(worldTriangles(o.geometry, o.matrixWorld), maxEdge);
      const e = m.emissiveIntensity;
      const look = [m.color.r, m.color.g, m.color.b, m.emissive.r * e, m.emissive.g * e, m.emissive.b * e,
        m.roughness, m.metalness];
      for (const v of verts) g.verts.push(v);
      for (let i = 0; i < verts.length / 6; i++) g.look.push(...look);
      taken.push(o);
    });
  }
  for (const o of taken) o.removeFromParent();

  const material = batchMaterial();
  return [...groups.values()].map(g => {
    const { geometry, extra } = toGeometry(g.verts, g.look, 8);
    const buf = new THREE.InterleavedBuffer(new Float32Array(extra), 8);
    geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(buf, 3, 0));
    geometry.setAttribute('glow', new THREE.InterleavedBufferAttribute(buf, 3, 3));
    geometry.setAttribute('surface', new THREE.InterleavedBufferAttribute(buf, 2, 6));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = g.cast;
    mesh.receiveShadow = g.receive;
    // Pads and other ground after what stands on them: hidden pixels are free.
    mesh.renderOrder = g.receive && !g.cast ? 1 : 0;
    return mesh;
  });
}

// Is the mesh and everything above it visible?
function shown(o) {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}

// Every batchable mesh under `roots`, drawn as instances: one call for each
// distinct geometry. The originals stay in the scene and are animated as
// before; they are only no longer drawn themselves. Call sync() after moving
// them and before rendering.
export class LiveBatch {
  constructor(roots) {
    this.material = batchMaterial();
    const groups = new Map();
    for (const root of roots) root.traverse(o => {
      if (!batchable(o)) return;
      const key = `${o.geometry.uuid}|${o.castShadow}|${o.receiveShadow}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    });
    this.parts = [...groups.values()].map(sources => {
      const n = sources.length, first = sources[0];
      // Its own geometry object, with the shape's buffers shared.
      const g = new THREE.BufferGeometry();
      g.setIndex(first.geometry.index);
      g.setAttribute('position', first.geometry.attributes.position);
      g.setAttribute('normal', first.geometry.attributes.normal);
      const look = new THREE.InstancedInterleavedBuffer(new Float32Array(n * 8), 8);
      look.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('color', new THREE.InterleavedBufferAttribute(look, 3, 0));
      g.setAttribute('glow', new THREE.InterleavedBufferAttribute(look, 3, 3));
      g.setAttribute('surface', new THREE.InterleavedBufferAttribute(look, 2, 6));
      const mesh = new THREE.InstancedMesh(g, this.material, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      mesh.frustumCulled = false;       // the instances roam the whole board
      for (const o of sources) o.layers.disableAll();
      return { mesh, sources, look };
    });
    this.meshes = this.parts.map(p => p.mesh);
  }

  sync() {
    for (const { mesh, sources, look } of this.parts) {
      const mats = mesh.instanceMatrix.array, a = look.array;
      let n = 0, moved = false, changed = false;
      const put = (arr, i, v) => {
        v = Math.fround(v);
        if (arr[i] === v) return false;
        arr[i] = v;
        return true;
      };
      for (const o of sources) {
        if (!shown(o)) continue;
        const e = o.matrixWorld.elements, m = o.material, k = m.emissiveIntensity;
        for (let i = 0, at = n * 16; i < 16; i++) moved = put(mats, at + i, e[i]) || moved;
        const at = n * 8;
        changed = put(a, at, m.color.r) || changed;
        changed = put(a, at + 1, m.color.g) || changed;
        changed = put(a, at + 2, m.color.b) || changed;
        changed = put(a, at + 3, m.emissive.r * k) || changed;
        changed = put(a, at + 4, m.emissive.g * k) || changed;
        changed = put(a, at + 5, m.emissive.b * k) || changed;
        changed = put(a, at + 6, m.roughness) || changed;
        changed = put(a, at + 7, m.metalness) || changed;
        n++;
      }
      mesh.count = n;
      mesh.visible = n > 0;
      if (moved) mesh.instanceMatrix.needsUpdate = true;
      if (changed) look.needsUpdate = true;
    }
  }
}
