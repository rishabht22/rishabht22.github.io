// The deck. Each <section class="slide"> in the page is one scene; elements
// inside it marked data-at="n" (and optionally data-until="m") come in on
// beat n. You step through beats with the arrow keys, space, a click, the
// wheel or a swipe. Moving between scenes plays that scene's transition;
// moving within one eases the camera to the next shot.
//
// Every word is in the HTML. Without WebGL 2, or if the first scene can't
// load, or with ?plain, the sections are shown as one ordinary page.

import { Vector3 } from '../vendor/three.js';
import { loadAll } from './assets.js';
import { Engine, KINDS } from './engine.js';
import { After } from './scenes/after.js';
import { shot } from './scenes/base.js';
import { Blueprint } from './scenes/blueprint.js';
import { Cells } from './scenes/cells.js';
import { Honors } from './scenes/honors.js';
import { Notes } from './scenes/notes.js';
import { Relay } from './scenes/relay.js';
import { XRayLab } from './scenes/xraylab.js';

const html = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const coarse = matchMedia('(pointer: coarse)').matches;
const lowPower = coarse || Math.min(screen.width, screen.height) < 600;
const debug = new URLSearchParams(location.search).has('debug');

const DURATION = { none: 0, fade: 0.9, scan: 1.9, burn: 2.1, tiles: 2.1, iris: 1.7, push: 1.25, static: 1.4, dip: 1.9 };
// Old links from the other versions' menus.
const ALIASES = { projects: 'after', coursework: 'notes-2', main: 'top' };

function makeScenes() {
  return {
    top: new XRayLab({
      id: 'top', out: 'scan', edge: '#5B93FF', dustCount: lowPower ? 2600 : 5200,
      shots: [
        shot([0, 1.02, 0], 0, 4, 2.6, { tall: { lift: 0.2, back: 1.55, el: 8 } }),
        shot([0, 0.95, 0], -38, 34, 3.3, { shift: [-0.2, 0], tall: { lift: 0.2 } }),
      ],
    }),
    work: new Relay({
      id: 'work', out: 'burn', edge: '#FF7A3A',
      shots: [
        shot([0, 0.86, 0], 28, 26, 3.1, { shift: [0.2, 0] }),
        shot([0, 0.86, 0], 72, 20, 2.7, { shift: [0.2, 0] }),
        shot([0, 0.86, 0], 118, 30, 2.9, { shift: [0.2, 0] }),
        shot([0, 0.76, 0], 170, 74, 4.4, { shift: [0.21, 0], tall: { lift: 0.2 } }),
      ],
    }),
    after: new After({ id: 'after', out: 'tiles', edge: '#AFC6FF', origin: [0.5, 0.5] }),
    armskill: new Cells({ id: 'armskill', out: 'iris', edge: '#CFE0FF', origin: [0.62, 0.5] }),
    cupid: new Blueprint({
      id: 'cupid', out: 'push', model: 'cupid', paper: '#0D2650', line: '#E3EDFF', accent: '#7FB2FF',
      side: -1, views: ['iso', 'front', 'plan'],
    }),
    purple: new Blueprint({
      id: 'purple', out: 'dip', model: 'purple-emperor', paper: '#1C0F30', line: '#EEE2FF', accent: '#C29BFF',
      side: 1, views: ['iso', 'side'],
    }),
    honors: new Honors({ id: 'honors', out: 'static' }),
    notes: new Notes({
      id: 'notes', out: 'burn', edge: '#5B93FF',
      shots: [
        shot([0, 1.05, 0], -16, 8, 2.45, { shift: [-0.18, 0], tall: { lift: 0.22 } }),
        shot([0, 1.0, 0], 30, 20, 2.6, { shift: [-0.18, 0], tall: { lift: 0.22 } }),
      ],
    }),
    contact: new XRayLab({
      id: 'contact', out: 'none', buildTime: 3.2, dustCount: lowPower ? 2600 : 5200,
      shots: [
        shot([0, 0.95, 0], -24, 20, 5.2, { fov: 30, shift: [0.22, 0.02], tall: { lift: 0.22, back: 0.9 } }),
        shot([0, 0.85, 0], 20, 58, 7.5, { fov: 32, shift: [0.22, 0], tall: { lift: 0.22, back: 0.9 } }),
      ],
    }),
  };
}

