// The demo video: Claude plays the game, start to finish, on the real page.
//
//   npm start            (in another terminal)
//   npm run demo         → demo/out/swift-array-game-demo.mp4
//
// Needs Google Chrome and ffmpeg. Nothing here is mocked: the compiles, the lint,
// the coach and the new level all come from the running server. The one thing done
// off camera is checking the answer to the brand-new level before typing it, so a
// take is not lost to a wrong first guess.
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, assemble } from './recorder.mjs';
import { askClaude } from '../server/coach.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const URL_ = process.env.GAME_URL || 'http://localhost:8137';
const OUT = process.env.DEMO_OUT || join(here, 'out');
const STILLS = process.env.STILLS === '1';
// For trying things out: FROM starts at a scene, UNTIL stops after one.
// Scenes: mirror, double, evens, running, coach, newlevel.
const FROM = process.env.FROM || '', UNTIL = process.env.UNTIL || '';
await mkdir(OUT, { recursive: true });

const r = await launch({ out: OUT, width: 1440, height: 810, scale: 4 / 3 });
const { sleep, js, waitFor, click, point, key, type, caption, card, fast } = r;
let made = null; // id of the level created during the take, removed afterwards
let stillNo = 0;
const still = async (name) => { if (STILLS) await r.screenshot(join(OUT, `still-${String(++stillNo).padStart(2, '0')}-${name}.png`)); };

// ----- small helpers for this page -----
const api = async (path, body) => (await fetch(URL_ + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: URL_ }, body: JSON.stringify(body) })).json();
const levels = async () => (await (await fetch(URL_ + '/api/levels')).json()).levels;
// Where a character sits in the editor (line and column from 1 and 0).
const edPoint = (line, col) => js(`(() => { const i = document.querySelector('.inner').getBoundingClientRect();
  const cw = document.getElementById('measure').getBoundingClientRect().width / 10;
  return { x: i.left + 16 + ${col} * cw + 1, y: i.top + 12 + (${line} - 1) * 22 + 12 }; })()`);
const lineText = (line) => js(`document.getElementById('code').value.split('\\n')[${line} - 1]`);
// Click in the code, then move the pointer aside so it does not cover what gets typed.
const aside = () => point({ x: r.mouse.x + 84, y: r.mouse.y + 44 }, { ms: 240 });
const clickEd = async (line, col, opts) => { await click(await edPoint(line, col), opts); await aside(); };
const clickLineEnd = async (line, opts) => clickEd(line, (await lineText(line)).length, opts);
const popupOpen = () => js(`!document.getElementById('ac').hidden`);
const closePopup = async () => { await sleep(320); if (await popupOpen()) { await key('Escape'); await sleep(120); } };
// Type a few letters, wait for the suggestions, and take the first one.
async function complete(prefix, { look = 900 } = {}) {
  await type(prefix, { delay: 70 });
  await waitFor(`!document.getElementById('ac').hidden`, 8000);
  await sleep(look);
  await key('Enter');
  await sleep(350);
}
async function run({ shortcut = false } = {}) {
  if (shortcut) await key('Enter', ['meta']); else await click('#run');
  await sleep(150);
  await waitFor(`!document.getElementById('run').classList.contains('busy')`, 40000);
  await sleep(350);
}
const solved = () => js(`document.getElementById('status').className.includes('pass')`);
// Replace the body of the starter function (lines 2 and 3) with typed lines.
async function typeBody(lines, opts) {
  await clickEd(2, 4);
  await click(await edPoint(3, (await lineText(3)).length), { shift: true });
  await aside();
  await sleep(250);
  await type(lines.map((l) => l.trim()).join('\n'), opts);
  await closePopup();
}
const scroll = (selector, top) => js(`document.querySelector(${JSON.stringify(selector)}).scrollTo({ top: ${top}, behavior: 'smooth' })`);
const coachIdle = `!document.getElementById('tipsBtn').disabled`;
const lastMsgTop = () => js(`(() => { const m = [...document.querySelectorAll('#thread .msg.coach')].pop(); if (m) m.scrollIntoView({ block: 'start', behavior: 'smooth' }); })()`);
const ORDER = ['mirror', 'double', 'evens', 'running', 'coach', 'newlevel'];
const skip = (scene) => FROM && ORDER.indexOf(scene) < ORDER.indexOf(FROM);
const park = () => point('.out', { dx: 0.993, dy: 0.5 }); // rest the pointer where it covers no text
const done = (scene) => { console.log('scene done:', scene); return UNTIL === scene; };

// ----- the take -----
async function intro() {
  await r.open(URL_ + '/');
  await waitFor(`!document.querySelector('.coach[data-engine="mac"]').hidden && document.getElementById('title').textContent.length > 0`, 10000)
    .catch(() => { throw new Error('The page is not on the Mac engine. Is the server running?'); });
  await card('<h1>Swift array game</h1><p class="arr">[3, 1, 4, 1, 5] → [5, 1, 4, 1, 3]</p><p>A quick tour, played by Claude</p>');
  await caption('');
  await sleep(500);
  await r.start();
  await sleep(2200);
  await card(null);
  await sleep(600);
}

