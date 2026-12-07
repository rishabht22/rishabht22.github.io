// The camera's flight through the lab. Every station has an arrival shot `a`
// (where the camera is when its section's top meets the top of the window)
// and `b`, where it is when you have read it. Between stations the path can
// bend through `via` points. One smooth spline runs through all of them.
//
// u comes from the page scroll (scroll.js): u = 2i is station i's arrival,
// 2i + 1 its `b`, and (2i + 1, 2i + 2) the trip to the next one.

import { CatmullRomCurve3, MathUtils, Vector3 } from '../../vendor/three.js';

// A shot: look-at target plus an orbit around it. az in degrees (0 = from +z,
// positive swings toward +x), el in degrees above horizontal, dist in metres.
export function shot(target, az, el, dist, fov = 34) {
  const a = MathUtils.degToRad(az);
  const e = MathUtils.degToRad(el);
  return {
    pos: [
      target[0] + dist * Math.sin(a) * Math.cos(e),
      target[1] + dist * Math.sin(e),
      target[2] + dist * Math.cos(a) * Math.cos(e),
    ],
    target: target.slice(),
    fov,
  };
}

const v = new Vector3();
const w = new Vector3();
const right = new Vector3();
const up = new Vector3();

export class CameraRig {
  constructor(stations) {
    this.stations = stations;
    this.position = new Vector3();
    this.target = new Vector3();
    this.layout = { wide: true, width: 1440, height: 900 };
    this.pan = stations.map(() => 0);
    this.build();
  }

  setLayout(width, height) {
    this.layout = { wide: width > 760 && width / height >= 1.05, width, height };
    this.build();
  }

  // How far (metres, straight down the screen) the camera slides while you
  // read station i: set when its panel is taller than the window.
  setPan(i, metres) {
    this.pan[i] = metres;
  }

  // Shot for the current layout. Wide screens put the subject off centre,
  // away from the panel; narrow ones step back so it fits and lift it into
  // the top half, above the panel.
  frame(s, k) {
    const { wide, width, height } = this.layout;
    const out = { pos: k.pos.slice(), target: k.target.slice(), fov: k.fov, shiftX: 0, shiftY: 0 };
    if (wide) {
      // The subject sits in the middle of the room the panel leaves. On a
      // 1024px window the panel takes half the width, so push it further.
      // (Gutter and panel width mirror the CSS.)
      const gutter = MathUtils.clamp(width * 0.052, 20, 80);
      const half = (Math.min(480, width - 2 * gutter) + gutter) / width / 2;
      const base = s.shift ?? 0;
      out.shiftX = s.subject && base ? Math.sign(base) * MathUtils.clamp(half, Math.abs(base), 0.27) : base;
      out.shiftY = s.lift ?? 0;
    } else {
      const n = s.narrow ?? {};
      const back = (n.back ?? 1) * MathUtils.clamp(1.05 / (width / height), 1, 2.2) ** 0.7;
      v.fromArray(out.pos).sub(w.fromArray(out.target)).multiplyScalar(back);
      out.pos = [out.target[0] + v.x, out.target[1] + v.y, out.target[2] + v.z];
      out.shiftY = n.lift ?? 0.2;
      out.shiftX = n.shift ?? 0;
    }
    return out;
  }

  build() {
    const keys = [];
    this.ka = [];
    this.kb = [];
    this.stations.forEach((s, i) => {
      const a = this.frame(s, s.a);
      this.ka.push(keys.length);
      keys.push(a);
      let b = this.frame(s, s.b ?? s.a);
      if (this.pan[i] > 0) {
        // Read a tall panel top to bottom: slide straight down the screen.
        b = { ...a, pos: a.pos.slice(), target: a.target.slice() };
        screenAxes(a, right, up);
        for (const p of [b.pos, b.target]) {
          p[0] -= up.x * this.pan[i];
          p[1] -= up.y * this.pan[i];
          p[2] -= up.z * this.pan[i];
        }
      }
      this.kb.push(keys.length);
      keys.push(b);
      for (const w of s.via ?? []) keys.push(this.frame(s, w));
    });
    this.keys = keys;
    this.posCurve = new CatmullRomCurve3(keys.map((k) => new Vector3(...k.pos)), false, 'centripetal');
    this.targetCurve = new CatmullRomCurve3(keys.map((k) => new Vector3(...k.target)), false, 'centripetal');
  }

  // Key index (fractional) for a value of u.
  keyAt(u) {
    const n = this.stations.length;
    u = MathUtils.clamp(u, 0, 2 * n - 1);
    const s = Math.min(Math.floor(u), 2 * n - 2);
    const f = u - s;
    const i = s >> 1;
    const [from, to] = s % 2 === 0 ? [this.ka[i], this.kb[i]] : [this.kb[i], this.ka[i + 1]];
    return from + (to - from) * f;
  }

  apply(u, camera) {
    const k = this.keyAt(u);
    const t = k / (this.keys.length - 1);
    this.posCurve.getPoint(t, this.position);
    this.targetCurve.getPoint(t, this.target);
    const i = Math.min(Math.floor(k), this.keys.length - 2);
    const a = MathUtils.clamp(k - i, 0, 1);
    const e = a * a * (3 - 2 * a);
    const k0 = this.keys[i];
    const k1 = this.keys[i + 1];
    this.place(camera, this.position, this.target,
      MathUtils.lerp(k0.fov, k1.fov, e),
      MathUtils.lerp(k0.shiftX, k1.shiftX, e),
      MathUtils.lerp(k0.shiftY, k1.shiftY, e));
  }

  // Put a camera on station i's arrival shot (for anchoring its panel).
  arrive(i, camera) {
    const k = this.keys[this.ka[i]];
    this.place(camera, v.fromArray(k.pos), new Vector3(...k.target), k.fov, k.shiftX, k.shiftY);
  }

  place(camera, position, target, fov, shiftX, shiftY) {
    const { width, height } = this.layout;
    camera.position.copy(position);
    camera.lookAt(target);
    camera.fov = fov;
    camera.aspect = width / height;
    // Lens shift: moves the subject in frame without turning the camera.
    camera.setViewOffset(width, height, -shiftX * width, shiftY * height, width, height);
    camera.updateMatrixWorld();
  }
}

// Right and up directions of a shot's view.
function screenAxes(k, r, u) {
  const f = new Vector3(...k.target).sub(new Vector3(...k.pos)).normalize();
  r.crossVectors(f, new Vector3(0, 1, 0)).normalize();
  u.crossVectors(r, f).normalize();
}
