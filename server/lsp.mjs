// Autocomplete from sourcekit-lsp (ships with Xcode). One long-lived language server,
// one in-memory document per browser tab, in an empty temp workspace. sourcekit-lsp only
// reads and analyses the code; nothing is compiled or run here.

import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TIMEOUT_MS = 4000;
const MAX_DOCS = 24;

// Methods a beginner reaches for first: shown at the top right after "array.".
const FAVOURITES = ['map', 'filter', 'reduce', 'sorted', 'reversed', 'append', 'insert', 'remove', 'removeFirst',
  'removeLast', 'contains', 'count', 'isEmpty', 'first', 'last', 'min', 'max', 'enumerated', 'indices', 'dropFirst',
  'dropLast', 'prefix', 'suffix', 'firstIndex', 'swapAt', 'sort', 'reverse', 'allSatisfy', 'removeAll', 'isMultiple',
  'compactMap', 'forEach', 'popLast', 'lastIndex', 'joined', 'startIndex', 'endIndex'];
const HIDDEN = /^(_|with(Unsafe|Contiguous)|withUnsafe|makeIterator|underestimatedCount|customMirror|hashValue|hash\(|encode|span|mutableSpan|withSpan|reserveCapacity|capacity|replaceSubrange|partition|lazy|elementsEqual|lexicographicallyPrecedes|starts|replacing|removingSubranges|removeSubranges|moveSubranges|ranges|split|trimm|difference|applying|flatMap|publisher|withExtendedLifetime)/;

let lsp = null; // { proc, send, request, docs: Map<id, version>, ready: Promise }

function start() {
  const proc = spawn('xcrun', ['sourcekit-lsp'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = Buffer.alloc(0), nextId = 0;
  const waiting = new Map();
  proc.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const head = buf.indexOf('\r\n\r\n');
      if (head < 0) return;
      const m = /Content-Length: (\d+)/i.exec(buf.subarray(0, head).toString('latin1'));
      if (!m) { buf = buf.subarray(head + 4); continue; }
      const len = Number(m[1]);
      if (buf.length < head + 4 + len) return;
      let msg;
      try { msg = JSON.parse(buf.subarray(head + 4, head + 4 + len).toString('utf8')); } catch {}
      buf = buf.subarray(head + 4 + len);
      if (msg && msg.id != null && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  const send = (o) => {
    const body = JSON.stringify({ jsonrpc: '2.0', ...o });
    proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('sourcekit-lsp timed out')); }, TIMEOUT_MS);
    waiting.set(id, (msg) => { clearTimeout(timer); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); });
    send({ id, method, params });
  });
  const state = { proc, send, request, docs: new Map(), dir: null };
  proc.on('exit', () => { if (lsp === state) lsp = null; for (const w of waiting.values()) w({ error: { message: 'sourcekit-lsp exited' } }); });
  proc.on('error', () => { if (lsp === state) lsp = null; });
  state.ready = (async () => {
    state.dir = await mkdtemp(join(tmpdir(), 'swift-array-game-lsp-'));
    await request('initialize', {
      processId: process.pid,
      rootUri: `file://${state.dir}`,
      capabilities: { textDocument: { completion: { completionItem: { snippetSupport: true, documentationFormat: ['plaintext'] } } } },
    });
    send({ method: 'initialized', params: {} });
  })();
  return state;
}

export function stopLsp() { if (lsp) { try { lsp.proc.kill(); } catch {} lsp = null; } }

