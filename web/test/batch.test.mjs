import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { shape, tessellate, worldTriangles, toGeometry, batchStatic, LiveBatch } from '../batch.js';

const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const instance = (mesh, i) => { const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m); return m; };

test('identical shapes are shared', () => {
  assert.equal(shape(THREE.BoxGeometry, 1, 2, 3), shape(THREE.BoxGeometry, 1, 2, 3));
  assert.notEqual(shape(THREE.BoxGeometry, 1, 2, 3), shape(THREE.BoxGeometry, 1, 2, 4));
  assert.notEqual(shape(THREE.BoxGeometry, 1, 1, 1), shape(THREE.SphereGeometry, 1, 1, 1));
});

test('tessellate keeps the surface and leaves no gaps', () => {
  const box = worldTriangles(new THREE.BoxGeometry(3, 1, 2), new THREE.Matrix4());
  const out = tessellate(box, 0.5);
  const edges = new Map();
  let area = 0;
  for (let i = 0; i < out.length; i += 18) {
    const p = [0, 6, 12].map(k => new THREE.Vector3(...out.slice(i + k, i + k + 3)));
    area += new THREE.Triangle(...p).getArea();
    for (let k = 0; k < 3; k++) {
      const a = p[k], b = p[(k + 1) % 3];
      assert.ok(a.distanceTo(b) <= 0.5 + 1e-9);
      const key = [a, b].map(v => v.toArray().map(x => x.toFixed(6)).join()).sort().join('|');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  near(area, 2 * (3 * 1 + 3 * 2 + 1 * 2));
  // Every edge of a closed surface belongs to exactly two triangles.
  assert.ok([...edges.values()].every(n => n === 2));
});

test('toGeometry stores equal vertices once', () => {
  const { geometry } = toGeometry(worldTriangles(new THREE.BoxGeometry(1, 1, 1), new THREE.Matrix4()));
  assert.equal(geometry.attributes.position.count, 24);
  assert.equal(geometry.index.count, 36);
});

test('batchStatic merges in world space with each part\'s look, and leaves the rest', () => {
  const root = new THREE.Group();
  root.position.set(10, 0, 0);
  const solid = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({
    color: new THREE.Color(0.1, 0.2, 0.3), emissive: new THREE.Color(0.5, 0, 0), emissiveIntensity: 2,
    roughness: 0.6, metalness: 0.4 }));
  solid.castShadow = true;
  const other = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  other.castShadow = true;
  const glass = new THREE.Mesh(solid.geometry, new THREE.MeshStandardMaterial({ transparent: true }));
  const moving = new THREE.Mesh(solid.geometry, solid.material);
  moving.userData.live = true;
  root.add(solid, other, glass, moving);

  const out = batchStatic([root], { maxEdge: 10 });
  assert.equal(out.length, 1);
  assert.equal(out[0].castShadow, true);
  assert.deepEqual(root.children, [glass, moving]);
  const g = out[0].geometry;
  g.computeBoundingBox();
  near(g.boundingBox.min.x, 9.5); near(g.boundingBox.max.x, 10.5);
  near(g.attributes.color.getY(0), 0.2);
  near(g.attributes.glow.getX(0), 1);
  near(g.attributes.surface.getX(0), 0.6); near(g.attributes.surface.getY(0), 0.4);
});

test('LiveBatch follows position, colour and visibility', () => {
  const root = new THREE.Group();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const [a, b] = [0, 1].map(() => new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
  const holder = new THREE.Group();
  holder.add(a);
  root.add(holder, b);
  const live = new LiveBatch([root]);
  assert.equal(live.meshes.length, 1);
  const mesh = live.meshes[0];
  assert.equal(a.layers.mask, 0, 'the original is not drawn as well');

  a.position.x = 3; b.position.x = 5;
  b.material.emissive.setRGB(0, 0.5, 0); b.material.emissiveIntensity = 3;
  root.updateMatrixWorld();
  live.sync();
  assert.equal(mesh.count, 2);
  assert.equal(instance(mesh, 0).elements[12], 3);
  assert.equal(instance(mesh, 1).elements[12], 5);
  near(mesh.geometry.attributes.glow.getY(1), 1.5);

  // Nothing changed: nothing is uploaded again.
  const was = mesh.instanceMatrix.version;
  live.sync();
  assert.equal(mesh.instanceMatrix.version, was);

  // Hiding a parent hides the part, and the next one takes its place.
  holder.visible = false;
  live.sync();
  assert.equal(mesh.count, 1);
  assert.equal(instance(mesh, 0).elements[12], 5);
  b.visible = false;
  live.sync();
  assert.equal(mesh.visible, false);
});
