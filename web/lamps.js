import * as THREE from 'three';

// ---------------------------------------------------------------------------
// The habitats' lamps.
//
// One lamp per app is far too many for real lights: three.js works out every
// light for every pixel, near or far, and that was four fifths of the time a
// frame took. These use the same falloff as a THREE.PointLight, but are
// worked out per vertex and light only the matt part of a surface. Static
// geometry is split finely enough (batch.js) for that not to show.
// ---------------------------------------------------------------------------

export class LampField {
  // lamps: { position: Vector3 (world), color: Color, intensity, distance }
  constructor(lamps, maxVertexUniforms = 256) {
    // Two uniforms a lamp; leave room for the ones three.js needs.
    this.lamps = lamps.slice(0, Math.floor((maxVertexUniforms - 64) / 2));
    this.at = { value: this.lamps.map(l => new THREE.Vector4(...l.position, l.distance)) };
    this.light = { value: this.lamps.map(() => new THREE.Vector3()) };
    this.update();
  }

  // Call after changing an intensity or colour.
  update() {
    this.lamps.forEach((l, i) => this.light.value[i]
      .set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity));
  }

  // Make a MeshStandardMaterial receive the lamps.
  apply(material) {
    if (!this.lamps.length || material.userData.lamps) return;
    material.userData.lamps = true;
    const before = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      before.call(material, shader, renderer);
      shader.uniforms.lampAt = this.at;
      shader.uniforms.lampLight = this.light;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform vec4 lampAt[${this.lamps.length}];
          uniform vec3 lampLight[${this.lamps.length}];
          varying vec3 vLamps;`)
        .replace('#include <fog_vertex>', `#include <fog_vertex>
          vec4 lampP = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            lampP = instanceMatrix * lampP;
          #endif
          lampP = modelMatrix * lampP;
          vec3 lampN = inverseTransformDirection(normalize(transformedNormal), viewMatrix);
          vLamps = vec3(0.0);
          for (int i = 0; i < ${this.lamps.length}; i++) {
            vec3 toLamp = lampAt[i].xyz - lampP.xyz;
            float d2 = dot(toLamp, toLamp);
            float r2 = d2 / (lampAt[i].w * lampAt[i].w);
            float window = max(1.0 - r2 * r2, 0.0);
            float facing = max(dot(lampN, toLamp), 0.0) * inversesqrt(max(d2, 1e-6));
            vLamps += lampLight[i] * (facing * window * window / max(d2, 0.01));
          }`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vLamps;`)
        .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
          irradiance += vLamps;`);
    };
    // Same lamps and same material patch: same program.
    const kind = material.userData.batch ? 'batch' : 'plain';
    material.customProgramCacheKey = () => `lamps-${kind}-${this.lamps.length}`;
  }
}
