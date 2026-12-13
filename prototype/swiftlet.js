// Swiftlet: a small Swift-subset interpreter for the browser prototype only.
// The real game compiles with swiftc on the Mac (see server/). This exists so the
// interface can be played where no compiler is reachable, e.g. as a claude.ai artifact.
// Supported: top-level funcs (labels, defaults, inout), let/var, if/guard (incl. if let),
// while, repeat, for-in (ranges, tuples, where), closures ($0 and named, trailing),
// Int, Bool, String, Array, Set, Dictionary, tuples, optionals, and the common
// Array methods. Errors use swiftc's wording where it can.
(function (root) {
'use strict';

// ---------------------------------------------------------------- errors
class CompileError extends Error {
  constructor(msg, line, col) { super(msg); this.line = line; this.col = col; }
}
class Fatal extends Error {
  constructor(msg, line) { super(msg); this.line = line; }
}
class StepLimit extends Error {}
class Ret { constructor(v) { this.v = v; } }
const BREAK = { signal: 'break' };
const CONT = { signal: 'continue' };
const cerr = (msg, n) => { throw new CompileError(msg, n && n.line, n && n.col); };
const fatal = (msg, n) => { throw new Fatal(msg, n && n.line); };

// ---------------------------------------------------------------- lexer
const KW = new Set(['func', 'let', 'var', 'if', 'else', 'guard', 'while', 'repeat', 'for', 'in', 'return',
  'break', 'continue', 'true', 'false', 'nil', 'inout', 'where', 'switch', 'case', 'default', 'struct', 'class',
  'enum', 'extension', 'import', 'init', 'self', 'throw', 'throws', 'try', 'defer', 'do', 'catch', 'protocol',
  'typealias', 'static', 'mutating', 'private', 'public']);
const OPS = ['...', '..<', '->', '==', '!=', '<=', '>=', '&&', '||', '??', '+=', '-=', '*=', '/=', '%=', '?.',
  '+', '-', '*', '/', '%', '<', '>', '=', '!', '?', ':', ',', '.', '(', ')', '[', ']', '{', '}', '&', ';'];

function lex(src, line = 1, col = 1) {
  const out = [];
  let i = 0, nl = false, sp = false;
  const adv = (n = 1) => { for (let k = 0; k < n; k++) { if (src[i] === '\n') { line++; col = 1; } else col++; i++; } };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { nl = true; sp = true; adv(); continue; }
    if (c === ' ' || c === '\t' || c === '\r') { sp = true; adv(); continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') adv(); continue; }
    if (c === '/' && src[i + 1] === '*') {
      const L = line, C = col; adv(2); let d = 1;
      while (i < src.length && d) {
        if (src[i] === '/' && src[i + 1] === '*') { d++; adv(2); }
        else if (src[i] === '*' && src[i + 1] === '/') { d--; adv(2); }
        else adv();
      }
      if (d) throw new CompileError("unterminated '/*' comment", L, C);
      sp = true; continue;
    }
    const tok = { line, col, nl, sp };
    nl = false; sp = false;
    if (/[0-9]/.test(c)) {
      let s = '';
      while (i < src.length && /[0-9_]/.test(src[i])) { s += src[i]; adv(); }
      if (src[i] === '.' && /[0-9]/.test(src[i + 1] || '')) {
        throw new CompileError('decimal numbers are not supported in the browser preview; this game uses Int', tok.line, tok.col);
      }
      if (/[A-Za-z]/.test(src[i] || '')) throw new CompileError(`'${src[i]}' is not a valid digit in integer literal`, line, col);
      tok.t = 'num'; tok.v = Number(s.replace(/_/g, ''));
    } else if (/[A-Za-z_$]/.test(c)) {
      let s = '';
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) { s += src[i]; adv(); }
      tok.t = KW.has(s) ? 'kw' : 'id'; tok.v = s;
    } else if (c === '"') {
      if (src.startsWith('"""', i)) throw new CompileError('multi-line strings are not supported in the browser preview', line, col);
      adv();
      const parts = []; let buf = '';
      for (;;) {
        if (i >= src.length || src[i] === '\n') throw new CompileError('unterminated string literal', tok.line, tok.col);
        const ch = src[i];
        if (ch === '"') { adv(); break; }
        if (ch === '\\') {
          const n = src[i + 1];
          if (n === '(') {
            adv(2);
            const sl = line, sc = col;
            let d = 1, j = i;
            while (j < src.length && src[j] !== '\n') { if (src[j] === '(') d++; else if (src[j] === ')') { d--; if (!d) break; } j++; }
            if (d) throw new CompileError('unterminated string literal', tok.line, tok.col);
            if (buf) parts.push(buf);
            buf = '';
            parts.push({ toks: lex(src.slice(i, j), sl, sc) });
            while (i < j) adv();
            adv();
            continue;
          }
          const map = { n: '\n', t: '\t', '"': '"', '\\': '\\', 0: '\0', r: '\r', "'": "'" };
          if (!(n in map)) throw new CompileError('invalid escape sequence in literal', line, col);
          buf += map[n]; adv(2); continue;
        }
        buf += ch; adv();
      }
      if (buf || !parts.length) parts.push(buf);
      tok.t = 'str'; tok.parts = parts;
    } else {
      const op = OPS.find((o) => src.startsWith(o, i));
      if (!op) throw new CompileError(`unexpected character '${c}'`, line, col);
      tok.t = 'op'; tok.v = op; adv(op.length);
    }
    out.push(tok);
  }
  out.push({ t: 'eof', v: '', line, col, nl: true, sp: true });
  for (let k = 0; k < out.length - 1; k++) out[k].spAfter = out[k + 1].sp;
  return out;
}

// ---------------------------------------------------------------- parser
const PREC = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 3, '>': 3, '<=': 3, '>=': 3, '??': 4, '..<': 5, '...': 5,
  '+': 6, '-': 6, '*': 7, '/': 7, '%': 7 };
const ASSIGN = ['=', '+=', '-=', '*=', '/=', '%='];
const UNSUPPORTED_KW = { switch: "'switch'", struct: "'struct'", class: "'class'", enum: "'enum'",
  extension: "'extension'", protocol: "'protocol'", defer: "'defer'", do: "'do'", throw: "'throw'", try: "'try'",
  typealias: "'typealias'", self: "'self'", init: "'init'" };

class Parser {
  constructor(toks) { this.toks = toks; this.p = 0; }
  get tok() { return this.toks[this.p]; }
  peek(n = 1) { return this.toks[Math.min(this.p + n, this.toks.length - 1)]; }
  isOp(v) { return this.tok.t === 'op' && this.tok.v === v; }
  isKw(v) { return this.tok.t === 'kw' && this.tok.v === v; }
  next() { const k = this.tok; if (this.p < this.toks.length - 1) this.p++; return k; }
  err(msg, k = this.tok) { throw new CompileError(msg, k.line, k.col); }
  expectOp(v, msg) { if (!this.isOp(v)) this.err(msg || `expected '${v}'`); return this.next(); }
  ident(msg) { if (this.tok.t !== 'id') this.err(msg || 'expected identifier'); return this.next(); }
  unsupported(k) { this.err(`${UNSUPPORTED_KW[k.v] || `'${k.v}'`} is not supported in the browser preview`, k); }

