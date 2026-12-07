// The lab: one renderer, one scene, one camera flying through it, and the
// page's own text hanging in the world beside each subject. The camera reads
// no input of its own: each frame it eases toward the place on its path that
// the page scroll asks for (scroll.js), plus a little parallax from the
// pointer.

import { Frustum, Matrix4, PerspectiveCamera, Scene, SRGBColorSpace, Vector3, WebGLRenderer } from '../../vendor/three.js';
import { Clip } from './clip.js';
import { PanelLayer } from './panels.js';
import { CameraRig } from './rig.js';
import { STATIONS, STILL, buildSubjects } from './stations.js';
import { Look, Sketch, dust, loadXRay, seeded, setDetail, shared } from './xray.js';

const ASSETS = new URL('../../assets/', import.meta.url);
const VERSION = '1';
const asset = (path) => new URL(`${path}?v=${VERSION}`, ASSETS).href;
const assetUrl = (path) => new URL(path, ASSETS).href;

const BUILD_TIME = 2.1; // seconds for a subject to assemble from dust

async function json(path) {
  const r = await fetch(asset(path));
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

export async function createWorld({ canvas, root, panels, director, reduced = false, lowPower = false, onLayout, onProgress }) {
  if (panels.length !== STATIONS.length) throw new Error('every station needs exactly one panel');

  // Assets first, so a failed download never leaves a WebGL context behind.
  const clipNames = ['handover', 'relay', 'solo', 'recover'];
  let done = 0;
  const total = 3 + clipNames.length;
  const tick = (x) => { onProgress?.(++done / total); return x; };
  const [kin, xray, after, ...clipData] = await Promise.all([
    json('robot/panda.json').then(tick),
    loadXRay(assetUrl('xray/panda')).then(tick),
    json('sim/after-ruins.json').then(tick),
    ...clipNames.map((n) => json(`sim/${n}.json`).then(tick)),
  ]);
  const clips = Object.fromEntries(clipNames.map((n, i) => [n, new Clip(clipData[i])]));

  const renderer = new WebGLRenderer({
    canvas,
    antialias: !lowPower,
    alpha: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor('#000000', 1);
  const maxDpr = Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 2);
  const governor = new Governor(renderer, maxDpr, lowPower ? 0.75 : 0.85);

  const scene = new Scene();
  const { subjects, pads } = buildSubjects({ clips, kin, xray, after, assetUrl });
  for (const s of subjects) if (s) scene.add(s.group);
  for (const p of pads) scene.add(p);

  // Dust everywhere, and a faint dotted floor that the fog swallows.
  const rand = seeded(3);
  scene.add(dust(lowPower ? 2600 : 5200, [-9, -1, -34, 22, 12, 8], rand));
  const floorLook = new Look({ dotAlpha: 0.32, dotSize: 1.1, build: { value: 1 } });
  const grid = new Sketch();
  for (let x = -6; x <= 19; x += 0.4) {
    for (let z = -30; z <= 5; z += 0.4) grid.dot([x + (rand() - 0.5) * 0.06, 0, z + (rand() - 0.5) * 0.06]);
  }
  scene.add(grid.object(floorLook));

  const camera = new PerspectiveCamera(34, 1, 0.03, 90);
  const rig = new CameraRig(STATIONS);
  const layer = new PanelLayer(root, panels.map((el, i) => ({ el, station: i, narrowTop: STATIONS[i].narrowTop })));

  // Layout -------------------------------------------------------------------------
  let width = 0;
  let height = 0;
  let dirty = true;

  function layout() {
    rig.pan.fill(0);
    rig.setLayout(width, height);
    layer.setSize(width, height);
    const overflow = STATIONS.map((s, i) => {
      const o = layer.anchor(i, rig, { side: s.panel });
      rig.setPan(i, o.metres);
      return o.px;
    });
    rig.build();
    onLayout?.(overflow);
    dirty = true;
  }

  function resize() {
    // The canvas is sized by CSS (100lvh), so mobile URL-bar changes do not
    // reflow the world.
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === width && h === height) return false;
    width = w;
    height = h;
    renderer.setSize(w, h, false);
    governor.reset(); // a new size has a new cost; learn it again
    layout();
    return true;
  }

  // Panels change height when fonts arrive or text reflows.
  const ro = new ResizeObserver(() => { if (width) layout(); });
  for (const el of panels) ro.observe(el);

  // Pointer parallax ---------------------------------------------------------------
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  if (fine && !reduced) {
    window.addEventListener('pointermove', (e) => {
      pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { pointer.tx = 0; pointer.ty = 0; });
  }

  // Build-in: each subject assembles from the dust the first time the camera
  // heads its way. ------------------------------------------------------------------
  const builds = subjects.map(() => ({ started: false, p: 0 }));
  let intro = reduced ? 1 : 0; // the hero panel waits for its arms

  function updateBuilds(u, dt) {
    STATIONS.forEach((s, i) => {
      const subj = subjects[i];
      if (!subj) return;
      const b = builds[i];
      if (!b.started && u > 2 * i - 1.5) {
        b.started = true;
        if (subj.load) subj.load();
      }
      if (b.started && b.p < 1) {
        b.p = reduced ? 1 : Math.min(1, b.p + dt / BUILD_TIME);
        subj.look.build.value = b.p;
      }
    });
    // CAD models are a few hundred KB each; fetch them ahead of time.
    STATIONS.forEach((s, i) => {
      if (subjects[i]?.load && u > 2 * i - 4) subjects[i].load();
    });
  }

  // Loop ---------------------------------------------------------------------------
  const frustum = new Frustum();
  const projView = new Matrix4();
  const right = new Vector3();
  const upv = new Vector3();
  const look = new Vector3();
  const lookTarget = new Vector3();
  let u = director.u();
  let time = 0;
  let clock = 0; // wall time since ready, for the intro
  let held = false;
  let last = performance.now();
  let raf = 0;
  let running = false;
  let frozenU = null;
  let hudTimer = 0;
  const hud = {
    coords: document.querySelector('[data-coords]'),
    progress: document.querySelector('[data-progress]'),
  };

  function panelOpacity(i, uu) {
    const d = uu < 2 * i ? 2 * i - uu : uu > 2 * i + 1 ? uu - 2 * i - 1 : 0;
    const o = 1 - smooth(0.18, 0.6, d);
    return i === 0 ? o * smooth(0.25, 0.85, intro) : o;
  }

  function render(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    resize();
    const target = frozenU ?? (reduced ? director.restU() : director.u());
    const before = u;
    if (reduced || frozenU !== null) u = target;
    else {
      u += (target - u) * (1 - Math.exp(-dt * 5.2));
      if (Math.abs(target - u) < 1e-4) u = target;
    }
    if (!reduced && !held) time += dt;
    clock += dt;
    if (!reduced) intro = Math.min(1, clock / 1.6);
    if (reduced && u === before && !dirty) return;
    dirty = false;

    rig.apply(u, camera);

    // Pointer parallax: a small sideways step, still looking at the subject.
    pointer.x += (pointer.tx - pointer.x) * (1 - Math.exp(-dt * 3));
    pointer.y += (pointer.ty - pointer.y) * (1 - Math.exp(-dt * 3));
    if (fine && !reduced && frozenU === null) {
      const d = camera.position.distanceTo(rig.target);
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      upv.setFromMatrixColumn(camera.matrixWorld, 1);
      camera.getWorldDirection(look);
      lookTarget.copy(camera.position).addScaledVector(look, d);
      camera.position.addScaledVector(right, pointer.x * 0.035 * d).addScaledVector(upv, -pointer.y * 0.022 * d);
      camera.lookAt(lookTarget);
      camera.updateMatrixWorld();
    }

    // Fog follows the shot: the subject stays clear, the rest of the lab falls
    // off into the dark, and the overview at the end can see everything.
    const d = camera.position.distanceTo(rig.target);
    shared.uFogNear.value = d + 1.2;
    shared.uFogFar.value = d + 5 + Math.max(0, d - 6) * 1.3;
    shared.uTime.value = reduced ? 0 : time;
    const dpr = renderer.getPixelRatio();
    shared.uPixelRatio.value = dpr;
    shared.uLineGain.value = 1 + 0.45 * (dpr - 1);

    updateBuilds(reduced ? Math.round(u) : u, dt);

    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    subjects.forEach((s, i) => {
      if (!s) return;
      const seen = frustum.intersectsSphere(s.bounds);
      s.group.visible = seen;
      if (!seen) return;
      const share = Math.min(1, Math.max(0.07, (4.6 / camera.position.distanceTo(s.bounds.center)) ** 2));
      if (Math.abs(share - s.share) > 0.04 * s.share) {
        s.share = share;
        setDetail(s.lod, share);
      }
      if (reduced) {
        s.update(STILL[s.kind] ?? 0);
        s.still?.();
      } else s.update(time + (STILL[s.kind] ?? 0));
    });

    layer.render(camera);
    for (let i = 0; i < panels.length; i++) layer.setOpacity(i, panelOpacity(i, u), camera);

    if ((hudTimer -= dt) <= 0) {
      hudTimer = 0.1;
      const p = camera.position;
      if (hud.coords) hud.coords.textContent = `x ${p.x.toFixed(2)}  y ${p.y.toFixed(2)}  z ${p.z.toFixed(2)}`;
      if (hud.progress) hud.progress.style.transform = `scaleX(${(u / (2 * STATIONS.length - 1)).toFixed(4)})`;
    }

    renderer.render(scene, camera);
    if (!reduced) governor.sample(dt * 1000);
  }

  function loop(now) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    render(now);
  }

  function start() {
    if (running) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
  }

  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  window.addEventListener('resize', () => { dirty = true; }, { passive: true });
  if (reduced) window.addEventListener('scroll', () => { dirty = true; }, { passive: true });

  resize();
  rig.apply(u, camera);
  updateBuilds(u, 0);
  for (const s of subjects) s?.update(STILL[s.kind] ?? 0);
  // Compile every shader up front so the first scroll doesn't hitch.
  for (const s of subjects) if (s) s.group.visible = true;
  await renderer.compileAsync(scene, camera);
  start();

  return {
    renderer,
    scene,
    camera,
    rig,
    layer,
    subjects,
    governor,
    get u() { return u; },
    freeze(value) { frozenU = value; dirty = true; },
    setTime(t) { time = t; dirty = true; },
    hold(t) { time = t; held = true; dirty = true; },
    buildAll() {
      for (let i = 0; i < subjects.length; i++) {
        if (!subjects[i]) continue;
        builds[i].started = true;
        builds[i].p = 1;
        subjects[i].look.build.value = 1;
        subjects[i].load?.();
      }
      intro = 1;
      dirty = true;
      return Promise.all(subjects.map((s) => s?.loading));
    },
    relayout: layout,
    stop,
    start,
  };
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Keeps the frame rate up by trading resolution. Looks at the median frame
// time over short windows and steps the pixel ratio down when frames run
// slower than ~50 fps. Every step is checked by the next window:
//  - a step down that does not speed frames up tries the floor once (vsync
//    rounds 20 ms up to 33 ms, so one small step can look useless); if even
//    the floor does not help, the cap is elsewhere (a battery saver limiting
//    the page to 30 fps, a busy CPU), so the full resolution comes back;
//  - a step up that costs frames is undone and kept as a ceiling.
// So it settles instead of see-sawing.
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
    this.best = Infinity; // fastest window seen: roughly the display's cadence
    this.probe = null; // the last step, until the next window shows whether it paid off
    this.ceiling = this.max;
    this.plateau = 0; // a frame time that changing resolution could not improve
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
      // Still slow at the floor: resolution is not the limit. Accept this
      // frame time and let the calm branch climb back up while it holds.
      this.plateau = m;
      this.calm = 0;
    } else if (!slow && m <= this.best * 1.1 && this.dpr < this.max) {
      // A ceiling is retried after ~90 calm windows (about a minute), in case
      // the load dropped.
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
