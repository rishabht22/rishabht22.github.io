// The x-ray bench: two simulated Pandas passing a bar, drawn as hairlines
// and grain that build out of the dust when the scene comes on. Opens the
// deck and closes it.

import { MathUtils } from '../../vendor/three.js';
import { CellSubject } from '../lib/subjects.js';
import { Look, Sketch, dust, seeded, setDetail, shared } from '../lib/xray.js';
import { DeckScene } from './base.js';

// The clip moment shown when motion is reduced (matches test6's poster).
const STILL = 2.4;

export class XRayLab extends DeckScene {
  constructor({ shots, buildTime = 2.6, dustCount = 5200, ...opts }) {
    super({ mode: 0, vignette: 0.5, grain: 0.035, background: '#000000', ...opts });
    this.list = shots;
    this.buildTime = buildTime;
    this.dustCount = dustCount;
  }

  needs() { return ['kin', 'xray:panda', 'clip:handover']; }

  build(a) {
    const rand = seeded(3);
    this.subject = new CellSubject({ clip: a['clip:handover'], kin: a.kin, xray: a['xray:panda'], at: [0, 0, 0], rotY: 0, seed: 1 });
    this.scene.add(this.subject.group, this.subject.floor);
    this.scene.add(dust(this.dustCount, [-9, -1, -9, 9, 8, 9], rand));
    const floorLook = new Look({ dotAlpha: 0.32, dotSize: 1.1 });
    const grid = new Sketch();
    for (let x = -8; x <= 8; x += 0.4) {
      for (let z = -8; z <= 8; z += 0.4) grid.dot([x + (rand() - 0.5) * 0.06, 0, z + (rand() - 0.5) * 0.06]);
    }
    this.scene.add(grid.object(floorLook));
    this.builds = [this.subject.look.build, this.subject.floor.userData.look.build, floorLook.build];
  }

  shots() { return this.list; }

  update() {
    const t = this.reduced ? STILL : STILL + this.time;
    this.subject.update(t);
    const b = this.reduced ? 1 : MathUtils.clamp(this.age / this.buildTime, 0, 1);
    for (const u of this.builds) u.value = b;
  }

  prepare(renderer) {
    const d = this.cur ? this.cur.dist : 3;
    shared.uFogNear.value = d + 1.2;
    shared.uFogFar.value = d + 5 + Math.max(0, d - 6) * 1.3;
    shared.uTime.value = this.reduced ? 0 : this.time;
    const dpr = renderer.getPixelRatio();
    shared.uPixelRatio.value = dpr;
    shared.uLineGain.value = 1 + 0.45 * (dpr - 1);
    // Far away, thin the dots so the arms don't burn to white.
    setDetail(this.subject.lod, MathUtils.clamp((4.6 / d) ** 2, 0.07, 1));
  }
}
