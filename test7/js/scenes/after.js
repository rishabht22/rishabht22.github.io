// AFTER at dusk. The terrain heights, the base's path and orientation and
// the fall all come from one recorded pilot episode (assets/sim/after-ruins
// .json); nothing is re-simulated. The body is drawn as a plain box. The sky
// and the light are decoration.

import {
  BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, DirectionalLight, Fog, Group,
  HemisphereLight, MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RingGeometry,
  ShaderMaterial, SphereGeometry, TubeGeometry, Vector3,
} from '../../vendor/three.js';
import { DeckScene, shot } from './base.js';

const SPEED = 0.6; // replayed slower than real time; the caption says so
const HOLD = 2.6;

const HORIZON = new Color('#F08C5A');
const MID = new Color('#B5577A');
const TOP = new Color('#1B1E45');

export class After extends DeckScene {
  constructor(opts) {
    super({ mode: 2, exposure: 1.2, vignette: 0.55, grain: 0.035, background: '#000000', ...opts });
    this.follow = new Vector3();
    this.fallAt = new Vector3();
    this.list = [
      shot([0, 0.22, 0], -139.5, 9, 4.6, { fov: 32, shift: [0.14, 0.02], tall: { back: 0.9, lift: 0.12 } }),
      (s) => shot(s.follow.toArray(), -66, 9, 1.75, { fov: 28, shift: [0.18, 0], tall: { back: 0.9 } }),
      shot([0.1, 0.1, 0.1], 24, 60, 5.6, { fov: 34, shift: [0.18, 0.02], tall: { back: 0.85 } }),
    ];
  }

  needs() { return ['after']; }

  build(a) {
    const d = a.after;
    const scene = this.scene;
    this.data = d;
    const { x0, y0, res, heights: H } = d.terrain;
    const nx = H.length;
    const ny = H[0].length;
    const height = (x, y) => {
      const fx = MathUtils.clamp((x - x0) / res, 0, nx - 1.0001);
      const fy = MathUtils.clamp((y - y0) / res, 0, ny - 1.0001);
      const i = Math.floor(fx);
      const j = Math.floor(fy);
      const u = fx - i;
      const w = fy - j;
      return (H[i][j] * (1 - u) + H[i + 1][j] * u) * (1 - w) + (H[i][j + 1] * (1 - u) + H[i + 1][j + 1] * u) * w;
    };

    const P = d.pos;
    const count = P.length / 3;
    this.count = count;
    this.duration = d.t[count - 1];
    const mid = [(P[0] + P[(count - 1) * 3]) / 2, (P[1] + P[(count - 1) * 3 + 1]) / 2];
    this.mid = mid;

    // MuJoCo is z-up: everything recorded lives in this group.
    const mj = new Group();
    mj.rotation.x = -Math.PI / 2;
    mj.position.set(-mid[0], 0, mid[1]);
    scene.add(mj);

    // The recorded height field, faceted at its own 0.2 m resolution.
    const pos = [];
    const idx = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) pos.push(x0 + i * res, y0 + j * res, H[i][j]);
    for (let i = 0; i < nx - 1; i++) {
      for (let j = 0; j < ny - 1; j++) {
        const k = i * ny + j;
        idx.push(k, k + ny, k + 1, k + 1, k + ny, k + ny + 1);
      }
    }
    const tg = new BufferGeometry();
    tg.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    tg.setIndex(idx);
    tg.computeVertexNormals();
    const terrain = new Mesh(tg, new MeshStandardMaterial({ color: '#A08470', roughness: 0.92, metalness: 0 }));
    terrain.receiveShadow = true;
    terrain.castShadow = true;
    mj.add(terrain);

