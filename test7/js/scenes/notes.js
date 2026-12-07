// Notes: one arm that dissolves into noise and settles back, the way a
// diffusion model draws a sample, in front of a screen of static that rises
// and falls with it. Decorative.

import { Mesh, PlaneGeometry, ShaderMaterial } from '../../vendor/three.js';
import { DenoiseSubject, floorPad } from '../lib/subjects.js';
import { dust, seeded, setDetail, shared } from '../lib/xray.js';
import { DeckScene } from './base.js';

export class Notes extends DeckScene {
  constructor(opts) {
    super({ mode: 0, vignette: 0.55, grain: 0.04, background: '#040405', ...opts });
  }

  needs() { return ['kin', 'xray:panda', 'clip:solo']; }

  build(a) {
    const solo = a['clip:solo'];
    const q = solo.armState(0, solo.at(2.6), new Float32Array(9));
    this.subject = new DenoiseSubject({ kin: a.kin, xray: a['xray:panda'], at: [0, 0, 0], rotY: 0.4, q });
    this.scene.add(this.subject.group);
    this.scene.add(floorPad([0, 0, 0], 1.3, seeded(40), this.subject.look.build));
    this.scene.add(dust(2600, [-5, -0.5, -5, 5, 4, 5], seeded(12), { size: 1.3 }));

    // Static on the "screen" behind everything.
    this.static = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { uLevel: { value: 0 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.999, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uLevel, uTime;
        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        void main() {
          float n = hash12(floor(gl_FragCoord.xy / 2.0) + floor(uTime * 24.0) * 13.0);
          float bar = 0.85 + 0.15 * sin(gl_FragCoord.y * 0.02 - uTime * 3.0);
          gl_FragColor = vec4(vec3(n * uLevel * 0.16 * bar + 0.015), 1.0);
        }`,
    }));
    this.static.frustumCulled = false;
    this.static.renderOrder = -10;
    this.scene.add(this.static);
  }

  update() {
    const s = this.subject;
    s.look.build.value = this.reduced ? 1 : Math.min(1, this.age / 2.4);
    if (this.reduced) s.still();
    else s.update(this.time);
    this.static.material.uniforms.uLevel.value = 1 - s.noise.value;
    this.static.material.uniforms.uTime.value = this.reduced ? 0 : this.time;
  }

  prepare(renderer) {
    const d = this.cur ? this.cur.dist : 2.5;
    shared.uFogNear.value = d + 1.2;
    shared.uFogFar.value = d + 5;
    shared.uTime.value = this.reduced ? 0 : this.time;
    const dpr = renderer.getPixelRatio();
    shared.uPixelRatio.value = dpr;
    shared.uLineGain.value = 1 + 0.45 * (dpr - 1);
    setDetail(this.subject.lod, 1);
  }
}
