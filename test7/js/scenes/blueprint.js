// A competition robot's team CAD as a drawing: edges and surface samples in
// pale ink on blueprint paper, over a drafting grid, with plain dimension
// lines (no numbers) around it. Beats move between an isometric view and
// near-orthographic elevations.

import { AdditiveBlending, Color, Group, MathUtils, Mesh, PlaneGeometry, ShaderMaterial } from '../../vendor/three.js';
import { Look, Sketch, ink, lodObjects, setDetail, shared, xrayObject } from '../lib/xray.js';
import { DeckScene, shot } from './base.js';

export class Blueprint extends DeckScene {
  constructor({ model, paper, line, accent, side = 1, views = ['iso', 'front'], ...opts }) {
    super({ mode: 0, vignette: 0.55, grain: 0.04, background: paper, ...opts });
    this.model = model;
    this.ink = new Color(line);
    this.accent = new Color(accent);
    this.side = side; // +1: text on the left, so the drawing sits right
    this.views = views;
    this.angle = 0;
  }

  needs() { return [`xray:${this.model}`]; }

  build(a) {
    const xray = a[`xray:${this.model}`];
    const [w, h, d] = xray.meta.size;
    this.size = { w, h, d };
    this.turn = new Group();
    this.scene.add(this.turn);
    this.look = new Look({ color: this.ink, lineAlpha: 0.3, dotAlpha: 0.34, dotSize: 1.25, base: 0, height: h });
    for (const part of Object.values(xray.parts)) this.turn.add(xrayObject(part, this.look, { lod: true }));
    this.lod = lodObjects(this.turn);

    // Dimension lines: width along the front, depth down the side, height
    // up the back corner. Architectural ticks at the ends.
    const dim = new Look({ color: this.accent, lineAlpha: 0.75, dotAlpha: 0, build: this.look.build });
    const sk = new Sketch();
    const g = 0.09;
    const t = 0.018;
    const tick = (p) => sk.line([p[0] - t, p[1], p[2] + t], [p[0] + t, p[1], p[2] - t]);
    const y = 0.001;
    const zf = d / 2 + g;
    sk.line([-w / 2, y, zf], [w / 2, y, zf]);
    sk.line([-w / 2, y, d / 2 + 0.015], [-w / 2, y, zf + 0.03]).line([w / 2, y, d / 2 + 0.015], [w / 2, y, zf + 0.03]);
    tick([-w / 2, y, zf]);
    tick([w / 2, y, zf]);
    const xs = w / 2 + g;
    sk.line([xs, y, -d / 2], [xs, y, d / 2]);
    sk.line([w / 2 + 0.015, y, -d / 2], [xs + 0.03, y, -d / 2]).line([w / 2 + 0.015, y, d / 2], [xs + 0.03, y, d / 2]);
    tick([xs, y, -d / 2]);
    tick([xs, y, d / 2]);
    const xh = -w / 2 - g;
    sk.line([xh, 0, -d / 2], [xh, h, -d / 2]);
    sk.line([-w / 2 - 0.015, h, -d / 2], [xh - 0.03, h, -d / 2]);
    sk.line([xh - t, -t, -d / 2], [xh + t, t, -d / 2]).line([xh - t, h - t, -d / 2], [xh + t, h + t, -d / 2]);
    // Centre mark.
    sk.line([-0.05, y, 0], [0.05, y, 0]).line([0, y, -0.05], [0, y, 0.05]);
    this.turn.add(sk.object(dim));
    const ring = new Sketch().ring([0, 0.001, 0], Math.hypot(w, d) * 0.62, { n: 160 });
    this.scene.add(ring.object(new Look({ color: this.accent, lineAlpha: 0.28, dotAlpha: 0, build: this.look.build })));

    // The drafting grid on the floor: fine lines every 5 cm, heavier every
    // 25 cm, fading out from the middle.
    const paperInk = ink(this.ink);
    this.grid = new Mesh(new PlaneGeometry(14, 14), new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
      uniforms: { uColor: { value: paperInk }, uBuild: this.look.build },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uBuild;
        varying vec2 vP;
        float grid(vec2 p, float s, float w) {
          vec2 g = abs(fract(p / s - 0.5) - 0.5) / fwidth(p / s);
          return 1.0 - min(min(g.x, g.y) / w, 1.0);
        }
        void main() {
          float r = length(vP);
          float fade = (1.0 - smoothstep(0.6, 3.2, r)) * smoothstep(0.0, 1.0, uBuild * 1.6 - r * 0.25);
          float a = grid(vP, 0.05, 1.0) * 0.07 + grid(vP, 0.25, 1.2) * 0.16;
          gl_FragColor = vec4(uColor, a * fade);
        }`,
    }));
    this.grid.rotation.x = -Math.PI / 2;
    this.grid.renderOrder = -1;
    this.scene.add(this.grid);

    const sx = 0.2 * this.side;
    const c = [0, h * 0.46, 0];
    const views = {
      iso: shot(c, 35, 26, 1.7, { fov: 30, shift: [sx, -0.02], tall: { back: 0.95 } }),
      front: shot([0, h * 0.5, 0], 0, 0.5, 10, { fov: 5.6, shift: [sx, 0], tall: { back: 0.95 } }),
      side: shot([0, h * 0.5, 0], 90, 0.5, 10, { fov: 5.6, shift: [sx, 0], tall: { back: 0.95 } }),
      plan: shot([0, 0, 0], 0, 89.9, 10, { fov: 5.6, shift: [sx, 0], tall: { back: 0.95 } }),
    };
    this.list = this.views.map((v) => views[v]);
  }

  update(dt) {
    this.look.build.value = this.reduced ? 1 : MathUtils.clamp(this.age / 2.2, 0, 1);
    // Turn slowly on the first beat; square up for the elevations.
    if (this.beat === 0 && !this.reduced) this.angle += dt * 0.18;
    else {
      const goal = Math.round(this.angle / (Math.PI * 2)) * Math.PI * 2;
      this.angle += (goal - this.angle) * (this.reduced ? 1 : 1 - Math.exp(-dt * 3));
    }
    this.turn.rotation.y = this.angle;
  }

  prepare(renderer) {
    const d = this.cur ? this.cur.dist : 2;
    shared.uFogNear.value = d + 6;
    shared.uFogFar.value = d + 30;
    shared.uTime.value = this.reduced ? 0 : this.time;
    const dpr = renderer.getPixelRatio();
    shared.uPixelRatio.value = dpr;
    shared.uLineGain.value = 1 + 0.45 * (dpr - 1);
    setDetail(this.lod, 1);
  }
}
