// Live style hints and formatting for the player's code. Nothing here runs the code:
// - swift-format (ships with Xcode) checks indentation and spacing, reports syntax errors,
//   and formats the file with 4-space indentation;
// - SwiftLint (Homebrew; optional) adds a curated set of beginner-friendly style rules.
// Each request gets its own temp dir, removed afterwards.

import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TIMEOUT_MS = 5000;
const MAX_ACTIVE = 3;
let active = 0;

// Friendly wording for the SwiftLint rules we turn on.
const RULES = {
  for_where: 'Put the condition on the loop instead: `for x in array where …`',
  empty_count: 'Use `isEmpty` instead of comparing `count` to 0',
  contains_over_filter_count: 'Use `contains { … }` instead of filtering and counting',
  contains_over_filter_is_empty: 'Use `contains { … }` instead of `filter { … }.isEmpty`',
  contains_over_first_not_nil: 'Use `contains` instead of checking `first(where:) != nil`',
  contains_over_range_nil_comparison: 'Use `contains` instead of checking a range for nil',
  first_where: 'Use `first(where:)` instead of `filter { … }.first`',
  last_where: 'Use `last(where:)` instead of `filter { … }.last`',
  sorted_first_last: 'Use `min()` or `max()` instead of sorting just to take one end',
  control_statement: 'No parentheses needed around the condition',
  unused_closure_parameter: "This closure parameter isn't used; write `_` instead",
  unused_enumerated: "The index from `enumerated()` isn't used; loop over the array directly",
  syntactic_sugar: 'Write the short form: `[Int]` instead of `Array<Int>`, `Int?` instead of `Optional<Int>`',
  redundant_nil_coalescing: '`?? nil` does nothing here',
  implicit_optional_initialization: 'Optionals start as `nil`; drop the `= nil`',
  shorthand_operator: 'Use the shorthand: `x += y` instead of `x = x + y`',
  toggle_bool: 'Use `flag.toggle()` instead of `flag = !flag`',
  unneeded_parentheses_in_closure_argument: 'No parentheses needed: `{ x in … }`',
  empty_parentheses_with_trailing_closure: 'Drop the empty `()` before the trailing closure',
  trailing_closure: 'Move the closure outside the parentheses: `map { … }`',
  reduce_into: '`reduce(into:)` is faster when the result is an array, set or dictionary',
  reduce_boolean: 'Use `allSatisfy` or `contains` instead of reducing to a Bool',
  empty_collection_literal: 'Use `isEmpty` instead of comparing to `[]`',
  unused_optional_binding: "The unwrapped value isn't used; check `!= nil` instead",
  shorthand_optional_binding: 'You can write just `if let x` (no `= x`)',
  force_unwrapping: '`!` crashes when the value is nil; prefer `if let`, `guard let` or `??`',
  array_init: 'Use `Array(seq)` instead of `seq.map { $0 }`',
  duplicate_conditions: 'This condition was already checked above',
  identical_operands: 'Both sides are the same, so the result never changes',
  trailing_semicolon: 'Swift needs no `;` at the end of a line',
};
const SWIFTLINT_YML = `only_rules:\n${Object.keys(RULES).map((r) => `  - ${r}`).join('\n')}\n`;

const SWIFT_FORMAT_JSON = JSON.stringify({
  version: 1, indentation: { spaces: 4 }, lineLength: 120, maximumBlankLines: 1,
  respectsExistingLineBreaks: true, lineBreakBeforeEachArgument: false,
  // Only the pretty-printer (indentation, spacing, line breaks); no rewriting rules.
  rules: {},
});

