// Hero plate for /test2.
//  - A framed plate of smooth random trajectories that all pass through one
//    point: the robot arm's gripper. Left of it they fan back out, right of
//    it they fan forward, like samples conditioned on one observation. The
//    plate's edges reflect them, so the bundle fills the frame.
//  - Each half is an integrated Ornstein-Uhlenbeck process (a particle whose
//    velocity drifts randomly), so paths are smooth and spread like
//    diffusion: the fan widens with the square root of the distance.
//  - Rulers on the frame track the gripper; the caption reads out where it is.
//    When the gripper rests below the plate, a dotted thread connects them.
//  - While the arm moves, a few drafting callouts ride samples outward and
//    label their time offset. Click the plate, press Resample, or drop a word
//    to draw a fresh set.
//  - Draws only while something changes: idle, offscreen and hidden tabs cost
//    nothing.
(() => {
  const hero = document.querySelector('.hero3');
  const plate = hero?.querySelector('.plate');
  const canvas = plate?.querySelector('.paths');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const art = hero.querySelector('.hero-arm-art');
  const links = hero.querySelector('.hero-arm-links');
  const button = hero.querySelector('.dot-wave-button');
  const readout = hero.querySelector('.readout');
  const tether = hero.querySelector('.hero-tether');
  const tetherLine = tether?.querySelector('line');

  const COUNT = 72;
  const STEPS = 120;
  const GROW = 1700;      // ms for one path to reach the frame
  const STAGGER = 700;    // ms spread of path start times
  const FADE = 560;       // ms for a replaced set to fade out
  const MAX_CALLOUTS = 3;
  const EDGE = 5;         // px the paths stay inside the frame
  const INK = getComputedStyle(hero).getPropertyValue('--ink').trim() || '214, 226, 255';
  const MONO = '500 10px "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

  const mulberry32 = (seed) => () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rand = mulberry32(11);
  const ease = (k) => 1 - (1 - k) ** 3;
  const easeInOut = (k) => (k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const clamp01 = (v) => clamp(v, 0, 1);

  /* ---------- Sampling ---------- */
  // dv = -theta v ds + sigma dW, dy = v ds, starting at y = 0.
  const sample = (seed) => {
    const r = mulberry32(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    const half = () => {
      const ys = new Float32Array(STEPS + 1);
      const ds = 1 / STEPS;
      let v = gauss() * 1.2;
      let y = 0;
      for (let k = 1; k <= STEPS; k += 1) {
        v += -2.6 * v * ds + 4.4 * Math.sqrt(ds) * gauss();
        y += v * ds;
        ys[k] = y;
      }
      return ys;
    };
    const paths = Array.from({ length: COUNT }, () => ({
      halves: [half(), half()],
      alpha: .14 + r() ** 1.6 * .34,
      delay: r() * STAGGER,
    }));
    let sumSq = 0;
    paths.forEach(({ halves }) => { sumSq += halves[0][STEPS] ** 2 + halves[1][STEPS] ** 2; });
    const norm = Math.sqrt(sumSq / (2 * COUNT)) || 1;
    paths.forEach(({ halves }) => halves.forEach((ys) => { for (let k = 0; k <= STEPS; k += 1) ys[k] /= norm; }));
    return paths;
  };

  let seed = 1203;
  let sets = [];       // { paths, start, fadeStart }
  let callouts = [];
  let W = 0;
  let H = 0;
  let offX = 0;
  let offY = 0;
  let dpr = 1;
  let visible = true;
  let frame = 0;
  let born = null;
  let lastSpawn = { x: -1e4, y: -1e4, at: 0 };
  let lastReadout = '';

  const newSet = (instant) => {
    const now = performance.now();
    sets.forEach((set) => { if (set.fadeStart === null) set.fadeStart = instant ? -Infinity : now; });
    sets.push({ paths: sample(seed += 1), start: instant ? -Infinity : now, fadeStart: null });
  };

  /* ---------- Geometry ---------- */
  const resize = () => {
    const h = hero.getBoundingClientRect();
    const p = plate.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = p.width;
    H = p.height;
    offX = p.left - h.left;
    offY = p.top - h.top;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  };

  // The gripper is the last point of the arm's polyline, in hero pixels.
  const gripper = () => {
    const list = art && !art.hasAttribute('hidden') ? links?.points : null;
    const n = list?.numberOfItems || 0;
    if (n) {
      const p = list.getItem(n - 1);
      return { x: p.x - offX, y: p.y - offY };
    }
    return { x: W * .58, y: H * .6 };
  };

  // Where the bundle is pinned: the gripper, held inside the frame.
  const anchorOf = (g) => ({ x: clamp(g.x, 0, W), y: clamp(g.y, EDGE, H - EDGE) });

  const frameOf = (a) => {
    const ref = Math.max(W * .5, 1);
    const base = Math.min(H * .5, W * .3);
    const sides = [{ dir: -1, reach: a.x + 8 }, { dir: 1, reach: W - a.x + 8 }];
    sides.forEach((side) => { side.spread = base * Math.sqrt(Math.max(side.reach, 1) / ref); });
    return { a, sides };
  };

  // Reflect y back into the frame, like a particle bouncing off the walls.
  const reflect = (y) => {
    const span = H - 2 * EDGE;
    if (span <= 0) return y;
    let v = (y - EDGE) % (2 * span);
    if (v < 0) v += 2 * span;
    return EDGE + (v > span ? 2 * span - v : v);
  };

  const pointOn = (f, ys, side, s) => {
    const i = Math.min(STEPS - 1, Math.floor(s * STEPS));
    const y = ys[i] + (ys[i + 1] - ys[i]) * (s * STEPS - i);
    const { dir, reach, spread } = f.sides[side];
    return { x: f.a.x + dir * reach * s, y: reflect(f.a.y + y * spread) };
  };

  const growth = (set, path, now) => (set.start === -Infinity ? 1 : ease(clamp01((now - set.start - path.delay) / GROW)));

  /* ---------- Drawing ---------- */
  const strokeHalf = (f, ys, side, upto) => {
    const { dir, reach, spread } = f.sides[side];
    const dx = dir * reach / STEPS;
    const shown = upto * STEPS;
    const last = Math.floor(shown);
    ctx.beginPath();
    ctx.moveTo(f.a.x, f.a.y);
    for (let i = 1; i <= last; i += 1) ctx.lineTo(f.a.x + dx * i, reflect(f.a.y + ys[i] * spread));
    if (last < STEPS && shown > last) {
      const y = ys[last] + (ys[last + 1] - ys[last]) * (shown - last);
      ctx.lineTo(f.a.x + dx * shown, reflect(f.a.y + y * spread));
    }
    ctx.stroke();
  };

  const rulers = (a, alpha) => {
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${INK}, ${(.26 * alpha).toFixed(3)})`;
    ctx.beginPath();
    for (let x = 24; x < W; x += 24) {
      const long = x % 120 === 0;
      ctx.moveTo(x + .5, 0);
      ctx.lineTo(x + .5, long ? 7 : 3.5);
    }
    for (let y = 24; y < H; y += 24) {
      const long = y % 120 === 0;
      ctx.moveTo(0, y + .5);
      ctx.lineTo(long ? 7 : 3.5, y + .5);
    }
    ctx.stroke();

    // A faint crosshair through the anchor, with markers riding the rulers.
    ctx.setLineDash([2, 5]);
    ctx.strokeStyle = `rgba(${INK}, ${(.13 * alpha).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(Math.round(a.x) + .5, 0);
    ctx.lineTo(Math.round(a.x) + .5, H);
    ctx.moveTo(0, Math.round(a.y) + .5);
    ctx.lineTo(W, Math.round(a.y) + .5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = `rgba(${INK}, ${(.9 * alpha).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(a.x - 4, 0); ctx.lineTo(a.x + 4, 0); ctx.lineTo(a.x, 6); ctx.closePath();
    ctx.moveTo(0, a.y - 4); ctx.lineTo(0, a.y + 4); ctx.lineTo(6, a.y); ctx.closePath();
    ctx.fill();
  };

  const callout = (f, c, now, current) => {
    const u = (now - c.born) / c.life;
    if (u < 0 || u > 1) return;
    const path = current.paths[c.path];
    const ys = path.halves[c.side];
    const s = Math.min(c.s0 + (c.s1 - c.s0) * easeInOut(u), growth(current, path, now));
    if (s <= 0) return;
    const alpha = Math.min(clamp01(u / .14), clamp01((1 - u) / .26));
    const at = pointOn(f, ys, c.side, s);

    // The traced sample, solid and brighter than the rest.
    ctx.setLineDash([]);
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(.7 * alpha).toFixed(3)})`;
    strokeHalf(f, ys, c.side, s);

    // A drafting callout: ring, leader, label.
    const label = `t${at.x < f.a.x ? '−' : '+'}${(Math.abs(at.x - f.a.x) / Math.max(W, 1) * 4).toFixed(2)}`;
    ctx.font = MONO;
    const tw = ctx.measureText(label).width;
    const flipX = at.x + 16 + tw > W - 6 ? -1 : 1;
    const flipY = at.y - 22 < 4 ? -1 : 1;
    const kx = at.x + flipX * 11;
    const ky = at.y - flipY * 11;
    const ex = kx + flipX * (tw + 6);
    ctx.strokeStyle = `rgba(255, 255, 255, ${(.85 * alpha).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(at.x, at.y, 3.6, 0, Math.PI * 2);
    ctx.moveTo(at.x + flipX * 2.6, at.y - flipY * 2.6);
    ctx.lineTo(kx, ky);
    ctx.lineTo(ex, ky);
    ctx.stroke();
    ctx.fillStyle = `rgba(255, 255, 255, ${(.9 * alpha).toFixed(3)})`;
    ctx.textBaseline = flipY > 0 ? 'bottom' : 'top';
    ctx.fillText(label, flipX > 0 ? kx + 3 : ex + 3, ky - flipY * 3);
  };

  const draw = (now) => {
    if (!W || !H) return;
    if (born === null) born = reducedMotion.matches ? -Infinity : now;
    const appear = ease(clamp01((now - born) / 700));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);

    const g = gripper();
    const a = anchorOf(g);
    const f = frameOf(a);
    rulers(a, appear);

    // The bundle.
    ctx.globalCompositeOperation = 'lighter';
    ctx.setLineDash([1.25, 3]);
    ctx.lineWidth = 1.2;
    for (const set of sets) {
      const fade = set.fadeStart === null ? 1 : 1 - clamp01((now - set.fadeStart) / FADE);
      if (fade <= 0) continue;
      for (const path of set.paths) {
        const k = growth(set, path, now);
        if (k <= 0) continue;
        ctx.strokeStyle = `rgba(${INK}, ${(path.alpha * fade).toFixed(3)})`;
        strokeHalf(f, path.halves[0], 0, k);
        strokeHalf(f, path.halves[1], 1, k);
      }
    }

    ctx.globalCompositeOperation = 'source-over';
    const current = sets[sets.length - 1];
    if (current) for (const c of callouts) callout(f, c, now, current);

    // The pinned point.
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(a.x, a.y, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 255, 255, ${(.4 * appear).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(a.x, a.y, 8, 0, Math.PI * 2);
    ctx.stroke();

    // The thread to a gripper resting outside the plate.
    if (tetherLine) {
      const out = Math.hypot(g.x - a.x, g.y - a.y) > 3;
      tether.classList.toggle('is-on', out);
      if (out) {
        tetherLine.setAttribute('x1', (a.x + offX).toFixed(1));
        tetherLine.setAttribute('y1', (a.y + offY).toFixed(1));
        tetherLine.setAttribute('x2', (g.x + offX).toFixed(1));
        tetherLine.setAttribute('y2', (g.y + offY).toFixed(1));
      }
    }

    if (readout) {
      const text = `x ${(a.x / Math.max(W, 1)).toFixed(2)}   y ${(1 - a.y / Math.max(H, 1)).toFixed(2)}`;
      if (text !== lastReadout) { readout.textContent = text; lastReadout = text; }
    }
  };

  /* ---------- Loop ---------- */
  const busy = (now) => {
    callouts = callouts.filter((c) => now - c.born < c.life);
    sets = sets.filter((set) => set.fadeStart === null || now - set.fadeStart < FADE);
    const current = sets[sets.length - 1];
    const growing = current && current.start !== -Infinity && now - current.start < GROW + STAGGER;
    const appearing = born !== null && born !== -Infinity && now - born < 700;
    return callouts.length > 0 || sets.length > 1 || growing || appearing;
  };

  const tick = () => {
    frame = 0;
    if (!visible || document.hidden) return;
    const now = performance.now();
    draw(now);
    if (busy(now)) frame = requestAnimationFrame(tick);
  };
  const request = () => {
    if (!frame && visible && !document.hidden) frame = requestAnimationFrame(tick);
  };

  /* ---------- Callouts ---------- */
  const spawn = (delay = 0) => {
    const current = sets[sets.length - 1];
    if (!current || reducedMotion.matches || callouts.length >= MAX_CALLOUTS) return;
    const f = frameOf(anchorOf(gripper()));
    const side = rand() < f.sides[1].reach / (f.sides[0].reach + f.sides[1].reach) ? 1 : 0;
    if (f.sides[side].reach < 140) return;
    const s0 = .05 + rand() * .15;
    callouts.push({
      path: Math.floor(rand() * current.paths.length),
      side,
      s0,
      s1: Math.min(.92, s0 + .3 + rand() * .35),
      born: performance.now() + delay,
      life: 2600 + rand() * 1000,
    });
  };

  // Runs in the same frame the arm moved, so the bundle never trails it.
  const onArm = () => {
    if (!visible || document.hidden) return;
    const now = performance.now();
    const a = anchorOf(gripper());
    if (Math.hypot(a.x - lastSpawn.x, a.y - lastSpawn.y) > 150 && now - lastSpawn.at > 500) {
      lastSpawn = { x: a.x, y: a.y, at: now };
      spawn();
    }
    draw(now);
    if (busy(now)) request();
  };

  const resample = () => {
    if (hero.classList.contains('is-moving-text')) return;
    callouts = [];
    newSet(reducedMotion.matches);
    if (!reducedMotion.matches) { spawn(500); spawn(1100); }
    request();
    if (reducedMotion.matches) draw(performance.now());
  };

  /* ---------- Wiring ---------- */
  newSet(reducedMotion.matches);
  resize();
  lastSpawn = { ...anchorOf(gripper()), at: 0 };
  request();

  if (links && 'MutationObserver' in window) {
    new MutationObserver(onArm).observe(links, { attributes: true, attributeFilter: ['points'] });
  }
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => { resize(); draw(performance.now()); request(); });
    ro.observe(hero);
    ro.observe(plate);
  } else {
    window.addEventListener('resize', () => { resize(); draw(performance.now()); });
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) request();
    }).observe(hero);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) request(); });
  if (document.fonts) document.fonts.ready.then(() => { resize(); request(); });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      callouts = [];
      sets = sets.slice(-1);
      sets[0].start = -Infinity;
      born = -Infinity;
    }
    request();
  });

  // A plain click on the plate resamples.
  let press = null;
  plate.addEventListener('pointerdown', (e) => {
    press = e.button === 0 && !hero.classList.contains('is-moving-text') ? { x: e.clientX, y: e.clientY } : null;
  });
  plate.addEventListener('click', (e) => {
    if (!press) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    press = null;
    if (moved < 6) resample();
  });
  hero.addEventListener('hero-text-placed', resample);
  if (button) {
    button.hidden = false;
    button.addEventListener('click', resample);
    hero.addEventListener('hero-move-state', () => { button.disabled = hero.classList.contains('is-moving-text'); });
  }
})();
