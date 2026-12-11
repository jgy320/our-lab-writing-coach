// 내 랩노트 — 화면에서 올린 랩노트(PDF·Word·txt·md)를 보관하고, 문제 소재로 쓸 글 토막을 고른다
//   NOTES_DIR/files/   올린 파일 그대로
//   NOTES_DIR/_text/   올릴 때 꺼낸 글(파일 이름 + .txt) — 세트를 만들 때는 이것만 읽음
//   NOTES_DIR/state.json {source:'vault'|'upload'} — 사용자가 고른 문제 소재(처음엔 노트 폴더)
//   문제 소재는 사용자가 화면에서 고른다: 노트 폴더(VAULT, 옵시디언 등) 또는 올린 랩노트. 둘을 섞지 않는다
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('../shared/config.cjs');
const lab = require('./lab.cjs');
const { pdfToText } = require('./pdftext.cjs');
const vault = require('./vault.cjs');
const { excerpt } = vault;

const MAX_FILES = 30;
const MAX_BYTES = lab.MAX_BYTES;   // 파일 하나 최대 크기(40MB)
const PIECE = 1200;                // 문제 하나에 쓰는 글 토막 크기(노트 폴더 발췌와 같음)
const MIN_CHARS = 40;              // 공백을 뺀 글자가 이보다 적은 토막은 버림
const MAX_TEXT = 2000000;          // 파일 하나에서 꺼내 쓰는 글은 앞 200만 자까지(아주 큰 파일에서 느려지지 않게)
// 날짜로 시작하는 줄(월 1~12·일 1~31만): 26.05.04 / 26.5.4 / 260504 / 2026-05-04 / 2026.5.4 / 2026/05/04 / 2026년 5월 4일 / 5월 4일 / [2026-05-04]
const M = '(0?[1-9]|1[0-2])', D = '(0?[1-9]|[12]\\d|3[01])';
const DATE_HEAD = new RegExp('^[[(]?\\s*(' + [
  `\\d{2}\\.${M}\\.${D}(?!\\d)`,
  `\\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])(?=[\\s_)\\]]|$)`,
  `\\d{4}[-./]\\s?${M}[-./]\\s?${D}(?!\\d)`,
  `(\\d{4}년\\s?)?${M}월\\s?${D}일`,
].join('|') + ')');

const dirs = () => ({
  root: cfg.NOTES_DIR,
  files: path.join(cfg.NOTES_DIR, 'files'),
  text: path.join(cfg.NOTES_DIR, '_text'),
  state: path.join(cfg.NOTES_DIR, 'state.json'),
});

