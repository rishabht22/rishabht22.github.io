// The lab's one look: every object is drawn as glowing hairlines and grain,
// added on top of each other so dense detail burns brighter, like an x-ray.
// Geometry comes from sim/xray.py (edges, scan rings, surface dots, 16-bit).
//
// Each "group" (a robot cell, a CAD model, the terrain) gets its own pair of
// materials so it can assemble on its own clock: dots fly in from the dust,
// then the lines ink in from the bottom up.
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  LineSegments,
  Points,
  ShaderMaterial,
  Vector3,
  Vector4,
} from '../../vendor/three.js';

export const WHITE = new Color('#EEF0F6');
export const BLUE = new Color('#5B93FF');

// The deck renders every scene into a linear render target and its final
// pass decides how to show it. X-ray scenes are "display-referred": their
// additive hairlines were tuned on an sRGB framebuffer, so they are written
// as sRGB numbers and shown as they are (see engine.js, mode 0).
export const ink = (c) => c.clone().convertLinearToSRGB();

// Uniforms shared by every x-ray material, updated once per frame.
export const shared = {
  uPixelRatio: { value: 1 },
  uLineGain: { value: 1 }, // hairlines are one device pixel: brighter on dense screens
  uTime: { value: 0 },
  uFogNear: { value: 4 },
  uFogFar: { value: 14 },
};

const HASH = /* glsl */ `
  float hash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
`;

// Fog by view depth, plus an optional fade toward the rim of a disc on the
// floor (uFade = centre x, centre z, inner radius, outer radius; world units).
const FOG = /* glsl */ `
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec4 uFade;
  float fogFade(float depth) { return 1.0 - smoothstep(uFogNear, uFogFar, depth); }
  float rimFade(vec3 world) { return 1.0 - smoothstep(uFade.z, uFade.w, distance(world.xz, uFade.xy)); }
`;

const LINE_VERT = /* glsl */ `
  uniform float uBuild;
  uniform float uBase;
  uniform float uHeight;
  uniform float uAlpha;
  uniform float uLineGain;
  varying float vA;
  ${HASH}
  ${FOG}
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    // Ink in from the bottom of the group to the top, with a little scatter.
    float rise = clamp((world.y - uBase) / uHeight, 0.0, 1.0);
    float start = 0.25 + rise * 0.5 + hash(float(gl_VertexID)) * 0.08;
    float t = smoothstep(start, start + 0.22, uBuild);
    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    vA = uAlpha * uLineGain * t * fogFade(-mv.z) * rimFade(world.xyz);
  }
`;

const LINE_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying float vA;
  void main() {
    if (vA < 0.002) discard;
    gl_FragColor = vec4(uColor, vA);
    #include <colorspace_fragment>
  }
`;

const DOT_VERT = /* glsl */ `
  uniform float uBuild;
  uniform float uSpread;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uAlpha;
  uniform float uTime;
  varying float vA;
  ${HASH}
  ${FOG}
  void main() {
    float id = float(gl_VertexID);
    float delay = hash(id * 0.731) * 0.45;
    float t = clamp((uBuild - delay) / 0.4, 0.0, 1.0);
    t = t * t * (3.0 - 2.0 * t);
    vec3 dir = vec3(hash(id + 0.17), hash(id + 7.31), hash(id + 3.77)) * 2.0 - 1.0;
    vec3 p = position + dir * uSpread * (1.0 - t);
    vec4 world = modelMatrix * vec4(p, 1.0);
    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    float grain = 0.55 + 0.9 * hash(id * 3.13);
    gl_PointSize = uSize * uPixelRatio * grain * mix(1.8, 1.0, t);
    float twinkle = 0.8 + 0.2 * sin(uTime * (0.6 + hash(id) * 1.4) + id);
    vA = uAlpha * fogFade(-mv.z) * rimFade(world.xyz) * mix(0.12, 1.0, t) * (0.3 + 0.7 * hash(id * 1.71)) * twinkle;
  }
