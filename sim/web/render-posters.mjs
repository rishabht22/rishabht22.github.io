// Renders the still images shown before (or instead of) the live 3D lab:
//   <site>/assets/poster/lab.webp           desktop, 1600x1000
//   <site>/assets/poster/lab-portrait.webp  phones, 390x844 @2x
// They are frames of the real scene with the page chrome hidden, so re-run
// this after changing the lab's look (materials, camera shots).
//
// Needs Google Chrome and the local server running from the repo root:
//   python3 -m http.server 8765
//   node sim/web/render-posters.mjs test6      (or test5)
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const version = process.argv[2] || 'test6';
const out = path.join(root, version, 'assets/poster');
const site = process.env.SITE || 'http://localhost:8765';
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// test5: must match START_TIME in test5/js/world/world.js, so the live lab's
// first frame is the poster. test6 adds each clip's STILL moment itself.
const TIME = version === 'test5' ? 2.6 : 0;
// What to hide so only the scene is left, per site version.
const HIDE = {
  test5: 'main,.site-header,.scene-caption,body::after,.stage::after,.stage-poster{display:none!important}.stage-canvas{opacity:1!important;transition:none!important}',
  test6: 'main,.site-header,.hud,.loader,body::after{display:none!important}.stage{opacity:1!important;transition:none!important}',
}[version];

const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'posters-'));
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--hide-scrollbars', '--enable-gpu', 'about:blank'], { stdio: 'ignore' });

let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
  if (!ws) await sleep(150);
}
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
});
const send = (method, params = {}) => new Promise((res, rej) => {
  pending.set(++id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

try {
  await send('Page.enable');
  for (const [width, height, mobile, name] of [[1600, 1000, false, 'lab'], [390, 844, true, 'lab-portrait']]) {
    const dpr = mobile ? 2 : 1;
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
    await send('Page.navigate', { url: `${site}/${version}/?debug` });
    let state = '';
    for (let i = 0; i < 80 && !state.includes('world-'); i++) {
      await sleep(250);
      state = await evaluate('document.documentElement.className').catch(() => '');
    }
    if (!state.includes('world-ready')) throw new Error(`lab did not start (${state})`);
    // Hide the page, pin the resolution (headless Chrome runs at 30 fps and the
    // governor would otherwise probe lower resolutions), and hold one frame.
    await evaluate(`(() => {
      const s = document.createElement('style');
      s.textContent = ${JSON.stringify(HIDE)};
      document.head.append(s);
      const { world } = window.__lab;
      world.buildAll?.();
      world.governor.sample = () => {};
      world.governor.set(${dpr});
      world.hold(${TIME});
      world.freeze(0);
    })()`);
    await sleep(1200);
    const shot = await send('Page.captureScreenshot', { format: 'webp', quality: 72 });
    const file = path.join(out, `${name}.webp`);
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    console.log(`${path.relative(root, file)}  ${(fs.statSync(file).size / 1024).toFixed(1)} KB`);
  }
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => proc.once('exit', r));
  fs.rmSync(profile, { recursive: true, force: true });
}