// 폴더 만들기. 안에 '*'만 적힌 .gitignore를 두어 폴더째 git(저장소)에 올라가지 않게 한다
function makeRoot() {
  fs.mkdirSync(dirs().files, { recursive: true });
  fs.mkdirSync(dirs().text, { recursive: true });
  const gi = path.join(dirs().root, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# 내 랩노트(올린 파일과 꺼낸 글)는 개인 자료라 저장소에 올리지 않는다\n*\n', 'utf-8');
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

// txt·md: BOM이 UTF-16이면 그대로, 아니면 UTF-8로 읽고 UTF-8이 아닐 때만(옛 메모장의 ANSI 저장) EUC-KR(CP949)로 읽는다
function decodeText(buf) {
  const dec = (enc, b, opt) => new TextDecoder(enc, opt).decode(b);
  try {
    if (buf[0] === 0xFF && buf[1] === 0xFE) return dec('utf-16le', buf.subarray(2));
    if (buf[0] === 0xFE && buf[1] === 0xFF) return dec('utf-16be', buf.subarray(2));
  } catch (_) { /* 아래로 */ }
  try { return dec('utf-8', buf, { fatal: true }).replace(/^\uFEFF/, ''); } catch (_) { /* UTF-8이 아님 */ }
  // 깨진 바이트가 조금 섞인 UTF-8과 EUC-KR 중, 알 수 없는 글자(U+FFFD)가 적은 쪽
  const bad = (t) => (t.match(/\uFFFD/g) || []).length;
  const u8 = buf.toString('utf8').replace(/^\uFEFF/, '');
  let kr = null;
  try { kr = dec('euc-kr', buf); } catch (_) { /* 없음 */ }
  return kr != null && bad(kr) < bad(u8) ? kr : u8;
}

// txt·md가 실제로는 글이 아닌 파일(압축 파일·이름만 바꾼 Word 등)이면 거절
function checkPlainText(t) {
  const n = t.length || 1;
  const ctrl = (t.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;
  const nonSpace = (t.match(/\S/g) || []).length || 1;
  if (/\u0000/.test(t) || ctrl > n * 0.01 || bad2(t) > nonSpace * 0.02) {
    throw new Error('글자를 읽지 못했어요. 글이 든 파일인지 확인하고, 메모장에서 UTF-8로 저장해 올려 주세요.');
  }
  return t;
}
const bad2 = (t) => (t.match(/\uFFFD/g) || []).length;

// 파일에서 글 꺼내기. 못 꺼내면 throw
function extract(name, buf) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.docx') return lab.docxPlainText(buf);
  if (ext === '.pdf') {
    if (buf.toString('latin1', 0, 5) !== '%PDF-') throw new Error('PDF 파일이 아닙니다.');
    // 논문용 기준(pdftext의 ok: 800자 이상·영어 단어 등)은 짧고 숫자가 많은 랩노트에 너무 엄격해서 쓰지 않는다.
    // 암호 걸린 PDF만 거절하고, 쪽수에 비해 글자가 거의 없거나 대부분 알 수 없는 글자면 스캔본으로 본다
    const r = pdfToText(buf);
    if (/암호/.test(r.reason || '')) throw new Error('암호가 걸린 PDF는 읽지 못해요.');
    const text = (r.pages || []).join('\n\n');
    const nonSpace = (text.match(/\S/g) || []).length;
    const good = (text.match(/[A-Za-z0-9가-힣]/g) || []).length;
    if (nonSpace < Math.max(MIN_CHARS, 20 * (r.pageCount || 1)) || good < nonSpace * 0.5) {
      throw new Error('PDF에서 글자를 꺼내지 못했어요(스캔본이거나 특수 글꼴). Word나 글자가 있는 PDF로 올려 주세요.');
    }
    return text;
  }
  return checkPlainText(decodeText(buf));
}

// 긴 노트를 문제 하나 분량(약 1,200자)의 토막으로 나눔. 빈 줄(없으면 줄바꿈) 단위로 끊는다
function pieces(text) {
  const paras = [];
  for (const block of String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const b = block.trim();
    if (!b) continue;
    if (b.length <= PIECE) paras.push(b);
    else for (const s of b.split('\n')) { const t = s.trim(); if (t) paras.push(t); } // push(...아주 긴 배열)은 스택이 넘침
  }
  const out = [];
  let cur = '';
  for (const p of paras) {
    // 날짜·제목으로 시작하는 문단(한 파일에 여러 날 쓴 랩노트)은 앞 토막이 어느 정도 차 있으면 새 토막으로 시작
    const isHead = DATE_HEAD.test(p) || /^#{1,3} /.test(p);
    if (cur && (cur.length + p.length + 2 > PIECE || (isHead && cur.length >= 300))) { out.push(cur); cur = ''; }
    cur = cur ? cur + '\n\n' + p : p;
    while (cur.length > PIECE * 1.5) { out.push(cur.slice(0, PIECE)); cur = cur.slice(PIECE); }
  }
  if (cur) {
    // 너무 짧은 끝 토막은 앞 토막에 붙임
    if (out.length && cur.replace(/\s/g, '').length < MIN_CHARS * 3) out[out.length - 1] += '\n\n' + cur;
    else out.push(cur);
  }
  return out.filter((c) => c.replace(/\s/g, '').length >= MIN_CHARS);
}

function readText(name) {
  try { return fs.readFileSync(path.join(dirs().text, name + '.txt'), 'utf-8'); } catch (_) { return ''; }
}

// 토막 수는 꺼낸 글 파일이 바뀌지 않으면 다시 세지 않음
const pieceCount = new Map();
function countPieces(name) {
  const tp = path.join(dirs().text, name + '.txt');
  let st;
  try { st = fs.statSync(tp); } catch (_) { return { chars: 0, pieces: 0 }; }
  const key = `${tp}|${st.mtimeMs}|${st.size}`;
  if (!pieceCount.has(key)) {
    const t = readText(name);
    pieceCount.set(key, { chars: t.length, pieces: pieces(t).length });
  }
  return pieceCount.get(key);
}

function listFiles() {
  let names = [];
  try { names = fs.readdirSync(dirs().files); } catch (_) { return []; }
  return names
    .filter((n) => lab.EXTS.includes(path.extname(n).toLowerCase()))
    .map((n) => {
      let st;
      try { st = fs.statSync(path.join(dirs().files, n)); } catch (_) { return null; }
      if (!st.isFile()) return null;
      return { name: n, size: st.size, mtime: st.mtimeMs, ...countPieces(n) };
    })
    .filter(Boolean)
    .sort((a, b) => a.mtime - b.mtime);
}

// name: 이미 한 번 풀어 둔(decodeURIComponent) 파일 이름 — server.cjs가 X-File-Name 헤더를 한 번만 푼다
//   오류 문구에는 파일 이름을 넣지 않음(화면이 '파일 이름: 문구'로 붙임)
function saveUpload(rawName, buf) {
  const raw = String(rawName || '');
  if (/\.hwpx?$/i.test(raw)) {
    return { error: "한글(.hwp) 파일은 읽지 못해요. 한글에서 '다른 이름으로 저장'으로 PDF나 Word(.docx)로 바꿔 올려 주세요." };
  }
  const name = lab.safeName(raw);
  if (!name) return { error: `올릴 수 있는 파일은 ${lab.EXTS.join(' ')} 입니다.` };
  if (!buf || !buf.length) return { error: '빈 파일입니다.' };
  if (buf.length > MAX_BYTES) return { error: '파일이 너무 큽니다(40MB까지).' };
  const files = listFiles();
  if (!files.some((f) => f.name === name) && files.length >= MAX_FILES) {
    return { error: `랩노트는 ${MAX_FILES}개까지 올릴 수 있어요. 하나를 지운 뒤 올려 주세요.` };
  }
  let text;
  try { text = extract(name, buf); } catch (e) { return { error: e.message }; }
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
  if (!pieces(text).length) return { error: '글자가 거의 없어 문제로 쓸 수 없어요.' };
  // 올린 노트가 하나도 없는데 소재가 upload로 남아 있으면(앱 밖에서 지운 경우) 노트 폴더로 되돌림 — 올려도 저절로 바뀌지 않게
  if (!hasNotes() && readState().source === 'upload') saveState({ source: 'vault' });
  makeRoot();
  fs.writeFileSync(path.join(dirs().files, name), buf);
  fs.writeFileSync(path.join(dirs().text, name + '.txt'), text, 'utf-8');
  return { ok: true, name };
}

function removeFile(rawName) {
  const name = lab.safeName(rawName);
  if (!name) return { error: '파일 이름이 올바르지 않습니다.' };
  const fp = path.join(dirs().files, name);
  if (!fs.existsSync(fp)) return { error: '그 파일이 없습니다.' };
  fs.unlinkSync(fp);
  fs.rmSync(path.join(dirs().text, name + '.txt'), { force: true });
  // 올린 노트가 다 없어지면 소재를 노트 폴더로 되돌림(다음에 올려도 저절로 바뀌지 않게)
  if (!hasNotes()) saveState({ source: 'vault' });
  return { ok: true };
}

// 올린 노트로 문제를 낼 수 있는지(쓸 만한 토막이 하나라도 있으면)
function hasNotes() {
  return listFiles().some((f) => f.pieces > 0);
}
// 지금 문제 소재: 사용자가 '올린 랩노트'를 골랐고 쓸 노트가 있을 때만 upload, 아니면 vault
function using(files) {
  const ok = files ? files.some((f) => f.pieces > 0) : hasNotes();
  return readState().source === 'upload' && ok ? 'upload' : 'vault';
}
function setSource(src) {
  if (src !== 'upload' && src !== 'vault') return { error: '소재는 upload 또는 vault 입니다.' };
  if (src === 'upload' && !hasNotes()) return { error: '먼저 랩노트를 올려 주세요.' };
  saveState({ source: src });
  return { ok: true };
}

// 화면에 보낼 현재 상태
function info() {
  const files = listFiles();
  const rel = path.relative(path.join(__dirname, '..'), cfg.VAULT);
  const vaultLabel = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : cfg.VAULT;
  return {
    files: files.map(({ name, size, chars, pieces: n }) => ({ name, size, chars, pieces: n })),
    maxFiles: MAX_FILES,
    using: using(files),
    canUpload: files.some((f) => f.pieces > 0),
    vaultLabel,
    vaultCount: vault.recentNotes(1e6).length,
    totalPieces: files.reduce((s, f) => s + f.pieces, 0),
  };
}

// 올린 노트의 토막 중 무작위 n개(서로 다른 토막). 토막이 n개보다 적으면 있는 만큼
//   출처 이름: 파일 이름(확장자 뺌) + 토막이 여럿이면 ' · 3/12'
function randomNotes(n) {
  const all = [];
  for (const f of listFiles()) {
    const ps = pieces(readText(f.name));
    const base = f.name.replace(/\.[^.]+$/, '');
    ps.forEach((t, i) => all.push({ name: ps.length > 1 ? `${base} · ${i + 1}/${ps.length}` : base, text: t }));
  }
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, n).map((p) => ({ name: p.name, rel: '', excerpt: excerpt(p.text, PIECE) }));
}

module.exports = { MAX_FILES, MAX_BYTES, info, using, setSource, hasNotes, listFiles, saveUpload, removeFile, randomNotes, pieces, extract };
