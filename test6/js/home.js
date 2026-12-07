// Homepage wiring. With WebGL the page becomes a 3D lab: each section's panel
// hangs in the world beside its subject and the scroll flies a camera between
// them. Without it (or if the lab fails to load) the same HTML is an ordinary
// page on black. Everything here is progressive: the text works without it.

import { ScrollDirector } from './scroll.js?v=1';

const root = document.documentElement;
const reduced = !root.classList.contains('motion');
if (reduced) root.classList.add('reduced');

const main = document.getElementById('main');
const panels = [...document.querySelectorAll('[data-station]')];
const SOURCES = {
  sim: 'Simulated in MuJoCo · illustrative',
  after: 'Recorded AFTER pilot episode',
  cad: 'Team CAD · edges and surface samples',
  decor: 'Decorative',
  lab: 'Simulated in MuJoCo · illustrative',
};
const stations = panels.map((el) => ({
  id: el.id,
  el,
  caption: el.dataset.caption || '',
  source: SOURCES[el.dataset.source] || '',
}));

// In the lab, each station's share of the page is a spacer; without it, the
// panels themselves.
const track = document.querySelector('.track');
let spacers = [];
let director = null;
const inWorld = () => root.classList.contains('world');
const sectionsFor = (world) => stations.map((s, i) => ({ ...s, el: world ? spacers[i] : s.el }));

if (inWorld()) {
  spacers = stations.map((s) => {
    const d = document.createElement('div');
    d.className = 'spacer';
    d.dataset.for = s.id;
    track.append(d);
    return d;
  });
  sizeTrack(stations.map(() => 0));
}
director = new ScrollDirector(sectionsFor(inWorld()));

// Each station's stretch of scroll: time to read it (longer if the camera has
// to slide down a tall panel), then the trip to the next one.
function sizeTrack(overflow) {
  const vh = window.innerHeight;
  const travel = Math.round(vh * (reduced ? 0.7 : 0.95));
  spacers.forEach((el, i) => {
    const dwell = Math.round(Math.max(vh * 0.55, overflow[i] * 1.05 + vh * 0.3));
    const last = i === spacers.length - 1;
    el.style.height = `${last ? dwell + vh : dwell + travel}px`;
    stations[i].split = dwell / (dwell + travel);
  });
  if (director) {
    director.sections.forEach((s, i) => { s.split = stations[i].split; });
    director.measure();
  }
}

// Header, caption, progress: follow the station in view. --------------------------
const links = [...document.querySelectorAll('[data-section-link]')];
const navLinks = links.filter((a) => a.closest('.site-nav'));
const navFor = (id) => {
  // The nav names sections; several stations can belong to one.
  const el = document.getElementById(id);
  return el?.closest('[data-nav]')?.dataset.nav ?? id;
};
const caption = document.querySelector('[data-hud-caption]');
const source = document.querySelector('[data-source-label]');
const count = document.querySelector('[data-count]');
let captionTimer = 0;

director.onChange((section, k) => {
  if (!section) return;
  root.dataset.section = section.id;
  const nav = navFor(section.id);
  for (const a of navLinks) {
    if (a.dataset.sectionLink === nav) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  }
  if (count) count.textContent = `${String(k + 1).padStart(2, '0')} / ${String(stations.length).padStart(2, '0')}`;
  setCaption(section);
});

function setCaption(section) {
  if (!caption || caption.textContent === section.caption) return;
  clearTimeout(captionTimer);
  caption.parentElement.classList.add('is-changing');
  captionTimer = setTimeout(() => {
    caption.textContent = section.caption;
    if (source) source.textContent = section.source;
    caption.parentElement.classList.remove('is-changing');
  }, reduced ? 0 : 200);
}

// Navigation: links change the real scroll position, and history. -----------------
function idFromHash(hash) {
  const id = decodeURIComponent((hash || '').replace(/^#/, ''));
  return director.ids.includes(id) ? id : null;
}

function focusSection(id) {
  const el = document.getElementById(id);
  const heading = el?.querySelector('h1, h2, h3');
  if (!heading) return;
  heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
}

function go(id, { push = true } = {}) {
  const url = id === 'top' ? location.pathname : `${location.pathname}#${id}`;
  if (push && `${location.pathname}${location.hash}` !== url) history.pushState({ section: id }, '', url);
  director.scrollTo(id, { instant: reduced, onDone: () => focusSection(id) });
}

for (const a of links) {
  a.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const id = a.dataset.sectionLink;
    if (!director.ids.includes(id)) return;
    e.preventDefault();
    document.dispatchEvent(new CustomEvent('rt:close-menu'));
    go(id);
  });
}

window.addEventListener('popstate', () => {
  go(idFromHash(location.hash) || 'top', { push: false });
});

// Tabbing into a panel that isn't in view flies there.
main.addEventListener('focusin', (e) => {
  if (!inWorld()) return;
  const panel = e.target.closest('[data-station]');
  if (!panel || director.sections[director.active]?.id === panel.id) return;
  director.scrollTo(panel.id, { instant: reduced });
});

// Arriving with a hash: once layout settles, land on that station.
let userMoved = false;
for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
  window.addEventListener(type, () => { userMoved = true; }, { once: true, passive: true });
}
function settle() {
  const initial = idFromHash(location.hash);
  if (initial && !userMoved) director.scrollTo(initial, { instant: true });
}
if (location.hash) {
  settle();
  document.fonts?.ready.then(settle);
  window.addEventListener('load', settle, { once: true });
}

// The lab ----------------------------------------------------------------------------
const canvas = document.querySelector('.stage');
const bar = document.querySelector('.loader-bar i');
const lowPower = matchMedia('(max-width: 760px), (pointer: coarse)').matches;

function leaveWorld(err) {
  if (err) console.warn('3D lab unavailable:', err);
  root.classList.remove('world');
  root.classList.add('world-failed');
  for (const el of spacers) el.remove();
  spacers = [];
  // Undo anything the 3D layer did to the panels.
  for (const el of panels) {
    el.style.transform = '';
    el.style.opacity = '';
    el.style.visibility = '';
    el.classList.remove('is-live');
  }
  const camera = main.querySelector('.world-camera');
  if (camera) main.replaceChildren(...camera.childNodes);
  director.setSections(sectionsFor(false));
  settle();
}

async function boot() {
  if (!inWorld() || !canvas) {
    root.classList.add('world-failed');
    return;
  }
  try {
    const { createWorld } = await import('./world/world.js?v=1');
    const world = await createWorld({
      canvas,
      root: main,
      panels,
      director,
      reduced,
      lowPower,
      onLayout: sizeTrack,
      onProgress: (p) => { if (bar) bar.style.transform = `scaleX(${p})`; },
    });
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('world-ready')));
    settle();
    if (new URLSearchParams(location.search).has('debug')) window.__lab = { world, director };
  } catch (err) {
    leaveWorld(err);
  }
}

boot();
