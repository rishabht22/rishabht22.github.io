// What stands at each stop of the lab, and where. World units are metres,
// y is up, the floor is y = 0. MuJoCo clips are z-up; their objects live in
// an `mj` group turned once into three.js's frame, so nothing else converts.

import { Group, MathUtils, Sphere, Vector3 } from '../../vendor/three.js';
import { BLUE, Look, PandaXRay, Sketch, loadXRay, lodObjects, seeded, trail, xrayObject } from './xray.js';
import { shot } from './rig.js';

// The stops in page order. `subject` names what stands there (see build());
// `panel` says where its text hangs on wide screens; `shift` moves the
// subject off centre, away from the text.
export const STATIONS = [
  {
    id: 'top', subject: 'handover', at: [0, 0, 0], rotY: 0,
    a: shot([0, 1.02, 0], 0, 4, 2.6), b: shot([0, 1.04, 0], 8, 9, 2.5),
    panel: 'center', shift: 0, narrow: { lift: 0.25, back: 1.16 }, narrowTop: 0.55,
    // Fly in between the two arms and over the bar they are passing.
    via: [
      { pos: [0.02, 1.5, 1.05], target: [0.1, 1.32, -2.4], fov: 42 },
      { pos: [0.12, 1.62, -1.2], target: [0.4, 1.0, -6.4], fov: 40 },
    ],
  },
  {
    id: 'work', subject: 'relay', at: [0.4, 0, -6.6], rotY: 0.25,
    a: shot([0.4, 0.9, -6.6], 18, 31, 3.7), b: shot([0.4, 0.9, -6.6], 31, 27, 3.6),
    panel: 'left', shift: 0.2,
  },
  {
    id: 'projects', subject: 'after', at: [4.7, 0, -10.8], rotY: 0.52,
    a: shot([4.85, 0.15, -10.75], -16, 42, 6.1), b: shot([4.85, 0.15, -10.75], -6, 38, 5.9),
    panel: 'right', shift: -0.2,
  },
  {
    id: 'armskill', subject: 'solo', at: [8.3, 0, -12.8], rotY: 0.55,
    a: shot([8.55, 0.95, -12.8], 30, 15, 2.6), b: shot([8.55, 0.95, -12.8], 38, 17, 2.55),
    panel: 'left', shift: 0.2,
  },
  {
    id: 'cupid', subject: 'cupid', at: [10.6, 0, -15.3], rotY: 0,
    a: shot([10.6, 0.95, -15.3], 24, 16, 2.0, 30), b: shot([10.6, 0.95, -15.3], 32, 18, 1.95, 30),
    panel: 'right', shift: -0.18,
  },
  {
    id: 'purple', subject: 'purple-emperor', at: [12.7, 0, -17.6], rotY: 0,
    a: shot([12.7, 1.0, -17.6], 32, 16, 2.4, 30), b: shot([12.7, 1.0, -17.6], 40, 18, 2.35, 30),
    panel: 'left', shift: 0.18,
  },
  {
    id: 'honors', subject: 'recover', at: [10.6, 0, -22.0], rotY: -0.35,
    a: shot([10.9, 0.95, -22.0], 42, 22, 3.0), b: shot([10.9, 0.95, -22.0], 50, 24, 3.05),
    panel: 'left', shift: 0.2,
  },
  {
    id: 'notes', subject: 'denoise', at: [6.9, 0, -23.4], rotY: 0.4,
    a: shot([6.9, 1.05, -23.4], -14, 8, 2.45), b: shot([6.9, 1.05, -23.4], -22, 10, 2.4),
    panel: 'right', shift: -0.18, narrow: { shift: -0.14 },
  },
  {
    id: 'coursework', subject: null, at: [10.6, 0, -22.0],
    a: shot([10.85, 0.76, -22.0], 12, 74, 3.3), b: shot([10.85, 0.76, -22.0], 26, 76, 3.3),
    panel: 'left', shift: 0.2,
  },
  {
    id: 'contact', subject: null, at: [6.2, 0, -11.6],
    a: shot([3.2, 0.3, -8.7], -40, 31, 30, 36), b: shot([3.2, 0.3, -8.7], -35, 33, 30.5, 36),
    panel: 'left', shift: 0.14, narrow: { lift: 0.18, back: 0.82 },
  },
];

// Moment each clip shows when motion is reduced, and where the live clips
// start, so the poster and the first frame match.
export const STILL = { handover: 2.4, relay: 3.2, solo: 2.6, recover: 11.4, after: 3.78, denoise: 0 };

