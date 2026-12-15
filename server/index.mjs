// Local server for the native spike. Listens on 127.0.0.1 only.
// It serves the page from web/ and compiles the player's Swift on POST /api/run.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { levels, levelById } from './levels.mjs';
import { compileAndRun, LIMITS } from './runner.mjs';
import { tips, suggest, chat } from './coach.mjs';
import { complete } from './lsp.mjs';
import { lint, format } from './lint.mjs';
import { loadGenerated, generatedLevels, publicLevel, designLevel, removeGenerated } from './designer.mjs';

await loadGenerated();
const findLevel = (id) => levelById.get(id) || generatedLevels().find((l) => l.id === id);
const allLevels = () => [...levels, ...generatedLevels().map(publicLevel)];

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8137;
const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');

const LOCAL_HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
// Opt-in: hosts reached through an HTTPS reverse proxy on this Mac, e.g. `tailscale serve`
// (npm run start:tailnet). The server itself still binds 127.0.0.1 only.
const PROXY_HOSTS = (process.env.GAME_PROXY_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
// --tailnet: also accept this Mac's own Tailscale name (from `tailscale status`) on PORT.
if (process.argv.includes('--tailnet')) {
  try {
    const { execFileSync } = await import('node:child_process');
    const self = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5000 })).Self;
    const name = String(self?.DNSName || '').replace(/\.$/, '');
    if (!name) throw new Error('no DNS name');
    PROXY_HOSTS.push(`${name}:${PORT}`);
  } catch (e) {
    console.error(`--tailnet: could not read this machine's Tailscale name (${e.message}). Set GAME_PROXY_HOSTS instead.`);
    process.exit(1);
  }
}
const ALLOWED_HOSTS = new Set([...LOCAL_HOSTS, ...PROXY_HOSTS]);
const ALLOWED_ORIGINS = new Set([...LOCAL_HOSTS.map((h) => `http://${h}`), ...PROXY_HOSTS.map((h) => `https://${h}`)]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// One compile at a time; a few more may wait.
const MAX_WAITING = 4;
let chain = Promise.resolve();
let waiting = 0;
function enqueue(job) {
  waiting++;
  const p = chain.then(job).finally(() => { waiting--; });
  chain = p.catch(() => {});
  return p;
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Shared checks for the POST endpoints. Only our own page may use them:
// a JSON content type forces a CORS preflight (which we never approve),
// and the Origin check rejects any other site.
async function readSubmission(req, res) {
  if (!ALLOWED_ORIGINS.has(req.headers.origin)) return send(res, 403, { error: 'Forbidden origin' });
  if (!(req.headers['content-type'] || '').startsWith('application/json')) {
    return send(res, 415, { error: 'Expected application/json' });
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(req, LIMITS.sourceBytes + 256 * 1024));
  } catch {
    return send(res, 400, { error: 'Bad or oversized request body' });
  }
  const level = findLevel(payload?.levelId);
  if (!level) return send(res, 400, { error: 'Unknown level' });
  if (typeof payload.source !== 'string' || Buffer.byteLength(payload.source) > LIMITS.sourceBytes) {
    return send(res, 400, { error: `Source must be text under ${LIMITS.sourceBytes / 1024} KB` });
  }
  if (waiting >= MAX_WAITING) return send(res, 429, { error: 'Too many submissions waiting; try again in a moment' });
  const mode = ['code', 'chat'].includes(payload.mode) ? payload.mode : 'tips';
  if (mode === 'chat') {
    const ok = typeof payload.question === 'string' && payload.question.trim() && payload.question.length <= 2000 &&
      Array.isArray(payload.history) && payload.history.length <= 30 &&
      payload.history.every((m) => m && ['player', 'coach'].includes(m.role) && typeof m.text === 'string' && m.text.length <= 8000);
    if (!ok) return send(res, 400, { error: 'Bad question or conversation' });
  }
  return { level, source: payload.source, mode, question: payload.question, history: payload.history };
}

// One coaching session at a time.
let coaching = false;
async function handleReview(req, res) {
  const sub = await readSubmission(req, res);
  if (!sub || res.headersSent) return;
  if (coaching) return send(res, 429, { error: 'Claude is still answering the last request' });
  coaching = true;
  try {
    // Re-run the code so the tips are based on what swiftc actually did.
    const outcome = await enqueue(() => compileAndRun(sub.source, sub.level.cases));
    const run = (code) => enqueue(() => compileAndRun(code, sub.level.cases));
    const answer = sub.mode === 'code' ? await suggest(sub.level, sub.source, outcome, run)
      : sub.mode === 'chat' ? await chat(sub.level, sub.source, outcome, sub.history.slice(-12), sub.question.trim(), run)
      : await tips(sub.level, sub.source, outcome);
    console.log(`[coach:${sub.mode}] ${sub.level.id}: ${answer.ok ? 'answered' : 'failed'} (${answer.ms} ms)`);
    send(res, 200, answer);
  } catch (err) {
    console.error('[tips] internal error', err);
    send(res, 500, { error: 'Internal error while asking Claude' });
  } finally {
    coaching = false;
  }
}

// Autocomplete from sourcekit-lsp. Same origin rules as the other POST endpoints.
async function handleComplete(req, res) {
  if (!ALLOWED_ORIGINS.has(req.headers.origin)) return send(res, 403, { error: 'Forbidden origin' });
  if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Expected application/json' });
  let p;
  try { p = JSON.parse(await readBody(req, LIMITS.sourceBytes + 4096)); } catch { return send(res, 400, { error: 'Bad request body' }); }
  if (!p || typeof p.doc !== 'string' || !/^[a-z0-9]{8,32}$/.test(p.doc) || typeof p.source !== 'string' ||
      Buffer.byteLength(p.source) > LIMITS.sourceBytes || !Number.isInteger(p.line) || !Number.isInteger(p.character) ||
      p.line < 0 || p.character < 0) {
    return send(res, 400, { error: 'Bad completion request' });
  }
  try {
    const items = await complete(p.doc, p.source, p.line, p.character, !!p.afterDot);
    send(res, 200, { items });
  } catch (err) {
    console.error('[complete]', err.message);
    send(res, 200, { items: [], error: err.message });
  }
}

// New levels from Claude, checked on the Mac. One at a time.
async function readJSON(req, res, maxBytes) {
  if (!ALLOWED_ORIGINS.has(req.headers.origin)) { send(res, 403, { error: 'Forbidden origin' }); return null; }
  if (!(req.headers['content-type'] || '').startsWith('application/json')) { send(res, 415, { error: 'Expected application/json' }); return null; }
  try { return JSON.parse(await readBody(req, maxBytes)); } catch { send(res, 400, { error: 'Bad or oversized request body' }); return null; }
}
let designing = false;
async function handleNewLevel(req, res) {
  const p = await readJSON(req, res, 128 * 1024);
  if (!p) return;
  if (designing) return send(res, 429, { error: 'Claude is already making a level' });
  const difficulty = ['easier', 'same', 'harder'].includes(p.difficulty) ? p.difficulty : 'same';
  const topic = typeof p.topic === 'string' ? p.topic.trim().slice(0, 200) : '';
  const solved = (Array.isArray(p.solved) ? p.solved : []).slice(-12)
    .map((id) => findLevel(id)).filter(Boolean)
    .map((l) => ({ title: l.title, kind: l.kind, code: typeof p.code?.[l.id] === 'string' ? p.code[l.id].slice(0, 4000) : '' }))
    .filter((s) => s.code);
  designing = true;
  try {
    const run = (code, cases) => enqueue(() => compileAndRun(code, cases));
    const answer = await designLevel({ levels: allLevels(), solved, difficulty, topic }, run);
    console.log(`[design] ${answer.ok ? answer.level.id + ' ' + answer.level.title : 'failed: ' + answer.error} (${answer.ms} ms)`);
    send(res, answer.ok ? 200 : 502, answer);
  } finally {
    designing = false;
  }
}
async function handleRemoveLevel(req, res) {
  const p = await readJSON(req, res, 4096);
  if (!p) return;
  if (typeof p.id !== 'string' || !p.id.startsWith('g-')) return send(res, 400, { error: 'Only made-up levels can be removed' });
  send(res, 200, { removed: await removeGenerated(p.id) });
}

// Style hints and formatting. Same origin rules; the code is only parsed, never run.
async function handleLint(req, res, which) {
  const p = await readJSON(req, res, LIMITS.sourceBytes + 1024);
  if (!p) return;
  if (typeof p.source !== 'string' || Buffer.byteLength(p.source) > LIMITS.sourceBytes) return send(res, 400, { error: 'Bad source' });
  try {
    send(res, 200, await (which === 'lint' ? lint(p.source) : format(p.source)));
  } catch (e) {
    send(res, e.busy ? 429 : 500, { error: e.busy ? 'busy' : e.message });
  }
}

async function handleRun(req, res) {
  const sub = await readSubmission(req, res);
  if (!sub || res.headersSent) return;
  const { level } = sub;
  const payload = sub;

  try {
    const result = await enqueue(() => compileAndRun(payload.source, level.cases));
    console.log(
      `[run] ${level.id}: ${result.ok ? (result.solved ? 'solved' : 'ran') : 'compile failed'} ` +
        `(${result.totalMs ?? result.compileMs} ms)`,
    );
    send(res, 200, result);
  } catch (err) {
    console.error('[run] internal error', err);
    send(res, 500, { error: 'Internal error while compiling' });
  }
}

async function handleStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = normalize(join(WEB_ROOT, rel));
  if (!file.startsWith(WEB_ROOT + '/')) return send(res, 404, 'Not found', 'text/plain');
  try {
    const data = await readFile(file);
    send(res, 200, data, TYPES[extname(file)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain');
  }
}

const server = createServer(async (req, res) => {
  // Refuse anything not addressed to localhost (blocks DNS rebinding).
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, 'Forbidden host', 'text/plain');
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (pathname === '/api/run') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
      return await handleRun(req, res);
    }
    if (pathname === '/api/complete') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
      return await handleComplete(req, res);
    }
    if (pathname === '/api/tips') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
      return await handleReview(req, res);
    }
    if (pathname === '/api/levels' && req.method === 'GET') {
      return send(res, 200, { levels: allLevels() });
    }
    if (pathname === '/api/lint' || pathname === '/api/format') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
      return await handleLint(req, res, pathname === '/api/lint' ? 'lint' : 'format');
    }
    if (pathname === '/api/levels/new' || pathname === '/api/levels/remove') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
      return await (pathname === '/api/levels/new' ? handleNewLevel(req, res) : handleRemoveLevel(req, res));
    }
    if (req.method === 'GET') return await handleStatic(req, res, pathname);
    send(res, 405, 'Method not allowed', 'text/plain');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, 'Internal error', 'text/plain');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use. Start with another port: PORT=8138 npm start`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log(`Swift array game (native spike) on http://localhost:${PORT}`);
  for (const h of PROXY_HOSTS) console.log(`Also accepting proxied requests for https://${h}`);
  console.log(`Listening on ${HOST} only. Player code runs as a sandboxed local process.`);
});
