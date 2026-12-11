// 우리 연구실 — 올린 논문·첨삭본 보관, 연구실 기준(guide.md) 저장, Word 첨삭본(.docx)을 글로 옮기기
//   LAB_DIR/papers/   올린 파일(.pdf .docx .txt .md)
//   LAB_DIR/_text/    .docx를 글로 옮긴 것(기준 만들 때마다 새로 만듦)
//   LAB_DIR/guide.md  연구실 기준(사용자가 고칠 수 있음)
//   LAB_DIR/state.json {enabled, builtAt, builtFrom, papersRead, kinds, lastError}
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const cfg = require('../shared/config.cjs');
const { pdfToText } = require('./pdftext.cjs');

const EXTS = ['.pdf', '.docx', '.txt', '.md'];
const MAX_FILES = 6;                 // 한 번에 읽힐 파일 수(많으면 기준 만들기가 너무 길어짐)
const MAX_BYTES = 40 * 1024 * 1024;  // 파일 하나 최대 크기
const GUIDE_MAX = 6000;              // 채점 프롬프트에 넣는 기준 최대 글자 수
const PDF_TEXT_MAX = 50000;          // PDF에서 꺼낸 글은 파일당 이만큼만(참고문헌 앞까지)
const PDF_DIRECT_PAGES = 10;         // 글을 못 꺼낸 PDF는 이 쪽수 이하일 때만 Claude가 PDF를 직접 읽음

const dirs = () => ({
  root: cfg.LAB_DIR,
  papers: path.join(cfg.LAB_DIR, 'papers'),
  text: path.join(cfg.LAB_DIR, '_text'),
  guide: path.join(cfg.LAB_DIR, 'guide.md'),
  state: path.join(cfg.LAB_DIR, 'state.json'),
});

