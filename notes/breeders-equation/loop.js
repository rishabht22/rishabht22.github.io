// One simulated self-improving loop. Each round draws N variants, picks the
// best score, and either keeps it or not. The same draws are used for every
// setting, so switching a control compares the same run.
(() => {
  const ROUNDS = 30, N = 4, TAU = 1, SIGMA = 2, DRIFT = 0.6;
  const MARGIN = DRIFT * SIGMA ** 2 / TAU ** 2;
  const $ = (id) => document.getElementById(id);
  const root = $('loop'), plot = $('loop-plot');
  if (!root) return;

  let seed = 18, at = ROUNDS, run;

  function normals(s) { // mulberry32 + box-muller
    const u = () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  }

  function simulate(s, inherited, margin) {
    const z = normals(Math.imul(s, 7919));
    const truth = [0], score = [0];
    let quality = 0, carried = 0;
    for (let t = 0; t < ROUNDS; t++) {
      let best = null;
      for (let i = 0; i < N; i++) {
        const change = -DRIFT + TAU * z(), error = SIGMA * z();
        if (!best || change + error > best.change + best.error) best = { change, error };
      }
      if (best.change + best.error > margin) {
        quality += best.change;
        carried = inherited ? carried + best.error : best.error;
      }
      truth.push(quality);
      score.push(quality + carried);
    }
    return { truth, score };
  }

  const fmt = (v) => {
    const r = Math.abs(v).toFixed(1);
    return r === '0.0' ? r : (v < 0 ? '−' : '+') + r;
  };

  function draw() {
    const W = plot.clientWidth, H = plot.clientHeight;
    if (!W) return;
    const L = 38, R = 10, T = 10, B = 40;
    const all = run.truth.concat(run.score);
    const lo = Math.min(...all), hi = Math.max(...all);
    const step = [1, 2, 5, 10, 20, 50].find((s) => (hi - lo) / s <= 6) || 100;
    const y0 = Math.floor(lo / step) * step, y1 = Math.ceil(hi / step) * step;
    const x = (t) => L + (W - L - R) * t / ROUNDS;
    const y = (v) => T + (H - T - B) * (y1 - v) / (y1 - y0);
    const path = (a) => 'M' + a.map((v, t) => x(t).toFixed(1) + ' ' + y(v).toFixed(1)).join('L');
    let s = '';
    for (let v = y0; v <= y1; v += step) {
      s += `<line class="${v === 0 ? 'zero' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`
        + `<text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${String(v).replace('-', '−')}</text>`;
    }
    for (let t = 0; t <= ROUNDS; t += 10) {
      s += `<text x="${x(t)}" y="${H - B + 18}" text-anchor="${t === ROUNDS ? 'end' : 'middle'}">${t}</text>`;
    }
    s += `<text x="${(L + W - R) / 2}" y="${H - 5}" text-anchor="middle">round</text>`;
    if (at < ROUNDS) s += `<line class="cross" x1="${x(at)}" x2="${x(at)}" y1="${T}" y2="${H - B}"/>`;
    s += `<path class="score" d="${path(run.score)}"/><path class="true" d="${path(run.truth)}"/>`
      + `<circle class="score-dot" cx="${x(at)}" cy="${y(run.score[at])}" r="5"/>`
      + `<circle class="true-dot" cx="${x(at)}" cy="${y(run.truth[at])}" r="5"/>`;
    plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</svg>`;

    $('loop-round').textContent = `round ${at}`;
    $('loop-score').textContent = fmt(run.score[at]);
    $('loop-true').textContent = fmt(run.truth[at]);
    plot.setAttribute('aria-valuenow', at);
    plot.setAttribute('aria-valuetext',
      `round ${at}, score ${fmt(run.score[at])}, true quality ${fmt(run.truth[at])}`);
  }

  function update() {
    const pick = (name) => root.querySelector(`input[name="${name}"]:checked`).value;
    run = simulate(seed, pick('loop-error') === 'inherited',
      pick('loop-rule') === 'margin' ? MARGIN : -Infinity);
    let rows = '';
    for (let t = 0; t <= ROUNDS; t += 5) {
      rows += `<tr><th scope="row">${t}</th><td>${fmt(run.score[t])}</td><td>${fmt(run.truth[t])}</td></tr>`;
    }
    $('loop-rows').innerHTML = rows;
    draw();
  }

  const moveTo = (t) => { at = Math.max(0, Math.min(ROUNDS, t)); draw(); };
  const follow = (e) => {
    const box = plot.getBoundingClientRect();
    moveTo(Math.round((e.clientX - box.left - 38) / (box.width - 48) * ROUNDS));
  };
  plot.addEventListener('pointermove', follow);
  plot.addEventListener('pointerdown', follow);
  plot.addEventListener('pointerleave', () => moveTo(ROUNDS));
  plot.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: ROUNDS }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    moveTo(to);
  });
  root.addEventListener('change', update);
  $('loop-again').addEventListener('click', () => { seed++; at = ROUNDS; update(); });

  root.hidden = false;
  update();
  new ResizeObserver(draw).observe(plot);
})();