const scenes = {
  // What a level is, then Mirror: autocomplete and Run
  async mirror() {
    await caption('Hi, I’m Claude. Each level gives you a starting array and a target.');
    await point('#start', { dx: 0.5, dy: 0.6 });
    await sleep(800);
    await point('#target', { dx: 0.5, dy: 0.6 });
    await sleep(1500);
    await caption('You write a Swift function that turns one into the other.');
    await point(await edPoint(3, 16));
    await sleep(1900);
    await still('board');
    await clickLineEnd(3);
    await caption('Autocomplete comes from the real Swift toolchain, so it only offers what exists.');
    await complete('.rev', { look: 1800 });
    await sleep(900);
    await caption('Run compiles it on this Mac and tests it against four arrays.');
    await run();
    await point('#results', { dx: 0.3, dy: 0.5 });
    await sleep(2300);
    await still('mirror-solved');
  },

  // Double up: a wrong answer first
  async double() {
    await click('#verdict [data-next]');
    await caption('Level 2: double every number. Here is what a wrong answer looks like.');
    await clickLineEnd(3);
    await complete('.map', { look: 700 });
    await type('$0 + 2', { delay: 80 });
    await sleep(400);
    await run();
    await caption('Not solved. You see what your code returned, next to what was wanted.');
    await point('#yours', { dx: 0.5, dy: 0.6 });
    await sleep(1200);
    await point('#results', { dx: 0.4, dy: 0.25 });
    await sleep(2000);
    await still('double-wrong');
    await clickEd(3, (await lineText(3)).indexOf('+ 2') + 3);
    await caption('One character to fix. <kbd>⌘</kbd> <kbd>↵</kbd> runs it again.');
    await key('Backspace'); await sleep(110); await key('Backspace'); await sleep(110); await key('Backspace'); await sleep(200);
    await type('* 2', { delay: 110 });
    await sleep(500);
    await run({ shortcut: true });
    await sleep(1700);
    await still('double-solved');
  },

  // Evens only: hint, methods, chained autocomplete
  async evens() {
    await click('#verdict [data-next]');
    await caption('Stuck? Hint nudges you toward an approach.');
    await click('#hintBtn');
    await sleep(2000);
    await caption('Methods lists the tools that fit this level, each with a small example.');
    await click('[data-tab="methods"]');
    await sleep(900);
    await point('#tab-methods', { dx: 0.5, dy: 0.45 });
    await scroll('.out', 260);
    await sleep(2300);
    await still('methods');
    await clickLineEnd(3);
    await caption('Training wheels: every suggestion fills in its own placeholder.');
    await complete('.fil', { look: 700 });
    await complete('$0.isMu', { look: 700 });
    await type('2', { delay: 120 });
    await sleep(600);
    await run();
    await sleep(1700);
    await still('evens-solved');
  },

  // The level map, then Running total with a careless loop: lint and Format
  async running() {
    await caption('The level map: what is solved, what is next, and which kinds of challenge you have practised.');
    await click('#lvlBtn');
    await sleep(700);
    await point('#skills', { dx: 0.5, dy: 0.5 });
    await sleep(2800);
    await still('map');
    await click('#levels button[data-id="running-sum"]');
    await caption('Running total. I’ll write it the slow way, and be careless with the spacing.');
    await typeBody(['var result:[Int]=[]', 'for i in 0..<array.count{', 'var total=0', 'for j in 0...i{', 'total+=array[j]', '}',
      'result.append(total)', '}', 'return result'], { delay: 30 });
    await waitFor(`document.querySelector('#lintbar .lsum b') !== null`, 8000);
    await caption('As you type, swift-format and SwiftLint underline the style slips.');
    await point({ ...(await edPoint(3, 29)), y: (await edPoint(3, 29)).y + 12 });
    await sleep(1000);
    await point('#lintbar .lsum', { dx: 0.2, dy: 0.5 });
    await sleep(1900);
    await still('lint');
    await caption('Format tidies them in one click.');
    await click('#fmtBtn');
    await sleep(1700);
    await still('formatted');
    await run();
    await sleep(1200);
    await still('running-solved');
  },

  // The coach: tips, a checked code suggestion, a follow-up question
  async coach() {
    await caption('It passes. Could it be better? The coach is a Claude session that reads your code and the results.');
    await click('#tipsBtn');
    await fast(4, () => waitFor(coachIdle, 90000));
    await lastMsgTop();
    await park();
    await sleep(4600);
    await still('tips');
    await caption('It can write the change too. The Mac compiles its version before you see the diff.');
    await click('#codeBtn');
    await fast(4, () => waitFor(coachIdle, 120000));
    await lastMsgTop();
    await park();
    await sleep(4200);
    await still('suggest');
    if (await js(`!!document.querySelector('#thread [data-apply]')`)) {
      await caption('Apply puts it in the editor.');
      await click('#thread [data-apply]');
      await sleep(2000);
      await still('applied');
    } else console.log('note: the coach suggested no change this take');
    await caption('And you can ask it anything about the answer.');
    await click('#askInput');
    await type('Could reduce do this in one expression?', { delay: 36, editor: false });
    await sleep(300);
    await key('Enter');
    await sleep(200);
    await fast(4, () => waitFor(coachIdle, 90000));
    await lastMsgTop();
    await park();
    await sleep(4800);
    await still('chat');
  },

  // A new level from Claude, solved on the spot
  async newlevel() {
    await caption('Out of levels? Ask Claude for a new one.');
    await click('#lvlBtn');
    await sleep(500);
    await js(`(() => { const d = document.getElementById('drawer'); d.scrollTo({ top: d.scrollHeight, behavior: 'smooth' }); })()`);
    await sleep(900);
    await click('input[name="diff"][value="harder"] + span');
    await click('#topic');
    await type('sliding window', { delay: 60, editor: false });
    await sleep(500);
    await still('new-form');
    const before = new Set((await levels()).map((l) => l.id));
    await click('#makeLevel');
    await caption('Claude designs the level and a reference answer. The Mac runs that answer to make the tests.');
    await fast(5, () => waitFor(`document.getElementById('drawer').hidden || document.getElementById('newStatus').className.includes('err')`, 120000));
    const level = (await levels()).find((l) => !before.has(l.id));
    if (!level) throw new Error('No new level: ' + await js(`document.getElementById('newStatus').textContent`));
    made = level.id;
    await point('#genTag', { dx: 0.5, dy: 0.9 });
    await sleep(2600);
    await caption('A level I have never seen. Let me read it…');
    await point('#goal', { dx: 0.3, dy: 0.9 });
    const body = await fast(5, () => solve(level));
    await sleep(2400);
    await still('new-level');
    await caption('…and write an answer.');
    await typeBody(body, { delay: 30 });
    await sleep(900);
    if (await js(`!!document.querySelector('#lintbar .lsum b')`)) { await click('#fmtBtn'); await sleep(900); }
    await run();
    await caption((await solved()) ? 'Solved. The new level stays on your map.' : 'Not this time. That is what the coach is for.');
    await sleep(3000);
    await still('new-solved');
  },
};