  program() {
    const items = [];
    while (this.tok.t !== 'eof') {
      if (this.isOp(';')) { this.next(); continue; }
      const k = this.tok;
      if (this.isKw('import')) { this.next(); this.ident('expected module name in import declaration'); }
      else if (this.isKw('func')) items.push(this.funcDecl());
      else if (this.isKw('let') || this.isKw('var')) items.push(this.varDecl());
      else if (k.t === 'kw' && UNSUPPORTED_KW[k.v]) this.unsupported(k);
      else this.err('expressions are not allowed at the top level');
      this.endStmt();
    }
    return items;
  }
  endStmt() {
    if (this.isOp(';')) { this.next(); return; }
    if (this.tok.t === 'eof' || this.isOp('}') || this.tok.nl) return;
    this.err("consecutive statements on a line must be separated by ';'");
  }
  block(msg) {
    const open = this.tok;
    if (!this.isOp('{')) this.err(msg || "expected '{'");
    this.next();
    const body = [];
    while (!this.isOp('}')) {
      if (this.tok.t === 'eof') this.err("expected '}' at end of brace statement", this.tok);
      if (this.isOp(';')) { this.next(); continue; }
      body.push(this.stmt());
      this.endStmt();
    }
    const close = this.next();
    body.open = open; body.close = close;
    return body;
  }
  type() {
    let s;
    if (this.isOp('[')) {
      this.next();
      const a = this.type();
      if (this.isOp(':')) { this.next(); const b = this.type(); this.expectOp(']', "expected ']' in dictionary type"); s = `[${a}: ${b}]`; }
      else { this.expectOp(']', "expected ']' in array type"); s = `[${a}]`; }
    } else if (this.isOp('(')) {
      this.next();
      const parts = [];
      while (!this.isOp(')')) {
        if (this.tok.t === 'id' && this.peek().t === 'op' && this.peek().v === ':') { this.next(); this.next(); }
        parts.push(this.type());
        if (!this.isOp(')')) this.expectOp(',', "expected ',' separator");
      }
      this.next();
      s = `(${parts.join(', ')})`;
      if (this.isOp('->')) { this.next(); s += ' -> ' + this.type(); }
    } else {
      s = this.ident('expected type').v;
      if (this.isOp('<') && !this.tok.sp) {
        this.next();
        const parts = [];
        while (!this.isOp('>')) { parts.push(this.type()); if (!this.isOp('>')) this.expectOp(',', "expected ',' separator"); }
        this.next();
        s += `<${parts.join(', ')}>`;
      }
    }
    while ((this.isOp('?') || this.isOp('!')) && !this.tok.sp) s += this.next().v;
    return s;
  }
  funcDecl() {
    const start = this.next();
    const name = this.ident('expected an identifier to name function').v;
    if (this.isOp('<')) this.err('generic functions are not supported in the browser preview');
    this.expectOp('(', "expected '(' in argument list of function declaration");
    const params = [];
    while (!this.isOp(')')) {
      const a = this.tok;
      if (a.t !== 'id') this.err("expected parameter name followed by ':'");
      this.next();
      let pname = a.v;
      if (this.tok.t === 'id') pname = this.next().v;
      this.expectOp(':', "expected ':' following argument label and parameter name");
      let inout = false;
      if (this.isKw('inout')) { this.next(); inout = true; }
      const type = this.type();
      let def = null;
      if (this.isOp('=')) { this.next(); def = this.expr(); }
      params.push({ label: a.v, name: pname, inout, type, def, line: a.line, col: a.col });
      if (!this.isOp(')')) this.expectOp(',', "expected ',' separator");
    }
    this.next();
    if (this.isKw('throws')) this.unsupported(this.tok);
    let ret = null;
    if (this.isOp('->')) { this.next(); ret = this.type(); }
    const body = this.block("expected '{' in body of function declaration");
    return { k: 'Func', name, params, ret, body, line: start.line, col: start.col };
  }
  varDecl() {
    const kw = this.next();
    const mut = kw.v === 'var';
    const decls = [];
    do {
      if (decls.length) this.next();
      const start = this.tok;
      let names, tuple = false;
      if (this.isOp('(')) {
        this.next(); tuple = true; names = [];
        while (!this.isOp(')')) { names.push(this.ident('expected pattern').v); if (!this.isOp(')')) this.expectOp(',', "expected ',' separator"); }
        this.next();
      } else names = [this.ident('expected pattern').v];
      let type = null, init = null;
      if (this.isOp(':')) { this.next(); type = this.type(); }
      if (this.isOp('=')) { this.next(); init = this.expr(); }
      if (!init && !type) this.err('type annotation missing in pattern', start);
      decls.push({ names, tuple, type, init, line: start.line, col: start.col });
    } while (this.isOp(','));
    return { k: 'Var', mut, decls, line: kw.line, col: kw.col };
  }
  conds() {
    const list = [];
    do {
      if (list.length) this.next();
      if (this.isKw('let') || this.isKw('var')) {
        const kw = this.next();
        const id = this.ident('expected pattern');
        let e;
        if (this.isOp(':')) { this.next(); this.type(); }
        if (this.isOp('=')) { this.next(); e = this.expr({ noTrail: true }); }
        else e = { k: 'Ident', name: id.v, line: id.line, col: id.col };
        list.push({ bind: id.v, mut: kw.v === 'var', e, line: id.line, col: id.col });
      } else list.push({ e: this.expr({ noTrail: true }) });
    } while (this.isOp(','));
    return list;
  }
  stmt() {
    const k = this.tok;
    if (k.t === 'kw') {
      switch (k.v) {
        case 'let': case 'var': return this.varDecl();
        case 'func': return this.funcDecl();
        case 'if': return this.ifStmt();
        case 'guard': {
          this.next();
          const conds = this.conds();
          if (!this.isKw('else')) this.err("expected 'else' after 'guard' condition");
          this.next();
          return { k: 'Guard', conds, body: this.block("expected '{' after 'else'"), line: k.line, col: k.col };
        }
        case 'while': {
          this.next();
          const conds = this.conds();
          return { k: 'While', conds, body: this.block("expected '{' after 'while' condition"), line: k.line, col: k.col };
        }
        case 'repeat': {
          this.next();
          const body = this.block("expected '{' after 'repeat'");
          if (!this.isKw('while')) this.err("expected 'while' after body of 'repeat' statement");
          this.next();
          return { k: 'Repeat', body, cond: this.expr(), line: k.line, col: k.col };
        }
        case 'for': {
          this.next();
          let pat;
          if (this.isOp('(')) {
            this.next(); pat = [];
            while (!this.isOp(')')) { pat.push(this.ident('expected pattern').v); if (!this.isOp(')')) this.expectOp(',', "expected ',' separator"); }
            this.next();
          } else {
            if (this.isKw('var') || this.isKw('let')) this.err("'var' in a for-in pattern is not supported in the browser preview");
            pat = this.ident('expected pattern').v;
          }
          if (!this.isKw('in')) this.err("expected 'in' after for-each pattern");
          this.next();
          const seq = this.expr({ noTrail: true });
          let where = null;
          if (this.isKw('where')) { this.next(); where = this.expr({ noTrail: true }); }
          return { k: 'For', pat, seq, where, body: this.block("expected '{' to start the body of for-each loop"), line: k.line, col: k.col };
        }
        case 'return': {
          this.next();
          let e = null;
          if (!this.tok.nl && this.tok.t !== 'eof' && !this.isOp('}') && !this.isOp(';')) e = this.expr();
          return { k: 'Return', e, line: k.line, col: k.col };
        }
        case 'break': this.next(); return { k: 'Break', line: k.line, col: k.col };
        case 'continue': this.next(); return { k: 'Continue', line: k.line, col: k.col };
        default: if (UNSUPPORTED_KW[k.v]) this.unsupported(k);
      }
    }
    const e = this.expr();
    if (this.tok.t === 'op' && ASSIGN.includes(this.tok.v)) {
      const op = this.next();
      return { k: 'Assign', op: op.v, target: e, e: this.expr(), line: op.line, col: op.col };
    }
    return { k: 'Expr', e, line: k.line, col: k.col };
  }
  ifStmt() {
    const k = this.next();
    const conds = this.conds();
    const then = this.block("expected '{' after 'if' condition");
    let els = null;
    if (this.isKw('else')) {
      this.next();
      els = this.isKw('if') ? [this.ifStmt()] : this.block("expected '{' or 'if' after 'else'");
    }
    return { k: 'If', conds, then, els, line: k.line, col: k.col };
  }