// --- snippet handling -------------------------------------------------------
// LSP snippets look like `filter(${1:{ ${2:Int} in ${3:Bool} \}})`. We turn them into
// plain text plus the range to select, and rewrite closure arguments as trailing closures
// with `$0`, which is how a beginner would write them: `filter { $0 }`.
const S = '\u0001', E = '\u0002';
function parseSnippet(s) {
  let i = 0;
  function seq(stopAtBrace) {
    const out = [];
    let text = '';
    while (i < s.length) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) { text += s[i + 1]; i += 2; continue; }
      if (stopAtBrace && c === '}') break;
      if (c === '$' && s[i + 1] === '{') {
        const m = /^\$\{(\d+):/.exec(s.slice(i));
        if (m) {
          if (text) out.push(text); text = '';
          i += m[0].length;
          const kids = seq(true);
          i++; // closing }
          out.push({ n: Number(m[1]), kids });
          continue;
        }
      }
      if (c === '$' && /\d/.test(s[i + 1] || '')) { i += 2; while (/\d/.test(s[i] || '')) i++; continue; }
      text += c; i++;
    }
    if (text) out.push(text);
    return out;
  }
  return seq(false);
}
function plain(nodes) { return nodes.map((n) => (typeof n === 'string' ? n : plain(n.kids))).join(''); }
function render(nodes, firstN) {
  return nodes.map((n) => {
    if (typeof n === 'string') return n;
    const inner = plain(n.kids);
    // A closure placeholder: `{ Int, Int in Bool }` -> `{ $0 < $1 }`-style body.
    const closure = /^\{\s*(.*?)\s+in\s+(.*)\s*\}$/.exec(inner);
    if (closure) {
      const params = closure[1].split(',').length;
      const ret = closure[2].trim();
      const isVoid = ret === '()' || ret === 'Void';
      const body = params === 2
        ? (ret === 'Bool' ? '$0 < $1' : isVoid ? '$0.append($1)' : '$0 + $1')
        : (isVoid ? 'print($0)' : '$0');
      return n.n === firstN ? `{ ${S}${body}${E} }` : `{ ${body} }`;
    }
    const t = render(n.kids, -1);
    return n.n === firstN ? S + t + E : t;
  }).join('');
}
export function snippetToEdit(snippet) {
  const nodes = parseSnippet(snippet);
  const ns = [];
  (function walk(list) { for (const n of list) if (typeof n !== 'string') { ns.push(n.n); walk(n.kids); } })(nodes);
  const firstN = ns.length ? Math.min(...ns) : -1;
  let text = render(nodes, firstN);
  // name({ ... }) or name(label: { ... }) with a single closure argument -> trailing closure.
  const m = /^(\w+)\((?:\w+: )?(\{[^{}]*\})\)$/.exec(text);
  if (m) text = `${m[1]} ${m[2]}`;
  const a = text.indexOf(S), b = text.indexOf(E);
  const clean = text.replace(S, '').replace(E, '');
  if (a < 0) return { text: clean, select: [clean.length, clean.length] };
  return { text: clean, select: [a, b - 1] };
}

// --- completion -------------------------------------------------------------
function docOf(item) {
  const d = typeof item.documentation === 'string' ? item.documentation : item.documentation?.value;
  if (!d) return '';
  const first = d.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
  return first.length > 220 ? first.slice(0, 217) + '…' : first;
}
function baseName(label) { return label.split(/[(\s]/)[0]; }

export async function complete(docId, source, line, character, afterDot) {
  if (!lsp) lsp = start();
  const s = lsp;
  await s.ready;
  const uri = `file://${s.dir}/${docId}.swift`;
  if (!s.docs.has(docId)) {
    if (s.docs.size >= MAX_DOCS) {
      const [old] = s.docs.keys();
      s.send({ method: 'textDocument/didClose', params: { textDocument: { uri: `file://${s.dir}/${old}.swift` } } });
      s.docs.delete(old);
    }
    s.docs.set(docId, 1);
    s.send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'swift', version: 1, text: source } } });
  } else {
    const v = s.docs.get(docId) + 1;
    s.docs.set(docId, v);
    s.send({ method: 'textDocument/didChange', params: { textDocument: { uri, version: v }, contentChanges: [{ text: source }] } });
  }
  const res = await s.request('textDocument/completion', { textDocument: { uri }, position: { line, character }, context: { triggerKind: 1 } });
  const raw = Array.isArray(res) ? res : res?.items || [];
  const prefix = (source.split('\n')[line] || '').slice(0, character).match(/[A-Za-z_]\w*$/)?.[0] || '';
  const seen = new Set();
  const items = [];
  raw
    .map((it, i) => ({ it, i, name: baseName(it.label) }))
    .filter(({ name, it }) => !HIDDEN.test(name) && !/addingCapacity|initializingWith|Unsafe/.test(it.label))
    .sort((a, b) => {
      if (prefix) {
        const rank = (n) => (n.toLowerCase().startsWith(prefix.toLowerCase()) ? 0 : n.toLowerCase().includes(prefix.toLowerCase()) ? 1 : 2);
        const d = rank(a.name) - rank(b.name);
        if (d) return d;
      }
      if (afterDot && !prefix) {
        const fa = FAVOURITES.indexOf(a.name), fb = FAVOURITES.indexOf(b.name);
        if ((fa >= 0) !== (fb >= 0)) return fa >= 0 ? -1 : 1;
        if (fa >= 0 && fa !== fb) return fa - fb;
      }
      return (a.it.sortText || a.it.label).localeCompare(b.it.sortText || b.it.label) || a.i - b.i;
    })
    .forEach(({ it, name }) => {
      const key = it.label + '|' + (it.detail || '');
      const shortKey = it.label;
      if (seen.has(key) || seen.has(shortKey) || items.length >= 80) return;
      seen.add(key); seen.add(shortKey);
      const snippet = it.textEdit?.newText ?? it.insertText ?? it.label;
      const edit = it.insertTextFormat === 2 || /\$\{?\d/.test(snippet) ? snippetToEdit(snippet) : { text: snippet, select: [snippet.length, snippet.length] };
      const label = it.label.replace(/\s+(re)?throws(\(\w+\))?/g, '').replace(/throws\(\w+\)\s*/g, '');
      items.push({ name, label, detail: it.detail || '', kind: it.kind, doc: docOf(it), insert: edit.text, select: edit.select, fav: FAVOURITES.includes(name) });
    });
  return items;
}