`;

const DOT_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying float vA;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = vA * smoothstep(0.5, 0.1, length(c));
    if (a < 0.002) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

const base = { transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending };

// A pair of materials with one build clock.
export class Look {
  constructor({
    color = WHITE, lineAlpha = 0.16, dotAlpha = 0.5, dotSize = 1.5, spread = 0.45, base: y0 = 0, height = 1.6,
    fade = null, build = null,
  } = {}) {
    this.build = build ?? { value: 0 };
    const own = {
      uBuild: this.build,
      uColor: { value: ink(color) },
      uBase: { value: y0 },
      uHeight: { value: height },
      uFade: { value: fade ? new Vector4(...fade) : new Vector4(0, 0, 1e5, 2e5) },
    };
    this.lines = new ShaderMaterial({
      ...base,
      uniforms: { ...shared, ...own, uAlpha: { value: lineAlpha } },
      vertexShader: LINE_VERT,
      fragmentShader: LINE_FRAG,
    });
    this.dots = new ShaderMaterial({
      ...base,
      uniforms: { ...shared, ...own, uAlpha: { value: dotAlpha }, uSize: { value: dotSize }, uSpread: { value: spread } },
      vertexShader: DOT_VERT,
      fragmentShader: DOT_FRAG,
    });
  }

  set alpha(k) {
    this.lines.uniforms.uAlpha.value = k.lines;
    this.dots.uniforms.uAlpha.value = k.dots;
  }
}

// Decodes sim/xray.py output into { name: { lines, dots } } geometries.
export async function loadXRay(url) {
  const [meta, buf] = await Promise.all([
    fetch(`${url}.json`).then((r) => { if (!r.ok) throw new Error(`${url}.json: ${r.status}`); return r.json(); }),
    fetch(`${url}.bin`).then((r) => { if (!r.ok) throw new Error(`${url}.bin: ${r.status}`); return r.arrayBuffer(); }),
  ]);
  const parts = {};
  for (const p of meta.parts) {
    const decode = ([offset, count]) => {
      const q = new Uint16Array(buf, offset, count * 3);
      const f = new Float32Array(count * 3);
      for (let i = 0; i < count * 3; i += 3) {
        f[i] = p.min[0] + (q[i] / 65535) * p.size[0];
        f[i + 1] = p.min[1] + (q[i + 1] / 65535) * p.size[1];
        f[i + 2] = p.min[2] + (q[i + 2] / 65535) * p.size[2];
      }
      return new BufferAttribute(f, 3);
    };
    const part = {};
    if (p.lineVerts) {
      const g = new BufferGeometry();
      g.setAttribute('position', decode(p.lineVerts));
      const [off, n, width] = p.lineIndex;
      g.setIndex(new BufferAttribute(width === 4 ? new Uint32Array(buf, off, n) : new Uint16Array(buf, off, n), 1));
      g.computeBoundingSphere();
      part.lines = g;
    }
    if (p.dots) {
      const g = new BufferGeometry();
      g.setAttribute('position', decode(p.dots));
      g.computeBoundingSphere();
      part.dots = g;
    }
    parts[p.name] = part;
  }
  return { meta, parts };
}

// Both halves of an x-ray part as a Group. Each object gets its own light
// copy of the geometry (same GPU buffers) so it can be thinned on its own;
// `lod` marks buffers that sim/xray.py shuffled, where thinning is even.
export function xrayObject(part, look, { lod = false } = {}) {
  const g = new Group();
  if (part.lines) g.add(new LineSegments(shallow(part.lines), look.lines));
  if (part.dots) g.add(new Points(shallow(part.dots), look.dots));
  for (const o of g.children) {
    o.frustumCulled = false;
    o.userData.lod = lod;
  }
  return g;
}

// Every thinnable object under a group.
export function lodObjects(group) {
  const out = [];
  group.traverse((o) => { if (o.userData.lod && o.geometry) out.push(o); });
  return out;
}

// Draw only the first share of each buffer. Far away, an object covers fewer
// pixels, so it needs fewer dots to look the same, and additive overlap would
// otherwise burn it to solid white.
export function setDetail(objects, share) {
  for (const o of objects) {
    const g = o.geometry;
    const n = g.index ? g.index.count : g.attributes.position.count;
    const k = o.isLineSegments ? Math.floor((n * share) / 2) * 2 : Math.floor(n * share);
    g.setDrawRange(0, Math.max(o.isLineSegments ? 2 : 1, k));
  }
}

function shallow(src) {
  const g = new BufferGeometry();
  for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
  if (src.index) g.setIndex(src.index);
  g.boundingSphere = src.boundingSphere;
  return g;
}

// A dotted path that draws itself: samples behind `uNow` are lit and fade
// with age (uDecay frames), the stretch ahead is a faint preview. Only the
// samples of the move under way (uMove) show. Frames wrap at uN.
const TRAIL_VERT = /* glsl */ `
  attribute float aFrame;
  attribute float aMove;
  uniform float uNow;
  uniform float uMove;
  uniform float uN;
  uniform float uDecay;
  uniform float uAhead;
  uniform float uAlpha;
  uniform float uSize;
  uniform float uPixelRatio;
  uniform float uLineGain;
  uniform float uIsLine;
  uniform float uBuild;
  varying float vA;
  ${HASH}
  ${FOG}
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    float d = uNow - aFrame;
    if (uN > 0.0) d = mod(d + uN * 0.5, uN) - uN * 0.5;
    float past = exp(-max(d, 0.0) / uDecay);
    float ahead = uAhead * (1.0 - smoothstep(0.0, 160.0, -d));
    float on = abs(aMove - uMove) < 0.5 ? 1.0 : 0.0;
    float a = (d >= 0.0 ? past : ahead) * on;
    gl_PointSize = uSize * uPixelRatio * (0.7 + 0.6 * hash(aFrame * 7.0)) * (d >= 0.0 && d < 1.5 ? 2.2 : 1.0);
    vA = uAlpha * a * fogFade(-mv.z) * smoothstep(0.6, 1.0, uBuild) * mix(1.0, uLineGain * 0.6, uIsLine);
  }
