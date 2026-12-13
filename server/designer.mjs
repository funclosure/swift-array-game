// New levels made on demand by Claude. Claude writes the puzzle and a reference solution in
// Swift; the Mac compiles and runs that solution to produce the expected outputs, so the
// targets the player must match come from real Swift, never from Claude's arithmetic.
// Generated levels are saved to data/generated-levels.json (gitignored).

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { askClaude, MODEL } from './coach.mjs';

const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'generated-levels.json');
const STARTER = `func transform(_ array: [Int]) -> [Int] {
    // Return the transformed array.
    return array
}
`;
// Ids the page's Methods tab knows (web/index.html METHODS).
export const TOOL_IDS = ['map', 'filter', 'reversed', 'sorted', 'reduce', 'dropFirst', 'prefix', 'enumerated', 'plus', 'zip',
  'append', 'insert', 'remove', 'removeFirst', 'removeAll', 'swapAt', 'sort', 'count', 'first', 'contains', 'firstIndex',
  'min', 'allSatisfy', 'indices', 'for-in', 'range', 'stride', 'isMultiple', 'mod', 'Set', 'setContains', 'dict'];

// Challenge types (web/index.html KINDS uses the same ids).
export const KINDS = {
  order: 'Reorder: move elements around (reverse, rotate, sort, swap)',
  map: 'Map: change every element on its own',
  filter: 'Filter: keep or drop elements by a rule (value or position)',
  accumulate: 'Accumulate: carry a running value along the array',
  unique: 'Sets: duplicates, membership, things seen before',
  combine: 'Pairs: compare or combine neighbours or pairs of elements',
  count: 'Count: tally, group or measure runs of elements',
};

let generated = [];
export async function loadGenerated() {
  try { generated = JSON.parse(await readFile(FILE, 'utf8')); } catch { generated = []; }
  return generated;
}
async function save() {
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(FILE + '.tmp', JSON.stringify(generated, null, 2));
  await rename(FILE + '.tmp', FILE);
}
export const generatedLevels = () => generated;
// What the page gets: everything except the reference solution.
export const publicLevel = ({ reference, ...rest }) => rest;

export async function removeGenerated(id) {
  const before = generated.length;
  generated = generated.filter((l) => l.id !== id);
  if (generated.length !== before) await save();
  return generated.length !== before;
}

const SYSTEM = `You design levels for a browser game that teaches Swift arrays to a beginner.
In every level the player writes \`func transform(_ array: [Int]) -> [Int]\`: it receives an
array of Int and returns a transformed array. The game shows the first input and its target
output as coloured tiles, and checks the other inputs as hidden tests.

Reply with ONLY a JSON object, no prose, no code fence:
{
  "title": "2-3 word title in sentence case",
  "goal": "one plain sentence telling the player exactly what to return, unambiguous about order, ties and empty arrays where it matters",
  "hint": "one sentence nudging toward an approach; use backticks for code",
  "kind": "one challenge type id",
  "tools": ["ids from the allowed list that help"],
  "inputs": [[...], ...],
  "reference": "a complete Swift file defining func transform(_ array: [Int]) -> [Int]"
}
Rules:
- 4 to 6 inputs. The first is the one shown: 5 to 8 small numbers that make the rule easy to see.
  Include [] and at least one edge case (one element, negatives, duplicates, all the same...).
  Numbers between -50 and 99. At most 12 elements per input.
- The output must differ from the input for the first case. Integer results only; avoid overflow.
- A new idea compared to the existing levels; don't repeat or barely rephrase one.
- The reference uses only the Swift standard library, no print, no top-level statements, and never crashes on the inputs.
- Allowed tool ids: ${TOOL_IDS.join(', ')}.
- Challenge types (pick the one that fits best for "kind"):
${Object.entries(KINDS).map(([k, v]) => `  ${k}: ${v}`).join('\n')}`;

