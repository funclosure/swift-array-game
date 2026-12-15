// Records the game being played in headless Chrome, with no dependencies beyond
// Chrome and ffmpeg. It talks to Chrome over the DevTools protocol: real mouse and
// key events go in, screencast frames come out, and ffmpeg joins them into an MP4.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
};
const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

// What the page gets on top of the game: a pointer that follows the real mouse
// events, a caption band under the game, and a card for the title and the ending.
const overlay = (band) => `(() => {
  if (document.getElementById('demo-style')) return;
  const st = document.createElement('style');
  st.id = 'demo-style';
  st.textContent = \`
    body{box-sizing:border-box;padding-bottom:${band}px}
    .drawer{max-height:calc(100vh - ${band + 72}px)!important}
    #demo-cap{position:fixed;left:0;right:0;bottom:0;height:${band}px;z-index:9000;display:flex;align-items:center;gap:18px;
      padding:0 28px;background:#0b0d12;color:#eef1f6;border-top:1px solid #232733;font:500 23px/1.3 var(--sans, system-ui)}
    #demo-cap .who{flex:none;font:600 13px/1 var(--sans, system-ui);letter-spacing:.08em;text-transform:uppercase;color:#0b0d12;
      background:#e8a66b;border-radius:999px;padding:7px 12px}
    #demo-cap .txt{transition:opacity .16s;min-width:0}
    #demo-cap .txt.out{opacity:0}
    #demo-cap kbd{font:600 18px/1 var(--mono, ui-monospace);background:#1b1f2a;border:1px solid #333a4a;border-radius:6px;padding:3px 7px}
    #demo-cur{position:fixed;left:0;top:0;z-index:9500;pointer-events:none;will-change:transform;transform:translate(-40px,-40px)}
    #demo-cur svg{display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
    .demo-rip{position:fixed;z-index:9400;pointer-events:none;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;
      border:2px solid #7fb0ff;animation:demo-rip .5s ease-out forwards}
    @keyframes demo-rip{to{transform:scale(3.4);opacity:0}}
    #demo-card{position:fixed;inset:0;z-index:9800;display:grid;place-content:center;justify-items:center;gap:18px;text-align:center;
      background:#0b0d12;color:#eef1f6;transition:opacity .5s;font-family:var(--sans, system-ui)}
    #demo-card.off{opacity:0;pointer-events:none}
    #demo-card h1{margin:0;font:700 76px/1.05 var(--sans, system-ui);letter-spacing:-.02em}
    #demo-card p{margin:0;font:400 28px/1.4 var(--sans, system-ui);color:#aab2c2}
    #demo-card .arr{font:500 30px/1 var(--mono, ui-monospace);color:#7fb0ff;letter-spacing:.02em}
    #demo-card .small{font-size:21px;color:#7d8698}
  \`;
  document.head.append(st);
  const cap = document.createElement('div');
  cap.id = 'demo-cap';
  cap.innerHTML = '<span class="who">Claude</span><span class="txt"></span>';
  const cur = document.createElement('div');
  cur.id = 'demo-cur';
  cur.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 3l14 8.2-6.2 1.5L9.7 19z" fill="#fff" stroke="#10131a" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  const card = document.createElement('div');
  card.id = 'demo-card';
  card.className = 'off';
  document.body.append(cap, cur, card);
  addEventListener('mousemove', (e) => { cur.style.transform = 'translate(' + (e.clientX - 5) + 'px,' + (e.clientY - 3) + 'px)'; }, true);
  addEventListener('mousedown', (e) => {
    const r = document.createElement('div');
    r.className = 'demo-rip';
    r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
    document.body.append(r);
    setTimeout(() => r.remove(), 600);
  }, true);
  window.__demo = {
    caption(html) {
      const t = cap.querySelector('.txt');
      t.classList.add('out');
      setTimeout(() => { t.innerHTML = html; t.classList.remove('out'); }, 170);
    },
    card(html) { if (html === null) card.className = 'off'; else { card.innerHTML = html; card.className = ''; } },
  };
})()`;