    // Flat ground out to the haze.
    const ground = new Mesh(new PlaneGeometry(160, 160), new MeshStandardMaterial({ color: '#6A5246', roughness: 1, metalness: 0 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.004;
    ground.receiveShadow = true;
    scene.add(ground);

    // The body, as a box the size of a small quadruped's trunk, with a dark
    // nose so you can tell which way it faces.
    const body = new Group();
    const shell = new Mesh(new BoxGeometry(0.38, 0.11, 0.1), new MeshStandardMaterial({ color: '#D9DBE0', roughness: 0.42, metalness: 0.05 }));
    const nose = new Mesh(new BoxGeometry(0.04, 0.09, 0.07), new MeshStandardMaterial({ color: '#1A1A1E', roughness: 0.5 }));
    nose.position.x = 0.2;
    shell.castShadow = nose.castShadow = true;
    body.add(shell, nose);
    mj.add(body);
    this.body = body;

    // Its ground track, drawn in as the replay runs.
    const pts = [];
    const along = [0];
    for (let k = 0; k < count; k++) {
      const x = P[k * 3];
      const y = P[k * 3 + 1];
      pts.push(new Vector3(x, y, height(x, y) + 0.012));
      if (k) along.push(along[k - 1] + pts[k].distanceTo(pts[k - 1]));
    }
    this.along = along.map((s) => s / along[count - 1]);
    this.segments = 420;
    const tube = new TubeGeometry(new CatmullRomCurve3(pts, false, 'centripetal'), this.segments, 0.007, 6, false);
    this.track = new Mesh(tube, new MeshBasicMaterial({ color: new Color('#FF7A2E').multiplyScalar(3.2), fog: false }));
    this.track.frustumCulled = false;
    mj.add(this.track);

    // Where it fell.
    const fx = P[(count - 1) * 3];
    const fy = P[(count - 1) * 3 + 1];
    const fz = height(fx, fy) + 0.014;
    this.fallAt.set(fx - mid[0], fz + 0.1, -fy + mid[1]);
    this.marks = [0.22, 0.3].map((r) => {
      const m = new Mesh(new RingGeometry(r, r + 0.012, 96), new MeshBasicMaterial({ color: new Color('#FF7A2E').multiplyScalar(3), transparent: true, opacity: 0, depthWrite: false, fog: false }));
      m.position.set(fx, fy, fz);
      mj.add(m);
      return m;
    });

    // Sky and sun (decoration).
    const sunDir = new Vector3(0.65, Math.sin(MathUtils.degToRad(13)), 0.76).normalize();
    this.sky = new Mesh(new SphereGeometry(150, 48, 24), new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { uTop: { value: TOP }, uMid: { value: MID }, uHorizon: { value: HORIZON }, uSunDir: { value: sunDir } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop, uMid, uHorizon, uSunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 c = mix(uHorizon * 1.6, uMid, smoothstep(0.0, 0.2, h));
          c = mix(c, uTop, smoothstep(0.16, 0.75, h));
          c = h < 0.0 ? uHorizon * 1.6 : c;
          float s = max(dot(d, uSunDir), 0.0);
          c += vec3(1.0, 0.62, 0.36) * (pow(s, 1400.0) * 60.0 + pow(s, 18.0) * 1.4 + pow(s, 4.0) * 0.35);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    this.sky.renderOrder = -1;
    scene.add(this.sky);
    scene.fog = new Fog(HORIZON.clone().multiplyScalar(1.6), 7, 48);

    const sun = new DirectionalLight('#FFB27A', 3.1);
    sun.position.copy(sunDir).multiplyScalar(12);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 30 });
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 3;
    scene.add(sun, sun.target);
    scene.add(new HemisphereLight('#8090D8', '#4A2A18', 1.35));

    this.set(0);
    this.follow.set(...this.bodyWorld());
  }

  bodyWorld() {
    const p = this.body.position;
    return [p.x - this.mid[0], p.z, -p.y + this.mid[1]];
  }

  // t: seconds of replay time.
  set(t) {
    const d = this.data;
    const period = this.duration + HOLD * SPEED;
    const tt = ((t % period) + period) % period;
    const tc = Math.min(tt, this.duration);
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

    const s = this.along[k] * (1 - a) + this.along[k + 1] * a;
    this.track.geometry.setDrawRange(0, Math.floor(s * this.segments) * 36);
    const after = tt - this.duration;
    const o = after < 0 ? 0 : Math.min(1, after / 0.3) * (1 - MathUtils.smoothstep(after, HOLD * SPEED - 0.4, HOLD * SPEED));
    this.marks.forEach((m, i) => {
      m.material.opacity = o * (i ? 0.55 : 1);
      m.scale.setScalar(1 + (after > 0 ? Math.min(after, 1) * 0.25 * i : 0));
    });
  }

  update(dt) {
    this.set(this.reduced ? this.duration : this.time * SPEED);
    const [x, y, z] = this.bodyWorld();
    const k = 1 - Math.exp(-dt * 2.5);
    this.follow.x += (x - this.follow.x) * k;
    this.follow.y += (Math.max(y, 0.2) - this.follow.y) * k;
    this.follow.z += (z - this.follow.z) * k;
  }

  prepare() {
    this.sky.position.copy(this.camera.position);
  }
}