// Something that stands at a station: a group in the world, a look (its
// build-in clock), a bounding sphere for culling, update(t).
class Subject {
  constructor(at, rotY = 0) {
    this.group = new Group();
    this.group.position.fromArray(at);
    this.group.rotation.y = rotY;
    this.look = new Look({ fade: null });
    this.bounds = new Sphere(new Vector3(at[0], 0.8, at[2]), 1.9);
    this.lod = [];
    this.share = 1;
  }

  update() {}
}

// A recorded MuJoCo clip drawn as x-rays: arms, tables, blocks, fingertip
// paths.
class CellSubject extends Subject {
  constructor({ clip, kin, xray, at, rotY, seed = 1 }) {
    super(at, rotY);
    this.clip = clip;
    const meta = clip.meta;
    this.mj = new Group();
    this.mj.rotation.x = -Math.PI / 2;
    this.group.add(this.mj);
    const look = this.look;
    const blue = new Look({ color: BLUE, lineAlpha: 0.55, dotAlpha: 0.7, dotSize: 1.6, build: look.build });
    this.blue = blue;
    const rand = seeded(seed);
    const top = meta.tableTop;

    const sk = new Sketch();
    for (const t of meta.tables) {
      if (t.round) roundTable(sk, t, rand);
      else rectTable(sk, t, rand);
    }
    if (!meta.tables.length) {
      for (const a of meta.arms) sk.box([a.base[0], a.base[1], a.base[2] / 2], [0.11, 0.11, a.base[2] / 2], 1300, rand);
    }
    this.mj.add(sk.object(look));

    // Corner ticks around each place mark, in blue.
    if (meta.marks.length) {
      const m = new Sketch();
      const s = meta.cube + 0.014;
      const k = 0.016;
      const z = top + 0.001;
      for (const [x, y] of meta.marks) {
        for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const px = x + cx * s;
          const py = y + cy * s;
          m.line([px, py, z], [px - cx * k, py, z]).line([px, py, z], [px, py - cy * k, z]);
        }
      }
      this.mj.add(m.object(blue));
    }

    this.arms = meta.arms.map((a) => {
      const panda = new PandaXRay(kin, xray, look);
      panda.root.position.fromArray(a.base);
      panda.root.rotation.z = a.yaw;
      this.mj.add(panda.root);
      return panda;
    });
    this.q = new Float32Array(9);
    this.lod = lodObjects(this.group);

    this.blocks = clip.obj.map((_, j) => {
      const h = meta.sizes?.[j] ?? [meta.cube, meta.cube, meta.cube];
      const o = new Sketch().box([0, 0, 0], h, 60000, rand).object(look);
      this.mj.add(o);
      return o;
    });
    this.pose = new Float32Array(7);

    // Fingertip paths: one dotted trail per arm, three samples per frame.
    this.trails = clip.tcp.map((tcp, arm) => {
      const n = clip.n;
      const sub = 3;
      const xyz = [];
      const frames = [];
      const moves = [];
      for (let f = 0; f < n; f++) {
        const k = clip.moveAt[arm][f];
        if (k < 0) continue;
        const g = (f + 1) % n;
        for (let s = 0; s < sub; s++) {
          const a = s / sub;
          for (let c = 0; c < 3; c++) xyz.push(tcp[f * 3 + c] * (1 - a) + tcp[g * 3 + c] * a);
          frames.push(f + a);
          moves.push(k);
        }
      }
      const tr = trail(new Float32Array(xyz), new Float32Array(frames), new Float32Array(moves), { n, build: look.build });
      this.mj.add(tr.object);
      return tr;
    });
    this.floor = floorPad(at, 1.55, rand, look.build);
  }

  update(t) {
    const clip = this.clip;
    const f = clip.at(t);
    const fi = Math.floor(f);
    for (let i = 0; i < this.arms.length; i++) {
      clip.armState(i, f, this.q);
      this.arms[i].setQ(this.q, 0);
      this.trails[i].set(f, clip.moveAt[i][fi] >= 0 ? clip.moveAt[i][fi] : -9);
    }
    for (let j = 0; j < this.blocks.length; j++) {
      const o = clip.objState(j, f, this.pose);
      this.blocks[j].position.set(o[0], o[1], o[2]);
      this.blocks[j].quaternion.set(o[4], o[5], o[6], o[3]);
    }
  }
}

