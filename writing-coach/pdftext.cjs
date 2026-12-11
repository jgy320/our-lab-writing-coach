// PDF에서 글만 꺼내기 — Node 내장 zlib만 사용(외부 프로그램·npm 없음)
//   논문 문체를 볼 정도면 충분하게: 띄어쓰기·줄바꿈이 조금 어긋나거나 그림 속 글자가 섞일 수 있다.
//   스캔한 PDF(글자가 그림)나 암호 걸린 PDF는 못 읽는다 → ok:false
'use strict';
const zlib = require('zlib');

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));
const MAX_DEPTH = 40;

// ---- 낱말 읽개(lexer) -----------------------------------------------------------
class Lexer {
  constructor(buf, pos) { this.b = buf; this.p = pos || 0; }
  skipWs() {
    const b = this.b;
    while (this.p < b.length) {
      const c = b[this.p];
      if (WS.has(c)) this.p++;
      else if (c === 0x25) { while (this.p < b.length && b[this.p] !== 0x0a && b[this.p] !== 0x0d) this.p++; }
      else break;
    }
  }
  next() {
    this.skipWs();
    const b = this.b;
    if (this.p >= b.length) return null;
    const c = b[this.p];
    if (c === 0x2f) { // /이름
      const s = ++this.p;
      while (this.p < b.length && !WS.has(b[this.p]) && !DELIM.has(b[this.p])) this.p++;
      return { t: 'name', v: b.toString('latin1', s, this.p).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === 0x28) return { t: 'str', v: this.lit() };
    if (c === 0x3c) {
      if (b[this.p + 1] === 0x3c) { this.p += 2; return { t: '<<' }; }
      return { t: 'str', v: this.hex() };
    }
    if (c === 0x3e) {
      if (b[this.p + 1] === 0x3e) { this.p += 2; return { t: '>>' }; }
      this.p++; return this.next();
    }
    if (c === 0x5b) { this.p++; return { t: '[' }; }
    if (c === 0x5d) { this.p++; return { t: ']' }; }
    if (c === 0x7b || c === 0x7d || c === 0x29) { this.p++; return this.next(); }
    const s = this.p;
    while (this.p < b.length && !WS.has(b[this.p]) && !DELIM.has(b[this.p])) this.p++;
    const w = b.toString('latin1', s, this.p);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { t: 'num', v: parseFloat(w) };
    return { t: 'op', v: w };
  }
  lit() {
    const b = this.b;
    const out = [];
    let depth = 1;
    this.p++;
    while (this.p < b.length) {
      const c = b[this.p++];
      if (c === 0x5c) {
        const d = b[this.p++];
        if (d === 0x6e) out.push(10); else if (d === 0x72) out.push(13); else if (d === 0x74) out.push(9);
        else if (d === 0x62) out.push(8); else if (d === 0x66) out.push(12);
        else if (d === 0x0d) { if (b[this.p] === 0x0a) this.p++; }
        else if (d === 0x0a) { /* 줄 이음 */ }
        else if (d >= 0x30 && d <= 0x37) {
          let v = d - 0x30;
          for (let k = 0; k < 2 && b[this.p] >= 0x30 && b[this.p] <= 0x37; k++) v = v * 8 + (b[this.p++] - 0x30);
          out.push(v & 0xff);
        } else if (d !== undefined) out.push(d);
      } else if (c === 0x28) { depth++; out.push(c); }
      else if (c === 0x29) { if (--depth === 0) break; out.push(c); }
      else out.push(c);
    }
    return Buffer.from(out);
  }
  hex() {
    const b = this.b;
    let s = '';
    this.p++;
    while (this.p < b.length && b[this.p] !== 0x3e) { const ch = b[this.p++]; if (!WS.has(ch)) s += String.fromCharCode(ch); }
    this.p++;
    if (s.length % 2) s += '0';
    return Buffer.from(s.replace(/[^0-9a-fA-F]/g, '0'), 'hex');
  }
}

// 값: 사전→{}, 배열→[], 참조→{ref:n}, 이름→'/X', 문자열→Buffer, 숫자→number
function value(lx, tk) {
  if (!tk) return null;
  if (tk.t === '<<') {
    const d = {};
    for (let k = lx.next(); k && k.t !== '>>'; k = lx.next()) {
      if (k.t === 'name') d[k.v] = value(lx, lx.next());
    }
    return d;
  }
  if (tk.t === '[') {
    const a = [];
    for (let t = lx.next(); t && t.t !== ']'; t = lx.next()) a.push(value(lx, t));
    return a;
  }
  if (tk.t === 'num') {
    const save = lx.p;
    const t2 = lx.next();
    if (t2 && t2.t === 'num') {
      const t3 = lx.next();
      if (t3 && t3.t === 'op' && t3.v === 'R') return { ref: tk.v };
    }
    lx.p = save;
    return tk.v;
  }
  if (tk.t === 'name') return '/' + tk.v;
  return tk.v;
}

function inflate(b) {
  try { return zlib.inflateSync(b); } catch (_) { /* 다음 방법 */ }
  try { return zlib.inflateSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch (_) { return null; }
}

// ---- 파일 전체의 객체 읽기 ----------------------------------------------------
function loadObjects(buf) {
  const s = buf.toString('latin1'); // 바이트와 글자 위치가 1:1
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const lx = new Lexer(buf, re.lastIndex);
    let v;
    try { v = value(lx, lx.next()); } catch (_) { continue; }
    let raw = null;
    lx.skipWs();
    if (s.startsWith('stream', lx.p)) {
      let st = lx.p + 6;
      if (s[st] === '\r') st++;
      if (s[st] === '\n') st++;
      const len = v && typeof v.Length === 'number' ? v.Length : -1;
      let end;
      if (len >= 0 && /^\s*endstream/.test(s.substr(st + len, 24))) end = st + len;
      else {
        end = s.indexOf('endstream', st);
        if (end < 0) end = s.length;
        while (end > st && (s[end - 1] === '\n' || s[end - 1] === '\r')) end--;
      }
      raw = buf.subarray(st, end);
      re.lastIndex = end;
    }
    objs.set(+m[1], { v, raw });
  }
  // 객체 묶음(ObjStm) 풀기
  for (const o of [...objs.values()]) {
    if (!o.v || o.v.Type !== '/ObjStm' || !o.raw) continue;
    const d = decode(o);
    if (!d) continue;
    const lx = new Lexer(d, 0);
    const pairs = [];
    for (let i = 0; i < (o.v.N || 0); i++) {
      const a = lx.next(); const b = lx.next();
      if (!a || !b) break;
      pairs.push([a.v, b.v]);
    }
    for (const [num, off] of pairs) {
      if (objs.has(num)) continue;
      try { const l2 = new Lexer(d, (o.v.First || 0) + off); objs.set(num, { v: value(l2, l2.next()), raw: null }); } catch (_) { /* 건너뜀 */ }
    }
  }
  return objs;
}

function decode(o) {
  if (!o || !o.raw) return null;
  if (o.dec !== undefined) return o.dec;
  const f = o.v && o.v.Filter;
  const filters = Array.isArray(f) ? f : f ? [f] : [];
  let data = o.raw;
  for (const fl of filters) {
    if (fl === '/FlateDecode' || fl === '/Fl') { data = inflate(data); if (!data) break; }
    else { data = null; break; } // 글자 스트림에는 거의 안 쓰는 방식
  }
  o.dec = data;
  return data;
}

// ---- 글꼴: 코드 → 유니코드 -----------------------------------------------------
function utf16(h) {
  if (h.length <= 2) return String.fromCharCode(parseInt(h || '0', 16));
  if (h.length % 4) h = h.padStart(Math.ceil(h.length / 4) * 4, '0');
  let s = '';
  for (let i = 0; i < h.length; i += 4) s += String.fromCharCode(parseInt(h.substr(i, 4), 16));
  return s;
}
function parseCMap(t, width) {
  const map = new Map();
  const cs = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(t);
  if (cs) width = Math.max(1, Math.round(cs[1].length / 2));
  for (const blk of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), utf16(m[2]));
  }
  for (const blk of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]*)>|\[([^\]]*)\])/g;
    let m;
    while ((m = re.exec(blk[1]))) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (!(hi >= lo) || hi - lo > 65535) continue;
      if (m[3] != null) {
        const base = utf16(m[3]);
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      } else {
        const arr = [...m[4].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16(x[1]));
        for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, arr[c - lo]);
      }
    }
  }
  return { map, width };
}
// WinAnsi 0x80~0x9F 중 논문에 자주 나오는 것
const WIN = { 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x85: '…' };

