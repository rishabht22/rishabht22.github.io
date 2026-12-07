// ArmSkillComp's count, as a picture: 1,024 copies of one simulated
// pick-and-place cell. The one in the middle is the full model; the rest are
// stand-ins built from the same clip (a capsule per link) so a thousand of
// them stay cheap. When the beat comes, their floor marks light up one by
// one: 1,021 white, 3 red. Which cells fail is arbitrary: the grid stands for
// the count, not for the benchmark's actual tasks.

import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Fog, Group,
  HemisphereLight, IcosahedronGeometry, InstancedMesh, MathUtils, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, Vector2, Vector3,
} from '../../vendor/three.js';
import { Cell } from '../lib/cell.js';
import { seeded } from '../lib/xray.js';
import { DeckScene, shot } from './base.js';

const N = 32; // 32 x 32 = 1,024
const SX = 1.55;
const SZ = 1.35;
const FAILS = 3;
const BG = '#08090C';
const STILL = 2.6;

const OFF = new Color(0.012, 0.013, 0.016);
const DONE = new Color(1.05, 1.2, 1.6);
const FAIL = new Color(2.8, 0.16, 0.1);

export class Cells extends DeckScene {
  constructor(opts) {
    super({ mode: 1, exposure: 1.05, vignette: 0.6, grain: 0.03, background: BG, ...opts });
    this.list = [
      shot([0.32, 0.86, 0], 38, 22, 2.15, { fov: 32, shift: [0.2, 0], tall: { back: 1.05 } }),
      shot([0, 0.4, 0], 32, 30, 11, { fov: 36, shift: [0.18, 0] }),
      shot([0, 0, 0], 22, 62, 34, { fov: 36, shift: [0.16, 0], tall: { back: 0.75 } }),
    ];
    this.count = 0;
    this.lit = 0; // how far the wave has run, 0..1
    this.reveal = 0; // how far the other 1,023 cells have come in, 0..1
  }

  needs() { return ['kit', 'clip:solo']; }

