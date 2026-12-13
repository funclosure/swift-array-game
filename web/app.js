// Browser side of the native spike: pick a level, edit Swift, send it to the
// local server, show diagnostics or per-case results.

const $ = (id) => document.getElementById(id);
const code = $('code');
const gutter = $('gutter');
const runBtn = $('run');

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
};

let levels = [];
let current = null;
let solved = new Set(store.get('solved', []));
let marks = new Map(); // line -> 'err' | 'warn'

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

function cells(values, compareTo) {
  if (!values) return el('span', { class: 'empty' }, 'no result');
  if (values.length === 0) return el('span', { class: 'empty' }, '[ ] empty');
  return values.map((v, i) =>
    el('span', { class: 'cell' + (compareTo && compareTo[i] !== v ? ' bad' : '') }, String(v)),
  );
}

function setCells(container, values, compareTo) {
  container.replaceChildren(...[].concat(cells(values, compareTo)));
}

// ---------- editor ----------

function renderGutter() {
  const n = code.value.split('\n').length;
  const frag = [];
  for (let i = 1; i <= n; i++) {
    const m = marks.get(i);
    frag.push(m ? `<span class="${m}">${i}</span>` : String(i));
  }
  gutter.innerHTML = frag.join('\n');
  code.rows = Math.max(n + 1, 14);
}

function saveCode() {
  if (current) store.set('code:' + current.id, code.value);
}

code.addEventListener('input', () => { marks.clear(); renderGutter(); saveCode(); });

code.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    run();
    return;
  }
  if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    const { selectionStart: s, selectionEnd: t, value } = code;
    if (e.shiftKey) {
      const lineStart = value.lastIndexOf('\n', s - 1) + 1;
      const strip = value.slice(lineStart, lineStart + 4).match(/^ {1,4}/)?.[0].length || 0;
      if (strip) {
        code.setRangeText('', lineStart, lineStart + strip, 'preserve');
        code.setSelectionRange(Math.max(lineStart, s - strip), Math.max(lineStart, t - strip));
      }
    } else {
      code.setRangeText('    ', s, t, 'end');
    }
    code.dispatchEvent(new Event('input'));
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    // Keep the current indentation, add one level after "{".
    e.preventDefault();
    const { selectionStart: s, selectionEnd: t, value } = code;
    const lineStart = value.lastIndexOf('\n', s - 1) + 1;
    const indent = value.slice(lineStart, s).match(/^\s*/)[0];
    const extra = value.slice(lineStart, s).trimEnd().endsWith('{') ? '    ' : '';
    code.setRangeText('\n' + indent + extra, s, t, 'end');
    code.dispatchEvent(new Event('input'));
  }
});

function jumpTo(line, column) {
  const lines = code.value.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
  pos += Math.max(0, (column || 1) - 1);
  code.focus();
  code.setSelectionRange(pos, pos);
}

// ---------- levels ----------

function renderLevelList() {
  $('level-list').replaceChildren(
    ...levels.map((l, i) =>
      el('li', {},
        el('button', {
          type: 'button',
          'aria-current': String(current?.id === l.id),
          onclick: () => selectLevel(l.id),
        },
        el('span', { class: 'num' }, String(i + 1)),
        el('span', {}, l.title),
        solved.has(l.id) ? el('span', { class: 'done', title: 'Solved' }, '✓') : null),
      ),
    ),
  );
}

function selectLevel(id) {
  current = levels.find((l) => l.id === id) || levels[0];
  store.set('level', current.id);
  $('level-title').textContent = current.title;
  $('level-goal').textContent = current.goal;
  setCells($('start-cells'), current.cases[0].input);
  setCells($('target-cells'), current.cases[0].expected);
  code.value = store.get('code:' + current.id, current.starter);
  marks.clear();
  renderGutter();
  renderLevelList();
  setStatus('idle', 'Write <code>transform(_:)</code>, then run it.');
  $('results').replaceChildren();
}

$('reset').addEventListener('click', () => {
  if (!current) return;
  if (code.value !== current.starter && !confirm('Replace your code with the starter code?')) return;
  code.value = current.starter;
  code.dispatchEvent(new Event('input'));
});

// ---------- running ----------