class Deck {
  constructor(engine, sections) {
    this.engine = engine;
    this.sections = sections;
    const made = makeScenes();
    this.scenes = sections.map((sec) => {
      const s = made[sec.dataset.scene];
      s.beats = Number(sec.dataset.beats || 1);
      s.reduced = reduced;
      return s;
    });
    this.i = 0;
    this.b = 0;
    this.tr = null;
    this.time = 0;
    this.last = 0;
    this.dirty = 2;
    this.textTimer = 0;
    this.total = this.scenes.reduce((n, s) => n + s.beats, 0);
    this.hud = {
      count: document.querySelector('[data-count]'),
      title: document.querySelector('[data-scene-title]'),
      caption: document.querySelector('[data-hud-caption]'),
      source: document.querySelector('[data-hud-source]'),
      bar: document.querySelector('[data-progress]'),
      announce: document.querySelector('[data-announce]'),
      prev: document.querySelector('[data-prev]'),
      next: document.querySelector('[data-next]'),
    };
    for (const sec of sections) {
      for (const el of sec.querySelectorAll('[data-at]')) {
        el.style.setProperty('--d', `${Number(el.dataset.delay || 0) * 90}ms`);
      }
    }
    this.v = new Vector3();
  }

  get scene() { return this.scenes[this.i]; }

  // Load and build a scene (once). Resolves when it can be drawn.
  ensure(i) {
    const s = this.scenes[i];
    s.pending ??= (async () => {
      const assets = await loadAll(s.needs());
      s.build(assets, { renderer: this.engine.renderer });
      s.setSize(window.innerWidth, window.innerHeight);
      s.setBeat(0, { snap: true });
      s.tick(0);
      s.built = true;
      // Compile its shaders for the render targets, off the critical path.
      const r = this.engine.renderer;
      r.setRenderTarget(this.engine.targets[1]);
      try { await r.compileAsync(s.scene, s.camera); } catch { /* compile on first draw instead */ }
      r.setRenderTarget(null);
    })();
    return s.pending;
  }