// 연구실 폴더 만들기. 안에 '*'만 적힌 .gitignore를 두어 폴더째 git(저장소)에 올라가지 않게 한다
function makeRoot() {
  fs.mkdirSync(dirs().root, { recursive: true });
  const gi = path.join(dirs().root, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# 우리 연구실 자료(올린 논문·첨삭본·기준)는 개인 자료라 저장소에 올리지 않는다\n*\n', 'utf-8');
}

function readState() {
  try { return JSON.parse(fs.readFileSync(dirs().state, 'utf-8')); } catch (_) { return {}; }
}
function saveState(patch) {
  const s = { ...readState(), ...patch };
  makeRoot();
  fs.writeFileSync(dirs().state, JSON.stringify(s, null, 2), 'utf-8');
  return s;
}
function readGuide() {
  try { return fs.readFileSync(dirs().guide, 'utf-8'); } catch (_) { return ''; }
}
function writeGuide(text) {
  makeRoot();
  fs.writeFileSync(dirs().guide, String(text || '').replace(/\r\n/g, '\n'), 'utf-8');
}

// 파일 이름 정리: 폴더 경로·금지 문자 제거, 확장자 확인. 안 되면 null
//   raw는 이미 풀어 둔 이름(업로드 헤더는 server.cjs가 한 번만 푼다). 여기서 또 풀면 이름의 '%20' 같은 글자가 바뀌어 지우기·종류 바꾸기가 안 됨
function safeName(raw) {
  let n = String(raw || '').normalize('NFC'); // Mac 브라우저는 한글 이름을 자모로 풀어(NFD) 보내기도 함
  n = n.split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_').trim().replace(/^\.+/, '');
  const ext = path.extname(n).toLowerCase();
  if (!EXTS.includes(ext)) return null;
  let base = n.slice(0, n.length - ext.length).trim() || 'file';
  if (base.length > 140) base = base.slice(0, 140).trim() || 'file'; // 자른 끝이 공백이면 다시 정리할 때 이름이 달라져 지울 수 없게 됨
  return base + ext;
}
// 이름에 첨삭·교정이 들어가면 첨삭본으로 짐작(화면에서 바꿀 수 있음)
const guessKind = (name) => (/첨삭|교정|수정|코멘트|edit|revis|track|comment/i.test(name) ? 'edit' : 'paper');

function listFiles() {
  const d = dirs().papers;
  let names = [];
  try { names = fs.readdirSync(d); } catch (_) { return []; }
  const s = readState();
  const kinds = s.kinds || {};
  const notes = s.notes || {};
  return names
    .filter((n) => EXTS.includes(path.extname(n).toLowerCase()))
    .map((n) => {
      const st = fs.statSync(path.join(d, n));
      return st.isFile() ? { name: n, size: st.size, mtime: st.mtimeMs, kind: kinds[n] || guessKind(n), note: notes[n] || '' } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.mtime - b.mtime);
}

// PDF를 어떻게 읽힐지: 글을 꺼낼 수 있으면 text, 아니면 쪽수가 적을 때만 Claude가 직접(direct), 그것도 안 되면 fail
function pdfPlan(buf) {
  let r;
  try { r = pdfToText(buf); } catch (e) { r = { ok: false, pages: [], pageCount: 0, reason: e.message }; }
  if (r.ok) return { how: 'text', r };
  const small = r.pageCount > 0 && r.pageCount <= PDF_DIRECT_PAGES;
  return { how: small ? 'direct' : 'fail', r };
}
function pdfNote(plan) {
  if (plan.how === 'text') return '';
  if (plan.how === 'direct') return `글자를 꺼내지 못해 Claude가 PDF를 직접 읽어요(${plan.r.reason || '스캔본?'})`;
  return `읽기 어려운 PDF예요 — ${plan.r.reason || '스캔본?'}, ${plan.r.pageCount || '?'}쪽. Word나 글자가 있는 PDF로 올려 주세요`;
}
function pdfTextBody(r) {
  let body = r.pages.map((t, i) => `=== ${i + 1}쪽 ===\n${t}`).join('\n\n');
  // 참고문헌 뒤는 문체와 상관없어 자름(본문 30%가 지난 뒤 나오는 제목 줄만)
  const re = /\n(?:References|REFERENCES|Bibliography|참고\s?문헌)\s*\n/g;
  let m;
  while ((m = re.exec(body))) { if (m.index > body.length * 0.3) { body = body.slice(0, m.index) + '\n\n(참고문헌 생략)'; break; } }
  if (body.length > PDF_TEXT_MAX) body = body.slice(0, PDF_TEXT_MAX) + '\n\n(뒷부분 생략)';
  return '(PDF에서 글만 꺼낸 것 — 띄어쓰기·줄바꿈이 조금 어긋나거나 그림·표 글자가 섞일 수 있음)\n\n' + body;
}

function saveUpload(rawName, buf) {
  const name = safeName(rawName);
  if (!name) return { error: `올릴 수 있는 파일은 ${EXTS.join(' ')} 입니다.` };
  if (!buf || !buf.length) return { error: '빈 파일입니다.' };
  if (buf.length > MAX_BYTES) return { error: '파일이 너무 큽니다(40MB까지).' };
  const files = listFiles();
  if (!files.some((f) => f.name === name) && files.length >= MAX_FILES) {
    return { error: `파일은 ${MAX_FILES}개까지 올릴 수 있어요. 하나를 지운 뒤 올려 주세요.` };
  }
  const ext = path.extname(name).toLowerCase();
  if (ext === '.docx') {
    try { docxToText(buf); } catch (e) { return { error: 'Word 파일을 읽지 못했습니다: ' + e.message }; }
  }
  let note = '';
  if (ext === '.pdf') {
    if (buf.toString('latin1', 0, 5) !== '%PDF-') return { error: 'PDF 파일이 아닙니다.' };
    note = pdfNote(pdfPlan(buf));
  }
  makeRoot();
  fs.mkdirSync(dirs().papers, { recursive: true });
  fs.writeFileSync(path.join(dirs().papers, name), buf);
  const s = readState();
  const kinds = s.kinds || {};
  saveState({
    kinds: kinds[name] ? kinds : { ...kinds, [name]: guessKind(name) },
    notes: { ...(s.notes || {}), [name]: note },
  });
  return { ok: true, name };
}

function removeFile(rawName) {
  const name = safeName(rawName);
  if (!name) return { error: '파일 이름이 올바르지 않습니다.' };
  const fp = path.join(dirs().papers, name);
  if (!fs.existsSync(fp)) return { error: '그 파일이 없습니다.' };
  fs.unlinkSync(fp);
  const s = readState();
  const kinds = { ...(s.kinds || {}) };
  const notes = { ...(s.notes || {}) };
  delete kinds[name];
  delete notes[name];
  saveState({ kinds, notes });
  return { ok: true };
}

function setKind(rawName, kind) {
  const name = safeName(rawName);
  if (!name || !fs.existsSync(path.join(dirs().papers, name))) return { error: '그 파일이 없습니다.' };
  if (kind !== 'paper' && kind !== 'edit') return { error: '종류는 paper 또는 edit 입니다.' };
  saveState({ kinds: { ...(readState().kinds || {}), [name]: kind } });
  return { ok: true };
}

// 화면에 보낼 현재 상태
function info(building) {
  const s = readState();
  const files = listFiles();
  const guide = readGuide();
  const built = Array.isArray(s.builtFrom) ? s.builtFrom : [];
  const cur = files.map((f) => f.name);
  const builtMs = s.builtAt ? Date.parse(s.builtAt) : 0;
  // 기준을 만든 뒤 파일이 더해졌거나 빠졌거나 같은 이름으로 다시 올라왔으면 '바뀜'
  const changed = built.length > 0 &&
    (cur.length !== built.length || cur.some((n) => !built.includes(n)) || files.some((f) => f.mtime > builtMs));
  return {
    files: files.map(({ name, size, kind, note }) => ({ name, size, kind, note })),
    maxFiles: MAX_FILES,
    guide,
    enabled: !!s.enabled && guide.trim().length > 0,
    builtAt: s.builtAt || null,
    builtFrom: built,
    papersRead: Array.isArray(s.papersRead) ? s.papersRead : [],
    changed,
    building: !!building,
    lastError: s.lastError || null,
  };
}

// 채점에 넣을 기준(켜져 있을 때만)
function guideForGrade() {
  const s = readState();
  if (!s.enabled) return '';
  const g = readGuide().trim();
  return g ? g.slice(0, GUIDE_MAX) : '';
}

// 기준 만들기 전: Word·PDF는 글로 옮겨 _text/에 두고, Claude가 읽을 경로 목록을 돌려줌
//   how: 'docx' | 'pdftext' | 'pdfdirect'(글을 못 꺼낸 짧은 PDF) | 'plain'. 읽을 수 없는 PDF는 뺀다(skipped)
function prepareForBuild() {
  const files = listFiles();
  const out = [];
  const skipped = [];
  fs.rmSync(dirs().text, { recursive: true, force: true });
  const toText = (name, body) => {
    fs.mkdirSync(dirs().text, { recursive: true });
    const tp = path.join(dirs().text, name + '.txt');
    fs.writeFileSync(tp, body, 'utf-8');
    return tp;
  };
  for (const f of files) {
    const abs = path.join(dirs().papers, f.name);
    const ext = path.extname(f.name).toLowerCase();
    if (ext === '.docx') {
      out.push({ file: f.name, path: toText(f.name, docxToText(fs.readFileSync(abs))), kind: f.kind, how: 'docx' });
    } else if (ext === '.pdf') {
      const plan = pdfPlan(fs.readFileSync(abs));
      if (plan.how === 'text') out.push({ file: f.name, path: toText(f.name, pdfTextBody(plan.r)), kind: f.kind, how: 'pdftext' });
      else if (plan.how === 'direct') out.push({ file: f.name, path: abs, kind: f.kind, how: 'pdfdirect' });
      else skipped.push(f.name);
    } else {
      out.push({ file: f.name, path: abs, kind: f.kind, how: 'plain' });
    }
  }
  return { files: out, skipped };
}

// ---- .docx → 글 (변경 내용 추적·메모 포함) ---------------------------------------
// zip에서 필요한 파일만 꺼냄(내장 zlib만 사용)
function unzipEntries(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('docx(zip) 형식이 아닙니다');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < count && off + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    if (wanted.includes(name)) {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const data = buf.subarray(start, start + csize);
      out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    }
    off += 46 + nlen + xlen + clen;
  }
  return out;
}
const unxml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&amp;/g, '&');