  expr(o = {}) { return this.ternary(o); }
  ternary(o) {
    const c = this.binary(1, o);
    if (this.isOp('?') && this.tok.sp) {
      const q = this.next();
      const a = this.ternary(o);
      this.expectOp(':', "expected ':' after '? ...' in ternary expression");
      return { k: 'Ternary', c, a, b: this.ternary(o), line: q.line, col: q.col };
    }
    return c;
  }
  binary(min, o) {
    let l = this.unary(o);
    for (;;) {
      const k = this.tok;
      if (k.t !== 'op') break;
      const p = PREC[k.v];
      if (!p || p < min) break;
      if (k.v === '...' && this.peek().t === 'op' && [']', ')', ','].includes(this.peek().v)) {
        this.next();
        l = { k: 'Range', lo: l, hi: null, closed: true, line: k.line, col: k.col };
        continue;
      }
      if (k.sp && !k.spAfter && (k.v === '-' || k.v === '..<' || k.v === '...')) break;
      if (!k.sp && k.spAfter && k.v !== '...') this.err(`'${k.v}' is not a postfix unary operator`);
      this.next();
      const r = this.binary(k.v === '??' ? p : p + 1, o);
      l = (k.v === '..<' || k.v === '...')
        ? { k: 'Range', lo: l, hi: r, closed: k.v === '...', line: k.line, col: k.col }
        : { k: 'Bin', op: k.v, l, r, line: k.line, col: k.col };
    }
    return l;
  }
  unary(o) {
    const k = this.tok;
    if (k.t === 'op') {
      if (k.v === '-' || k.v === '!') { this.next(); return { k: 'Un', op: k.v, e: this.unary(o), line: k.line, col: k.col }; }
      if (k.v === '&') { this.next(); return { k: 'InOut', e: this.unary(o), line: k.line, col: k.col }; }
      if (k.v === '..<' || k.v === '...') { this.next(); return { k: 'Range', lo: null, hi: this.unary(o), closed: k.v === '...', line: k.line, col: k.col }; }
    }
    return this.postfix(o);
  }
  postfix(o) {
    let e = this.primary(o);
    for (;;) {
      const k = this.tok;
      if (k.t !== 'op') break;
      if (k.v === '.' || k.v === '?.') {
        this.next();
        const n = this.tok;
        if (n.t !== 'id' && n.t !== 'kw' && n.t !== 'num') this.err("expected member name following '.'");
        this.next();
        e = { k: 'Member', obj: e, name: String(n.v), opt: k.v === '?.', line: n.line, col: n.col };
        continue;
      }
      if (k.v === '(' && !k.nl) {
        this.next();
        e = { k: 'Call', callee: e, args: this.args(')'), line: k.line, col: k.col };
        if (this.isOp('{') && !o.noTrail && !this.tok.nl) e.args.push({ label: null, e: this.closure() });
        continue;
      }
      if (k.v === '[' && !k.nl) {
        this.next();
        e = { k: 'Sub', obj: e, args: this.args(']'), line: k.line, col: k.col };
        continue;
      }
      if (k.v === '!' && !k.sp) { this.next(); e = { k: 'Force', e, line: k.line, col: k.col }; continue; }
      if (k.v === '{' && !o.noTrail && !k.nl && (e.k === 'Member' || e.k === 'Ident')) {
        e = { k: 'Call', callee: e, args: [{ label: null, e: this.closure() }], line: k.line, col: k.col };
        continue;
      }
      break;
    }
    return e;
  }
  args(close) {
    const list = [];
    while (!this.isOp(close)) {
      if (this.tok.t === 'eof') this.err(`expected '${close}' in expression list`);
      let label = null;
      const k = this.tok;
      if ((k.t === 'id' || k.t === 'kw') && this.peek().t === 'op' && this.peek().v === ':') { label = k.v; this.next(); this.next(); }
      list.push({ label, e: this.argExpr() });
      if (!this.isOp(close)) this.expectOp(',', `expected ',' separator`);
    }
    this.next();
    return list;
  }
  argExpr() {
    const k = this.tok, n = this.peek();
    if (k.t === 'op' && ['+', '-', '*', '<', '>', '<=', '>=', '==', '!=', '&&', '||'].includes(k.v) && n.t === 'op' && [')', ','].includes(n.v)) {
      this.next();
      return { k: 'OpRef', op: k.v, line: k.line, col: k.col };
    }
    return this.expr();
  }
  primary(o) {
    const k = this.tok;
    const at = { line: k.line, col: k.col };
    if (k.t === 'num') { this.next(); return { k: 'Num', v: k.v, ...at }; }
    if (k.t === 'str') {
      this.next();
      return { k: 'Str', parts: k.parts.map((p) => (typeof p === 'string' ? p : Parser.sub(p.toks))), ...at };
    }
    if (k.t === 'id') {
      this.next();
      if (['Set', 'Array', 'Dictionary'].includes(k.v) && this.isOp('<') && !this.tok.sp) {
        this.next();
        while (!this.isOp('>')) { this.type(); if (!this.isOp('>')) this.expectOp(',', "expected ',' separator"); }
        this.next();
      }
      return { k: 'Ident', name: k.v, ...at };
    }
    if (k.t === 'kw') {
      if (k.v === 'true' || k.v === 'false') { this.next(); return { k: 'Bool', v: k.v === 'true', ...at }; }
      if (k.v === 'nil') { this.next(); return { k: 'Nil', ...at }; }
      if (UNSUPPORTED_KW[k.v]) this.unsupported(k);
      this.err(`expected expression`);
    }
    if (k.t === 'op') {
      if (k.v === '(') {
        this.next();
        const items = [], labels = [];
        while (!this.isOp(')')) {
          let label = null;
          if (this.tok.t === 'id' && this.peek().t === 'op' && this.peek().v === ':') { label = this.next().v; this.next(); }
          labels.push(label);
          items.push(this.expr());
          if (!this.isOp(')')) this.expectOp(',', "expected ',' separator");
        }
        this.next();
        if (items.length === 1 && !labels[0]) return items[0];
        return { k: 'Tuple', items, labels, ...at };
      }
      if (k.v === '[') return this.bracket();
      if (k.v === '{') return this.closure();
      if (k.v === '.') this.err('implicit member expressions are not supported in the browser preview');
    }
    this.err('expected expression');
  }
  bracket() {
    const at = { line: this.tok.line, col: this.tok.col };
    const save = this.p;
    try {
      const type = this.type();
      if (this.isOp('(') && !this.tok.nl) { this.next(); return { k: 'Ctor', type, args: this.args(')'), ...at }; }
    } catch (e) { if (!(e instanceof CompileError)) throw e; }
    this.p = save;
    this.next();
    if (this.isOp(':')) { this.next(); this.expectOp(']', "expected ']' in container literal expression"); return { k: 'Dict', pairs: [], ...at }; }
    if (this.isOp(']')) { this.next(); return { k: 'Arr', items: [], ...at }; }
    const first = this.expr();
    if (this.isOp(':')) {
      this.next();
      const pairs = [[first, this.expr()]];
      while (this.isOp(',')) {
        this.next();
        if (this.isOp(']')) break;
        const key = this.expr();
        this.expectOp(':', "expected ':' in dictionary literal");
        pairs.push([key, this.expr()]);
      }
      this.expectOp(']', "expected ']' in container literal expression");
      return { k: 'Dict', pairs, ...at };
    }
    const items = [first];
    while (this.isOp(',')) { this.next(); if (this.isOp(']')) break; items.push(this.expr()); }
    this.expectOp(']', "expected ']' in container literal expression");
    return { k: 'Arr', items, ...at };
  }
  closure() {
    const open = this.expectOp('{');
    let params = null;
    const save = this.p;
    try {
      const names = [];
      if (this.isOp('(')) {
        this.next();
        while (!this.isOp(')')) {
          names.push(this.ident().v);
          if (this.isOp(':')) { this.next(); this.type(); }
          if (!this.isOp(')')) this.expectOp(',');
        }
        this.next();
      } else {
        do { if (names.length) this.next(); names.push(this.ident().v); } while (this.isOp(','));
      }
      if (this.isOp('->')) { this.next(); this.type(); }
      if (this.isKw('in')) { this.next(); params = names; } else this.p = save;
    } catch (e) { if (!(e instanceof CompileError)) throw e; this.p = save; }
    const body = [];
    while (!this.isOp('}')) {
      if (this.tok.t === 'eof') this.err("expected '}' at end of closure", this.tok);
      if (this.isOp(';')) { this.next(); continue; }
      body.push(this.stmt());
      this.endStmt();
    }
    this.next();
    return { k: 'Closure', params, body, line: open.line, col: open.col };
  }
  static sub(toks) {
    const p = new Parser(toks);
    if (p.tok.t === 'eof') p.err('expected expression in string interpolation');
    const e = p.expr();
    if (p.tok.t !== 'eof') p.err("expected ')' in expression list");
    return e;
  }
}

// ---------------------------------------------------------------- static checks
const BUILTINS = new Set(['print', 'min', 'max', 'abs', 'swap', 'zip', 'stride', 'Array', 'Set', 'Dictionary',
  'String', 'Int', 'Bool', 'fatalError', 'precondition', 'assert']);
const MUTATING = new Set(['append', 'insert', 'remove', 'removeFirst', 'removeLast', 'removeAll', 'popLast',
  'reverse', 'sort', 'swapAt', 'removeValue', 'formUnion', 'shuffle']);

function rootIdent(n) {
  while (n && (n.k === 'Sub' || n.k === 'Member' || n.k === 'Force')) n = n.obj || n.e;
  return n && n.k === 'Ident' ? n : null;
}
function isFatalCall(e) { return e.k === 'Call' && e.callee.k === 'Ident' && e.callee.name === 'fatalError'; }
function returns(stmts) {
  return stmts.some((s) => s.k === 'Return' || (s.k === 'Expr' && isFatalCall(s.e)) ||
    (s.k === 'If' && s.els && returns(s.then) && returns(s.els)) ||
    (s.k === 'While' && s.conds.length === 1 && s.conds[0].e.k === 'Bool' && s.conds[0].e.v));
}
function exits(stmts) {
  return stmts.some((s) => ['Return', 'Break', 'Continue'].includes(s.k) || (s.k === 'Expr' && isFatalCall(s.e)) ||
    (s.k === 'If' && s.els && exits(s.then) && exits(s.els)));
}