  build(a) {
    const scene = this.scene;
    const clip = a['clip:solo'];
    scene.fog = new Fog(BG, 10, 40);
    const rand = seeded(21);

    this.fogU = { near: { value: 5 }, far: { value: 30 } };
    this.lines = { resolution: { value: new Vector2(1, 1) }, width: { value: 2 } };
    this.cell = new Cell({
      id: 'solo', clip, kit: a.kit, position: [0, 0, 0], fog: this.fogU, lineUniforms: this.lines,
      blocks: ['#FF6A2B'], accent: new Color('#FF8A4C'), light: false,
      top: new MeshStandardMaterial({ color: '#1A1A1F', roughness: 0.6 }),
    });
    scene.add(this.cell.group);

    // Positions of the other 1,023 cells, and the order their marks light.
    this.spots = [];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const x = (i - N / 2) * SX;
        const z = (j - N / 2) * SZ;
        const r = Math.hypot(x, z * 1.15);
        this.spots.push({ x, z, real: x === 0 && z === 0, at: r / 30 + rand() * 0.16, phase: Math.floor(rand() * clip.n), fail: false });
      }
    }
    const order = this.spots.map((s, k) => k).filter((k) => !this.spots[k].real && Math.hypot(this.spots[k].x, this.spots[k].z) > 4);
    for (let f = 0; f < FAILS; f++) this.spots[order.splice(Math.floor(rand() * order.length), 1)[0]].fail = true;
    const maxAt = Math.max(...this.spots.map((s) => s.at));
    for (const s of this.spots) s.at /= maxAt;
    this.proxies = this.spots.filter((s) => !s.real);

    this.bakeMotion(a.kit, clip);
    this.buildProxies();

    const key = new DirectionalLight('#FFFFFF', 2.2);
    key.position.set(2.5, 6, 3.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 1, far: 14 });
    key.shadow.bias = -0.0003;
    key.shadow.normalBias = 0.02;
    scene.add(key, key.target);
    key.target.position.set(0.3, 0.7, 0);
    const rim = new DirectionalLight('#8FA8FF', 1.2);
    rim.position.set(-4, 3, -5);
    scene.add(rim);
    scene.add(new HemisphereLight('#2A2F3C', '#050506', 1.1));

    const floor = new Mesh(new PlaneGeometry(200, 200), new MeshStandardMaterial({ color: '#0B0C0F', roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
  }

  // Run the clip once through a hidden Panda and keep, for every frame, the
  // pose of each link capsule, the hand and the block (cell-local matrices).
  bakeMotion(kit, clip) {
    const mj = new Group();
    mj.rotation.x = -Math.PI / 2;
    const arm = kit.create();
    arm.root.position.fromArray(clip.meta.arms[0].base);
    mj.add(arm.root);
    const block = new Object3D();
    mj.add(block);
    const chain = ['link0', 'link1', 'link3', 'link4', 'link5', 'link7', 'hand'].map((n) => arm.nodes.get(n));
    const q = new Float32Array(9);
    const pose = new Float32Array(7);
    const P = chain.map(() => new Vector3());
    const m = new Matrix4();
    const up = new Vector3(0, 1, 0);
    const dir = new Vector3();
    const rot = new Quaternion();
    const radii = [0.075, 0.065, 0.06, 0.06, 0.055, 0.05];
    this.segs = radii.length;
    this.joints = chain.length - 1;
    const per = this.segs + this.joints + 2; // + hand + block
    this.per = per;
    const frames = new Float32Array(clip.n * per * 16);
    const handBox = new Matrix4().compose(new Vector3(0, 0, 0.055), new Quaternion(), new Vector3(0.2, 0.06, 0.08));
    for (let f = 0; f < clip.n; f++) {
      clip.armState(0, f, q);
      arm.setQ(q, 0);
      const o = clip.objState(0, f, pose);
      block.position.set(o[0], o[1], o[2]);
      block.quaternion.set(o[4], o[5], o[6], o[3]);
      mj.updateMatrixWorld(true);
      chain.forEach((node, k) => node.getWorldPosition(P[k]));
      let slot = 0;
      const put = (mat) => { mat.toArray(frames, (f * per + slot++) * 16); };
      for (let s = 0; s < this.segs; s++) {
        dir.subVectors(P[s + 1], P[s]);
        const len = dir.length();
        rot.setFromUnitVectors(up, dir.normalize());
        m.compose(P[s].clone().lerp(P[s + 1], 0.5), rot, new Vector3(radii[s], Math.max(len, 0.001), radii[s]));
        put(m);
      }
      for (let k = 1; k < chain.length; k++) {
        const r = (radii[k - 1] ?? 0.05) * 1.12;
        m.compose(P[k], rot.identity(), new Vector3(r, r, r));
        put(m);
      }
      put(m.multiplyMatrices(arm.hand.matrixWorld, handBox));
      const c = clip.meta.cube * 2;
      put(m.copy(block.matrixWorld).scale(new Vector3(c, c, c)));
    }
    this.frames = frames;
    this.clip = clip;
  }

  buildProxies() {
    const n = this.proxies.length;
    const armMat = new MeshStandardMaterial({ color: '#D2D3D8', roughness: 0.45 });
    const make = (geo, mat, count) => {
      const im = new InstancedMesh(geo, mat, count);
      im.frustumCulled = false;
      this.scene.add(im);
      return im;
    };
    this.segMesh = make(new CylinderGeometry(1, 1, 1, 10, 1), armMat, n * this.segs);
    this.jointMesh = make(new IcosahedronGeometry(1, 1), armMat, n * this.joints);
    this.handMesh = make(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: '#2A2A2F', roughness: 0.5 }), n);
    this.blockMesh = make(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: '#FF6A2B', roughness: 0.5 }), n);

    // Static parts: table tops, legs, floor marks.
    this.tops = make(new BoxGeometry(1.12, 0.04, 0.92), new MeshStandardMaterial({ color: '#1A1A1F', roughness: 0.6 }), n);
    this.legs = make(new BoxGeometry(0.045, 0.72, 0.045), new MeshStandardMaterial({ color: '#2C2C30', roughness: 0.45, metalness: 0.5 }), n * 4);
    // Status: an outline on the floor and a lamp on the table's corner.
    this.marks = make(frameGeometry(1.5, 1.3, 0.05), new MeshBasicMaterial({ color: '#FFFFFF', side: DoubleSide }), this.spots.length);
    const lamp = new PlaneGeometry(0.14, 0.14).rotateX(-Math.PI / 2);
    this.lamps = make(lamp, new MeshBasicMaterial({ color: '#FFFFFF' }), this.spots.length);
    const m = new Matrix4();
    this.spots.forEach((s, k) => {
      this.marks.setMatrixAt(k, m.makeTranslation(s.x + 0.32, 0.003, s.z));
      this.lamps.setMatrixAt(k, m.makeTranslation(s.x + 0.32 + 0.44, 0.763, s.z + 0.34));
      this.marks.setColorAt(k, OFF);
      this.lamps.setColorAt(k, OFF);
    });
    this.markColor = new Color();
    this.placeStatic(0);
  }

  // Tables and legs, grown to `a` of their size around each cell's spot
  // (the other cells pop in from the middle outward).
  placeStatic(reveal) {
    const m = new Matrix4();
    const S = new Matrix4();
    this.proxies.forEach((s, k) => {
      const a = this.appear(s, reveal);
      S.makeScale(a, a, a).setPosition(s.x * (1 - a), 0, s.z * (1 - a));
      this.tops.setMatrixAt(k, m.makeTranslation(s.x + 0.32, 0.74, s.z).premultiply(S));
      let l = 0;
      for (const dx of [-0.5, 0.5]) for (const dz of [-0.4, 0.4]) this.legs.setMatrixAt(k * 4 + l++, m.makeTranslation(s.x + 0.32 + dx, 0.36, s.z + dz).premultiply(S));
    });
    this.tops.instanceMatrix.needsUpdate = true;
    this.legs.instanceMatrix.needsUpdate = true;
  }

  appear(s, reveal) {
    const x = MathUtils.clamp((reveal * 1.3 - s.at) / 0.3, 0, 1);
    return x * x * (3 - 2 * x);
  }

  update(dt) {
    const t = this.reduced ? STILL : STILL + this.time;
    this.cell.update(t);
    const clip = this.clip;
    const base = Math.floor(clip.at(t));
    const F = this.frames;
    const per = this.per;
    const sets = [[this.segMesh, 0, this.segs], [this.jointMesh, this.segs, this.joints], [this.handMesh, this.segs + this.joints, 1], [this.blockMesh, this.segs + this.joints + 1, 1]];
    // The other cells come in on the second beat.
    const want = this.beat >= 1 ? 1 : 0;
    const before = this.reveal;
    if (this.reduced) this.reveal = want;
    else if (want) this.reveal = Math.min(1, this.reveal + dt / 2.4);
    else this.reveal = Math.max(0, this.reveal - dt / 0.7);
    if (this.reveal !== before) this.placeStatic(this.reveal);

    this.proxies.forEach((s, k) => {
      const f = this.reduced ? base : (base + s.phase) % clip.n;
      const a = this.appear(s, this.reveal);
      for (const [mesh, from, count] of sets) {
        const dst = mesh.instanceMatrix.array;
        for (let c = 0; c < count; c++) {
          const src = (f * per + from + c) * 16;
          const o = (k * count + c) * 16;
          for (let e = 0; e < 15; e++) dst[o + e] = F[src + e] * a;
          dst[o + 15] = 1;
          dst[o + 12] += s.x;
          dst[o + 14] += s.z;
        }
      }
    });
    for (const [mesh] of sets) mesh.instanceMatrix.needsUpdate = true;

    // The wave: it runs on the last beat and runs back if you step away.
    const goal = this.beat >= 2 ? 1 : 0;
    if (this.reduced) this.lit = goal;
    else if (goal) this.lit = Math.min(1, this.lit + dt / 3.4 * (this.beatAge > 0.5 ? 1 : 0));
    else this.lit = Math.max(0, this.lit - dt / 0.6);
    let done = 0;
    this.spots.forEach((s, k) => {
      const on = MathUtils.clamp((this.lit * 1.04 - s.at) / 0.05, 0, 1);
      if (on >= 1 && !s.fail) done++;
      const a = s.real ? 1 : this.appear(s, this.reveal);
      this.markColor.copy(OFF).lerp(s.fail ? FAIL : DONE, on).multiplyScalar(a);
      this.marks.setColorAt(k, this.markColor);
      this.lamps.setColorAt(k, this.markColor.multiplyScalar(1.6));
    });
    this.marks.instanceColor.needsUpdate = true;
    this.lamps.instanceColor.needsUpdate = true;
    this.count = done;
  }

  prepare(renderer) {
    const d = this.cur ? this.cur.dist : 3;
    this.scene.fog.near = d * 0.75 + 2;
    this.scene.fog.far = d * 1.7 + 8;
    this.fogU.near.value = this.scene.fog.near;
    this.fogU.far.value = this.scene.fog.far;
    const dpr = renderer.getPixelRatio();
    this.lines.resolution.value.set(this.width * dpr, this.height * dpr);
    this.lines.width.value = 2 * dpr;
  }
}

// A flat rectangular outline on the floor (y up), w by h, t wide.
function frameGeometry(w, h, t) {
  const x0 = w / 2;
  const z0 = h / 2;
  const x1 = x0 - t;
  const z1 = z0 - t;
  const pos = new Float32Array([
    -x0, 0, -z0, x0, 0, -z0, x0, 0, z0, -x0, 0, z0,
    -x1, 0, -z1, x1, 0, -z1, x1, 0, z1, -x1, 0, z1,
  ]);
  const idx = [0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 6, 2, 6, 3, 3, 6, 7, 3, 7, 0, 0, 7, 4];
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}