function rectTable(sk, t, rand) {
  const [tx, ty, top] = t.pos;
  const [hx, hy] = t.size;
  sk.box([tx, ty, top - 0.02], [hx, hy, 0.02], 1500, rand);
  const legH = (top - 0.04) / 2;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    sk.box([tx + sx * (hx - 0.06), ty + sy * (hy - 0.06), legH], [0.022, 0.022, legH], 900, rand);
  }
  const z = top - 0.09;
  sk.polyline([
    [tx - hx + 0.06, ty - hy + 0.06, z], [tx + hx - 0.06, ty - hy + 0.06, z],
    [tx + hx - 0.06, ty + hy - 0.06, z], [tx - hx + 0.06, ty + hy - 0.06, z],
  ], true);
}

function roundTable(sk, t, rand) {
  const [tx, ty, top] = t.pos;
  const r = t.size[0];
  const up = { up: 2 };
  sk.ring([tx, ty, top], r, { n: 128, up: 2 }).ring([tx, ty, top - 0.04], r, { n: 128, up: 2 });
  sk.disc([tx, ty, top], r, 1500, { ...up, rand });
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const p = [tx + r * Math.cos(a), ty + r * Math.sin(a)];
    sk.line([p[0], p[1], top], [p[0], p[1], top - 0.04]);
  }
  sk.ring([tx, ty, top - 0.04], 0.07, { n: 32, up: 2 }).ring([tx, ty, 0.03], 0.07, { n: 32, up: 2 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    sk.line([tx + 0.07 * Math.cos(a), ty + 0.07 * Math.sin(a), 0.03], [tx + 0.07 * Math.cos(a), ty + 0.07 * Math.sin(a), top - 0.04]);
  }
  sk.ring([tx, ty, 0.03], 0.42, { n: 72, up: 2 }).ring([tx, ty, 0.0], 0.44, { n: 72, up: 2 });
  sk.disc([tx, ty, 0.03], 0.42, 700, { ...up, rand });
}

// A pool of dots on the floor under a station, fading out at the rim.
function floorPad(at, r, rand, build) {
  const look = new Look({ dotAlpha: 0.45, dotSize: 1.25, lineAlpha: 0.12, fade: [at[0], at[2], r * 0.35, r], build });
  const sk = new Sketch();
  sk.disc([at[0], 0, at[2]], r, 520, { rand });
  sk.ring([at[0], 0, at[2]], r * 0.78, { n: 160 });
  const o = sk.object(look);
  o.userData.look = look;
  return o;
}