function check(items) {
  const diags = [];
  const E = (message, n) => diags.push({ severity: 'error', message, line: n.line, column: n.col });
  const W = (message, n) => diags.push({ severity: 'warning', message, line: n.line, column: n.col });

  class Scope {
    constructor(parent, extra = {}) {
      this.parent = parent; this.m = new Map();
      this.closure = extra.closure ?? parent?.closure ?? false;
      this.fn = extra.fn ?? parent?.fn ?? null;
      this.loops = extra.loops ?? parent?.loops ?? 0;
      this.global = !parent;
    }
    declare(name, b, node) {
      if (name === '_') return;
      if (this.m.has(name) && !this.m.get(name).hoisted) E(`invalid redeclaration of '${name}'`, node);
      this.m.set(name, { used: false, mutated: false, line: node.line, col: node.col, name, ...b });
    }
    find(name) { for (let s = this; s; s = s.parent) if (s.m.has(name)) return s.m.get(name); return null; }
    close() {
      if (this.global) return;
      for (const b of this.m.values()) {
        if (b.kind === 'var' && !b.used && !b.mutated) W(`variable '${b.name}' was never used; consider replacing with '_' or removing it`, b);
        else if (b.kind === 'var' && !b.used) W(`variable '${b.name}' was written to, but never read`, b);
        else if (b.kind === 'var' && !b.mutated && !b.uninit) W(`variable '${b.name}' was never mutated; consider changing to 'let' constant`, b);
        else if (b.kind === 'loop' && !b.used) W(`immutable value '${b.name}' was never used; consider replacing with '_' or removing it`, b);
        else if (b.kind === 'bind' && !b.used) W(`value '${b.name}' was defined but never used; consider replacing with boolean test`, b);
        else if (b.kind === 'let' && !b.used) W(`initialization of immutable value '${b.name}' was never used; consider replacing with assignment to '_' or removing it`, b);
      }
    }
  }

  function ident(n, s) {
    if (n.name === '_') { E("'_' can only appear in a pattern or on the left side of an assignment", n); return; }
    if (/^\$\d+$/.test(n.name)) {
      if (!s.closure) E(`anonymous closure argument not contained in a closure`, n);
      return;
    }
    const b = s.find(n.name);
    if (b) { b.used = true; return; }
    if (!BUILTINS.has(n.name)) E(`cannot find '${n.name}' in scope`, n);
  }
  function mutate(target, s, how) {
    const r = rootIdent(target);
    if (!r || r.name === '_' || /^\$\d+$/.test(r.name)) return;
    const b = s.find(r.name);
    if (!b) return; // already reported by ident()
    if (!b.mut && !b.uninit) {
      const what = b.kind === 'func' ? 'a function' : `a 'let' constant`;
      const msg = {
        assign: `cannot assign to value: '${r.name}' is ${what}`,
        subscript: `cannot assign through subscript: '${r.name}' is ${what}`,
        method: `cannot use mutating member on immutable value: '${r.name}' is ${what}`,
        inout: `cannot pass immutable value as inout argument: '${r.name}' is ${what}`,
      }[how];
      E(msg, r);
    }
    b.mutated = true;
  }

  function expr(n, s) {
    if (!n) return;
    switch (n.k) {
      case 'Num': case 'Bool': case 'Nil': case 'OpRef': return;
      case 'Str': n.parts.forEach((p) => typeof p !== 'string' && expr(p, s)); return;
      case 'Ident': ident(n, s); return;
      case 'Arr': n.items.forEach((x) => expr(x, s)); return;
      case 'Dict': n.pairs.forEach(([a, b]) => { expr(a, s); expr(b, s); }); return;
      case 'Tuple': n.items.forEach((x) => expr(x, s)); return;
      case 'Un': expr(n.e, s); return;
      case 'Bin': expr(n.l, s); expr(n.r, s); return;
      case 'Ternary': expr(n.c, s); expr(n.a, s); expr(n.b, s); return;
      case 'Range': expr(n.lo, s); expr(n.hi, s); return;
      case 'Member': expr(n.obj, s); return;
      case 'Sub': expr(n.obj, s); n.args.forEach((a) => expr(a.e, s)); return;
      case 'Force': expr(n.e, s); return;
      case 'Ctor': n.args.forEach((a) => expr(a.e, s)); return;
      case 'InOut': E("'&' may only be used to pass an argument to inout parameter", n); return;
      case 'Closure': {
        const cs = new Scope(s, { closure: true, fn: { closure: true }, loops: 0 });
        for (const p of n.params || []) cs.declare(p, { kind: 'param', mut: true }, n);
        block(n.body, cs, true);
        return;
      }
      case 'Call': {
        const c = n.callee;
        if (c.k === 'Member') {
          expr(c.obj, s);
          if (MUTATING.has(c.name)) mutate(c.obj, s, 'method');
        } else expr(c, s);
        const inouts = [];
        for (const a of n.args) {
          if (a.e.k === 'InOut') { expr(a.e.e, s); mutate(a.e.e, s, 'inout'); inouts.push(a.e.e); }
          else expr(a.e, s);
        }
        if (c.k === 'Ident' && c.name === 'swap' && inouts.length === 2) {
          const [x, y] = inouts.map(rootIdent);
          if (x && y && x.name === y.name && (inouts[0].k === 'Sub' || inouts[1].k === 'Sub')) {
            E(`overlapping accesses to '${x.name}', but modification requires exclusive access; consider calling MutableCollection.swapAt(_:_:)`, inouts[1]);
          }
        }
        return;
      }
    }
  }

  function func(f, s, local) {
    const fs = new Scope(s, { closure: false, fn: f, loops: 0 });
    for (const p of f.params) {
      if (p.def) expr(p.def, s);
      fs.declare(p.name, { kind: 'param', mut: p.inout }, p);
    }
    block(f.body, fs, true);
    const implicit = f.body.length === 1 && f.body[0].k === 'Expr';
    if (f.ret && !implicit && !returns(f.body)) {
      E(`missing return in ${local ? 'local' : 'global'} function expected to return '${f.ret}'`, f.body.close);
    }
  }

  function conds(list, s, bindInto) {
    for (const c of list) {
      expr(c.e, s);
      if (c.bind) bindInto.declare(c.bind, { kind: c.mut ? 'var' : 'bind', mut: c.mut }, c);
    }
  }

  function stmt(n, s) {
    switch (n.k) {
      case 'Var':
        for (const d of n.decls) {
          expr(d.init, s);
          for (const name of d.names) s.declare(name, { kind: n.mut ? 'var' : 'let', mut: n.mut, uninit: !d.init }, d);
        }
        return;
      case 'Func': func(n, s, true); return;
      case 'Expr':
        expr(n.e, s);
        return;
      case 'Assign': {
        expr(n.e, s);
        const t = n.target;
        if (t.k === 'Ident') {
          if (t.name === '_') return;
          const b = s.find(t.name);
          if (n.op !== '=' && b) b.used = true;
          mutate(t, s, 'assign');
          if (b && b.uninit && !b.mut) b.uninit = false;
        } else if (t.k === 'Sub') {
          expr(t, s);
          mutate(t, s, 'subscript');
        } else if (t.k === 'Member') {
          expr(t, s);
          mutate(t, s, 'assign');
        } else E('cannot assign to this expression', n);
        return;
      }
      case 'Return': {
        expr(n.e, s);
        const f = s.fn;
        if (f && !f.closure) {
          if (n.e && !f.ret) E('unexpected non-void return value in void function', n.e);
          if (!n.e && f.ret) E('non-void function should return a value', n);
        }
        return;
      }
      case 'Break': if (!s.loops) E("'break' is only allowed inside a loop, if, do, or switch", n); return;
      case 'Continue': if (!s.loops) E("'continue' is only allowed inside a loop", n); return;
      case 'If': {
        const cs = new Scope(s);
        conds(n.conds, cs, cs);
        block(n.then, cs);
        cs.close();
        if (n.els) block(n.els, s);
        return;
      }
      case 'Guard': {
        for (const c of n.conds) expr(c.e, s);
        block(n.body, s);
        if (!exits(n.body)) E("'guard' body must not fall through, consider using a 'return' or 'throw' to exit the scope", n);
        for (const c of n.conds) if (c.bind) s.declare(c.bind, { kind: c.mut ? 'var' : 'bind', mut: c.mut }, c);
        return;
      }
      case 'While': {
        const cs = new Scope(s, { loops: s.loops + 1 });
        conds(n.conds, cs, cs);
        block(n.body, cs);
        cs.close();
        return;
      }
      case 'Repeat': {
        block(n.body, new Scope(s, { loops: s.loops + 1 }), false, true);
        expr(n.cond, s);
        return;
      }
      case 'For': {
        expr(n.seq, s);
        const fs = new Scope(s, { loops: s.loops + 1 });
        for (const name of [].concat(n.pat)) fs.declare(name, { kind: 'loop', mut: false }, n);
        expr(n.where, fs);
        block(n.body, fs);
        fs.close();
        return;
      }
    }
  }

  function block(stmts, parent, reuse, ownScope) {
    const s = reuse ? parent : new Scope(parent);
    for (const f of stmts) if (f.k === 'Func') s.declare(f.name, { kind: 'func', mut: false, used: true, hoisted: true }, f);
    let dead = false;
    for (const st of stmts) {
      if (dead) { W(`code after '${dead}' will never be executed`, st); dead = false; }
      stmt(st, s);
      if (['Return', 'Break', 'Continue'].includes(st.k)) dead = st.k.toLowerCase();
    }
    if (!reuse || ownScope || parent.fn) s.close();
  }

  const g = new Scope(null);
  for (const it of items) {
    if (it.k === 'Func') g.declare(it.name, { kind: 'func', mut: false, used: true, hoisted: true }, it);
    else for (const d of it.decls) for (const name of d.names) g.declare(name, { kind: it.mut ? 'var' : 'let', mut: it.mut, uninit: !d.init }, d);
  }
  for (const it of items) {
    if (it.k === 'Func') func(it, g, false);
    else for (const d of it.decls) expr(d.init, g);
  }
  return diags;
}

// ---------------------------------------------------------------- values
class Tuple { constructor(items, labels) { this.items = items; this.labels = labels || []; } }
class Range { constructor(lo, hi) { this.lo = lo; this.hi = hi; } } // half-open
class Partial { constructor(lo, hi) { this.lo = lo; this.hi = hi; } }
class SSet { constructor(items = []) { this.m = new Map(); for (const x of items) this.m.set(hkey(x), store(x)); } }
class SDict { constructor() { this.m = new Map(); } } // hkey -> [key, value]
class Fn { constructor(o) { Object.assign(this, o); } }
class Builtin { constructor(name) { this.name = name; } }
const UNINIT = Symbol('uninitialized');
const MAX_ELEMENTS = 1_000_000;

function hkey(v) { return typeof v === 'number' ? 'n' + v : typeof v === 'string' ? 's' + v : 'j' + desc(v, true); }
function store(v) {
  if (Array.isArray(v)) return v.map(store);
  if (v instanceof SSet) { const s = new SSet(); for (const [k, x] of v.m) s.m.set(k, store(x)); return s; }
  if (v instanceof SDict) { const d = new SDict(); for (const [k, [a, b]] of v.m) d.m.set(k, [store(a), store(b)]); return d; }
  if (v instanceof Tuple) return new Tuple(v.items.map(store), v.labels);
  return v;
}
function desc(v, nested) {
  if (v === null) return 'nil';
  if (v === undefined) return '()';
  if (typeof v === 'string') return nested ? JSON.stringify(v) : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return '[' + v.map((x) => desc(x, true)).join(', ') + ']';
  if (v instanceof SSet) return '[' + [...v.m.values()].map((x) => desc(x, true)).join(', ') + ']';
  if (v instanceof SDict) return v.m.size ? '[' + [...v.m.values()].map(([a, b]) => desc(a, true) + ': ' + desc(b, true)).join(', ') + ']' : '[:]';
  if (v instanceof Tuple) return '(' + v.items.map((x, i) => (v.labels[i] ? v.labels[i] + ': ' : '') + desc(x, true)).join(', ') + ')';
  if (v instanceof Range) return `${v.lo}..<${v.hi}`;
  if (v instanceof Fn || v instanceof Builtin) return '(Function)';
  return String(v);
}
function typeName(v) {
  if (v === null) return 'Optional<Int>';
  if (typeof v === 'number') return 'Int';
  if (typeof v === 'string') return 'String';
  if (typeof v === 'boolean') return 'Bool';
  if (Array.isArray(v)) return `[${v.length ? typeName(v[0]) : 'Int'}]`;
  if (v instanceof SSet) return 'Set<Int>';
  if (v instanceof SDict) return '[Int : Int]';
  if (v instanceof Tuple) return '(' + v.items.map(typeName).join(', ') + ')';
  if (v instanceof Range) return 'Range<Int>';
  if (v instanceof Builtin) return v.name + '.Type';
  return '() -> ()';
}
function eq(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Tuple && b instanceof Tuple) return a.items.length === b.items.length && a.items.every((x, i) => eq(x, b.items[i]));
  if (a instanceof SSet && b instanceof SSet) return a.m.size === b.m.size && [...a.m.keys()].every((k) => b.m.has(k));
  if (a instanceof SDict && b instanceof SDict) return a.m.size === b.m.size && [...a.m].every(([k, [, x]]) => b.m.has(k) && eq(x, b.m.get(k)[1]));
  if (a instanceof Range && b instanceof Range) return a.lo === b.lo && a.hi === b.hi;
  return a === b;
}