let configDir = null;
async function configs() {
  if (!configDir) {
    const dir = await mkdtemp(join(tmpdir(), 'swift-array-game-lintcfg-'));
    // swift-format's rules default to on when missing, so list them all as off.
    const dump = await exec('xcrun', ['swift-format', 'dump-configuration'], dir).catch(() => null);
    const cfg = JSON.parse(SWIFT_FORMAT_JSON);
    if (dump && dump.code === 0) {
      try { cfg.rules = Object.fromEntries(Object.keys(JSON.parse(dump.stdout).rules).map((k) => [k, false])); } catch {}
    }
    await writeFile(join(dir, 'swift-format.json'), JSON.stringify(cfg));
    await writeFile(join(dir, 'swiftlint.yml'), SWIFTLINT_YML);
    configDir = dir;
  }
  return configDir;
}

function exec(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { if (stdout.length < 1e6) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 1e6) stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function withFile(source, fn) {
  if (active >= MAX_ACTIVE) throw Object.assign(new Error('busy'), { busy: true });
  active++;
  const dir = await mkdtemp(join(tmpdir(), 'swift-array-game-lint-'));
  try {
    const file = join(dir, 'player.swift');
    await writeFile(file, source);
    return await fn(dir, file);
  } finally {
    active--;
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const LINE = /^(?:.*?):(\d+):(\d+): (warning|error): (?:\[(\w+)\] )?(.*)$/;
function friendlyFormat(kind, msg) {
  if (kind === 'Indentation') {
    const m = /(un)?indent by (\d+) spaces?/.exec(msg);
    if (m) return m[1] ? `Indent ${m[2]} spaces less` : `Indent ${m[2]} spaces more`;
  }
  if (kind === 'Spacing') return msg.startsWith('add') ? 'Add a space here' : 'Remove the extra space';
  if (kind === 'AddLines') return 'Start a new line here';
  if (kind === 'RemoveLine') return 'Join these lines';
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}

export async function lint(source) {
  return withFile(source, async (dir, file) => {
    const cfg = await configs();
    const lines = source.split('\n');
    const lastLine = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
    const [sf, sl] = await Promise.all([
      exec('xcrun', ['swift-format', 'lint', '--configuration', join(cfg, 'swift-format.json'), file], dir).catch(() => null),
      exec('swiftlint', ['lint', '--quiet', '--no-cache', '--reporter', 'json', '--config', join(cfg, 'swiftlint.yml'), file], dir).catch(() => null),
    ]);
    const items = [];
    const seen = new Set();
    if (sf) {
      for (const raw of sf.stderr.split('\n')) {
        const m = LINE.exec(raw.trim());
        if (!m) continue;
        const [, line, column, severity, kind = 'Syntax', msg] = m;
        if (kind === 'TrailingWhitespace' || (kind === 'AddLines' && Number(line) >= lastLine)) continue;
        const key = `${line}|${kind}`;
        if (kind === 'Spacing' && seen.has(key)) continue; // one spacing note per line is enough
        seen.add(key);
        items.push({ line: Number(line), column: Number(column), severity: severity === 'error' ? 'error' : 'style',
          rule: kind, message: severity === 'error' ? msg : friendlyFormat(kind, msg), formatFixes: severity !== 'error', from: 'swift-format' });
      }
    }
    if (sl && sl.stdout.trim().startsWith('[')) {
      try {
        for (const v of JSON.parse(sl.stdout)) {
          items.push({ line: v.line, column: v.character || 1, severity: 'style', rule: v.rule_id,
            message: RULES[v.rule_id] || v.reason, formatFixes: false, from: 'swiftlint' });
        }
      } catch {}
    }
    items.sort((a, b) => a.line - b.line || a.column - b.column);
    return { items: items.slice(0, 60), swiftlint: !!sl };
  });
}

export async function format(source) {
  return withFile(source, async (dir, file) => {
    const cfg = await configs();
    const r = await exec('xcrun', ['swift-format', 'format', '--in-place', '--configuration', join(cfg, 'swift-format.json'), file], dir);
    if (r.code !== 0) {
      const m = LINE.exec((r.stderr.split('\n').find((l) => LINE.test(l.trim())) || '').trim());
      return { ok: false, error: m ? `Fix this first: line ${m[1]}: ${m[5]}` : "Couldn't format this code" };
    }
    return { ok: true, source: await readFile(file, 'utf8') };
  });
}