  // Build the rest in the background, nearest first, one at a time.
  async warm() {
    const order = this.scenes.map((s, k) => k).sort((a, b) => Math.abs(a - this.i) - Math.abs(b - this.i) || a - b);
    for (const k of order) {
      try { await this.ensure(k); } catch (err) { console.warn(`scene ${this.scenes[k].id} unavailable:`, err); }
      // Draw it once off screen so its buffers are on the GPU before it is needed.
      if (!this.tr && k !== this.i && this.scenes[k].built) this.engine.draw(this.scenes[k], 1);
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  start(i, b) {
    this.i = i;
    this.b = b;
    this.scene.setBeat(b, { snap: true });
    this.scene.enter();
    this.showText(0);
    this.updateHud();
    this.loop = (now) => this.frame(now);
    requestAnimationFrame(this.loop);
  }

  // Global beat index <-> scene and beat.
  index(i = this.i, b = this.b) {
    let n = 0;
    for (let k = 0; k < i; k++) n += this.scenes[k].beats;
    return n + b;
  }

  next() {
    if (this.b + 1 < this.scene.beats) this.go(this.i, this.b + 1);
    else if (this.i + 1 < this.scenes.length) this.go(this.i + 1, 0);
  }

  prev() {
    if (this.b > 0) this.go(this.i, this.b - 1);
    else if (this.i > 0) this.go(this.i - 1, this.scenes[this.i - 1].beats - 1);
  }

  async go(i, b = 0, { instant = false } = {}) {
    i = Math.max(0, Math.min(this.scenes.length - 1, i));
    b = Math.max(0, Math.min(this.scenes[i].beats - 1, b));
    this.want = [i, b];
    if (this.tr) this.finish();
    if (i === this.i) {
      if (b === this.b) return;
      this.b = b;
      this.scene.setBeat(b, { snap: instant });
      this.showText(0);
      this.after();
      return;
    }
    const s = this.scenes[i];
    if (!s.built) {
      html.classList.add('is-waiting');
      try { await this.ensure(i); } catch (err) {
        console.warn(`scene ${s.id} unavailable:`, err);
        html.classList.remove('is-waiting');
        return;
      }
      html.classList.remove('is-waiting');
      if (this.want[0] !== i || this.want[1] !== b) return; // asked for something else meanwhile
      if (this.tr) this.finish();
    }
    const from = this.i;
    const forward = i > from;
    const [ea, eb] = forward ? [from, i] : [i, from];
    const adjacent = Math.abs(i - from) === 1;
    let kind = adjacent ? this.scenes[ea].out : 'fade';
    if (reduced) kind = 'fade';
    if (instant) kind = 'none';
    const dur = reduced ? 0.35 : DURATION[kind];
    s.setBeat(b, { snap: true });
    s.enter();
    this.i = i;
    this.b = b;
    if (kind === 'none' || dur === 0) {
      this.showText(0);
    } else {
      this.tr = { a: this.scenes[ea], b: this.scenes[eb], kind, t: 0, dur, forward };
      this.showText(dur * (reduced ? 0.5 : 0.55));
    }
    this.after();
  }

  finish() {
    this.tr = null;
  }

  after() {
    this.updateHud();
    this.dirty = 2;
    const s = this.scene;
    const id = s.id;
    const hash = this.b ? `#${id}-${this.b + 1}` : id === 'top' ? location.pathname : `#${id}`;
    history.replaceState(null, '', hash === location.pathname ? location.pathname + location.search : hash);
  }

  // Show the current scene's text for the current beat, after `delay`
  // seconds (to land as a transition finishes).
  showText(delay) {
    clearTimeout(this.textTimer);
    const apply = () => {
      this.sections.forEach((sec, k) => {
        const active = k === this.i;
        const was = sec.classList.contains('is-active');
        sec.classList.toggle('is-active', active);
        sec.inert = !active;
        if (!active) {
          // Reset, so its text plays in again next time.
          for (const el of sec.querySelectorAll('[data-at].on')) el.classList.remove('on');
          return;
        }
        if (!was) void sec.offsetWidth; // let the reset land before the entrance
        sec.dataset.beat = String(this.b);
        // Document order: a parent is settled before its children, and a
        // child of a hidden block stays hidden.
        for (const el of sec.querySelectorAll('[data-at]')) {
          const at = Number(el.dataset.at);
          const until = el.dataset.until === undefined ? Infinity : Number(el.dataset.until);
          const parent = el.parentElement.closest('[data-at]');
          const on = this.b >= at && this.b <= until && (!parent || parent.classList.contains('on'));
          el.classList.toggle('on', on);
          el.inert = !on;
        }
      });
    };
    if (delay > 0) {
      for (const sec of this.sections) {
        if (!sec.classList.contains('is-active')) continue;
        sec.classList.remove('is-active');
        sec.classList.add('is-leaving');
        sec.inert = true;
        setTimeout(() => {
          sec.classList.remove('is-leaving');
          if (!sec.classList.contains('is-active')) for (const el of sec.querySelectorAll('[data-at].on')) el.classList.remove('on');
        }, 450);
      }
      this.textTimer = setTimeout(apply, delay * 1000);
    } else apply();
  }

  updateHud() {
    const sec = this.sections[this.i];
    const n = this.index() + 1;
    const h = this.hud;
    h.count.textContent = `${String(n).padStart(2, '0')} / ${this.total}`;
    h.title.textContent = sec.dataset.title;
    const caption = sec.querySelector(`[data-caption-beat="${this.b}"]`)?.textContent ?? sec.dataset.caption;
    if (h.caption.textContent !== caption) {
      h.caption.parentElement.classList.add('is-changing');
      setTimeout(() => {
        h.caption.textContent = caption;
        h.source.textContent = sec.dataset.source;
        h.caption.parentElement.classList.remove('is-changing');
      }, 220);
    }
    h.bar.style.transform = `scaleX(${n / this.total})`;
    h.announce.textContent = `${n} of ${this.total}: ${sec.dataset.title}`;
    h.prev.disabled = n === 1;
    h.next.disabled = n === this.total;
    html.dataset.scene = this.scene.id;
    for (const a of document.querySelectorAll('[data-goto]')) {
      a.toggleAttribute('aria-current', a.dataset.goto === this.scene.id);
    }
  }

  setSize(w, h) {
    this.engine.setSize(w, h);
    for (const s of this.scenes) if (s.built) s.setSize(w, h);
    this.dirty = 2;
  }

  frame(now) {
    requestAnimationFrame(this.loop);
    if (document.hidden) { this.last = 0; return; }
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 1 / 60;
    if (this.last) this.engine.sample(now - this.last);
    this.last = now;
    this.time += dt;
    const e = this.engine;
    if (reduced && !this.tr && this.dirty <= 0) return;
    this.dirty--;
    const tr = this.tr;
    if (tr) {
      tr.t += dt;
      const p = Math.min(1, tr.t / tr.dur);
      tr.a.tick(dt);
      tr.b.tick(dt);
      e.draw(tr.a, 0);
      e.draw(tr.b, 1);
      e.uniforms.uEdge.value.set(tr.a.edge.r, tr.a.edge.g, tr.a.edge.b);
      e.uniforms.uOrigin.value.set(...tr.a.origin);
      e.present(tr.a, tr.b, KINDS[tr.kind], tr.forward ? p : 1 - p, this.time);
      if (p >= 1) this.tr = null;
      this.dirty = 2;
    } else {
      const s = this.scene;
      s.tick(dt);
      e.draw(s, 0);
      e.present(s, null, 0, 0, this.time);
    }
    this.readouts();
  }

  // Numbers and labels that follow the scene.
  readouts() {
    const s = this.scene;
    const sec = this.sections[this.i];
    if (s.count !== undefined) {
      for (const el of sec.querySelectorAll('[data-live="count"]')) {
        const text = s.count.toLocaleString('en-US');
        if (el.textContent !== text) el.textContent = text;
      }
    }
    if (s.anchors) {
      for (const el of sec.querySelectorAll('[data-anchor]')) {
        const p = s.anchors[el.dataset.anchor];
        if (!p) continue;
        this.v.copy(p).project(s.camera);
        const x = (this.v.x * 0.5 + 0.5) * window.innerWidth;
        const y = (-this.v.y * 0.5 + 0.5) * window.innerHeight;
        const visible = this.v.z < 1 && !this.tr;
        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        el.classList.toggle('is-placed', visible);
      }
    }
  }
}

// --- input ------------------------------------------------------------------

function wire(deck) {
  const contents = document.querySelector('[data-contents]');
  const help = document.querySelector('[data-help]');
  let auto = 0;
  const stopAuto = () => {
    if (!auto) return;
    clearInterval(auto);
    auto = 0;
    toast('Manual');
  };
  const modal = () => contents.open || help.open;

  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || modal()) return;
    const tag = e.target.closest?.('a, button, input, textarea, select, summary');
    const k = e.key;
    if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(k) || (k === ' ' && !e.shiftKey && !tag) || (k === 'Enter' && !tag)) {
      e.preventDefault();
      stopAuto();
      if (!e.repeat || k.startsWith('Arrow')) deck.next();
    } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(k) || (k === ' ' && e.shiftKey && !tag)) {
      e.preventDefault();
      stopAuto();
      deck.prev();
    } else if (k === 'Home') {
      e.preventDefault();
      deck.go(0, 0);
    } else if (k === 'End') {
      e.preventDefault();
      deck.go(deck.scenes.length - 1, deck.scenes.at(-1).beats - 1);
    } else if (k === 'o' || k === 'O' || k === 'c' || k === 'C') {
      openDialog(contents);
    } else if (k === '?' || k === 'h' || k === 'H') {
      openDialog(help);
    } else if (k === 'f' || k === 'F') {
      if (document.fullscreenElement) document.exitFullscreen();
      else html.requestFullscreen?.().catch(() => {});
    } else if (k === 'a' || k === 'A') {
      if (auto) stopAuto();
      else {
        auto = setInterval(() => {
          if (deck.index() + 1 >= deck.total) stopAuto();
          else deck.next();
        }, 6500);
        toast('Playing by itself · A to stop');
      }
    }
  });

  // Click or tap: forward (on touch screens, the left edge goes back).
  // Links, buttons and text you are selecting are left alone.
  let down = null;
  addEventListener('pointerdown', (e) => {
    down = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now(), type: e.pointerType } : null;
  });
  addEventListener('pointerup', (e) => {
    if (!down || modal()) return;
    const d = down;
    down = null;
    if (e.target.closest('a, button, input, dialog, .deck-header, .hud, [data-no-advance]')) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 10 && performance.now() - d.t < 600) {
      if (!getSelection().isCollapsed) return;
      stopAuto();
      if (d.type !== 'mouse' && e.clientX < innerWidth * 0.28) deck.prev();
      else deck.next();
    } else if (d.type !== 'mouse' && dist > 48) {
      stopAuto();
      const forward = Math.abs(dy) > Math.abs(dx) ? dy < 0 : dx < 0;
      if (forward) deck.next();
      else deck.prev();
    }
  });

  // Wheel and trackpad: one beat per gesture.
  let acc = 0;
  let lastWheel = 0;
  let locked = false;
  addEventListener('wheel', (e) => {
    if (modal() || e.ctrlKey) return;
    if (e.target.closest('[data-scrollable]')) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastWheel > 240) { acc = 0; locked = false; }
    lastWheel = now;
    if (locked) return;
    acc += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(acc) > 40) {
      locked = true;
      stopAuto();
      if (acc > 0) deck.next();
      else deck.prev();
    }
  }, { passive: false });

  // The pointer leans the camera a little (mouse only).
  if (!reduced && matchMedia('(pointer: fine)').matches) {
    const p = { x: 0, y: 0 };
    addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      p.x = (e.clientX / innerWidth - 0.5) * 2;
      p.y = (e.clientY / innerHeight - 0.5) * 2;
    });
    const ease = () => {
      for (const s of deck.scenes) {
        s.pointer.x += (p.x - s.pointer.x) * 0.04;
        s.pointer.y += (p.y - s.pointer.y) * 0.04;
      }
      requestAnimationFrame(ease);
    };
    ease();
  }

  document.querySelector('[data-prev]').addEventListener('click', () => { stopAuto(); deck.prev(); });
  document.querySelector('[data-next]').addEventListener('click', () => { stopAuto(); deck.next(); });
  for (const b of document.querySelectorAll('[data-open-contents]')) b.addEventListener('click', () => openDialog(contents));
  for (const b of document.querySelectorAll('[data-open-help]')) b.addEventListener('click', () => openDialog(help));
  for (const d of [contents, help]) {
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  }

  // In-page links to scenes (#id or #id-2) fly there instead of jumping.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const url = new URL(a.href, location.href);
    if (url.pathname !== location.pathname || !url.hash) return;
    const to = parseHash(url.hash, deck);
    if (!to) return;
    e.preventDefault();
    if (contents.open) contents.close();
    deck.go(...to);
  });
  addEventListener('hashchange', () => {
    const to = parseHash(location.hash, deck);
    if (to) deck.go(...to);
  });

  addEventListener('resize', () => deck.setSize(innerWidth, innerHeight));
}

