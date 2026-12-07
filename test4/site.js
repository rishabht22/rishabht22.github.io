// test4/site.js: the page's text behavior. No libraries.
//  - header state and the nav's active-section mark
//  - lines that stand up into place once, as they enter
//  - the "I build ___" word drum, which also tells the gimbal which part to light
//  - copy email, Berkeley clock
(() => {
  'use strict';
  const root = document.documentElement;
  const motion = () => root.classList.contains('motion');
  const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
  reducedQuery.addEventListener('change', (e) => root.classList.toggle('motion', !e.matches));

  /* ---------- header ---------- */
  const header = document.querySelector('.top');
  const onScrollHeader = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
  onScrollHeader();
  window.addEventListener('scroll', onScrollHeader, { passive: true });

  /* ---------- nav: which section are we in? ---------- */
  const nav = document.querySelector('.nav');
  const mark = nav.querySelector('.nav-mark');
  const links = [...nav.querySelectorAll('a')];
  const linkFor = { work: '#work', honors: '#work', notes: '#notes', coursework: '#coursework', contact: '#contact' };
  const sections = [...document.querySelectorAll('section[id]')];
  let tops = [];
  let active = null;

  const measureSections = () => {
    tops = sections.map((s) => ({ id: s.id, top: s.getBoundingClientRect().top + window.scrollY }));
  };
  const placeMark = () => {
    const link = links.find((a) => a.getAttribute('href') === linkFor[active]);
    links.forEach((a) => a.classList.toggle('is-active', a === link));
    if (!link) { mark.style.opacity = '0'; return; }
    mark.style.opacity = '1';
    mark.style.transform = `translateX(${link.offsetLeft}px) scaleX(${link.offsetWidth})`;
  };
  const updateActive = () => {
    const line = window.scrollY + window.innerHeight * .42;
    let id = tops[0]?.id;
    for (const s of tops) if (s.top <= line) id = s.id;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) id = 'contact';
    if (id !== active) { active = id; placeMark(); }
  };
  let navFrame = 0;
  window.addEventListener('scroll', () => {
    if (navFrame) return;
    navFrame = requestAnimationFrame(() => { navFrame = 0; updateActive(); });
  }, { passive: true });
  const relayout = () => { measureSections(); updateActive(); placeMark(); };
  window.addEventListener('resize', relayout);
  window.addEventListener('load', relayout);
  relayout();

  /* ---------- lines that stand up into place ---------- */
  const lifts = [...document.querySelectorAll('[data-lift]')];
  const heroLifts = lifts.filter((el) => el.closest('.hero'));
  const showAll = () => lifts.forEach((el) => el.classList.add('is-in'));
  if (!motion() || !('IntersectionObserver' in window)) {
    showAll();
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: .01 });
    lifts.filter((el) => !heroLifts.includes(el)).forEach((el) => io.observe(el));
    // The intro waits for its fonts so the serif doesn't swap mid-turn
    // (but never more than half a second).
    let started = false;
    const startHero = () => { if (started) return; started = true; heroLifts.forEach((el) => el.classList.add('is-in')); };
    document.fonts?.ready.then(startHero);
    setTimeout(startHero, 500);
  }

  /* ---------- the word drum ---------- */
  const drum = document.querySelector('[data-drum]');
  const faces = drum ? [...drum.querySelectorAll('.drum-face')] : [];
  const hero = document.querySelector('.hero');
  let step = 0;
  let drumTimer = 0;
  let heroVisible = true;

  // Tell the gimbal which part matches the word (-1 = none).
  const announce = (index) => {
    if (!motion()) index = -1; // all four words are listed, so nothing is singled out
    root.dataset.build = String(index);
    document.dispatchEvent(new CustomEvent('rt:build', { detail: { index } }));
  };

  const sizeDrum = () => {
    if (!drum || !faces.length) return;
    const fontSize = parseFloat(getComputedStyle(drum).fontSize) || 16;
    const widest = Math.max(...faces.map((f) => f.scrollWidth));
    drum.style.setProperty('--drum-w', `${(widest / fontSize + .05).toFixed(3)}em`);
  };

  const turn = () => {
    step += 1;
    drum.style.setProperty('--step', String(step));
    const front = step % faces.length;
    faces.forEach((f, i) => f.classList.toggle('is-front', i === front));
    announce(front);
  };
  const schedule = () => {
    clearTimeout(drumTimer);
    if (!drum || !motion() || !heroVisible || document.hidden) return;
    drumTimer = setTimeout(() => { turn(); schedule(); }, 2600);
  };

  if (drum) {
    sizeDrum();
    document.fonts?.ready.then(sizeDrum);
    window.addEventListener('resize', sizeDrum);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => {
        heroVisible = entry.isIntersecting;
        announce(heroVisible ? step % faces.length : -1);
        schedule();
      }, { threshold: .25 }).observe(hero);
    }
    document.addEventListener('visibilitychange', schedule);
    reducedQuery.addEventListener('change', () => { announce(heroVisible ? step % faces.length : -1); schedule(); });
    announce(0);
    schedule();
  }

  /* ---------- copy the email address ---------- */
  document.querySelectorAll('[data-copy]').forEach((button) => {
    const status = document.getElementById(button.getAttribute('aria-describedby') || '');
    let timer = 0;
    button.addEventListener('click', async () => {
      const value = button.dataset.copy;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        const field = document.createElement('textarea');
        field.value = value;
        field.setAttribute('readonly', '');
        field.style.position = 'absolute';
        field.style.left = '-9999px';
        document.body.append(field);
        field.select();
        document.execCommand('copy');
        field.remove();
      }
      button.classList.add('is-copied');
      if (status) status.textContent = 'Email address copied to clipboard.';
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.classList.remove('is-copied');
        if (status) status.textContent = '';
      }, 1800);
    });
  });

  /* ---------- what time it is in Berkeley ---------- */
  const clock = document.querySelector('[data-clock]');
  if (clock) {
    const format = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
    const tick = () => { clock.textContent = `${format.format(new Date())} in Berkeley`; };
    tick();
    setInterval(tick, 30000);
  }
})();