function parseJSON(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Claude did not reply with JSON');
  return JSON.parse(text.slice(a, b + 1));
}
function validate(d) {
  const str = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
  if (!str(d.title, 40) || !str(d.goal, 300) || !str(d.hint, 300) || !str(d.reference, 8000)) throw new Error('missing title, goal, hint or reference');
  if (!Array.isArray(d.inputs) || d.inputs.length < 3 || d.inputs.length > 8) throw new Error('need 3 to 8 inputs');
  for (const a of d.inputs) {
    if (!Array.isArray(a) || a.length > 16 || !a.every((x) => Number.isInteger(x) && Math.abs(x) <= 1e6)) throw new Error('inputs must be small arrays of Int');
  }
  if (!d.inputs[0].length) throw new Error('the first input must not be empty');
  if (!/func\s+transform\s*\(/.test(d.reference)) throw new Error('reference must define transform');
  return {
    title: d.title.trim(), goal: d.goal.trim(), hint: d.hint.trim(), kind: KINDS[d.kind] ? d.kind : 'combine',
    tools: (Array.isArray(d.tools) ? d.tools : []).filter((t) => TOOL_IDS.includes(t)).slice(0, 6),
    inputs: d.inputs, reference: d.reference,
  };
}

// levels: every level the player can see; solved: [{ title, code }] the player's solutions.
export async function designLevel({ levels, solved, difficulty, topic }, run) {
  const started = Date.now();
  const lines = ['Existing levels (do not repeat these):', ...levels.map((l, i) => `${i + 1}. [${l.kind || '?'}] ${l.title}: ${l.goal}`)];
  const solvedKinds = Object.fromEntries(Object.keys(KINDS).map((k) => [k, 0]));
  for (const s of solved) if (s.kind in solvedKinds) solvedKinds[s.kind]++;
  if (solved.length) {
    lines.push('', 'The player has solved these, with this code:');
    for (const s of solved.slice(-6)) lines.push(`- ${s.title}:`, '```swift', s.code.trim().slice(0, 1200), '```');
  } else lines.push('', 'The player has not solved any level yet.');
  const pace = { easier: 'a little easier than what they have solved, a gentle step', same: 'about as hard as their hardest solved level, with one new idea', harder: 'a step harder than their hardest solved level, combining two ideas' }[difficulty] || 'about as hard as their hardest solved level, with one new idea';
  lines.push('', `Challenge types the player has solved so far: ${Object.entries(solvedKinds).map(([k, n]) => `${k} ${n}`).join(', ')}.`,
    'Unless the theme says otherwise, prefer a type they have solved least, so their practice stays varied.');
  lines.push('', `Make one new level, ${pace}.`);
  if (topic) lines.push(`The player asked for this theme: ${topic}`);
  let prompt = lines.join('\n');
  let lastError = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const d = validate(parseJSON(await askClaude(SYSTEM, prompt)));
      const check = await run(d.reference, d.inputs.map((input) => ({ input, expected: [] })));
      if (!check.ok) throw new Error(`the reference does not compile: ${check.message || ''} ${(check.diagnostics || []).slice(0, 3).map((x) => x.message).join('; ')}`);
      const bad = check.results.find((r) => r.status === 'crash' || r.status === 'timeout' || !Array.isArray(r.actual));
      if (bad) throw new Error(`the reference ${bad.status} on input ${JSON.stringify(bad.input)}`);
      const cases = check.results.map((r) => ({ input: r.input, expected: r.actual }));
      if (JSON.stringify(cases[0].input) === JSON.stringify(cases[0].expected)) throw new Error('the first output equals its input');
      const level = {
        id: 'g-' + randomBytes(4).toString('hex'), title: d.title, goal: d.goal, hint: d.hint, kind: d.kind, tools: d.tools,
        starter: STARTER, cases, generated: true, difficulty: difficulty || 'same', topic: topic || '',
        reference: d.reference, createdAt: new Date().toISOString(),
      };
      generated.push(level);
      await save();
      return { ok: true, level: publicLevel(level), attempts: attempt, model: MODEL, ms: Date.now() - started };
    } catch (e) {
      lastError = e.message;
      prompt = lines.join('\n') + `\n\nYour previous answer was rejected: ${e.message}. Reply with corrected JSON only.`;
    }
  }
  return { ok: false, error: `Claude couldn't make a level this time (${lastError}).`, ms: Date.now() - started };
}