// ---------------------------------------------------------------- interpreter
class Env {
  constructor(parent) { this.p = parent; this.v = new Map(); }
  def(n, val, mut) { if (n !== '_') this.v.set(n, { val, mut }); }
  find(n) { for (let e = this; e; e = e.p) { const b = e.v.get(n); if (b) return b; } return null; }
}

function createRuntime(limits) {
  const ctx = { out: '', steps: 0, depth: 0 };
  const tick = () => { if (++ctx.steps > limits.steps) throw new StepLimit(); };
  const outBytes = limits.outputBytes || 65536;

  const num = (v, n) => {
    if (typeof v === 'number') return v;
    if (v === null) cerr(`value of optional type 'Int?' must be unwrapped to a value of type 'Int'`, n);
    cerr(`cannot convert value of type '${typeName(v)}' to expected argument type 'Int'`, n);
  };
  const bool = (v, n) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') cerr(`type 'Int' cannot be used as a boolean; test for '!= 0' instead`, n);
    if (v === null) cerr(`optional type 'Bool?' cannot be used as a boolean; test for '!= nil' instead`, n);
    cerr(`cannot convert value of type '${typeName(v)}' to expected condition type 'Bool'`, n);
  };
  const chk = (x, n) => { if (!Number.isSafeInteger(x)) fatal('arithmetic overflow', n); return x; };
  const fn = (v, n) => { if (v instanceof Fn || v instanceof Builtin || (v && v.op)) return v; cerr(`cannot call value of non-function type '${typeName(v)}'`, n); };
  const capped = (len, n) => { if (len > MAX_ELEMENTS) fatal('the browser preview limits arrays to a million elements', n); return len; };

  function seq(v, n) {
    if (Array.isArray(v)) return v;
    if (v instanceof Range) { capped(v.hi - v.lo, n); const a = []; for (let i = v.lo; i < v.hi; i++) a.push(i); return a; }
    if (v instanceof SSet) return [...v.m.values()];
    if (v instanceof SDict) return [...v.m.values()].map(([k, x]) => new Tuple([k, x], ['key', 'value']));
    if (typeof v === 'string') return [...v];
    cerr(`for-in loop requires '${typeName(v)}' to conform to 'Sequence'`, n);
  }
  function* iter(v, n) {
    if (v instanceof Range) { for (let i = v.lo; i < v.hi; i++) yield i; return; }
    yield* seq(v, n).slice();
  }

  function binVals(op, l, r, n) {
    switch (op) {
      case '==': return eq(l, r);
      case '!=': return !eq(l, r);
      case '<': case '>': case '<=': case '>=': {
        if (!((typeof l === 'number' && typeof r === 'number') || (typeof l === 'string' && typeof r === 'string'))) {
          if (l === null || r === null) cerr(`value of optional type 'Int?' must be unwrapped to a value of type 'Int'`, n);
          cerr(`binary operator '${op}' cannot be applied to operands of type '${typeName(l)}' and '${typeName(r)}'`, n);
        }
        return op === '<' ? l < r : op === '>' ? l > r : op === '<=' ? l <= r : l >= r;
      }
      case '+':
        if (typeof l === 'string' && typeof r === 'string') return l + r;
        if (Array.isArray(l) && Array.isArray(r)) { capped(l.length + r.length, n); return [...l, ...r].map(store); }
      // fall through
      case '-': case '*': case '/': case '%': {
        if (typeof l !== 'number' || typeof r !== 'number') {
          if (l === null || r === null) cerr(`value of optional type 'Int?' must be unwrapped to a value of type 'Int'`, n);
          cerr(`binary operator '${op}' cannot be applied to operands of type '${typeName(l)}' and '${typeName(r)}'`, n);
        }
        if (op === '+') return chk(l + r, n);
        if (op === '-') return chk(l - r, n);
        if (op === '*') return chk(l * r, n);
        if (r === 0) fatal(op === '/' ? 'Division by zero' : 'Division by zero in remainder operation', n);
        return op === '/' ? Math.trunc(l / r) : l % r;
      }
      case '&&': return bool(l, n) && bool(r, n);
      case '||': return bool(l, n) || bool(r, n);
    }
    cerr(`unsupported operator '${op}'`, n);
  }

  function callValue(f, vals, n) {
    fn(f, n);
    if (f instanceof Fn) {
      if (!f.closure) return callNamedValues(f, vals, n);
      return invoke(f, vals, n).ret;
    }
    if (f instanceof Builtin) return builtin(f.name, vals.map((v) => ({ label: null, v })), n);
    return binVals(f.op, vals[0], vals[1], n);
  }
  function callNamedValues(f, vals, n) {
    if (vals.length !== f.params.length) cerr(`function '${f.name}' takes ${f.params.length} arguments, not ${vals.length}`, n);
    return invoke(f, vals, n).ret;
  }
  function invoke(f, vals, n) {
    tick();
    if (++ctx.depth > 2000) fatal('stack overflow: too much recursion', n);
    try {
      const env = new Env(f.env);
      if (f.params) {
        if (f.closure && f.params.length !== vals.length) {
          if (f.params.length === 1 && vals.length > 1) vals = [new Tuple(vals)];
          else cerr(`contextual closure type expects ${vals.length} argument${vals.length === 1 ? '' : 's'}, but ${f.params.length} ${f.params.length === 1 ? 'was' : 'were'} used in closure body`, f.node);
        }
        f.params.forEach((p, i) => env.def(p.name, store(vals[i]), p.inout || f.closure));
      } else {
        vals.forEach((v, i) => env.def('$' + i, store(v), true));
      }
      let ret;
      const b = f.body;
      if (b.length === 1 && b[0].k === 'Expr' && (f.closure || f.ret)) ret = evalE(b[0].e, env);
      else {
        try { execBlock(b, env); } catch (x) { if (x instanceof Ret) ret = x.v; else throw x; }
      }
      return { ret, env };
    } finally { ctx.depth--; }
  }
  function callNamed(f, args, n, env) {
    const vals = [], lvs = [];
    let ai = 0;
    for (const p of f.params) {
      const a = args[ai];
      const want = p.label === '_' ? null : p.label;
      if (a && (a.label || null) === want) {
        if (p.inout) {
          if (a.e.k !== 'InOut') cerr(`passing value of type '${p.type}' to an inout parameter requires explicit '&'`, a.e);
          lvs.push([p, a.e.e]);
          vals.push(evalE(a.e.e, env));
        } else {
          if (a.e.k === 'InOut') cerr(`'&' used with non-inout argument of type '${p.type}'`, a.e);
          vals.push(evalE(a.e, env));
        }
        ai++;
      } else if (p.def) vals.push(evalE(p.def, f.env));
      else if (a) {
        cerr(a.label
          ? (want ? `incorrect argument label in call (have '${a.label}:', expected '${want}:')` : `extraneous argument label '${a.label}:' in call`)
          : `missing argument label '${want}:' in call`, a.e);
      } else cerr(`missing argument for parameter ${want ? `'${want}'` : '#' + (vals.length + 1)} in call`, n);
    }
    if (ai < args.length) cerr('extra argument in call', args[ai].e);
    const { ret, env: fe } = invoke(f, vals, n);
    for (const [p, lv] of lvs) setLV(lv, fe.v.get(p.name).val, env);
    return ret;
  }

  function evalArgs(args, env) {
    return args.map((a) => {
      if (a.e.k === 'InOut') cerr("'&' may only be used to pass an argument to inout parameter", a.e);
      return { label: a.label, v: evalE(a.e, env), e: a.e };
    });
  }

  function builtin(name, args, n, env, raw) {
    const labels = args.map((a) => a.label || '_').join(',');
    const v = args.map((a) => a.v);
    const no = () => cerr(`no exact matches in call to global function '${name}'`, n);
    switch (name) {
      case 'print': {
        let sep = ' ', term = '\n';
        const items = [];
        for (const a of args) {
          if (a.label === 'separator') sep = a.v;
          else if (a.label === 'terminator') term = a.v;
          else if (a.label) cerr(`extraneous argument label '${a.label}:' in call`, n);
          else items.push(desc(a.v));
        }
        if (ctx.out.length < outBytes) ctx.out += items.join(sep) + term;
        return undefined;
      }
      case 'min': case 'max': {
        if (v.length < 2 || labels.replace(/_|,/g, '')) no();
        v.forEach((x) => num(x, n));
        return name === 'min' ? Math.min(...v) : Math.max(...v);
      }
      case 'abs': if (labels !== '_') no(); return Math.abs(num(v[0], n));
      case 'zip': {
        if (labels !== '_,_') no();
        const a = seq(v[0], n), b = seq(v[1], n);
        return a.slice(0, Math.min(a.length, b.length)).map((x, i) => new Tuple([store(x), store(b[i])]));
      }
      case 'stride': {
        if (labels !== 'from,to,by' && labels !== 'from,through,by') no();
        const [from, to, by] = v.map((x) => num(x, n));
        if (by === 0) fatal('Stride size must not be zero', n);
        const out = [];
        const through = labels.includes('through');
        for (let i = from; by > 0 ? (through ? i <= to : i < to) : (through ? i >= to : i > to); i += by) { out.push(i); capped(out.length, n); }
        return out;
      }
      case 'Array': {
        if (!args.length) return [];
        if (labels === 'repeating,count') return new Array(capped(num(v[1], n), n)).fill(0).map(() => store(v[0]));
        if (labels === '_') return seq(v[0], n).map(store);
        no(); break;
      }
      case 'Set': {
        if (!args.length) return new SSet();
        if (labels === '_') return new SSet(seq(v[0], n));
        no(); break;
      }
      case 'Dictionary': if (!args.length) return new SDict(); no(); break;
      case 'String': {
        if (labels !== '_') no();
        return Array.isArray(v[0]) && v[0].every((c) => typeof c === 'string') ? v[0].join('') : desc(v[0]);
      }
      case 'Int': {
        if (labels !== '_') no();
        if (typeof v[0] === 'string') return /^[+-]?\d+$/.test(v[0]) ? Number(v[0]) : null;
        return num(v[0], n);
      }
      case 'Bool': no(); break;
      case 'fatalError': fatal(v.length ? String(v[0]) : '', n); break;
      case 'precondition': case 'assert':
        if (!bool(v[0], n)) fatal(`${name === 'assert' ? 'Assertion' : 'Precondition'} failed${v[1] ? ': ' + v[1] : ''}`, n);
        return undefined;
      case 'swap': {
        if (!raw || raw.length !== 2 || raw.some((a) => a.e.k !== 'InOut')) cerr("passing value to an inout parameter requires explicit '&'", n);
        const a = evalE(raw[0].e.e, env), b = evalE(raw[1].e.e, env);
        setLV(raw[0].e.e, b, env); setLV(raw[1].e.e, a, env);
        return undefined;
      }
    }
    cerr(`cannot find '${name}' in scope`, n);
  }

  // Methods and properties ------------------------------------------------
  function property(r, name, n) {
    if (r instanceof Builtin && r.name === 'Int') {
      if (name === 'max') return Number.MAX_SAFE_INTEGER;
      if (name === 'min') return Number.MIN_SAFE_INTEGER;
    }
    if (r instanceof Tuple) {
      const i = /^\d+$/.test(name) ? Number(name) : r.labels.indexOf(name);
      if (i >= 0 && i < r.items.length) return r.items[i];
    }
    if (typeof r === 'number') {
      if (name === 'magnitude') return Math.abs(r);
    }
    if (r instanceof Range) {
      if (name === 'lowerBound') return r.lo;
      if (name === 'upperBound') return r.hi;
    }
    if (r instanceof SDict) {
      if (name === 'keys') return [...r.m.values()].map(([k]) => k);
      if (name === 'values') return [...r.m.values()].map(([, x]) => x);
      if (name === 'count') return r.m.size;
      if (name === 'isEmpty') return r.m.size === 0;
    }
    if (r instanceof SSet || Array.isArray(r) || r instanceof Range || typeof r === 'string') {
      const a = r instanceof Range ? null : seq(r, n);
      const len = a ? a.length : Math.max(0, r.hi - r.lo);
      switch (name) {
        case 'count': return len;
        case 'isEmpty': return len === 0;
        case 'first': return len ? (a ? a[0] : r.lo) : null;
        case 'last': return len ? (a ? a[len - 1] : r.hi - 1) : null;
      }
      if (Array.isArray(r)) {
        if (name === 'indices') return new Range(0, r.length);
        if (name === 'startIndex') return 0;
        if (name === 'endIndex') return r.length;
      }
    }
    if (METHOD_NAMES.has(name)) cerr(`function '${name}' was used as a property; add () to call it`, n);
    cerr(`value of type '${typeName(r)}' has no member '${name}'`, n);
  }

  const METHOD_NAMES = new Set(['append', 'insert', 'remove', 'removeFirst', 'removeLast', 'removeAll', 'popLast',
    'reverse', 'sort', 'swapAt', 'reversed', 'sorted', 'map', 'filter', 'reduce', 'compactMap', 'flatMap', 'forEach',
    'contains', 'allSatisfy', 'first', 'last', 'firstIndex', 'lastIndex', 'min', 'max', 'enumerated', 'prefix',
    'suffix', 'dropFirst', 'dropLast', 'joined', 'isMultiple', 'signum', 'uppercased', 'lowercased', 'hasPrefix',
    'hasSuffix', 'union', 'intersection', 'subtracting', 'removeValue']);

  function method(r, name, args, n) {
    const L = args.map((a) => a.label || '_').join(',');
    const v = args.map((a) => a.v);
    const no = () => {
      if (!METHOD_NAMES.has(name)) cerr(`value of type '${typeName(r)}' has no member '${name}'`, n);
      cerr(`no exact matches in call to instance method '${name}'`, n);
    };
    const call = (f, ...xs) => callValue(f, xs, n);
    const pred = (f, ...xs) => bool(call(f, ...xs), n);
    const idx = (i, len, msg = 'Index out of range') => { num(i, n); if (i < 0 || i >= len) fatal(msg, n); return i; };
    const cmp = (f) => (a, b) => { tick(); return pred(f, a, b) ? -1 : pred(f, b, a) ? 1 : 0; };
    const natural = (a, b) => { const x = binVals('<', a, b, n); return x ? -1 : binVals('<', b, a, n) ? 1 : 0; };

    if (typeof r === 'number') {
      if (name === 'isMultiple' && L === 'of') { const d = num(v[0], n); return d === 0 ? r === 0 : r % d === 0; }
      if (name === 'signum' && L === '') return Math.sign(r);
      no();
    }
    if (typeof r === 'string') {
      if (name === 'uppercased' && L === '') return r.toUpperCase();
      if (name === 'lowercased' && L === '') return r.toLowerCase();
      if (name === 'hasPrefix' && L === '_') return r.startsWith(v[0]);
      if (name === 'hasSuffix' && L === '_') return r.endsWith(v[0]);
      if (name === 'contains' && L === '_' && typeof v[0] === 'string') return r.includes(v[0]);
      if (MUTATING.has(name)) cerr(`'${name}' on String is not supported in the browser preview`, n);
    }
    if (r instanceof SSet) {
      switch (name + '(' + L + ')') {
        case 'insert(_)': { const k = hkey(v[0]); const had = r.m.has(k); if (!had) r.m.set(k, store(v[0])); return new Tuple([!had, v[0]], ['inserted', 'memberAfterInsert']); }
        case 'remove(_)': { const k = hkey(v[0]); const had = r.m.get(k); r.m.delete(k); return had === undefined ? null : had; }
        case 'contains(_)': return r.m.has(hkey(v[0]));
        case 'removeAll()': r.m.clear(); return undefined;
        case 'union(_)': return new SSet([...r.m.values(), ...seq(v[0], n)]);
        case 'intersection(_)': { const o = new SSet(seq(v[0], n)); return new SSet([...r.m.values()].filter((x) => o.m.has(hkey(x)))); }
        case 'subtracting(_)': { const o = new SSet(seq(v[0], n)); return new SSet([...r.m.values()].filter((x) => !o.m.has(hkey(x)))); }
        case 'formUnion(_)': for (const x of seq(v[0], n)) r.m.set(hkey(x), store(x)); return undefined;
      }
      if (MUTATING.has(name)) no();
    }
    if (r instanceof SDict) {
      if (name === 'removeValue' && L === 'forKey') { const k = hkey(v[0]); const had = r.m.get(k); r.m.delete(k); return had ? had[1] : null; }
      if (name === 'removeAll' && L === '') { r.m.clear(); return undefined; }
      if (MUTATING.has(name)) no();
    }
    if (Array.isArray(r)) {
      switch (name + '(' + L + ')') {
        case 'append(_)': capped(r.length + 1, n); r.push(store(v[0])); return undefined;
        case 'append(contentsOf)': { const s = seq(v[0], n); capped(r.length + s.length, n); for (const x of s) r.push(store(x)); return undefined; }
        case 'insert(_,at)': { num(v[1], n); if (v[1] < 0 || v[1] > r.length) fatal('Array index is out of range', n); r.splice(v[1], 0, store(v[0])); return undefined; }
        case 'remove(at)': idx(v[0], r.length); return r.splice(v[0], 1)[0];
        case 'removeFirst()': if (!r.length) fatal("Can't remove first element from an empty collection", n); return r.shift();
        case 'removeLast()': if (!r.length) fatal("Can't remove last element from an empty collection", n); return r.pop();
        case 'removeFirst(_)': num(v[0], n); if (v[0] < 0 || v[0] > r.length) fatal("Can't remove more items from a collection than it contains", n); r.splice(0, v[0]); return undefined;
        case 'removeLast(_)': num(v[0], n); if (v[0] < 0 || v[0] > r.length) fatal("Can't remove more items from a collection than it contains", n); r.splice(r.length - v[0], v[0]); return undefined;
        case 'removeAll()': r.length = 0; return undefined;
        case 'removeAll(where)': { const keep = r.filter((x) => !pred(v[0], x)); r.length = 0; r.push(...keep); return undefined; }
        case 'popLast()': return r.length ? r.pop() : null;
        case 'reverse()': r.reverse(); return undefined;
        case 'sort()': r.sort(natural); return undefined;
        case 'sort(by)': r.sort(cmp(v[0])); return undefined;
        case 'swapAt(_,_)': { idx(v[0], r.length); idx(v[1], r.length); const t = r[v[0]]; r[v[0]] = r[v[1]]; r[v[1]] = t; return undefined; }
      }
      if (MUTATING.has(name) && !(name === 'insert' || name === 'remove')) no();
    }
    if (r instanceof Range && MUTATING.has(name)) cerr(`cannot use mutating member on immutable value of type 'Range<Int>'`, n);
    if (r instanceof Builtin || r instanceof Fn || r instanceof Tuple || typeof r === 'boolean' || r === null || r === undefined) {
      if (r === null) cerr(`value of optional type '${'Optional'}' must be unwrapped to refer to member '${name}'`, n);
      cerr(`value of type '${typeName(r)}' has no member '${name}'`, n);
    }

    const a = seq(r, n);
    switch (name + '(' + L + ')') {
      case 'reversed()': return a.slice().reverse();
      case 'sorted()': return a.slice().sort(natural);
      case 'sorted(by)': return a.slice().sort(cmp(v[0]));
      case 'map(_)': return a.map((x) => store(call(v[0], x)));
      case 'filter(_)': return a.filter((x) => pred(v[0], x));
      case 'compactMap(_)': return a.map((x) => call(v[0], x)).filter((x) => x !== null && x !== undefined);
      case 'flatMap(_)': return a.flatMap((x) => seq(call(v[0], x), n));
      case 'forEach(_)': a.forEach((x) => call(v[0], x)); return undefined;
      case 'reduce(_,_)': return a.reduce((acc, x) => call(v[1], acc, x), v[0]);
      case 'reduce(into,_)': {
        let acc = store(v[0]);
        const f = fn(v[1], n);
        if (!(f instanceof Fn)) cerr('reduce(into:) needs a closure in the browser preview', n);
        for (const x of a) { const { env } = invoke(f, [acc, x], n); acc = env.v.get(f.params ? f.params[0].name : '$0').val; }
        return acc;
      }
      case 'contains(_)': return a.some((x) => eq(x, v[0]));
      case 'contains(where)': return a.some((x) => pred(v[0], x));
      case 'allSatisfy(_)': return a.every((x) => pred(v[0], x));
      case 'count(where)': return a.filter((x) => pred(v[0], x)).length;
      case 'first(where)': { const i = a.findIndex((x) => pred(v[0], x)); return i < 0 ? null : a[i]; }
      case 'last(where)': { for (let i = a.length - 1; i >= 0; i--) if (pred(v[0], a[i])) return a[i]; return null; }
      case 'firstIndex(of)': { const i = a.findIndex((x) => eq(x, v[0])); return i < 0 ? null : i; }
      case 'firstIndex(where)': { const i = a.findIndex((x) => pred(v[0], x)); return i < 0 ? null : i; }
      case 'lastIndex(of)': { for (let i = a.length - 1; i >= 0; i--) if (eq(a[i], v[0])) return i; return null; }
      case 'lastIndex(where)': { for (let i = a.length - 1; i >= 0; i--) if (pred(v[0], a[i])) return i; return null; }
      case 'min()': return a.length ? a.slice().sort(natural)[0] : null;
      case 'max()': return a.length ? a.slice().sort(natural)[a.length - 1] : null;
      case 'min(by)': return a.length ? a.slice().sort(cmp(v[0]))[0] : null;
      case 'max(by)': return a.length ? a.slice().sort(cmp(v[0]))[a.length - 1] : null;
      case 'enumerated()': return a.map((x, i) => new Tuple([i, store(x)], ['offset', 'element']));
      case 'prefix(_)': num(v[0], n); if (v[0] < 0) fatal("Can't take a prefix of negative length from a collection", n); return a.slice(0, v[0]).map(store);
      case 'suffix(_)': num(v[0], n); if (v[0] < 0) fatal("Can't take a suffix of negative length from a collection", n); return a.slice(Math.max(0, a.length - v[0])).map(store);
      case 'dropFirst()': return a.slice(1).map(store);
      case 'dropLast()': return a.slice(0, -1).map(store);
      case 'dropFirst(_)': num(v[0], n); if (v[0] < 0) fatal("Can't drop a negative number of elements from a collection", n); return a.slice(v[0]).map(store);
      case 'dropLast(_)': num(v[0], n); if (v[0] < 0) fatal("Can't drop a negative number of elements from a collection", n); return a.slice(0, Math.max(0, a.length - v[0])).map(store);
      case 'joined()': return a.map((x) => desc(x)).join('');
      case 'joined(separator)': return a.map((x) => desc(x)).join(v[0]);
    }
    no();
  }

  // Subscripts --------------------------------------------------------------
  function bounds(rg, len, n) {
    const lo = rg.lo ?? 0, hi = rg.hi ?? len;
    if (lo < 0 || hi > len || lo > hi) fatal('Array index is out of range', n);
    return [lo, hi];
  }
  function subGet(obj, args, n) {
    if (obj instanceof SDict) {
      const k = hkey(args[0].v);
      const hit = obj.m.get(k);
      if (args.length === 2 && args[1].label === 'default') return hit ? hit[1] : args[1].v;
      if (args.length !== 1 || args[0].label) cerr('no exact matches in call to subscript', n);
      return hit ? hit[1] : null;
    }
    if (args.length !== 1 || args[0].label) cerr('no exact matches in call to subscript', n);
    const i = args[0].v;
    if (typeof obj === 'string') cerr("'subscript(_:)' is unavailable: cannot subscript String with an Int, use a String.Index instead", n);
    if (!Array.isArray(obj)) {
      if (obj === null) cerr(`value of optional type '[Int]?' must be unwrapped to a value of type '[Int]'`, n);
      cerr(`value of type '${typeName(obj)}' has no subscripts`, n);
    }
    if (i instanceof Range || i instanceof Partial) { const [lo, hi] = bounds(i, obj.length, n); return obj.slice(lo, hi); }
    num(i, n);
    if (i < 0 || i >= obj.length) fatal('Index out of range', n);
    return obj[i];
  }

  // Returns the stored container for a mutation target (no copy).
  function ref(node, env) {
    if (node.k === 'Sub') {
      const obj = ref(node.obj, env);
      const args = evalArgs(node.args, env);
      if (obj instanceof SDict && args.length === 2 && args[1].label === 'default') {
        const k = hkey(args[0].v);
        if (!obj.m.has(k)) obj.m.set(k, [store(args[0].v), store(args[1].v)]);
        return obj.m.get(k)[1];
      }
      return subGet(obj, args, node);
    }
    if (node.k === 'Force') { const v = ref(node.e, env); if (v === null) fatal('Unexpectedly found nil while unwrapping an Optional value', node); return v; }
    return evalE(node, env);
  }

  function setLV(node, val, env) {
    if (node.k === 'Ident') {
      if (node.name === '_') return;
      const b = env.find(node.name);
      if (!b) cerr(`cannot find '${node.name}' in scope`, node);
      if (!b.mut && b.val !== UNINIT) cerr(`cannot assign to value: '${node.name}' is a 'let' constant`, node);
      b.val = store(val);
      return;
    }
    if (node.k === 'Sub') {
      const obj = ref(node.obj, env);
      const args = evalArgs(node.args, env);
      if (obj instanceof SDict) {
        const k = hkey(args[0].v);
        if (val === null && args.length === 1) obj.m.delete(k);
        else obj.m.set(k, [store(args[0].v), store(val)]);
        return;
      }
      if (!Array.isArray(obj)) cerr(`value of type '${typeName(obj)}' has no subscripts`, node);
      const i = args[0].v;
      if (i instanceof Range || i instanceof Partial) {
        const [lo, hi] = bounds(i, obj.length, node);
        obj.splice(lo, hi - lo, ...seq(val, node).map(store));
        return;
      }
      num(i, node);
      if (i < 0 || i >= obj.length) fatal('Index out of range', node);
      obj[i] = store(val);
      return;
    }
    if (node.k === 'Member') {
      const obj = ref(node.obj, env);
      if (obj instanceof Tuple) {
        const i = /^\d+$/.test(node.name) ? Number(node.name) : obj.labels.indexOf(node.name);
        if (i >= 0) { obj.items[i] = store(val); return; }
      }
      cerr(`cannot assign to property: '${node.name}' is a get-only property`, node);
    }
    cerr('cannot assign to this expression', node);
  }

  // Expressions --------------------------------------------------------------
  function evalE(e, env) {
    switch (e.k) {
      case 'Num': return e.v;
      case 'Bool': return e.v;
      case 'Nil': return null;
      case 'Str': return e.parts.map((p) => (typeof p === 'string' ? p : desc(evalE(p, env)))).join('');
      case 'Ident': {
        const b = env.find(e.name);
        if (!b) {
          if (BUILTINS.has(e.name)) return new Builtin(e.name);
          cerr(`cannot find '${e.name}' in scope`, e);
        }
        if (b.val === UNINIT) cerr(`${b.mut ? 'variable' : 'constant'} '${e.name}' used before being initialized`, e);
        return b.val;
      }
      case 'Arr': return e.items.map((x) => store(evalE(x, env)));
      case 'Dict': { const d = new SDict(); for (const [k, x] of e.pairs) { const kv = evalE(k, env); d.m.set(hkey(kv), [store(kv), store(evalE(x, env))]); } return d; }
      case 'Tuple': return new Tuple(e.items.map((x) => store(evalE(x, env))), e.labels);
      case 'Closure': return new Fn({ params: e.params && e.params.map((name) => ({ name })), body: e.body, env, closure: true, node: e });
      case 'OpRef': return { op: e.op };
      case 'Un': {
        const v = evalE(e.e, env);
        if (e.op === '-') return chk(-num(v, e.e), e);
        return !bool(v, e.e);
      }
      case 'Bin': {
        if (e.op === '&&') return bool(evalE(e.l, env), e.l) && bool(evalE(e.r, env), e.r);
        if (e.op === '||') return bool(evalE(e.l, env), e.l) || bool(evalE(e.r, env), e.r);
        const l = evalE(e.l, env);
        if (e.op === '??') return l !== null ? l : evalE(e.r, env);
        return binVals(e.op, l, evalE(e.r, env), e);
      }
      case 'Ternary': return bool(evalE(e.c, env), e.c) ? evalE(e.a, env) : evalE(e.b, env);
      case 'Range': {
        const lo = e.lo ? num(evalE(e.lo, env), e.lo) : null;
        let hi = e.hi ? num(evalE(e.hi, env), e.hi) : null;
        if (hi !== null && e.closed) hi += 1;
        if (lo !== null && hi !== null) {
          if (hi < lo) fatal('Range requires lowerBound <= upperBound', e);
          return new Range(lo, hi);
        }
        return new Partial(lo, hi);
      }
      case 'Member': {
        const obj = evalE(e.obj, env);
        if (e.opt && obj === null) return null;
        if (obj === null) cerr(`value of optional type 'Optional' must be unwrapped to refer to member '${e.name}'`, e);
        return property(obj, e.name, e);
      }
      case 'Sub': return subGet(evalE(e.obj, env), evalArgs(e.args, env), e);
      case 'Force': { const v = evalE(e.e, env); if (v === null) fatal('Unexpectedly found nil while unwrapping an Optional value', e); return v; }
      case 'InOut': cerr("'&' may only be used to pass an argument to inout parameter", e); break;
      case 'Ctor': {
        const args = evalArgs(e.args, env);
        const isDict = /^\[[^\[\]]*:/.test(e.type) || /^\[.*\]:/.test(e.type);
        if (isDict) { if (args.length) cerr('no exact matches in call to initializer', e); return new SDict(); }
        return builtin('Array', args, e);
      }
      case 'Call': {
        tick();
        const c = e.callee;
        if (c.k === 'Member') {
          const recv = MUTATING.has(c.name) ? ref(c.obj, env) : evalE(c.obj, env);
          if (c.opt && recv === null) return null;
          if (recv === null) cerr(`value of optional type 'Optional' must be unwrapped to refer to member '${c.name}'`, c);
          if (recv instanceof Builtin) cerr(`type '${recv.name}' has no member '${c.name}'`, c);
          const args = evalArgs(e.args, env);
          return method(recv, c.name, args, c);
        }
        if (c.k === 'Ident') {
          const b = env.find(c.name);
          if (b && b.val instanceof Fn && !b.val.closure) return callNamed(b.val, e.args, e, env);
          if (!b && c.name === 'swap') return builtin('swap', [], e, env, e.args);
          if (!b && BUILTINS.has(c.name)) return builtin(c.name, evalArgs(e.args, env), e, env);
        }
        const f = evalE(c, env);
        const args = evalArgs(e.args, env);
        if (f instanceof Builtin) return builtin(f.name, args, e, env);
        if (args.some((a) => a.label)) cerr(`extraneous argument label '${args.find((a) => a.label).label}:' in call`, e);
        return callValue(f, args.map((a) => a.v), e);
      }
    }
    cerr('unsupported expression', e);
  }

  // Statements ---------------------------------------------------------------
  function conds(list, env) {
    for (const c of list) {
      if (c.bind) {
        const v = evalE(c.e, env);
        if (v === null) return false;
        env.def(c.bind, store(v), c.mut);
      } else if (!bool(evalE(c.e, env), c.e)) return false;
    }
    return true;
  }
  function bindPattern(pat, v, env, n) {
    if (typeof pat === 'string') { env.def(pat, store(v), false); return; }
    if (!(v instanceof Tuple) || v.items.length !== pat.length) cerr(`pattern cannot match values of type '${typeName(v)}'`, n);
    pat.forEach((name, i) => env.def(name, store(v.items[i]), false));
  }
  function loopBody(body, env) {
    try { execBlock(body, env); } catch (x) {
      if (x === BREAK) return 'break';
      if (x === CONT) return 'continue';
      throw x;
    }
    return null;
  }
  function execBlock(stmts, env) {
    for (const s of stmts) if (s.k === 'Func') env.def(s.name, mkFn(s, env), false);
    for (const s of stmts) if (s.k !== 'Func') exec(s, env);
  }
  function mkFn(s, env) { return new Fn({ name: s.name, params: s.params, body: s.body, ret: s.ret, env, closure: false }); }
  function exec(s, env) {
    tick();
    switch (s.k) {
      case 'Var':
        for (const d of s.decls) {
          let v = d.init ? store(evalE(d.init, env)) : UNINIT;
          if (d.type && /^Set</.test(d.type) && Array.isArray(v)) v = new SSet(v);
          if (d.tuple) {
            if (!(v instanceof Tuple) || v.items.length !== d.names.length) cerr(`cannot destructure value of type '${typeName(v)}'`, d);
            d.names.forEach((name, i) => env.def(name, store(v.items[i]), s.mut));
          } else env.def(d.names[0], v, s.mut);
        }
        return;
      case 'Assign': {
        if (s.op === '=') { setLV(s.target, evalE(s.e, env), env); return; }
        const cur = s.target.k === 'Sub' ? ref(s.target, env) : evalE(s.target, env);
        setLV(s.target, binVals(s.op[0], cur, evalE(s.e, env), s), env);
        return;
      }
      case 'Expr': evalE(s.e, env); return;
      case 'Return': throw new Ret(s.e ? evalE(s.e, env) : undefined);
      case 'Break': throw BREAK;
      case 'Continue': throw CONT;
      case 'If': {
        const inner = new Env(env);
        if (conds(s.conds, inner)) execBlock(s.then, inner);
        else if (s.els) execBlock(s.els, new Env(env));
        return;
      }
      case 'Guard': if (!conds(s.conds, env)) { execBlock(s.body, new Env(env)); cerr("'guard' body must not fall through", s); } return;
      case 'While':
        for (;;) {
          tick();
          const inner = new Env(env);
          if (!conds(s.conds, inner)) return;
          if (loopBody(s.body, inner) === 'break') return;
        }
      case 'Repeat':
        do { tick(); if (loopBody(s.body, new Env(env)) === 'break') return; } while (bool(evalE(s.cond, env), s.cond));
        return;
      case 'For': {
        const it = evalE(s.seq, env);
        if (it instanceof Partial) cerr('a partial range cannot be iterated in the browser preview', s.seq);
        for (const item of iter(it, s.seq)) {
          tick();
          const inner = new Env(env);
          bindPattern(s.pat, item, inner, s);
          if (s.where && !bool(evalE(s.where, inner), s.where)) continue;
          if (loopBody(s.body, inner) === 'break') return;
        }
        return;
      }
    }
  }

  return { ctx, evalE, exec, execBlock, mkFn, invoke, store };
}