function decodeStr(bytes, fi) {
  if (!Buffer.isBuffer(bytes)) return '';
  const w = fi ? fi.width : 1;
  let out = '';
  for (let i = 0; i + w <= bytes.length; i += w) {
    let code = 0;
    for (let k = 0; k < w; k++) code = code * 256 + bytes[i + k];
    if (fi && fi.map && fi.map.has(code)) out += fi.map.get(code);
    else if (!(fi && fi.type0) && w === 1) out += WIN[code] || (code >= 32 ? String.fromCharCode(code) : '');
  }
  return out;
}

// ---- 본문 읽기 ----------------------------------------------------------------
function pdfToText(buf) {
  if (!Buffer.isBuffer(buf) || buf.toString('latin1', 0, 5) !== '%PDF-') return { ok: false, pages: [], reason: 'PDF가 아님' };
  const objs = loadObjects(buf);
  const R = (v) => (v && typeof v === 'object' && v.ref != null ? (objs.get(v.ref) || {}).v : v);
  const O = (v) => (v && typeof v === 'object' && v.ref != null ? objs.get(v.ref) : null);
  if ([...objs.values()].some((o) => o.v && o.v.Encrypt)) return { ok: false, pages: [], pageCount: 0, reason: '암호 걸린 PDF' };

  // 쪽 순서: Catalog → Pages 나무
  let catalog = null;
  for (const o of objs.values()) if (o.v && o.v.Type === '/Catalog') catalog = o.v;
  const pages = [];
  const walk = (node, res, depth) => {
    if (!node || depth > MAX_DEPTH) return;
    const r = node.Resources !== undefined ? node.Resources : res;
    const kids = R(node.Kids);
    if (Array.isArray(kids)) for (const k of kids) walk(R(k), r, depth + 1);
    else pages.push({ node, res: r });
  };
  if (catalog) walk(R(catalog.Pages), null, 0);
  if (!pages.length) {
    for (const [, o] of [...objs.entries()].sort((a, b) => a[0] - b[0])) if (o.v && o.v.Type === '/Page') pages.push({ node: o.v, res: o.v.Resources });
  }

  // 글꼴: 코드→유니코드 표 + 글자 폭(띄어쓰기 판단에 씀)
  const fontCache = new Map();
  const fontOf = (ref) => {
    const key = ref && ref.ref;
    if (key != null && fontCache.has(key)) return fontCache.get(key);
    const fd = R(ref) || {};
    const type0 = fd.Subtype === '/Type0';
    let info = { map: null, width: type0 ? 2 : 1, type0, w: new Map(), dw: 500 };
    const tu = O(fd.ToUnicode);
    const d = tu && decode(tu);
    if (d) info = { ...info, ...parseCMap(d.toString('latin1'), info.width) };
    if (type0) {
      const desc = R((R(fd.DescendantFonts) || [])[0]) || {};
      info.dw = typeof R(desc.DW) === 'number' ? R(desc.DW) : 1000;
      const W = R(desc.W) || [];
      for (let i = 0; i < W.length;) {
        const c0 = R(W[i]);
        const nx = R(W[i + 1]);
        if (Array.isArray(nx)) { nx.forEach((w, k) => info.w.set(c0 + k, R(w))); i += 2; }
        else { const wv = R(W[i + 2]); for (let c = c0; c <= nx && c - c0 < 65536; c++) info.w.set(c, wv); i += 3; }
      }
    } else {
      const fc = R(fd.FirstChar) || 0;
      (R(fd.Widths) || []).forEach((w, k) => info.w.set(fc + k, R(w)));
      const mw = R((R(fd.FontDescriptor) || {}).MissingWidth);
      if (info.w.size) info.dw = typeof mw === 'number' && mw > 0 ? mw : 500;
    }
    if (key != null) fontCache.set(key, info);
    return info;
  };

  // 2차원 변환 행렬 곱 [a b c d e f]
  const mul = (m, n) => [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
  const I = [1, 0, 0, 1, 0, 0];
  const num = (v, d) => (typeof v === 'number' ? v : d);

  // 내용 스트림 하나 해석. 글자의 실제 위치로 띄어쓰기·줄바꿈을 정한다(글자마다 따로 놓는 PDF도 붙여 읽게)
  const run = (content, res, ctm0, depth, out) => {
    if (!content || depth > 6) return;
    const resources = R(res) || {};
    const fonts = R(resources.Font) || {};
    const xobjs = R(resources.XObject) || {};
    const lx = new Lexer(content, 0);
    const ops = [];
    const stack = [];
    let ctm = ctm0.slice();
    let tm = I.slice();
    let tlm = I.slice();
    let font = null;
    let fs = 10; let tc = 0; let tw = 0; let th = 1; let tl = 0;
    const nl = () => { if (out.s && !out.s.endsWith('\n')) out.s += '\n'; };
    const sp = () => { if (out.s && !/\s$/.test(out.s)) out.s += ' '; };
    const show = (bytes) => {
      if (!Buffer.isBuffer(bytes) || !bytes.length) return;
      const m = mul(tm, ctm);
      const x = m[4]; const y = m[5];
      const size = Math.max(0.1, fs * Math.hypot(m[0], m[1]));
      if (out.pen) {
        const dy = Math.abs(y - out.pen.y);
        const gap = x - out.pen.x;
        if (dy > 0.6 * size) nl();
        else if (gap > 0.15 * size || gap < -1.5 * size) sp();
      }
      out.s += decodeStr(bytes, font);
      // 글자 폭만큼 앞으로
      const w = font ? font.width : 1;
      let adv = 0;
      for (let i = 0; i + w <= bytes.length; i += w) {
        let code = 0;
        for (let k = 0; k < w; k++) code = code * 256 + bytes[i + k];
        const gw = font && font.w.has(code) ? font.w.get(code) : font ? font.dw : 500;
        adv += (gw / 1000) * fs + tc + (w === 1 && code === 32 ? tw : 0);
      }
      tm = mul([1, 0, 0, 1, adv * th, 0], tm);
      const e = mul(tm, ctm);
      out.pen = { x: e[4], y: e[5] };
    };
    const td = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm.slice(); };
    for (let tk = lx.next(); tk; tk = lx.next()) {
      if (tk.t !== 'op') {
        ops.push(tk.t === '[' || tk.t === '<<' ? value(lx, tk) : tk.t === 'name' ? '/' + tk.v : tk.v);
        if (ops.length > 64) ops.shift();
        continue;
      }
      const a = ops;
      const L = (k) => a[a.length - k];
      switch (tk.v) {
        case 'q': stack.push(ctm.slice()); break;
        case 'Q': ctm = stack.pop() || ctm; break;
        case 'cm': if (a.length >= 6) ctm = mul(a.slice(-6).map((v) => num(v, 0)), ctm); break;
        case 'BT': tm = I.slice(); tlm = I.slice(); break;
        case 'Tf': font = fontOf(fonts[String(L(2) || '').slice(1)]); fs = num(L(1), fs); break;
        case 'Tc': tc = num(L(1), 0); break;
        case 'Tw': tw = num(L(1), 0); break;
        case 'Tz': th = num(L(1), 100) / 100; break;
        case 'TL': tl = num(L(1), 0); break;
        case 'Td': td(num(L(2), 0), num(L(1), 0)); break;
        case 'TD': tl = -num(L(1), 0); td(num(L(2), 0), num(L(1), 0)); break;
        case 'Tm': if (a.length >= 6) { tlm = a.slice(-6).map((v) => num(v, 0)); tm = tlm.slice(); } break;
        case 'T*': td(0, -tl); break;
        case 'Tj': show(L(1)); break;
        case "'": td(0, -tl); show(L(1)); break;
        case '"': tw = num(L(3), tw); tc = num(L(2), tc); td(0, -tl); show(L(1)); break;
        case 'TJ':
          for (const x of Array.isArray(L(1)) ? L(1) : []) {
            if (Buffer.isBuffer(x)) show(x);
            else if (typeof x === 'number') tm = mul([1, 0, 0, 1, (-x / 1000) * fs * th, 0], tm);
          }
          break;
        case 'Do': {
          const xo = O(xobjs[String(L(1) || '').slice(1)]);
          if (xo && xo.v && xo.v.Subtype === '/Form') {
            const fm = R(xo.v.Matrix);
            const m2 = Array.isArray(fm) && fm.length === 6 ? mul(fm.map((v) => num(R(v), 0)), ctm) : ctm;
            run(decode(xo), xo.v.Resources || res, m2, depth + 1, out);
          }
          break;
        }
        case 'BI': { // 인라인 그림: EI까지 건너뜀
          const s = content.toString('latin1');
          const e = s.indexOf('EI', s.indexOf('ID', lx.p));
          lx.p = e < 0 ? content.length : e + 2;
          break;
        }
        default: break;
      }
      ops.length = 0;
    }
  };

  const texts = [];
  for (const pg of pages) {
    const c = R(pg.node.Contents);
    const list = Array.isArray(c) ? c : pg.node.Contents ? [pg.node.Contents] : [];
    const parts = list.map((x) => decode(O(x))).filter(Boolean);
    const out = { s: '', pen: null };
    try { run(Buffer.concat(parts.flatMap((p) => [p, Buffer.from('\n')])), pg.res, I, 0, out); } catch (_) { /* 이 쪽은 건너뜀 */ }
    texts.push(out.s.normalize('NFKC').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim());
  }
  const all = texts.join('\n');
  const nonSpace = (all.match(/\S/g) || []).length;
  const letters = (all.match(/[A-Za-z]/g) || []).length;
  const hangul = (all.match(/[가-힣]/g) || []).length;
  const common = (all.match(/\b(the|and|of|was|were|is|in|to|with|for)\b/gi) || []).length;
  const ok = nonSpace > 800 && (letters + hangul) / nonSpace > 0.55 && (common > 40 || hangul > 400);
  return { ok, pages: texts, pageCount: pages.length, reason: ok ? '' : '글자를 거의 못 꺼냄(스캔본이거나 특수 글꼴)' };
}

module.exports = { pdfToText };