export async function launch({ width = 1600, height = 900, scale = 1.2, dark = true, band = 84, out }) {
  const profile = await mkdtemp(join(tmpdir(), 'sag-demo-'));
  const frameDir = join(out, 'frames');
  await rm(frameDir, { recursive: true, force: true });
  await mkdir(frameDir, { recursive: true });

  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', `--force-device-scale-factor=${scale}`,
    `--window-size=${width},${height}`, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chrome did not start')), 15000);
    chrome.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    chrome.on('exit', () => reject(new Error('Chrome exited early')));
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let nextId = 1, sessionId;
  const waiting = new Map();
  const frames = [];
  const writes = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (w) m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
    } else if (m.method === 'Page.screencastFrame') {
      const { data, metadata, sessionId: ack } = m.params;
      const file = join(frameDir, `f${String(frames.length).padStart(6, '0')}.jpg`);
      frames.push({ file, t: now(), ts: metadata.timestamp });
      writes.push(writeFile(file, Buffer.from(data, 'base64')));
      send('Page.screencastFrameAck', { sessionId: ack }).catch(() => {});
    }
  };
  function send(method, params = {}, browser = false) {
    const id = nextId++;
    ws.send(JSON.stringify({ id, method, params, ...(browser || !sessionId ? {} : { sessionId }) }));
    return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  }

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, true);
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }, true));
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });

  const mouse = { x: width * 0.6, y: height * 0.5 };
  const speedups = []; // [from, to, factor] in wall-clock seconds
  const marks = []; // named moments, turned into chapter times by assemble()
  let t0 = 0, t1 = 0;

  // Evaluate an expression in the page and return its value (awaits promises).
  async function js(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitFor(expression, timeout = 30000, every = 80) {
    const end = Date.now() + timeout;
    for (;;) {
      if (await js(expression)) return;
      if (Date.now() > end) throw new Error('Timed out waiting for: ' + expression);
      await sleep(every);
    }
  }
  const rect = (selector) => js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
    e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);

  async function moveTo(x, y, ms) {
    const dx = x - mouse.x, dy = y - mouse.y, dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    const dur = ms ?? Math.min(900, 260 + dist * 0.55);
    const steps = Math.max(6, Math.round(dur / 16));
    // A slight arc looks less robotic than a straight line.
    const bend = Math.min(40, dist * 0.08), nx = -dy / dist, ny = dx / dist;
    const fromX = mouse.x, fromY = mouse.y, start = Date.now();
    for (let i = 1; i <= steps; i++) {
      const p = i / steps, e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2, arc = Math.sin(Math.PI * e) * bend;
      mouse.x = fromX + dx * e + nx * arc; mouse.y = fromY + dy * e + ny * arc;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mouse.x, y: mouse.y });
      const wait = start + (dur * i) / steps - Date.now();
      if (wait > 0) await sleep(wait);
    }
  }
  async function point(target, { dx = 0.5, dy = 0.5, ms } = {}) {
    let x, y;
    if (typeof target === 'string') {
      const r = await rect(target);
      if (!r) throw new Error('Nothing matches ' + target);
      x = r.x + r.w * dx; y = r.y + r.h * dy;
    } else ({ x, y } = target);
    await moveTo(x, y, ms);
  }
  async function press({ shift = false, count = 1 } = {}) {
    const base = { x: mouse.x, y: mouse.y, button: 'left', modifiers: shift ? MODS.shift : 0 };
    for (let c = 1; c <= count; c++) {
      await send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', clickCount: c });
      await sleep(55);
      await send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', clickCount: c });
      if (c < count) await sleep(70);
    }
  }
  async function click(target, opts = {}) {
    await point(target, opts);
    await sleep(opts.pause ?? 140);
    await press(opts);
    await sleep(opts.after ?? 260);
  }

  async function key(name, mods = []) {
    const k = KEYS[name] || { key: name, code: 'Key' + name.toUpperCase(), vk: name.toUpperCase().charCodeAt(0) };
    const modifiers = mods.reduce((n, m) => n | MODS[m], 0);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
    await send('Input.dispatchKeyEvent', { ...base, type: k.text && !modifiers ? 'keyDown' : 'rawKeyDown', ...(k.text && !modifiers ? { text: k.text } : {}) });
    await send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }
  // Type like a person: uneven rhythm, a breath after punctuation. In the code editor
  // an open autocomplete list would swallow Enter, so close it first as a player would.
  async function type(text, { delay = 46, editor = true } = {}) {
    for (const ch of text) {
      if (ch === '\n') {
        if (editor && await js(`!document.getElementById('ac').hidden`)) { await key('Escape'); await sleep(90); }
        await key('Enter');
        await sleep(delay * 3);
        continue;
      }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(delay * (0.6 + Math.random() * 0.9) + (/[\s.,{(]/.test(ch) ? delay * 0.8 : 0));
    }
  }

  const caption = async (html, hold = 0) => { await js(`__demo.caption(${JSON.stringify(html)})`); if (hold) await sleep(hold); };
  const card = (html) => js(`__demo.card(${JSON.stringify(html)})`);

  // Play a slow stretch (a compile, Claude thinking) faster in the finished video.
  async function fast(factor, fn) {
    const from = now();
    try { return await fn(); } finally { speedups.push([from, now(), factor]); }
  }

  return {
    send, js, waitFor, rect, sleep, point, click, press, key, type, caption, card, fast, mouse,
    mark(name) { marks.push({ name, t: now() }); },
    async open(url) {
      await send('Page.navigate', { url });
      await waitFor(`document.readyState === 'complete'`);
      await js(overlay(band));
    },
    async start() {
      await send('Page.startScreencast', { format: 'jpeg', quality: 94, everyNthFrame: 1 });
      t0 = now();
    },
    async stop() {
      t1 = now();
      await send('Page.stopScreencast');
      await Promise.all(writes);
      return { frames, t0, t1, speedups, marks, width: Math.round(width * scale), height: Math.round(height * scale) };
    },
    async screenshot(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(file, Buffer.from(data, 'base64'));
    },
    async close() {
      try { await send('Browser.close', {}, true); } catch {}
      chrome.kill();
      await sleep(300);
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}

// Turn the captured frames into an MP4. Each frame stays up until the next one
// arrived; time inside a speed-up is divided by its factor.
export async function assemble({ frames, t0, t1, speedups, marks = [] }, file, { fps = 30, crf = 18 } = {}) {
  const videoTime = (t) => {
    let v = t - t0;
    for (const [a, b, f] of speedups) {
      const overlap = Math.max(0, Math.min(t, b) - Math.max(t0, a));
      v -= overlap * (1 - 1 / f);
    }
    return v;
  };
  const used = frames.filter((f) => f.t >= t0 && f.t <= t1);
  if (!used.length) throw new Error('No frames were captured');
  let list = '';
  for (let i = 0; i < used.length; i++) {
    const end = i + 1 < used.length ? used[i + 1].t : t1;
    const d = Math.max(0.001, videoTime(end) - videoTime(used[i].t));
    list += `file '${used[i].file}'\nduration ${d.toFixed(4)}\n`;
  }
  list += `file '${used[used.length - 1].file}'\n`;
  const listFile = file.replace(/\.mp4$/, '') + '.frames.txt';
  await writeFile(listFile, list);
  const args = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-vf', `fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`, '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
    '-movflags', '+faststart', file];
  await new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: 'inherit' });
    p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg exited with ' + c))));
  });
  const chapters = marks.filter((m) => m.t >= t0 && m.t <= t1).map((m) => ({ name: m.name, seconds: videoTime(m.t) }));
  return { seconds: videoTime(t1), frames: used.length, chapters };
}
