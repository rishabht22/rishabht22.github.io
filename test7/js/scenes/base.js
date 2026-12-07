// What every scene in the deck shares: its own three.js scene and camera,
// one camera shot per beat, and the move between shots.
//
// Shots are orbits: a target, an azimuth and elevation (degrees), a distance
// and a field of view, plus a lens shift that slides the subject off centre
// without turning the camera (so the text has room). Moving between two
// shots eases every one of those numbers, so the camera swings around the
// subject instead of cutting through it.

import { Color, MathUtils, PerspectiveCamera, Scene, Vector3 } from '../../vendor/three.js';

export function shot(target, az, el, dist, { fov = 34, shift = [0, 0], tall = {} } = {}) {
  return { target, az, el, dist, fov, shift, tall };
}

const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const v = new Vector3();

export class DeckScene {
  constructor({
    id, beats, mode = 0, exposure = 1, vignette = 0.35, grain = 0.03, background = '#000000',
    out = 'fade', edge = '#5B93FF', origin = [0.5, 0.5], move = 1.7, shots = [],
  }) {
    this.list = shots;
    this.id = id;
    this.beats = beats;
    this.mode = mode; // 0 display-referred, 1 neutral tone map, 2 filmic
    this.exposure = exposure;
    this.vignette = vignette;
    this.grain = grain;
    this.out = out; // transition into the next scene
    this.edge = new Color(edge);
    this.origin = origin; // where an iris or tile transition starts, in uv
    this.moveTime = move;
    this.scene = new Scene();
    // Display-referred scenes are shown as stored: give them sRGB numbers.
    this.scene.background = mode === 0 ? new Color(background).convertLinearToSRGB() : new Color(background);
    this.camera = new PerspectiveCamera(34, 1, 0.05, 400);
    this.time = 0;
    this.beat = 0;
    this.beatAge = 0;
    this.aspect = 1;
    this.width = 1;
    this.height = 1;
    this.reduced = false;
    this.pointer = { x: 0, y: 0 };
    this.cur = null;
    this.from = null;
    this.moveAge = 0;
    this.built = false;
    this.age = 0; // seconds since the scene last came on
  }

  // Called when the deck brings this scene on (from either side).
  enter() {
    this.age = 0;
  }

  // Subclasses: assets they need (keys for the loader), build(assets),
  // shots() -> one shot per beat (functions are re-evaluated every frame, for
  // shots that follow something), update(dt), and optionally prepare(), which
  // runs right before the scene is drawn.
  needs() { return []; }
  build() {}
  shots() { return this.list; }
  update() {}
  prepare() {}

  setSize(w, h) {
    this.width = w;
    this.height = h;
    this.aspect = w / h;
  }

  // Jump straight to a beat (entering the scene) or ease to it.
  setBeat(i, { snap = false } = {}) {
    if (i !== this.beat) this.beatAge = 0;
    this.beat = i;
    const goal = this.goal();
    if (snap || !this.cur || this.reduced) {
      this.cur = { ...goal };
      this.from = null;
    } else {
      this.from = { ...this.cur };
      this.moveAge = 0;
    }
  }

  // The shot for the current beat, adapted to the window. On tall screens
  // the camera steps back and the subject moves into the top half, above the
  // text.
  goal() {
    const list = this.shots();
    let s = list[Math.min(this.beat, list.length - 1)];
    if (typeof s === 'function') s = s(this);
    const g = { target: [...s.target], az: s.az, el: s.el, dist: s.dist, fov: s.fov, sx: s.shift[0], sy: s.shift[1] };
    if (this.aspect < 1) {
      const t = s.tall;
      g.dist *= (t.back ?? 1) * MathUtils.clamp(1.15 / this.aspect, 1, 2.4) ** 0.72;
      g.sx = t.shift ?? 0;
      g.sy = t.lift ?? 0.17;
      if (t.az !== undefined) g.az = t.az;
      if (t.el !== undefined) g.el = t.el;
    } else if (this.aspect < 1.3) {
      // Squarer windows: the text takes more of the width.
      g.sx *= 1.2;
    }
    return g;
  }

  tick(dt) {
    this.time += dt;
    this.age += dt;
    this.beatAge += dt;
    this.update(dt);
    const goal = this.goal();
    if (this.from) {
      this.moveAge += dt;
      const k = ease(Math.min(1, this.moveAge / this.moveTime));
      this.cur = mix(this.from, goal, k);
      if (k >= 1) this.from = null;
    } else {
      this.cur = goal;
    }
    this.place();
  }

  place() {
    const c = this.cur;
    let az = c.az;
    let el = c.el;
    if (!this.reduced) {
      // A slow drift, and a little give toward the pointer.
      az += Math.sin(this.time * 0.13) * 0.9 + this.pointer.x * 2.2;
      el += Math.sin(this.time * 0.09 + 1) * 0.5 - this.pointer.y * 1.4;
    }
    const a = MathUtils.degToRad(az);
    const e = MathUtils.degToRad(el);
    const cam = this.camera;
    v.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).multiplyScalar(c.dist);
    cam.position.set(c.target[0] + v.x, c.target[1] + v.y, c.target[2] + v.z);
    cam.up.set(0, 1, 0);
    if (el > 89.5) cam.up.set(-Math.sin(a), 0, -Math.cos(a));
    cam.lookAt(c.target[0], c.target[1], c.target[2]);
    cam.fov = c.fov;
    cam.aspect = this.aspect;
    const w = this.width;
    const h = this.height;
    cam.setViewOffset(w, h, -c.sx * w, c.sy * h, w, h);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  render(renderer) {
    this.prepare(renderer);
    renderer.render(this.scene, this.camera);
  }
}

function mix(a, b, k) {
  let daz = b.az - a.az;
  daz = ((daz + 540) % 360) - 180; // the short way round
  return {
    target: a.target.map((x, i) => x + (b.target[i] - x) * k),
    az: a.az + daz * k,
    el: a.el + (b.el - a.el) * k,
    dist: a.dist * (b.dist / a.dist) ** k, // even speed through zooms
    fov: a.fov + (b.fov - a.fov) * k,
    sx: a.sx + (b.sx - a.sx) * k,
    sy: a.sy + (b.sy - a.sy) * k,
  };
}