// The AFTER station: one recorded pilot episode, nothing re-simulated. The
// terrain heights, the base's path and the fall come from the replay file;
// the body is drawn as a plain box.
class AfterSubject extends Subject {
  constructor({ data, at, rotY }) {
    super(at, rotY);
    this.bounds.radius = 3.2;
    this.bounds.center.y = 0.3;
    const look = this.look;
    const blue = new Look({ color: BLUE, lineAlpha: 0.7, dotAlpha: 0.8, dotSize: 2, build: { value: 0 } });
    this.fallLook = blue;
    const rand = seeded(7);
    const { x0, y0, res, heights: H } = data.terrain;
    const nx = H.length;
    const ny = H[0].length;
    const height = (x, y) => {
      const fx = MathUtils.clamp((x - x0) / res, 0, nx - 1.0001);
      const fy = MathUtils.clamp((y - y0) / res, 0, ny - 1.0001);
      const i = Math.floor(fx);
      const j = Math.floor(fy);
      const a = fx - i;
      const b = fy - j;
      return (H[i][j] * (1 - a) + H[i + 1][j] * a) * (1 - b) + (H[i][j + 1] * (1 - a) + H[i + 1][j + 1] * a) * b;
    };
    this.height = height;

    const P = data.pos;
    const count = P.length / 3;
    const mid = [(P[0] + P[(count - 1) * 3]) / 2, (P[1] + P[(count - 1) * 3 + 1]) / 2];
    this.mj = new Group();
    this.mj.rotation.x = -Math.PI / 2;
    this.mj.position.set(-mid[0], 0, mid[1]);
    this.group.add(this.mj);

    // Terrain: dots on a fine grid, lines along the recorded 0.2 m grid.
    const sk = new Sketch();
    const sub = 4;
    for (let i = 0; i <= (nx - 1) * sub; i++) {
      for (let j = 0; j <= (ny - 1) * sub; j++) {
        const x = x0 + (i / sub) * res + (rand() - 0.5) * res / sub * 0.6;
        const y = y0 + (j / sub) * res + (rand() - 0.5) * res / sub * 0.6;
        sk.dot([x, y, height(x, y)]);
      }
    }
    for (let i = 0; i < nx; i++) {
      const pts = [];
      for (let j = 0; j <= (ny - 1) * sub; j++) {
        const x = x0 + i * res;
        const y = y0 + (j / sub) * res;
        pts.push([x, y, height(x, y)]);
      }
      sk.polyline(pts);
    }
    for (let j = 0; j < ny; j++) {
      const pts = [];
      for (let i = 0; i <= (nx - 1) * sub; i++) {
        const x = x0 + (i / sub) * res;
        const y = y0 + j * res;
        pts.push([x, y, height(x, y)]);
      }
      sk.polyline(pts);
    }
    const terrainLook = new Look({ lineAlpha: 0.075, dotAlpha: 0.6, dotSize: 1.3, build: look.build, fade: [at[0], at[2], 1.4, 2.6] });
    this.terrainLook = terrainLook;
    this.mj.add(sk.object(terrainLook));

    // Ground track of the recorded base position.
    const up = 4;
    const xyz = [];
    const frames = [];
    for (let k = 0; k < count - 1; k++) {
      for (let s = 0; s < up; s++) {
        const a = s / up;
        const x = P[k * 3] * (1 - a) + P[(k + 1) * 3] * a;
        const y = P[k * 3 + 1] * (1 - a) + P[(k + 1) * 3 + 1] * a;
        xyz.push(x, y, height(x, y) + 0.012);
        frames.push(k + a);
      }
    }
    this.track = trail(new Float32Array(xyz), new Float32Array(frames), new Float32Array(frames.length), {
      decay: 1e6, ahead: 0.2, size: 2.4, build: look.build,
    });
    this.mj.add(this.track.object);

    // The body, as a box the size of a small quadruped's trunk.
    const bodyLook = new Look({ lineAlpha: 0.7, dotAlpha: 0.75, dotSize: 1.5, build: look.build });
    this.body = new Sketch().box([0, 0, 0], [0.19, 0.055, 0.05], 22000, rand)
      .line([0.19, 0, 0], [0.27, 0, 0]).object(bodyLook);
    this.mj.add(this.body);

    // Where it fell.
    const [fx, fy] = [P[(count - 1) * 3], P[(count - 1) * 3 + 1]];
    const gz = height(fx, fy) + 0.015;
    const mark = new Sketch().ring([fx, fy, gz], 0.22, { n: 64, up: 2 }).ring([fx, fy, gz], 0.3, { n: 64, up: 2 })
      .line([fx - 0.12, fy - 0.12, gz], [fx + 0.12, fy + 0.12, gz]).line([fx - 0.12, fy + 0.12, gz], [fx + 0.12, fy - 0.12, gz]);
    this.mj.add(mark.object(blue));

    this.data = data;
    this.count = count;
    this.duration = data.t[count - 1];
    this.hold = 2.4;
  }

  update(t) {
    const d = this.data;
    const period = this.duration + this.hold;
    const tt = ((t % period) + period) % period;
    const tc = Math.min(tt, this.duration);
    // Recorded times are not evenly spaced: find the sample.
    let k = 0;
    while (k < this.count - 2 && d.t[k + 1] <= tc) k++;
    const a = MathUtils.clamp((tc - d.t[k]) / (d.t[k + 1] - d.t[k] || 1), 0, 1);
    const P = d.pos;
    const Q = d.quat;
    this.body.position.set(
      P[k * 3] * (1 - a) + P[(k + 1) * 3] * a,
      P[k * 3 + 1] * (1 - a) + P[(k + 1) * 3 + 1] * a,
      P[k * 3 + 2] * (1 - a) + P[(k + 1) * 3 + 2] * a,
    );
    const q0 = Q.slice(k * 4, k * 4 + 4);
    const q1 = Q.slice((k + 1) * 4, (k + 1) * 4 + 4);
    const sgn = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3] < 0 ? -1 : 1;
    const q = q0.map((x, i) => x * (1 - a) + sgn * q1[i] * a);
    const len = Math.hypot(...q) || 1;
    this.body.quaternion.set(q[1] / len, q[2] / len, q[3] / len, q[0] / len);
    this.track.set(k + a, 0);
    // The fall mark lights once the episode ends, then fades before it loops.
    const after = tt - this.duration;
    this.fallLook.build.value = after < 0 ? 0 : Math.min(1, after / 0.4) * (1 - MathUtils.smoothstep(after, this.hold - 0.5, this.hold));
  }
}