// 문단마다 글을 이어 붙이며 지운 글은 [-…-], 넣은 글은 {+…+}, 메모 위치는 [메모 n]
//   plain이면 고친 뒤 모습만: 지운 글은 빼고 넣은 글은 표시 없이, 메모 위치 표시 없음(랩노트용)
function docxBodyText(xml, plain) {
  // m[1]=ins|del 종류, m[2]='/'(문단 기호 표시처럼 스스로 닫는 태그는 무시), m[3]=글, m[4]=지운 글, m[5]=메모 번호
  const re = /<w:p(?: [^>]*)?>|<\/w:p>|<w:(ins|del|moveFrom|moveTo)(?: [^>]*?)?(\/)?>|<\/w:(?:ins|del|moveFrom|moveTo)>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:delText(?: [^>]*)?>([^<]*)<\/w:delText>|<w:tab\/>|<w:br(?: [^>]*)?\/>|<w:commentReference [^>]*w:id="(\d+)"/g;
  // 글상자·도형은 새 형식(mc:Choice)과 옛 형식(mc:Fallback)에 같은 글이 두 번 들어 있음 → 옛 형식은 뺌
  xml = String(xml || '').replace(/<mc:Fallback\b[^>]*>[\s\S]*?<\/mc:Fallback>/g, '');
  const paras = [];
  const stack = []; // 문단 안의 글상자 문단(w:p 안의 w:p): 바깥 문단을 잠시 맡겨 둠
  let depth = 0;
  let cur = '';
  let mode = 'keep'; // keep | ins | del
  let open = 'keep'; // 지금 열어 둔 표시
  const put = (s) => {
    if (!s) return;
    if (plain) { if (mode !== 'del') cur += s; return; }
    if (open !== mode) {
      if (open === 'ins') cur += '+}';
      if (open === 'del') cur += '-]';
      if (mode === 'ins') cur += '{+';
      if (mode === 'del') cur += '[-';
      open = mode;
    }
    cur += s;
  };
  const closeMark = () => {
    if (open === 'ins') cur += '+}';
    if (open === 'del') cur += '-]';
    open = 'keep';
  };
  let m;
  while ((m = re.exec(xml))) {
    const tok = m[0];
    if (tok === '</w:p>') {
      closeMark(); if (cur.trim()) paras.push(cur.trim());
      if (depth > 0) depth--;
      const outer = depth > 0 ? stack.pop() : null;
      if (outer) ({ cur, mode, open } = outer); else { cur = ''; mode = 'keep'; }
      continue;
    }
    if (/^<w:p[ >]/.test(tok)) {
      if (tok.endsWith('/>')) continue; // 빈 문단(스스로 닫힘)
      if (depth > 0) { closeMark(); stack.push({ cur, mode, open: 'keep' }); }
      depth++;
      cur = ''; open = 'keep'; mode = 'keep'; continue;
    }
    if (m[1]) { if (!m[2]) mode = (m[1] === 'ins' || m[1] === 'moveTo') ? 'ins' : 'del'; continue; }
    if (tok.startsWith('</w:')) { mode = 'keep'; continue; }
    if (m[3] != null) { put(unxml(m[3])); continue; }
    if (m[4] != null) { if (plain) continue; const sv = mode; mode = 'del'; put(unxml(m[4])); mode = sv; continue; }
    if (tok === '<w:tab/>') { put('\t'); continue; }
    if (tok.startsWith('<w:br')) { put('\n'); continue; }
    if (m[5]) { if (plain) continue; closeMark(); cur += ` [메모 ${m[5]}] `; continue; }
  }
  return paras;
}
function docxComments(xml) {
  if (!xml) return [];
  const out = [];
  const re = /<w:comment [^>]*w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g;
  let m;
  while ((m = re.exec(xml))) {
    const text = (m[2].match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) || [])
      .map((t) => unxml(t.replace(/<[^>]+>/g, ''))).join('').trim();
    if (text) out.push({ id: m[1], text });
  }
  return out;
}
function docxToText(buf) {
  const z = unzipEntries(buf, ['word/document.xml', 'word/comments.xml']);
  if (!z['word/document.xml']) throw new Error('word/document.xml이 없습니다');
  const paras = docxBodyText(z['word/document.xml']);
  const comments = docxComments(z['word/comments.xml']);
  const tracked = paras.some((p) => p.includes('{+') || p.includes('[-'));
  const head = [
    '(Word 파일을 글로 옮긴 것)',
    tracked ? '표시: [-지운 글-] {+넣은 글+} = 변경 내용 추적으로 고친 곳' : '변경 내용 추적 표시는 없음',
    comments.length ? '[메모 n] = 그 자리에 단 메모(맨 아래 목록)' : '',
  ].filter(Boolean).join('\n');
  let body = head + '\n\n' + paras.join('\n\n');
  if (comments.length) body += '\n\n## 메모\n' + comments.map((c) => `[메모 ${c.id}] ${c.text}`).join('\n');
  return body;
}
// 랩노트용: 고친 뒤 모습만(지운 글은 빼고 넣은 글은 그대로, 메모 표시 없음)
function docxPlainText(buf) {
  const z = unzipEntries(buf, ['word/document.xml']);
  if (!z['word/document.xml']) throw new Error('word/document.xml이 없습니다');
  return docxBodyText(z['word/document.xml'], true).map((p) => p.trim()).filter(Boolean).join('\n\n');
}

module.exports = {
  EXTS, MAX_FILES, MAX_BYTES, GUIDE_MAX,
  info, listFiles, saveUpload, removeFile, setKind,
  readGuide, writeGuide, readState, saveState, guideForGrade, prepareForBuild,
  safeName, docxToText, docxPlainText,
};
