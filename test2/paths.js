// Hero trajectories for /test2.
//  - A bundle of smooth random paths that all pass through one point: the
//    robot arm's gripper. Left of it they fan back out (the past), right of it
//    they fan forward (the future), like samples conditioned on one
//    observation. Move the arm and the whole bundle re-routes through it.
//  - Each half is an integrated Ornstein-Uhlenbeck process (a particle whose
//    velocity drifts randomly), so paths are smooth and spread like diffusion:
//    the fan widens with the square root of the distance it has to cover.
//  - While the arm moves, a few tracking brackets lock onto samples and ride
//    them outward, tracing their path and reading out the time offset.
//  - Click the background, press Resample, or drop a word to draw a fresh set.
//  - Draws only while something is changing. Nothing runs while idle,
//    offscreen or in a hidden tab.
(() => {
  const hero = document.querySelector('.hero3');
  const canvas = hero?.querySelector('.paths');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const art = hero.querySelector('.hero-arm-art');
  const links = hero.querySelector('.hero-arm-links');
  const button = hero.querySelector('.dot-wave-button');

  const COUNT = 60;
  const STEPS = 90;
  const GROW = 1400;      // ms for one path to reach the edge
  const STAGGER = 600;    // ms spread of path start times
  const FADE = 480;       // ms for a replaced set to fade out
  const MAX_TRACKERS = 4;
  const GRAY = '166, 166, 173';
  const BLUE = '91, 147, 255';
  const BLUE_LIGHT = '141, 180, 255';
  const MONO = '500 10px "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

  const mulberry32 = (seed) => () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rand = mulberry32(7);
  const ease = (k) => 1 - (1 - k) ** 3;
  const easeInOut = (k) => (k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  /* ---------- Sampling ---------- */
  // dv = -theta v ds + sigma dW, dy = v ds, starting at y = 0.
  const sample = (seed) => {
    const r = mulberry32(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    const half = () => {
      const ys = new Float32Array(STEPS + 1);
      const ds = 1 / STEPS;
      let v = gauss() * 1.1;
      let y = 0;
      for (let k = 1; k <= STEPS; k += 1) {
        v += -3 * v * ds + 4 * Math.sqrt(ds) * gauss();
        y += v * ds;
        ys[k] = y;
      }
      return ys;
    };
    const paths = Array.from({ length: COUNT }, () => ({
      halves: [half(), half()],
      alpha: .09 + r() ** 1.4 * .29,
      blue: r() < .12,
      delay: r() * STAGGER,
    }));
    // Normalise so the end points have unit spread.
    let sumSq = 0;
    paths.forEach(({ halves }) => { sumSq += halves[0][STEPS] ** 2 + halves[1][STEPS] ** 2; });
    const norm = Math.sqrt(sumSq / (2 * COUNT)) || 1;
    paths.forEach(({ halves }) => halves.forEach((ys) => { for (let k = 0; k <= STEPS; k += 1) ys[k] /= norm; }));
    return paths;
  };

  let seed = 20261203;
  let sets = [];       // { paths, start, fadeStart }
  let trackers = [];
  let width = 0;
  let height = 0;
  let dpr = 1;
  let visible = true;
  let frame = 0;
  let lineStart = null;
  let lastSpawn = { x: 0, y: 0, at: 0 };

  const newSet = (instant) => {
    const now = performance.now();
    sets.forEach((set) => { if (set.fadeStart === null) set.fadeStart = instant ? -Infinity : now; });
    sets.push({ paths: sample(seed += 1), start: instant ? -Infinity : now, fadeStart: null });
  };

  /* ---------- Geometry ---------- */
  const resize = () => {
    const rect = hero.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  };

  // The gripper is the last point of the arm's polyline (hero-arm.js keeps
  // the SVG viewBox in hero pixels). Without the arm, use a fixed point.
  const gripper = () => {
    const list = art && !art.hasAttribute('hidden') ? links?.points : null;
    const n = list?.numberOfItems || 0;
    if (n) {
      const p = list.getItem(n - 1);
      return { x: Math.max(0, Math.min(width, p.x)), y: p.y };
    }
    return { x: width * .62, y: height * .58 };
  };

  // The two fans for the current gripper position.
  const frameOf = (p) => {
    const ref = Math.max(width * .5, 1);
    const sides = [{ dir: -1, reach: p.x + 12 }, { dir: 1, reach: width - p.x + 12 }];
    // On tall, narrow screens, size the fan by width so it does not wash the whole hero.
    const base = Math.min(height * .34, width * .26);
    sides.forEach((side) => { side.spread = base * Math.sqrt(Math.max(side.reach, 1) / ref); });
    return { p, sides };
  };

  const pointOn = (f, ys, side, s) => {
    const i = Math.min(STEPS - 1, Math.floor(s * STEPS));
    const y = ys[i] + (ys[i + 1] - ys[i]) * (s * STEPS - i);
    const { dir, reach, spread } = f.sides[side];
    return { x: f.p.x + dir * reach * s, y: f.p.y + y * spread };
  };

  const growth = (set, path, now) => (set.start === -Infinity ? 1 : ease(clamp01((now - set.start - path.delay) / GROW)));

  /* ---------- Drawing ---------- */
  const strokeHalf = (f, ys, side, upto) => {
    const { dir, reach, spread } = f.sides[side];
    const dx = dir * reach / STEPS;
    const shown = upto * STEPS;
    const last = Math.floor(shown);
    ctx.beginPath();
    ctx.moveTo(f.p.x, f.p.y);
    for (let i = 1; i <= last; i += 1) ctx.lineTo(f.p.x + dx * i, f.p.y + ys[i] * spread);
    if (last < STEPS && shown > last) {
      const y = ys[last] + (ys[last + 1] - ys[last]) * (shown - last);
      ctx.lineTo(f.p.x + dx * shown, f.p.y + y * spread);
    }
    ctx.stroke();
  };

  const bracket = (x, y, size, alpha) => {
    const h = size / 2;
    const c = Math.min(7, size * .26);
    ctx.strokeStyle = `rgba(${BLUE_LIGHT}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const cx = x + sx * h;
      const cy = y + sy * h;
      ctx.moveTo(cx - sx * c, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy - sy * c);
    }
    ctx.stroke();
  };

  const draw = (now) => {
    if (!width || !height) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, width, height);
    const f = frameOf(gripper());
    const { p } = f;

    // The measurement line through the gripper.
    if (lineStart === null) lineStart = reducedMotion.matches ? -Infinity : now;
    const grow = ease(clamp01((now - lineStart) / 900));
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${BLUE}, .2)`;
    ctx.beginPath();
    ctx.moveTo(Math.round(p.x) + .5, p.y - p.y * grow);
    ctx.lineTo(Math.round(p.x) + .5, p.y + (height - p.y) * grow);
    ctx.stroke();

    // The fans.
    ctx.globalCompositeOperation = 'lighter';
    ctx.setLineDash([1.3, 3.2]);
    ctx.lineWidth = 1.1;
    for (const set of sets) {
      const fade = set.fadeStart === null ? 1 : 1 - clamp01((now - set.fadeStart) / FADE);
      if (fade <= 0) continue;
      for (const path of set.paths) {
        const k = growth(set, path, now);
        if (k <= 0) continue;
        ctx.strokeStyle = `rgba(${path.blue ? BLUE : GRAY}, ${(path.alpha * fade).toFixed(3)})`;
        strokeHalf(f, path.halves[0], 0, k);
        strokeHalf(f, path.halves[1], 1, k);
      }
    }

    // Trackers: trace the sample's path in blue and ride along it.
    ctx.globalCompositeOperation = 'source-over';
    const current = sets[sets.length - 1];
    for (const t of trackers) {
      const u = (now - t.born) / t.life;
      if (u < 0 || u > 1 || !current) continue;
      const path = current.paths[t.path];
      const ys = path.halves[t.side];
      const s = Math.min(t.s0 + (t.s1 - t.s0) * easeInOut(u), growth(current, path, now));
      const alpha = Math.min(clamp01(u / .12), clamp01((1 - u) / .22));
      const at = pointOn(f, ys, t.side, s);

      ctx.setLineDash([]);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(${BLUE}, ${(.55 * alpha).toFixed(3)})`;
      strokeHalf(f, ys, t.side, s);

      const lock = ease(clamp01((now - t.born) / 340));
      ctx.lineWidth = 1;
      bracket(at.x, at.y, t.size * (1.7 - .7 * lock), alpha * (.35 + .65 * lock));
      ctx.fillStyle = `rgba(${BLUE_LIGHT}, ${alpha.toFixed(3)})`;
      ctx.fillRect(at.x - 1.5, at.y - 1.5, 3, 3);

      const dt = ((at.x - p.x) / Math.max(width, 1)) * 4;
      ctx.font = MONO;
      ctx.textBaseline = 'top';
      ctx.fillStyle = `rgba(${BLUE_LIGHT}, ${(.85 * alpha * lock).toFixed(3)})`;
      ctx.fillText(`t${dt < 0 ? '−' : '+'}${Math.abs(dt).toFixed(2)}`, at.x - t.size / 2, at.y + t.size / 2 + 5);
    }

    // The observed point.
    ctx.fillStyle = `rgba(${BLUE_LIGHT}, 1)`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(${BLUE}, .45)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
    ctx.stroke();
  };

  /* ---------- Loop ---------- */
  const busy = (now) => {
    trackers = trackers.filter((t) => now - t.born < t.life);
    sets = sets.filter((set) => set.fadeStart === null || now - set.fadeStart < FADE);
    const current = sets[sets.length - 1];
    const growing = current && current.start !== -Infinity && now - current.start < GROW + STAGGER;
    const lining = lineStart !== null && lineStart !== -Infinity && now - lineStart < 900;
    return trackers.length > 0 || sets.length > 1 || growing || lining;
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

  /* ---------- Trackers ---------- */
  const spawn = (delay = 0) => {
    const current = sets[sets.length - 1];
    if (!current || reducedMotion.matches || trackers.length >= MAX_TRACKERS) return;
    const f = frameOf(gripper());
    // Prefer the side with more room.
    const side = rand() < f.sides[1].reach / (f.sides[0].reach + f.sides[1].reach) ? 1 : 0;
    if (f.sides[side].reach < 120) return;
    const s0 = .06 + rand() * .18;
    trackers.push({
      path: Math.floor(rand() * current.paths.length),
      side,
      s0,
      s1: Math.min(.94, s0 + .35 + rand() * .4),
      born: performance.now() + delay,
      life: 1900 + rand() * 900,
      size: 22 + rand() * 12,
    });
  };

  // Called in the same frame the arm moved, so the paths never trail it.
  const onArm = () => {
    if (!visible || document.hidden) return;
    const now = performance.now();
    const p = gripper();
    if (Math.hypot(p.x - lastSpawn.x, p.y - lastSpawn.y) > 120 && now - lastSpawn.at > 260) {
      lastSpawn = { x: p.x, y: p.y, at: now };
      spawn();
    }
    draw(now);
    if (busy(now)) request();
  };

  const resample = () => {
    if (hero.classList.contains('is-moving-text')) return;
    trackers = [];
    newSet(reducedMotion.matches);
    if (!reducedMotion.matches) for (let i = 0; i < 3; i += 1) spawn(380 + i * 260);
    request();
    if (reducedMotion.matches) draw(performance.now());
  };

  /* ---------- Wiring ---------- */
  newSet(reducedMotion.matches);
  resize();
  lastSpawn = { ...gripper(), at: 0 };
  request();

  if (links && 'MutationObserver' in window) {
    new MutationObserver(onArm).observe(links, { attributes: true, attributeFilter: ['points'] });
  }
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { resize(); draw(performance.now()); request(); }).observe(hero);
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
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      trackers = [];
      sets = sets.slice(-1);
      sets[0].start = -Infinity;
      lineStart = -Infinity;
    }
    request();
  });

  // A plain click on the background (not a word, link or control) resamples.
  let press = null;
  hero.addEventListener('pointerdown', (e) => {
    press = e.button === 0 && !e.target.closest('a, button, [data-move-text]') &&
      !hero.classList.contains('is-moving-text') ? { x: e.clientX, y: e.clientY } : null;
  });
  hero.addEventListener('click', (e) => {
    if (!press || e.target.closest('a, button, [data-move-text]')) return;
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
