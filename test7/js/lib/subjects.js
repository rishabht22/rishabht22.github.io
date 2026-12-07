// X-ray subjects, copied from test6 (js/world/stations.js): a recorded
// MuJoCo clip drawn as hairlines and grain, and the denoising arm. World
// units are metres, y up. MuJoCo clips are z-up; their objects live in an
// `mj` group turned once into three.js's frame, so nothing else converts.

import { Group, MathUtils, Sphere, Vector3 } from '../../vendor/three.js';
import { BLUE, Look, PandaXRay, Sketch, lodObjects, seeded, trail } from './xray.js';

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
export class CellSubject extends Subject {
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
export function floorPad(at, r, rand, build) {
  const look = new Look({ dotAlpha: 0.45, dotSize: 1.25, lineAlpha: 0.12, fade: [at[0], at[2], r * 0.35, r], build });
  const sk = new Sketch();
  sk.disc([at[0], 0, at[2]], r, 520, { rand });
  sk.ring([at[0], 0, at[2]], r * 0.78, { n: 160 });
  const o = sk.object(look);
  o.userData.look = look;
  return o;
}

// One arm, drawn from noise and settling back, the way a diffusion model
// turns noise into a sample. Decorative.
export class DenoiseSubject extends Subject {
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

