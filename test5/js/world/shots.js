// Where things are in the lab, and where the camera stands for each section
// of the homepage. World units are metres, y is up, the floor is y = 0.
//
// Each section has an arrival shot `a` (where the camera is when the section's
// top meets the top of the window) and `b`, a short drift while you read it.
// The rig runs a spline through a, b, a, b, ... in page order.

import { CatmullRomCurve3, MathUtils, Vector3 } from '../../vendor/three.js';

export const CELLS = [
  { id: 'solo', clip: 'solo', position: [0, 0, 0], rotationY: 0.38 },
  { id: 'relay', clip: 'relay', position: [3.7, 0, -0.75], rotationY: 0.18 },
  { id: 'recover', clip: 'recover', position: [7.4, 0, -0.1], rotationY: 0.3 },
];

// Shots are given as a look-at target plus an orbit around it: az (degrees,
// 0 = from +z, positive swings toward +x), el (degrees above horizontal) and
// dist (metres). shift: how far right of centre the subject sits, as a
// fraction of the width, on wide screens where text is on the left.
const shot = (target, az, el, dist, fov = 32, shift = 0.17) => {
  const a = MathUtils.degToRad(az);
  const e = MathUtils.degToRad(el);
  const pos = [
    target[0] + dist * Math.sin(a) * Math.cos(e),
    target[1] + dist * Math.sin(e),
    target[2] + dist * Math.cos(a) * Math.cos(e),
  ];
  return { pos, target, fov, shift };
};

export { shot };

export const SHOTS = {
  intro: {
    a: shot([0.36, 1.07, 0.0], 30, 8, 2.35),
    b: shot([0.38, 1.05, 0.0], 38, 11, 2.5),
  },
  work: {
    a: shot([3.7, 0.95, -0.75], 18, 28, 4.0, 32, 0.21),
    b: shot([3.72, 0.95, -0.75], 30, 24, 3.9, 32, 0.21),
  },
  projects: {
    a: shot([7.85, 1.0, -0.2], 22, 13, 2.9, 32, 0.2),
    b: shot([7.85, 1.0, -0.2], 30, 15, 2.85, 32, 0.2),
  },
  honors: {
    a: shot([7.65, 0.92, -0.2], 52, 24, 3.8, 32, 0.18),
    b: shot([7.65, 0.92, -0.2], 58, 26, 3.9, 32, 0.18),
  },
  notes: {
    a: shot([7.92, 0.86, -0.2], 68, 25, 1.75, 30, 0.2),
    b: shot([7.92, 0.86, -0.2], 76, 28, 1.7, 30, 0.2),
  },
  coursework: {
    a: shot([3.7, 0.8, -0.75], 10, 62, 3.6),
    b: shot([3.7, 0.8, -0.75], 22, 64, 3.7),
  },
  contact: {
    a: shot([4.3, 0.5, -0.3], 4, 30, 10.5, 34, 0.08),
    b: shot([4.3, 0.5, -0.3], 4, 30, 10.5, 34, 0.08),
  },
};

// On narrow screens text sits in the lower half, so the subject moves up by
// this fraction of the screen height.
const PORTRAIT_LIFT = 0.22;

const v = new Vector3();

export class CameraRig {
  constructor(camera, order) {
    this.camera = camera;
    this.order = order;
    const keys = [];
    for (const id of order) {
      const s = SHOTS[id];
      if (!s) throw new Error(`no camera shot for section "${id}"`);
      keys.push(s.a, s.b);
    }
    keys.pop(); // the last section ends on its arrival shot
    this.keys = keys;
    this.posCurve = new CatmullRomCurve3(keys.map((k) => new Vector3(...k.pos)), false, 'centripetal');
    this.targetCurve = new CatmullRomCurve3(keys.map((k) => new Vector3(...k.target)), false, 'centripetal');
    this.target = new Vector3();
    this.position = new Vector3();
    this.layout = { wide: true, aspect: 16 / 10 };
  }

  get max() { return this.keys.length - 1; }

  setLayout(width, height) {
    this.layout = { wide: width > 760, aspect: width / height };
  }

  // u runs from 0 to max; integer u lands exactly on a key.
  apply(u) {
    const t = MathUtils.clamp(u / this.max, 0, 1);
    this.posCurve.getPoint(t, this.position);
    this.targetCurve.getPoint(t, this.target);
    const i = Math.min(Math.floor(u), this.max - 1);
    const a = MathUtils.clamp(u - i, 0, 1);
    const k0 = this.keys[Math.max(0, i)];
    const k1 = this.keys[Math.min(this.max, i + 1)];
    const ease = a * a * (3 - 2 * a);
    this.place(MathUtils.lerp(k0.fov, k1.fov, ease), MathUtils.lerp(k0.shift, k1.shift, ease));
  }

  // Put the camera on one specific shot (used by tests and tuning).
  applyShot(k) {
    this.position.fromArray(k.pos);
    this.target.fromArray(k.target);
    this.place(k.fov, k.shift);
  }

  place(fov, shift) {
    const cam = this.camera;
    const { wide, aspect } = this.layout;
    if (!wide || aspect < 1.05) {
      // Portrait or narrow: step back along the view line so the subject still
      // fits the narrower frame, and lift it into the top half of the screen.
      const back = MathUtils.clamp(1.05 / aspect, 1, 2.1) ** 0.72;
      v.subVectors(this.position, this.target).multiplyScalar(back);
      this.position.copy(this.target).add(v);
    }
    cam.position.copy(this.position);
    cam.lookAt(this.target);
    cam.fov = fov;
    cam.updateProjectionMatrix();
    // Lens shift: moves the subject in frame without turning the camera.
    const e = cam.projectionMatrix.elements;
    if (wide && aspect >= 1.05) e[8] -= 2 * shift;
    else e[9] -= 2 * PORTRAIT_LIFT;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  }
}
