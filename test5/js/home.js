// Homepage wiring: sections, header state, hash/history navigation, the scene
// caption, and starting the 3D lab. The text works without any of this.

import { ScrollDirector } from './scroll.js?v=1';

const root = document.documentElement;
const reduced = !root.classList.contains('motion');
if (reduced) root.classList.add('reduced');

const sections = [...document.querySelectorAll('main > .section[data-shot]')].map((el) => ({
  id: el.id,
  shot: el.dataset.shot,
  caption: el.dataset.caption || '',
  el,
}));
const director = new ScrollDirector(sections);

// Header: the link for the section in view is current. ------------------------
const links = [...document.querySelectorAll('[data-section-link]')];
const navLinks = links.filter((a) => a.closest('.site-nav'));
const caption = document.querySelector('[data-caption]');
let captionTimer = 0;

director.onChange((section) => {
  if (!section) return;
  root.dataset.section = section.id;
  for (const a of navLinks) {
    if (a.dataset.sectionLink === section.id) a.setAttribute('aria-current', 'true');
    else a.removeAttribute('aria-current');
  }
  setCaption(section);
});

// The caption names what the lab is showing. Without the live lab only the
// poster is on screen, and it shows the first scene.
function setCaption(section) {
  const text = root.classList.contains('world-failed') ? sections[0].caption : section.caption;
  if (!caption || caption.textContent === text) return;
  clearTimeout(captionTimer);
  caption.classList.add('is-changing');
  captionTimer = setTimeout(() => {
    caption.textContent = text;
    caption.classList.remove('is-changing');
  }, reduced ? 0 : 220);
}

function worldFailed() {
  root.classList.add('world-failed');
  setCaption(sections[0]);
}

// Navigation: links change the real scroll position, and history. -----------
function idFromHash(hash) {
  const id = decodeURIComponent((hash || '').replace(/^#/, ''));
  return director.ids.includes(id) ? id : null;
}

function focusSection(id) {
  const el = document.getElementById(id);
  const heading = el?.querySelector('h1, h2');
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
    closeMenu();
    go(id);
  });
}

window.addEventListener('popstate', () => {
  go(idFromHash(location.hash) || 'top', { push: false });
});

// Arriving with a hash: the browser has already jumped there; once fonts and
// layout settle, land on the section's exact top so the camera matches.
let userMoved = false;
for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
  window.addEventListener(type, () => { userMoved = true; }, { once: true, passive: true });
}
const initial = idFromHash(location.hash);
if (initial) {
  const settle = () => { if (!userMoved) director.scrollTo(initial, { instant: true }); };
  settle();
  document.fonts?.ready.then(settle);
  window.addEventListener('load', settle, { once: true });
}

function closeMenu() {
  document.dispatchEvent(new CustomEvent('rt:close-menu'));
}

// 3D lab -----------------------------------------------------------------------
const canvas = document.querySelector('.stage-canvas');
const lowPower = matchMedia('(max-width: 760px), (pointer: coarse)').matches;

function webglAvailable() {
  try {
    const probe = document.createElement('canvas');
    return !!(window.WebGL2RenderingContext && probe.getContext('webgl2'));
  } catch {
    return false;
  }
}

async function boot() {
  if (!canvas || !webglAvailable()) {
    worldFailed();
    return;
  }
  try {
    const { createWorld } = await import('./world/world.js?v=1');
    const world = await createWorld({ canvas, director, reduced, lowPower });
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('world-ready')));
    if (new URLSearchParams(location.search).has('debug')) window.__lab = { world, director };
  } catch (err) {
    console.warn('3D lab unavailable:', err);
    worldFailed();
  }
}

boot();
