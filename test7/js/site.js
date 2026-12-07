// Shared by every /test7/ page: mobile menu, copy-to-clipboard, Berkeley clock.
(() => {
  const header = document.querySelector('.site-header');
  const toggle = document.querySelector('.menu-toggle');
  const nav = document.getElementById('site-nav');

  function setMenu(open) {
    if (!header || !toggle) return;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Close' : 'Menu';
    header.toggleAttribute('data-open', open);
    if (open) nav?.querySelector('a')?.focus();
  }

  toggle?.addEventListener('click', () => setMenu(toggle.getAttribute('aria-expanded') !== 'true'));
  document.addEventListener('rt:close-menu', () => setMenu(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && header?.hasAttribute('data-open')) {
      setMenu(false);
      toggle.focus();
    }
  });
  nav?.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('click', (e) => {
    if (header?.hasAttribute('data-open') && !header.contains(e.target)) setMenu(false);
  });
  matchMedia('(min-width: 761px)').addEventListener('change', (e) => { if (e.matches) setMenu(false); });

  for (const button of document.querySelectorAll('[data-copy]')) {
    const status = button.parentElement.querySelector('[data-copy-status]');
    let timer = 0;
    button.addEventListener('click', async () => {
      const text = button.dataset.copy;
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        // Older browsers: select-and-copy fallback.
        const area = Object.assign(document.createElement('textarea'), { value: text });
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;opacity:0';
        document.body.append(area);
        area.select();
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        area.remove();
      }
      button.textContent = ok ? 'Copied' : 'Copy failed';
      button.classList.toggle('is-copied', ok);
      if (status) status.textContent = ok ? 'Email address copied.' : 'Could not copy the email address.';
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = 'Copy';
        button.classList.remove('is-copied');
      }, 1800);
    });
  }

  const clock = document.querySelector('[data-clock]');
  if (clock) {
    const format = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
    const tick = () => { clock.textContent = `${format.format(new Date())} in Berkeley`; };
    tick();
    setInterval(tick, 30000);
  }

  // Project list: play a muted preview on hover, only where hover exists.
  const canHover = matchMedia('(hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  for (const card of document.querySelectorAll('[data-hover-video]')) {
    const media = card.querySelector('.feature-media');
    const video = card.querySelector('video[data-src]');
    if (!media || !video) continue;
    const start = () => {
      if (!canHover.matches || reduced.matches) return;
      if (!video.src) video.src = video.dataset.src;
      video.play()?.then(() => media.classList.add('is-playing')).catch(() => {});
    };
    const stop = () => { media.classList.remove('is-playing'); video.pause(); };
    card.addEventListener('mouseenter', start);
    card.addEventListener('mouseleave', stop);
    card.addEventListener('focus', start);
    card.addEventListener('blur', stop);
  }
})();