// ---------------------------------------------------------------- public API
function compile(source) {
  let items;
  try { items = new Parser(lex(source)).program(); }
  catch (e) {
    if (e instanceof CompileError) return { ok: false, diagnostics: [{ severity: 'error', message: e.message, line: e.line, column: e.col }] };
    throw e;
  }
  const diagnostics = check(items);
  const t = items.find((i) => i.k === 'Func' && i.name === 'transform');
  let contract = null;
  if (!t) contract = 'not-found';
  else if (t.params.length !== 1 || t.params[0].label !== '_' || t.params[0].inout || t.params[0].type !== '[Int]' || t.ret !== '[Int]') contract = 'signature';
  const ok = !diagnostics.some((d) => d.severity === 'error') && !contract;
  return { ok, diagnostics, contract, program: items };
}

function run(program, input, limits = {}) {
  const rt = createRuntime({ steps: limits.steps || 3_000_000, outputBytes: limits.outputBytes || 65536 });
  const g = new Env(null);
  const t0 = performance.now();
  const done = (o) => ({ ...o, output: rt.ctx.out, ms: Math.round(performance.now() - t0) });
  try {
    for (const it of program) if (it.k === 'Func') g.def(it.name, rt.mkFn(it, g), false);
    for (const it of program) if (it.k === 'Var') rt.exec(it, g);
    const transform = g.find('transform').val;
    const { ret } = rt.invoke(transform, [input], transform);
    if (!Array.isArray(ret) || !ret.every((x) => typeof x === 'number')) {
      return done({ status: 'crash', actual: null, stderr: `transform(_:) returned ${desc(ret)}, not an [Int]` });
    }
    return done({ status: 'ok', actual: ret, stderr: '' });
  } catch (x) {
    if (x instanceof StepLimit) return done({ status: 'timeout', actual: null, stderr: '' });
    if (x instanceof Fatal) return done({ status: 'crash', actual: null, stderr: `Fatal error: ${x.message}${x.line ? ` (line ${x.line})` : ''}` });
    if (x instanceof CompileError) return done({ status: 'compile', actual: null, diagnostic: { severity: 'error', message: x.message, line: x.line, column: x.col } });
    if (x instanceof RangeError) return done({ status: 'crash', actual: null, stderr: 'Fatal error: stack overflow (too much recursion)' });
    throw x;
  }
}

root.Swiftlet = { compile, run, lex, desc };
})(typeof window !== 'undefined' ? window : globalThis);
