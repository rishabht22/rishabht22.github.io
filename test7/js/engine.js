// The renderer behind the deck. Every scene draws into its own linear
// render target; one full-screen pass then shows it (tone mapping, sRGB,
// vignette, grain) and, between scenes, mixes two of them with a transition.
// Transitions always run from the earlier scene (A) to the later one (B);
// going backwards plays them in reverse.

import {
  BufferAttribute, BufferGeometry, Camera, HalfFloatType, Mesh, PCFSoftShadowMap, ShaderMaterial, Vector2,
  Vector3, Vector4, WebGLRenderTarget, WebGLRenderer,
} from '../vendor/three.js';

export const KINDS = { none: 0, fade: 1, scan: 2, burn: 3, tiles: 4, iris: 5, push: 6, static: 7, dip: 8 };

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D tA;
  uniform sampler2D tB;
  uniform vec4 uA; // mode (0 display, 1 neutral, 2 filmic), exposure, vignette, grain
  uniform vec4 uB;
  uniform float uP;
  uniform int uKind;
  uniform vec2 uRes;
  uniform float uTime;
  uniform vec2 uOrigin;
  uniform vec3 uEdge;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
    return s;
  }

  // Khronos PBR Neutral: keeps hues, rolls off highlights.
  vec3 neutral(vec3 color) {
    const float start = 0.76;
    const float desat = 0.15;
    float x = min(color.r, min(color.g, color.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= offset;
    float peak = max(color.r, max(color.g, color.b));
    if (peak < start) return color;
    const float d = 1.0 - start;
    float np = 1.0 - d * d / (peak + d - start);
    color *= np / peak;
    float g = 1.0 - 1.0 / (desat * (peak - np) + 1.0);
    return mix(color, vec3(np), g);
  }
  // A filmic curve (Narkowicz's ACES fit) for the scenes lit like film.
  vec3 filmic(vec3 c) {
    c *= 0.6;
    return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
  }
  vec3 srgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  vec3 show(sampler2D t, vec2 uv, vec4 m) {
    vec3 c = texture2D(t, clamp(uv, 0.0, 1.0)).rgb * m.y;
    if (m.x > 1.5) c = srgb(filmic(c));
    else if (m.x > 0.5) c = srgb(neutral(c));
    vec2 d = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    c *= 1.0 - m.z * smoothstep(0.25, 1.15, length(d));
    return c;
  }

  void main() {
    vec2 uv = vUv;
    float p = uP;
    vec2 asp = vec2(uRes.x / uRes.y, 1.0);
    vec3 col;

    if (uKind == 0) {
      col = show(tA, uv, uA);
    } else if (uKind == 1) {
      col = mix(show(tA, uv, uA), show(tB, uv, uB), smoothstep(0.0, 1.0, p));
    } else if (uKind == 2) {
      // Scan: a sweep comes down the frame. Below it the old scene breaks
      // into scan points; above it the new one has already been measured.
      float y = 1.1 - p * 1.22;
      float d = uv.y - y;
      float band = smoothstep(0.0, 0.22, -d);
      vec2 g = fract(uv * uRes / 5.0) - 0.5;
      float dots = smoothstep(0.34, 0.1, length(g));
      vec3 a = show(tA, uv, uA);
      vec3 b = show(tB, uv - vec2(0.0, 0.014 * exp(-max(d, 0.0) * 30.0)), uB);
      col = d > 0.0 ? b * mix(0.55 + 0.45 * dots, 1.0, smoothstep(0.0, 0.12, d)) : a * mix(dots * 1.5, 1.0, band);
      col += uEdge * (exp(-abs(d) * 260.0) * 1.4 + 0.3 * exp(-abs(d) * 26.0));
    } else if (uKind == 3) {
      // Burn: the old scene smoulders away along a noise front.
      float n = fbm(uv * asp * 4.2 + 7.0);
      float t = p * 1.3 - 0.15;
      float w = max(fwidth(n), 1e-4); // one pixel, in noise units
      float m = smoothstep(t - w, t + w, n);
      vec3 a = show(tA, uv, uA) * mix(0.3, 1.0, smoothstep(t, t + 14.0 * w, n)); // charring ahead of the front
      col = mix(show(tB, uv, uB), a, m);
      float dn = abs(n - t);
      float e = (1.0 - smoothstep(0.0, 1.6 * w, dn)) * 1.4 + 0.45 * exp(-dn / (7.0 * w)) * step(t, n);
      col += uEdge * e * (1.0 - smoothstep(0.9, 1.0, p)) * (0.85 + 0.3 * hash12(uv * uRes + uTime));
    } else if (uKind == 4) {
      // Tiles: the frame is a grid of cards that turn over one by one.
      vec2 n = vec2(floor(12.0 * asp.x + 0.5), 12.0);
      vec2 cell = floor(uv * n);
      vec2 lc = fract(uv * n);
      vec2 c = (cell + 0.5) / n;
      float delay = length((c - uOrigin) * asp) * 0.5 + hash12(cell) * 0.2;
      float q = clamp((p * 1.8 - delay) / 0.5, 0.0, 1.0);
      q = q * q * (3.0 - 2.0 * q);
      float s = abs(cos(q * 3.14159));
      float v = (lc.y - 0.5) / max(s, 1e-3) + 0.5;
      vec2 suv = (cell + vec2(lc.x, v)) / n;
      float inside = step(0.0, v) * step(v, 1.0);
      float turning = sin(q * 3.14159);
      float gap = mix(1.0, step(0.04, lc.x) * step(lc.x, 0.96), turning);
      vec3 face = q < 0.5 ? show(tA, suv, uA) : show(tB, suv, uB);
      col = face * mix(0.3, 1.0, s) * gap * inside + uEdge * 0.22 * turning * inside;
    } else if (uKind == 5) {
      // Iris: the new scene opens from a point, the old one bulges away.
      vec2 d = (uv - uOrigin) * asp;
      float r = length(d);
      float R = pow(p, 1.6) * 1.7;
      float edge = r - R;
      vec2 dir = d / max(r, 1e-4);
      vec3 a = show(tA, uv + dir / asp * 0.035 * exp(-max(edge, 0.0) * 14.0) * step(0.0, edge), uA);
      vec3 b = show(tB, uOrigin + (d / asp) * mix(0.8, 1.0, smoothstep(0.0, 1.0, p)), uB);
      col = edge < 0.0 ? b : a;
      col += uEdge * (exp(-abs(edge) * 180.0) * 1.2 + 0.25 * exp(-abs(edge) * 22.0)) * (1.0 - smoothstep(0.88, 1.0, p));
    } else if (uKind == 6) {
      // Push: the next sheet slides in over the last one.
      float e = p * p * (3.0 - 2.0 * p);
      float x = 1.0 - e;
      if (uv.x > x) {
        col = show(tB, vec2(uv.x - x, uv.y), uB);
      } else {
        vec3 a = show(tA, vec2(uv.x + e * 0.28, uv.y), uA);
        col = a * mix(0.3, 1.0, smoothstep(0.0, 0.14, x - uv.x)) * (1.0 - 0.55 * e);
      }
    } else if (uKind == 7) {
      // Static: the signal drops into noise and comes back as the next scene.
      float k = 1.0 - abs(p * 2.0 - 1.0);
      float row = hash12(vec2(floor(uv.y * 80.0), floor(uTime * 24.0)));
      vec2 jit = vec2((row - 0.5) * 0.08 * k * k, 0.0);
      vec3 src = p < 0.5 ? show(tA, uv + jit, uA) : show(tB, uv + jit, uB);
      float n = hash12(floor(uv * uRes / 2.0) + floor(uTime * 50.0) * 17.0);
      col = mix(src, vec3(n * 0.75), smoothstep(0.15, 0.95, k));
    } else {
      // Dip: out to black, in from black.
      float fa = 1.0 - smoothstep(0.0, 0.5, p);
      float fb = smoothstep(0.42, 1.0, p);
      col = show(tA, uv, uA) * fa * fa + show(tB, uv, uB) * fb;
    }

    vec4 m = uKind == 0 ? uA : mix(uA, uB, smoothstep(0.3, 0.7, p));
    col += (hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 911.0) - 0.5) * m.w;
    col += (hash12(gl_FragCoord.xy * 1.37 + 3.1) - 0.5) / 255.0;
    gl_FragColor = vec4(col, 1.0);
  }
`;

export class Engine {
  constructor(canvas, { lowPower = false } = {}) {
    const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;
    renderer.setClearColor(0x000000, 1);
    this.renderer = renderer;
    this.lowPower = lowPower;
    this.maxDpr = Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 2);
    this.governor = new Governor(renderer, this.maxDpr, lowPower ? 0.6 : 0.5);
    this.size = new Vector2(1, 1);
    this.targets = [this.target(), this.target()];

    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.uniforms = {
      tA: { value: null },
      tB: { value: null },
      uA: { value: new Vector4(0, 1, 0, 0) },
      uB: { value: new Vector4(0, 1, 0, 0) },
      uP: { value: 0 },
      uKind: { value: 0 },
      uRes: { value: new Vector2(1, 1) },
      uTime: { value: 0 },
      uOrigin: { value: new Vector2(0.5, 0.5) },
      uEdge: { value: new Vector3(0.35, 0.58, 1) },
    };
    this.quad = new Mesh(geo, new ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false }));
    this.quad.frustumCulled = false;
    this.quadCam = new Camera();
  }

  target() {
    // Multisampling at 2x pixel density costs a lot of memory for little;
    // below that it keeps edges clean.
    const t = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: this.maxDpr >= 1.75 ? 0 : 4 });
    return t;
  }

  setSize(w, h) {
    this.size.set(w, h);
    this.renderer.setSize(w, h, false);
    this.resizeTargets();
  }

  resizeTargets() {
    const dpr = this.renderer.getPixelRatio();
    const w = Math.max(1, Math.round(this.size.x * dpr));
    const h = Math.max(1, Math.round(this.size.y * dpr));
    for (const t of this.targets) t.setSize(w, h);
    this.uniforms.uRes.value.set(w, h);
  }

  // Draw a scene into render target i (0 or 1).
  draw(scene, i) {
    const r = this.renderer;
    r.setRenderTarget(this.targets[i]);
    scene.render(r);
    r.setRenderTarget(null);
  }

  // Put the result on screen. a, b: scenes (b may be null); kind, p: the
  // transition and how far it has run.
  present(a, b, kind, p, time) {
    const u = this.uniforms;
    u.tA.value = this.targets[0].texture;
    u.tB.value = (b ? this.targets[1] : this.targets[0]).texture;
    u.uA.value.set(a.mode, a.exposure, a.vignette, a.grain);
    if (b) u.uB.value.set(b.mode, b.exposure, b.vignette, b.grain);
    u.uKind.value = b ? kind : 0;
    u.uP.value = p;
    u.uTime.value = time;
    this.renderer.render(this.quad, this.quadCam);
  }

  // Feed the frame time to the resolution governor; resize the targets if
  // it moved.
  sample(ms) {
    const before = this.renderer.getPixelRatio();
    this.governor.sample(ms);
    if (this.renderer.getPixelRatio() !== before) this.resizeTargets();
  }
}

// Keeps the frame rate up by trading resolution, probing to see whether a
// step actually helped (some frames are slow for reasons pixels don't fix).
// Copied from test6.
class Governor {
  constructor(renderer, max, minFactor) {
    this.renderer = renderer;
    this.max = max;
    this.min = Math.max(0.6, max * minFactor * 0.6);
    this.dpr = max;
    renderer.setPixelRatio(this.dpr);
    this.reset();
  }

  reset() {
    this.window = [];
    this.calm = 0;
    this.best = Infinity;
    this.probe = null;
    this.ceiling = this.max;
    this.plateau = 0;
  }

  sample(ms) {
    if (ms <= 0 || ms > 200) return;
    this.window.push(ms);
    if (this.window.length < 40) return;
    const sorted = this.window.sort((a, b) => a - b);
    const m = sorted[sorted.length >> 1];
    this.window = [];
    this.best = Math.min(this.best, m);

    const probe = this.probe;
    this.probe = null;
    if (probe?.down && m > probe.before * 0.92) {
      if (!probe.floor && this.dpr > this.min) {
        this.probe = { ...probe, floor: true };
        this.set(this.min);
      } else {
        this.set(probe.from);
        this.plateau = probe.before;
      }
      return;
    }
    if (probe && !probe.down && m > probe.before * 1.15) {
      this.set(probe.from);
      this.ceiling = probe.from;
      return;
    }

    const slow = m > 20 && !(this.plateau && m < this.plateau * 1.2);
    if (slow && this.dpr > this.min) {
      this.probe = { down: true, from: this.dpr, before: m };
      this.set(Math.max(this.min, this.dpr * 0.82));
      this.calm = 0;
    } else if (slow) {
      this.plateau = m;
      this.calm = 0;
    } else if (!slow && m <= this.best * 1.1 && this.dpr < this.max) {
      if (this.dpr >= this.ceiling && ++this.calm >= 90) this.ceiling = this.max;
      else if (this.dpr < this.ceiling && ++this.calm >= 4) {
        this.probe = { down: false, from: this.dpr, before: m };
        this.set(Math.min(this.ceiling, this.dpr * 1.1));
        this.calm = 0;
      }
    } else {
      this.calm = 0;
    }
  }

  set(dpr) {
    this.dpr = Math.round(dpr * 100) / 100;
    this.renderer.setPixelRatio(this.dpr);
  }
}
