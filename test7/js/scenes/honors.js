// Scale, as a picture: 30,000 dots, one per FTC team, laid out from the
// centre in rank order (a sunflower spiral), with #14 picked out. An
// illustration of the size of the field, not real rankings data.

import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, MathUtils, Points, ShaderMaterial, Vector3 } from '../../vendor/three.js';
import { Look, Sketch, dust, ink, seeded, shared } from '../lib/xray.js';
import { DeckScene, shot } from './base.js';

const TEAMS = 30000;
const RADIUS = 12;
const MARK = 14;
const GOLD = new Color('#FFB547');

export const rankAt = (i, out = new Vector3()) => {
  const r = (RADIUS / Math.sqrt(TEAMS)) * Math.sqrt(i - 0.5);
  const a = i * 2.399963229728653;
  return out.set(Math.cos(a) * r, 0, Math.sin(a) * r);
};

export class Honors extends DeckScene {
  constructor(opts) {
    super({ mode: 0, vignette: 0.55, grain: 0.035, background: '#000000', ...opts });
    this.mark = rankAt(MARK);
    this.pin = this.mark.clone().setY(0.34);
    this.anchors = { mark: this.pin };
    const m = this.mark.toArray();
    this.list = [
      shot([1.2, 0, 0], 0, 64, 27, { fov: 36, shift: [0.2, 0], tall: { back: 0.85, lift: 0.12 } }),
      shot([m[0], 0.12, m[2]], 25, 40, 1.45, { fov: 34, shift: [0.2, 0.02] }),
      shot([0, 0, 0], 58, 12, 9.5, { fov: 34, shift: [0.22, 0.04], tall: { back: 0.9 } }),
    ];
  }

  build() {
    const pos = new Float32Array(TEAMS * 3);
    const rank = new Float32Array(TEAMS);
    const p = new Vector3();
    const rand = seeded(9);
    for (let i = 1; i <= TEAMS; i++) {
      rankAt(i, p);
      pos.set([p.x, (rand() - 0.5) * 0.01, p.z], (i - 1) * 3);
      rank[i - 1] = i;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aRank', new BufferAttribute(rank, 1));
    this.uniforms = {
      uBuild: { value: 0 },
      uTime: { value: 0 },
      uPixelRatio: shared.uPixelRatio,
      uGold: { value: ink(GOLD) },
      uFocus: { value: 0 },
    };
    const dots = new Points(g, new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aRank;
        uniform float uBuild, uTime, uPixelRatio, uFocus;
        uniform vec3 uGold;
        varying vec3 vC;
        varying float vA;
        float hash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float r = length(position.xz) / ${RADIUS.toFixed(1)};
          float on = smoothstep(r - 0.04, r + 0.02, uBuild * 1.1);
          bool mark = aRank == ${MARK.toFixed(1)};
          bool top = aRank < ${MARK.toFixed(1)};
          float near = clamp(4.0 / -mv.z, 1.0, 8.0);
          float size = mark ? 7.0 : top ? 4.2 : 2.4 + 1.2 * hash(aRank);
          gl_PointSize = size * near * uPixelRatio * mix(1.8, 1.0, on);
          float tw = 0.75 + 0.25 * sin(uTime * (0.5 + hash(aRank * 1.7) * 1.5) + aRank);
          vec3 warm = mix(vec3(1.0, 0.93, 0.82), uGold, 0.25 + 0.5 * hash(aRank * 3.1));
          vC = mark ? uGold : top ? vec3(0.95, 0.96, 1.0) : warm;
          float dim = mark ? 1.0 : mix(1.0, 0.35, uFocus);
          vA = on * dim * (mark ? 1.0 : top ? 0.95 : (0.42 + 0.5 * hash(aRank * 0.37)) * tw * (1.0 - 0.35 * r));
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC;
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = vA * (1.0 - smoothstep(0.28, 0.5, d));
          if (a < 0.003) discard;
          gl_FragColor = vec4(vC, a);
        }`,
    }));
    dots.frustumCulled = false;
    this.scene.add(dots);

    // #14: two rings and a pin up to its label.
    const gold = new Look({ color: GOLD, lineAlpha: 0.9, dotAlpha: 0.9, dotSize: 2.4 });
    this.markLook = gold;
    const m = this.mark;
    const sk = new Sketch()
      .ring([m.x, 0.002, m.z], 0.05, { n: 64 })
      .ring([m.x, 0.002, m.z], 0.075, { n: 64 })
      .line([m.x, 0, m.z], [m.x, this.pin.y, m.z])
      .dot([m.x, this.pin.y, m.z]);
    this.scene.add(sk.object(gold));
    this.scene.add(dust(2400, [-14, 0.2, -14, 14, 6, 14], seeded(4), { size: 1.2 }));
  }

  update(dt) {
    const b = this.reduced ? 1 : MathUtils.clamp(this.age / 2.6, 0, 1);
    this.uniforms.uBuild.value = b;
    this.uniforms.uTime.value = this.reduced ? 0 : this.time;
    const focus = this.beat === 1 ? 1 : 0;
    this.uniforms.uFocus.value += (focus - this.uniforms.uFocus.value) * (this.reduced ? 1 : 1 - Math.exp(-dt * 2.5));
    this.markLook.build.value = MathUtils.clamp((b - 0.3) / 0.5, 0, 1);
  }

  prepare(renderer) {
    const d = this.cur ? this.cur.dist : 10;
    shared.uFogNear.value = d + 4;
    shared.uFogFar.value = d + 30;
    shared.uTime.value = this.reduced ? 0 : this.time;
    const dpr = renderer.getPixelRatio();
    shared.uPixelRatio.value = dpr;
    shared.uLineGain.value = 1 + 0.45 * (dpr - 1);
  }
}