async function play() {
  await intro();
  for (const name of ORDER) {
    if (skip(name)) continue;
    r.mark(name);
    await scenes[name]();
    if (done(name)) return;
  }
  await card('<h1>Swift array game</h1><p>Your Swift, compiled by your Mac.</p><p class="small">github.com/funclosure/swift-array-game</p>');
  await sleep(3400);
}

// Ask a Claude session for an answer to the new level and check it on the Mac.
// Returns the lines of the function body, ready to type.
async function solve(level) {
  const system = 'You write Swift 6 for a small game. Reply with one Swift function and nothing else: no prose, no code fence.';
  let prompt = `Write the function for this level.\n\nGoal: ${level.goal}\n\n` +
    level.cases.map((c) => `transform(${JSON.stringify(c.input)}) must return ${JSON.stringify(c.expected)}`).join('\n') +
    '\n\nUse exactly this signature: func transform(_ array: [Int]) -> [Int]\n' +
    'Keep the body to at most 8 short lines. One statement per line. No comments, no blank lines, no helper functions, no imports. ' +
    'Put every closing brace on its own line, except "} else {".';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const answer = (await askClaude(system, prompt)).replace(/^```\w*\n?|```\s*$/g, '').trim() + '\n';
    const res = await api('/api/run', { levelId: level.id, source: answer });
    if (res.ok && res.solved) {
      console.log(`answer to "${level.title}" verified on attempt ${attempt}:\n${answer}`);
      const lines = answer.trim().split('\n');
      return lines.slice(1, -1);
    }
    const why = res.ok ? res.results.filter((x) => x.status !== 'pass').map((x) => `transform(${JSON.stringify(x.input)}) gave ${JSON.stringify(x.actual)} (${x.status})`).join('\n') : res.message || 'It did not compile.';
    prompt += `\n\nYour previous answer was:\n${answer}\nIt failed:\n${why}\nSend a corrected function.`;
  }
  throw new Error('Could not get a verified answer for the new level');
}

let failed = null;
try { await play(); } catch (e) { failed = e; console.error('Take failed:', e.message); await r.screenshot(join(OUT, 'failed.png')).catch(() => {}); }
const rec = await r.stop().catch(() => null);
await r.close();
if (made) await api('/api/levels/remove', { id: made }).catch(() => {});
if (rec && rec.frames.length && (!failed || process.env.KEEP_FAILED === '1')) {
  const file = join(OUT, process.env.DEMO_NAME || 'swift-array-game-demo.mp4');
  const info = await assemble(rec, file);
  console.log(`${file}: ${info.seconds.toFixed(1)} s from ${info.frames} frames`);
  const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  for (const c of info.chapters) console.log(`  ${clock(c.seconds)}  ${c.name}`);
}
process.exit(failed ? 1 : 0);
