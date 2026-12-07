// The page's scroll position is the single source of truth. Everything here
// is derived from window.scrollY:
//   - which section is active (header state, scene caption),
//   - u, the camera's place along its spline (read by the 3D lab each frame).
// Navigation only ever changes the real scroll position; the camera follows.

export class ScrollDirector {
  constructor(sections) {
    this.sections = sections; // [{ id, el }]
    this.ids = sections.map((s) => s.id);
    this.anchors = [];
    this.knots = null;
    this.tween = null;
    this.listeners = new Set();
    this.active = -1;
    this.measure();

    const onUser = () => this.cancel('user');
    for (const type of ['wheel', 'touchstart', 'pointerdown']) {
      window.addEventListener(type, onUser, { passive: true });
    }
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar'].includes(e.key)) onUser();
    });
    window.addEventListener('scroll', () => this.onScroll(), { passive: true });
    const ro = new ResizeObserver(() => this.measure());
    ro.observe(document.documentElement);
    ro.observe(document.body);
  }

  // Swap the sections the page scrolls through (the 3D lab's spacers, or the
  // panels themselves when the lab is unavailable).
  setSections(sections) {
    this.sections = sections;
    this.ids = sections.map((s) => s.id);
    this.active = -1;
    this.place = null;
    this.measure();
  }

  // Scroll position at which each section's top meets the top of the window.
  measure() {
    // When the window is resized, text reflows and every section moves. Put
    // the reader back at the same place relative to their section. The place
    // was recorded on the last scroll before the resize, because by now the
    // browser may already have clamped scrollY to the new, shorter page.
    // Height-only changes on touch screens are toolbars sliding in and out;
    // those are left alone so they never fight a scroll in progress.
    const resized = this.viewportChanged();
    const place = resized && !this.tween ? this.place : null;
    this.vw = window.innerWidth;
    this.vh = window.innerHeight;

    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    this.max = max;
    this.anchors = this.sections.map(({ el }) => Math.min(max, Math.max(0, pageTop(el))));
    // Knots for the scroll -> u map: arrive at key 2i at the section's top,
    // reach its drift key 2i+1 a `split` of the way to the next section (the
    // rest is travel). The last section drifts until the end of the page.
    const xs = [];
    const ys = [];
    const n = this.anchors.length;
    for (let i = 0; i < n; i++) {
      const s = this.anchors[i];
      if (xs.length && s <= xs[xs.length - 1] + 1) {
        // Sections squeezed together at the bottom of a short page.
        xs.push(xs[xs.length - 1] + 1);
      } else xs.push(s);
      ys.push(2 * i);
      const next = i < n - 1 ? this.anchors[i + 1] : max;
      const mid = i < n - 1 ? s + (this.sections[i].split ?? 0.5) * (next - s) : max;
      if (mid > xs[xs.length - 1] + 1) {
        xs.push(mid);
        ys.push(2 * i + 1);
      }
    }
    this.knots = monotoneCubic(xs, ys);
    if (place) {
      const y = Math.round(this.yAt(place));
      if (Math.abs(y - window.scrollY) > 1) window.scrollTo(0, y);
    }
    this.onScroll(true);
  }

  // A scroll position as (section index, fraction of the way to the next one).
  placeAt(y) {
    const a = this.anchors;
    if (!a.length || y <= 0) return { i: 0, f: 0 };
    let i = 0;
    while (i < a.length - 1 && a[i + 1] <= y) i++;
    const end = i < a.length - 1 ? a[i + 1] : this.max;
    return { i, f: end > a[i] ? Math.min(1, (y - a[i]) / (end - a[i])) : 0 };
  }

  yAt({ i, f }) {
    const a = this.anchors;
    const end = i < a.length - 1 ? a[i + 1] : this.max;
    return a[i] + f * (end - a[i]);
  }

  // Camera parameter for the current scroll position.
  u(y = window.scrollY) {
    return this.knots(y);
  }

  // Under reduced motion the camera never travels between sections: it
  // follows the scroll while you read one, then cuts to the next halfway
  // through the travel.
  restU(y = window.scrollY) {
    const u = this.u(y);
    const s = Math.floor(u);
    if (s % 2 === 0) return u;
    return u - s < 0.5 ? s : s + 1;
  }

  indexAt(y = window.scrollY) {
    const probe = y + window.innerHeight * 0.4;
    let k = 0;
    for (let i = 0; i < this.anchors.length; i++) if (this.anchors[i] <= probe) k = i;
    if (y >= this.max - 2) k = this.anchors.length - 1;
    return k;
  }

  viewportChanged() {
    if (this.vw == null) return false;
    if (window.innerWidth !== this.vw) return true;
    return window.innerHeight !== this.vh && !matchMedia('(pointer: coarse)').matches;
  }

  onScroll(force = false) {
    if (this.tween && Math.abs(window.scrollY - this.tween.lastY) > 4) this.cancel('scrolled');
    // Skip while a resize is pending: this scroll may be the browser clamping.
    if (!this.viewportChanged()) this.place = this.placeAt(window.scrollY);
    const k = this.indexAt();
    if (k !== this.active || force) {
      this.active = k;
      for (const fn of this.listeners) fn(this.sections[k], k);
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    fn(this.sections[this.active], this.active);
  }

  targetFor(id) {
    const i = this.ids.indexOf(id);
    return i < 0 ? null : this.anchors[i];
  }

  // Animate the real scroll position to a section. Rapid calls retarget from
  // wherever the page is; any wheel, touch, key or scrollbar input cancels.
  scrollTo(id, { instant = false, onDone } = {}) {
    const goal = this.targetFor(id);
    if (goal == null) return;
    this.cancel('replaced');
    const from = window.scrollY;
    const dist = Math.abs(goal - from);
    if (instant || dist < 2) {
      window.scrollTo(0, goal);
      onDone?.();
      return;
    }
    const duration = Math.min(1500, Math.max(650, 380 + Math.sqrt(dist) * 16));
    const tween = { id, from, start: performance.now(), duration, lastY: from, onDone, raf: 0 };
    const step = (now) => {
      if (this.tween !== tween) return;
      const p = Math.min(1, (now - tween.start) / tween.duration);
      // Re-read the goal every frame in case the layout moved underneath us.
      const to = this.targetFor(id);
      const y = Math.round(tween.from + (to - tween.from) * easeInOut(p));
      tween.lastY = y;
      window.scrollTo(0, y);
      if (p < 1) tween.raf = requestAnimationFrame(step);
      else {
        this.tween = null;
        tween.onDone?.();
      }
    };
    this.tween = tween;
    tween.raf = requestAnimationFrame(step);
  }

  cancel() {
    if (!this.tween) return;
    cancelAnimationFrame(this.tween.raf);
    this.tween = null;
  }
}

function pageTop(el) {
  let y = 0;
  for (let node = el; node; node = node.offsetParent) y += node.offsetTop;
  return y;
}

function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

// Monotone cubic (Fritsch–Carlson) through (xs, ys): smooth, never overshoots,
// so the camera never runs backwards while you scroll forwards.
function monotoneCubic(xs, ys) {
  const n = xs.length;
  if (n === 1) return () => ys[0];
  const d = [];
  const m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
      + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}