`;

const TRAIL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIsLine;
  varying float vA;
  void main() {
    float a = vA;
    if (uIsLine < 0.5) a *= smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5));
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

// samples: Float32Array of xyz; frames, moves: per-sample frame number and
// move index. Returns { object, set(now, move) }.
export function trail(samples, frames, moves, { n = 0, decay = 46, ahead = 0.22, alpha = 0.95, size = 2.2, build } = {}) {
  const count = frames.length;
  const pts = new BufferGeometry();
  pts.setAttribute('position', new BufferAttribute(samples, 3));
  pts.setAttribute('aFrame', new BufferAttribute(frames, 1));
  pts.setAttribute('aMove', new BufferAttribute(moves, 1));
  const index = [];
  for (let i = 0; i < count - 1; i++) if (moves[i] === moves[i + 1]) index.push(i, i + 1);
  const segs = pts.clone();
  segs.setIndex(index);
  const own = {
    uNow: { value: 0 },
    uMove: { value: 0 },
    uN: { value: n },
    uDecay: { value: decay },
    uAhead: { value: ahead },
    uAlpha: { value: alpha },
    uSize: { value: size },
    uColor: { value: ink(BLUE) },
    uFade: { value: new Vector4(0, 0, 1e5, 2e5) },
    uBuild: build ?? { value: 1 },
  };
  const mat = (isLine) => new ShaderMaterial({
    ...base,
    uniforms: { ...shared, ...own, uIsLine: { value: isLine ? 1 : 0 } },
    vertexShader: TRAIL_VERT,
    fragmentShader: TRAIL_FRAG,
  });
  const object = new Group();
  const p = new Points(pts, mat(false));
  const l = new LineSegments(segs, mat(true));
  p.frustumCulled = l.frustumCulled = false;
  object.add(l, p);
  return {
    object,
    uniforms: own,
    set(now, move) {
      own.uNow.value = now;
      own.uMove.value = move;
    },
  };
}

// Star dust: a big loose cloud that slowly breathes, lit by distance only.
const DUST_VERT = /* glsl */ `
  uniform float uPixelRatio;
  uniform float uTime;
  uniform float uSize;
  uniform float uFar;
  varying float vA;
  ${HASH}
  void main() {
    float id = float(gl_VertexID);
    vec3 p = position;
    p.y += sin(uTime * (0.05 + 0.08 * hash(id)) + id) * 0.12;
    p.x += cos(uTime * (0.04 + 0.06 * hash(id + 2.0)) + id) * 0.08;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = -mv.z;
    float g = hash(id * 5.3);
    gl_PointSize = uPixelRatio * uSize * (0.6 + 1.6 * g * g) * clamp(6.0 / depth, 0.5, 1.6);
    float twinkle = 0.55 + 0.45 * sin(uTime * (0.4 + 1.6 * hash(id * 0.7)) + id * 3.1);
    vA = (0.16 + 0.6 * g) * twinkle * (1.0 - smoothstep(uFar * 0.5, uFar, depth)) * smoothstep(0.15, 1.2, depth);
  }
`;

const DUST_FRAG = /* glsl */ `
  varying float vA;
  void main() {
    float a = vA * smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5));
    if (a < 0.003) discard;
    gl_FragColor = vec4(vec3(0.94, 0.95, 0.98), a);
    #include <colorspace_fragment>
  }