function openDialog(d) {
  if (d.open) return;
  d.showModal();
}

function parseHash(hash, deck) {
  let h = decodeURIComponent(hash.replace(/^#/, ''));
  if (!h) return [0, 0];
  h = ALIASES[h] ?? h;
  const m = /^([a-z]+)(?:-(\d+))?$/.exec(h);
  if (!m) return null;
  const i = deck.scenes.findIndex((s) => s.id === m[1]);
  if (i < 0) return null;
  return [i, m[2] ? Number(m[2]) - 1 : 0];
}

let toastTimer = 0;
function toast(text) {
  const t = document.querySelector('[data-toast]');
  t.textContent = text;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), 1800);
}

// --- boot -------------------------------------------------------------------

function plain(err) {
  if (err) console.warn('Showing the plain page:', err);
  html.classList.remove('deck', 'deck-ready');
  html.classList.add('plain');
  for (const sec of document.querySelectorAll('.slide')) {
    sec.inert = false;
    sec.classList.remove('is-active');
    for (const el of sec.querySelectorAll('[data-at]')) el.inert = false;
  }
}

async function boot() {
  if (!html.classList.contains('deck')) return plain();
  const canvas = document.querySelector('canvas.stage');
  const sections = [...document.querySelectorAll('.slide')];
  let engine;
  try {
    engine = new Engine(canvas, { lowPower });
  } catch (err) {
    return plain(err);
  }
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); plain('WebGL context lost'); });
  const deck = new Deck(engine, sections);
  deck.setSize(innerWidth, innerHeight);
  const [i, b] = parseHash(location.hash, deck) ?? [0, 0];
  const bar = document.querySelector('.loader i');
  bar.style.transform = 'scaleX(0.3)';
  try {
    await deck.ensure(i);
  } catch (err) {
    return plain(err);
  }
  bar.style.transform = 'scaleX(1)';
  deck.start(i, b);
  wire(deck);
  requestAnimationFrame(() => html.classList.add('deck-ready'));
  deck.warm();
  if (debug) window.__deck = deck;
}

boot();