function setStatus(kind, html) {
  const s = $('status');
  s.className = 'status ' + kind;
  s.innerHTML = html;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function diagnosticList(diags) {
  return diags.map((d) =>
    el('button', { type: 'button', class: 'diag ' + d.severity, onclick: () => jumpTo(d.line, d.column) },
      el('div', {}, el('span', { class: 'sev' }, d.severity), d.message),
      el('div', { class: 'where' }, `line ${d.line}, column ${d.column}`)),
  );
}

function markLines(diags) {
  marks.clear();
  for (const d of diags) {
    if (d.severity === 'error') marks.set(d.line, 'err');
    else if (d.severity === 'warning' && !marks.has(d.line)) marks.set(d.line, 'warn');
  }
  renderGutter();
}

function caseCard(r, i) {
  const label = { pass: 'pass', fail: 'wrong', crash: 'crashed', timeout: 'timed out' }[r.status];
  const parts = [
    el('div', { class: 'case-head' },
      el('span', { class: 'badge ' + r.status }, label),
      el('span', {}, i === 0 ? 'Starting array' : `Test ${i + 1}`),
      el('span', { class: 'ms' }, `${r.ms} ms`)),
    el('div', { class: 'row' }, el('span', { class: 'label' }, 'Input'), el('div', { class: 'cells' }, cells(r.input))),
    el('div', { class: 'row' }, el('span', { class: 'label' }, 'Yours'),
      el('div', { class: 'cells' }, cells(r.actual, r.status === 'fail' ? r.expected : null))),
  ];
  if (r.status !== 'pass') {
    parts.push(el('div', { class: 'row' }, el('span', { class: 'label' }, 'Target'), el('div', { class: 'cells' }, cells(r.expected))));
  }
  if (r.status === 'timeout') parts.push(el('div', { class: 'note' }, 'Stopped after 2 s. Is there a loop that never ends?'));
  if (r.status === 'crash') parts.push(el('div', { class: 'note' }, `The program stopped (${r.exit}).`));
  if (r.output) parts.push(el('div', {}, el('div', { class: 'note' }, 'Printed'), el('pre', { class: 'log' }, r.output)));
  if (r.stderr) parts.push(el('div', {}, el('div', { class: 'note' }, 'Error output'), el('pre', { class: 'log' }, r.stderr)));
  if (r.truncated) parts.push(el('div', { class: 'note' }, 'Output was cut at 64 KB.'));
  return el('div', { class: 'case' }, parts);
}

let running = false;
async function run() {
  if (running || !current) return;
  running = true;
  runBtn.disabled = true;
  setStatus('busy', 'Compiling on the Mac…');
  $('results').replaceChildren();
  const levelId = current.id;
  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ levelId, source: code.value }),
    });
    const data = await res.json().catch(() => ({ error: `Server answered ${res.status}` }));
    if (current.id !== levelId) return;
    if (!res.ok || data.error) {
      setStatus('fail', esc(data.error || `Server answered ${res.status}`));
      return;
    }
    if (!data.ok) {
      markLines(data.diagnostics);
      setStatus('fail', `${esc(data.message)}<small>Compiled in ${data.compileMs} ms</small>`);
      const out = [...diagnosticList(data.diagnostics)];
      if (data.raw) out.push(el('details', { class: 'raw', ...(data.diagnostics.length ? {} : { open: '' }) },
        el('summary', {}, 'Full compiler output'), el('pre', { class: 'log' }, data.raw)));
      $('results').replaceChildren(...out);
      return;
    }
    markLines(data.warnings);
    const passed = data.results.filter((r) => r.status === 'pass').length;
    const timing = `<small>Compiled in ${data.compileMs} ms · total ${data.totalMs} ms</small>`;
    if (data.solved) {
      solved.add(levelId);
      store.set('solved', [...solved]);
      renderLevelList();
      setStatus('pass', `Solved: all ${data.results.length} cases match.${timing}`);
    } else {
      setStatus('fail', `${passed} of ${data.results.length} cases match.${timing}`);
    }
    $('results').replaceChildren(...diagnosticList(data.warnings), ...data.results.map(caseCard));
  } catch (err) {
    setStatus('fail', 'Could not reach the local server. Is <code>npm start</code> still running?');
  } finally {
    running = false;
    runBtn.disabled = false;
  }
}
runBtn.addEventListener('click', run);

// ---------- boot ----------

(async () => {
  try {
    const res = await fetch('/api/levels');
    ({ levels } = await res.json());
    selectLevel(store.get('level', levels[0].id));
  } catch {
    setStatus('fail', 'Could not load levels from the local server.');
  }
})();
