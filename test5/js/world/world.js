// The persistent 3D lab behind the homepage. One renderer, one scene, one
// camera. The camera never reads input of its own: each frame it eases toward
// the spline position the page scroll asks for (see scroll.js).

import {
  Color, DirectionalLight, Fog, Frustum, GLTFLoader, HemisphereLight, Matrix4, Mesh, MeshoptDecoder,
  MeshStandardMaterial, NeutralToneMapping, PCFSoftShadowMap, PerspectiveCamera, PlaneGeometry,
  PMREMGenerator, RoomEnvironment, Scene, Sphere, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from '../../vendor/three.js';
import { Cell } from './cell.js';
import { Clip } from './clip.js';
import { PandaKit } from './robot.js';
import { CameraRig, CELLS } from './shots.js';

const BG = '#0E0E0F';
const ASSETS = new URL('../../assets/', import.meta.url);
const VERSION = '1';
const asset = (path) => new URL(`${path}?v=${VERSION}`, ASSETS).href;

// Frame that each cell shows when motion is reduced: a moment mid-task.
const STILL = { solo: 2.6, relay: 3.2, recover: 11.4 };
// The live lab starts at the moment the poster images show (rendered by
// sim/web/render-posters.mjs), so the crossfade from poster to canvas is seamless.
const START_TIME = STILL.solo;

export async function createWorld({ canvas, director, reduced = false, lowPower = false }) {
  // Assets first, so a failed download never leaves a WebGL context behind.
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const clipNames = [...new Set(CELLS.map((c) => c.clip))];
  const [kit, ...clips] = await Promise.all([
    PandaKit.load(loader, asset('robot/panda.glb'), asset('robot/panda.json')),
    ...clipNames.map((n) => fetch(asset(`sim/${n}.json`)).then((r) => {
      if (!r.ok) throw new Error(`sim/${n}.json: ${r.status}`);
      return r.json();
    }).then((d) => new Clip(d))),
  ]);
  const clipByName = Object.fromEntries(clipNames.map((n, i) => [n, clips[i]]));

  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.setClearColor(BG, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;

  const maxDpr = Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 2);
  const governor = new Governor(renderer, maxDpr, lowPower ? 0.75 : 0.85);

  const scene = new Scene();
  scene.background = new Color(BG);
  const fog = new Fog(BG, 6.5, 15);
  scene.fog = fog;
  const fogUniforms = { near: { value: fog.near }, far: { value: fog.far } };
  const lineUniforms = { resolution: { value: new Vector2(1, 1) }, width: { value: 2 } };

  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.42;
  pmrem.dispose();

  scene.add(new HemisphereLight('#EDEDEF', BG, 0.32));

  const key = new DirectionalLight('#ffffff', 1.8);
  key.castShadow = true;
  const size = lowPower ? 1024 : 2048;
  key.shadow.mapSize.set(size, size);
  const half = 2.6;
  Object.assign(key.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: 12 });
  key.shadow.bias = -0.0002;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3;
  scene.add(key, key.target);
  const keyOffset = new Vector3(-2.3, 3.2, 1.4).normalize().multiplyScalar(6);
  const keyBasis = lightBasis(keyOffset);
  const texel = (2 * half) / size;

  const rim = new DirectionalLight('#ffffff', 0.55);
  rim.position.set(2.5, 3, -4);
  scene.add(rim);

  const floor = new Mesh(
    new PlaneGeometry(90, 90),
    new MeshStandardMaterial({ color: '#111113', roughness: 0.92, metalness: 0 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const camera = new PerspectiveCamera(34, 1, 0.05, 40);
  const rig = new CameraRig(camera, director.sections.map((s) => s.shot));


  const cells = CELLS.map((c) => {
    const cell = new Cell({ ...c, clip: clipByName[c.clip], kit, fog: fogUniforms, lineUniforms });
    scene.add(cell.group);
    cell.bounds = new Sphere(new Vector3(...c.position).add(new Vector3(0, 0.75, 0)), 1.7);
    return cell;
  });

  // Loop -----------------------------------------------------------------------
  const frustum = new Frustum();
  const projView = new Matrix4();
  const focus = new Vector3();
  let width = 0;
  let height = 0;
  let u = director.u();
  let time = START_TIME;
  let held = false;
  let last = performance.now();
  let raf = 0;
  let running = false;
  let dirty = true;
  let frozenU = null;
  let override = null;

  function resize() {
    // The canvas is sized by CSS (100lvh), so mobile URL-bar changes do not
    // reflow the scene.
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === width && h === height) return;
    width = w;
    height = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    rig.setLayout(w, h);
    governor.reset(); // a new size has a new cost; learn it again
    dirty = true;
  }

  function placeKeyLight() {
    focus.copy(rig.target);
    // Snap the shadow camera to whole texels so shadows don't shimmer as it moves.
    const { right, up, fwd } = keyBasis;
    const x = Math.round(focus.dot(right) / texel) * texel;
    const y = Math.round(focus.dot(up) / texel) * texel;
    const z = focus.dot(fwd);
    focus.set(0, 0, 0).addScaledVector(right, x).addScaledVector(up, y).addScaledVector(fwd, z);
    key.target.position.copy(focus);
    key.position.copy(focus).add(keyOffset);
  }

  function render(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    resize();
    const target = frozenU ?? (reduced ? director.restU() : director.u());
    const before = u;
    if (reduced || frozenU !== null) u = target;
    else {
      u += (target - u) * (1 - Math.exp(-dt * 6.2));
      if (Math.abs(target - u) < 1e-4) u = target;
    }
    const moved = u !== before || dirty;
    if (!reduced && !held) time += dt;
    if (reduced && !moved) return;
    dirty = false;

    if (override) rig.applyShot(override);
    else rig.apply(u);
    placeKeyLight();
    // Fog follows the shot: the subject stays clear, the rest of the lab falls
    // off into the dark, and the wide shot at the end can see everything.
    const d = camera.position.distanceTo(rig.target);
    fog.near = fogUniforms.near.value = d + 1.2;
    fog.far = fogUniforms.far.value = d + 8.5;
    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    for (const cell of cells) {
      const seen = frustum.intersectsSphere(cell.bounds);
      cell.group.visible = seen;
      if (seen) cell.update(reduced ? STILL[cell.id] ?? 0 : time);
    }
    renderer.getDrawingBufferSize(lineUniforms.resolution.value);
    lineUniforms.width.value = 1.7 * renderer.getPixelRatio();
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
  if (reduced) {
    // Nothing animates on its own; redraw only when the page moves.
    window.addEventListener('scroll', () => { dirty = true; }, { passive: true });
  }

  resize();
  rig.apply(u);
  placeKeyLight();
  for (const cell of cells) cell.update(reduced ? STILL[cell.id] ?? 0 : time);
  // Compile every shader up front so the first scroll doesn't hitch.
  await renderer.compileAsync(scene, camera);
  renderer.render(scene, camera);
  start();

  const api = {
    renderer,
    scene,
    camera,
    rig,
    cells,
    governor,
    get u() { return u; },
    freeze(value) { frozenU = value; dirty = true; },
    shoot(k) { override = k; dirty = true; },
    setTime(t) { time = t; dirty = true; },
    hold(t) { time = t; held = true; dirty = true; },
    stop,
    start,
  };
  return api;
}

function lightBasis(offset) {
  const fwd = offset.clone().negate().normalize();
  const right = new Vector3().crossVectors(fwd, new Vector3(0, 1, 0)).normalize();
  const up = new Vector3().crossVectors(right, fwd).normalize();
  return { fwd, right, up };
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