// A CAD model from the team's own files, drawn as edges and surface dots on
// a slowly turning plinth. Loaded when the camera gets near.
class CadSubject extends Subject {
  constructor({ url, at, rotY, plinth = 0.72 }) {
    super(at, rotY);
    this.bounds.radius = 1.2;
    this.url = url;
    const rand = seeded(11);
    const sk = new Sketch().box([0, plinth / 2, 0], [0.3, plinth / 2, 0.3], 1100, rand);
    sk.ring([0, plinth + 0.004, 0], 0.27, { n: 96 });
    this.group.add(sk.object(this.look));
    this.turn = new Group();
    this.turn.position.y = plinth + 0.006;
    this.group.add(this.turn);
    const model = new Look({ lineAlpha: 0.11, dotAlpha: 0.5, dotSize: 1.25, build: this.look.build, base: plinth, height: 0.5 });
    this.modelLook = model;
    this.loading = null;
  }

  load() {
    this.loading ??= loadXRay(this.url).then(({ parts }) => {
      for (const part of Object.values(parts)) this.turn.add(xrayObject(part, this.modelLook, { lod: true }));
      this.lod = lodObjects(this.turn);
      this.share = 1;
      return true;
    }).catch((err) => {
      console.warn(`x-ray ${this.url} unavailable:`, err);
      return false;
    });
    return this.loading;
  }

  update(t) {
    this.turn.rotation.y = t * 0.16;
  }
}

// One arm, drawn from noise and settling back, the way a diffusion model
// turns noise into a sample. Decorative.
class DenoiseSubject extends Subject {
  constructor({ kin, xray, at, rotY, q }) {
    super(at, rotY);
    const look = new Look({ lineAlpha: 0.1, dotAlpha: 0.65, dotSize: 1.5, spread: 0.75, build: this.look.build });
    this.noise = { value: 0 };
    look.dots.uniforms.uBuild = this.noise;
    this.armLook = look;
    const mj = new Group();
    mj.rotation.x = -Math.PI / 2;
    this.group.add(mj);
    const rand = seeded(5);
    mj.add(new Sketch().box([0, 0, 0.38], [0.11, 0.11, 0.38], 1300, rand).object(this.look));
    const panda = new PandaXRay(kin, xray, look);
    panda.root.position.set(0, 0, 0.76);
    panda.setQ(q, 0);
    mj.add(panda.root);
    this.lod = lodObjects(this.group);
  }

  update(t) {
    // Hold the arm, dissolve it, hold the noise, draw it back: 9 s a cycle.
    const c = ((t % 9) + 9) % 9;
    const k = c < 3.6 ? 1 : c < 6 ? 1 - MathUtils.smootherstep(c, 3.6, 6) : c < 6.6 ? 0 : MathUtils.smootherstep(c, 6.6, 9);
    this.noise.value = Math.min(this.look.build.value, 0.08 + 0.92 * k);
  }

  still() {
    this.noise.value = this.look.build.value;
  }
}

// Builds every subject. Returns them in station order (null where a station
// has none) plus the floor pads.
export function buildSubjects({ clips, kin, xray, after, assetUrl }) {
  const pads = [];
  const subjects = STATIONS.map((s, i) => {
    let subj = null;
    switch (s.subject) {
      case 'handover':
      case 'relay':
      case 'solo':
      case 'recover':
        subj = new CellSubject({ clip: clips[s.subject], kin, xray, at: s.at, rotY: s.rotY, seed: i + 1 });
        pads.push(subj.floor);
        break;
      case 'after':
        subj = new AfterSubject({ data: after, at: s.at, rotY: s.rotY });
        break;
      case 'cupid':
      case 'purple-emperor':
        subj = new CadSubject({ url: assetUrl(`xray/${s.subject}`), at: s.at, rotY: s.rotY });
        pads.push(floorPad(s.at, 1.1, seeded(i + 30), subj.look.build));
        break;
      case 'denoise': {
        const solo = clips.solo;
        const q = solo.armState(0, solo.at(2.6), new Float32Array(9));
        subj = new DenoiseSubject({ kin, xray, at: s.at, rotY: s.rotY, q });
        pads.push(floorPad(s.at, 1.2, seeded(i + 40), subj.look.build));
        break;
      }
      default:
        subj = null;
    }
    if (subj) subj.kind = s.subject;
    return subj;
  });
  return { subjects, pads };
}