`;

export function dust(count, box, rand = Math.random, { size = 1.6, far = 30 } = {}) {
  const [x0, y0, z0, x1, y1, z1] = box;
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = x0 + rand() * (x1 - x0);
    pos[i * 3 + 1] = y0 + rand() ** 1.6 * (y1 - y0);
    pos[i * 3 + 2] = z0 + rand() * (z1 - z0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  const m = new ShaderMaterial({
    ...base,
    uniforms: { uPixelRatio: shared.uPixelRatio, uTime: shared.uTime, uSize: { value: size }, uFar: { value: far } },
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
  });
  const p = new Points(g, m);
  p.frustumCulled = false;
  return p;
}

// Straight lines and loose dots built in code (tables, blocks, terrain).
export class Sketch {
  constructor() {
    this.segs = [];
    this.dots = [];
  }

  line(a, b) {
    this.segs.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    return this;
  }

  polyline(points, closed = false) {
    for (let i = 0; i < points.length - (closed ? 0 : 1); i++) this.line(points[i], points[(i + 1) % points.length]);
    return this;
  }

  dot(p) {
    this.dots.push(p[0], p[1], p[2]);
    return this;
  }

  // An axis-aligned box: 12 edges plus dots scattered over its faces.
  box(c, h, dotsPerM2 = 900, rand = Math.random) {
    const P = (sx, sy, sz) => [c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2]];
    for (const s of [-1, 1]) for (const t of [-1, 1]) {
      this.line(P(-1, s, t), P(1, s, t));
      this.line(P(s, -1, t), P(s, 1, t));
      this.line(P(s, t, -1), P(s, t, 1));
    }
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const count = Math.round(4 * h[u] * h[v] * dotsPerM2);
      for (const side of [-1, 1]) for (let i = 0; i < count; i++) {
        const p = [0, 0, 0];
        p[axis] = c[axis] + side * h[axis];
        p[u] = c[u] + (rand() * 2 - 1) * h[u];
        p[v] = c[v] + (rand() * 2 - 1) * h[v];
        this.dot(p);
      }
    }
    return this;
  }

  // A circle around `up` (1 = y for three.js space, 2 = z for MuJoCo space).
  ring(c, r, { n = 96, up = 1 } = {}) {
    const pts = [];
    const a = up === 1 ? 0 : 0;
    const b = up === 1 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      const p = c.slice();
      p[a] += r * Math.cos(t);
      p[b] += r * Math.sin(t);
      pts.push(p);
    }
    return this.polyline(pts, true);
  }

  // Dots scattered over a disc around `up`.
  disc(c, r, dotsPerM2, { up = 1, rand = Math.random, r0 = 0 } = {}) {
    const a = 0;
    const b = up === 1 ? 2 : 1;
    const count = Math.round(Math.PI * (r * r - r0 * r0) * dotsPerM2);
    for (let i = 0; i < count; i++) {
      const rr = Math.sqrt(r0 * r0 + rand() * (r * r - r0 * r0));
      const t = rand() * Math.PI * 2;
      const p = c.slice();
      p[a] += rr * Math.cos(t);
      p[b] += rr * Math.sin(t);
      this.dot(p);
    }
    return this;
  }

  object(look) {
    const part = {};
    if (this.segs.length) {
      part.lines = new BufferGeometry();
      part.lines.setAttribute('position', new BufferAttribute(new Float32Array(this.segs), 3));
      part.lines.computeBoundingSphere();
    }
    if (this.dots.length) {
      part.dots = new BufferGeometry();
      part.dots.setAttribute('position', new BufferAttribute(new Float32Array(this.dots), 3));
      part.dots.computeBoundingSphere();
    }
    return xrayObject(part, look);
  }
}

// A seeded random source so built scenery is the same on every visit.
export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Franka Panda -----------------------------------------------------------------

const tmp = new Vector3();
const axis = new Vector3();

// The kinematic tree comes from sim/export_robot.py (panda.json, MuJoCo z-up);
// the x-ray parts from sim/xray.py, one per body, in the body's frame.
export class PandaXRay {
  constructor(kinematics, xray, look) {
    this.root = new Group();
    this.joints = [];
    const nodes = new Map();
    for (const body of kinematics.bodies) {
      const frame = new Group();
      frame.position.fromArray(body.pos);
      const [w, x, y, z] = body.quat;
      frame.quaternion.set(x, y, z, w);
      const joint = new Group();
      frame.add(joint);
      const part = xray.parts[body.name];
      if (part) joint.add(xrayObject(part, look, { lod: true }));
      (body.parent ? nodes.get(body.parent) : this.root).add(frame);
      nodes.set(body.name, joint);
      if (body.joint) {
        this.joints.push({
          node: joint,
          type: body.joint.type,
          axis: new Vector3().fromArray(body.joint.axis),
          pivot: new Vector3().fromArray(body.joint.pos),
          index: body.joint.index,
        });
      }
    }
    this.hand = nodes.get('hand');
  }

  // q: flat array; this arm's values start at offset (7 arm joints, 2 fingers).
  setQ(q, offset = 0) {
    for (const j of this.joints) {
      const v = q[offset + j.index];
      if (j.type === 'hinge') {
        j.node.quaternion.setFromAxisAngle(j.axis, v);
        if (j.pivot.lengthSq() > 0) {
          tmp.copy(j.pivot).applyQuaternion(j.node.quaternion);
          j.node.position.copy(j.pivot).sub(tmp);
        }
      } else if (j.type === 'slide') {
        j.node.position.copy(axis.copy(j.axis).multiplyScalar(v));
      }
    }
  }
}

