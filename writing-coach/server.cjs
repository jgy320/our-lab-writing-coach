// 우리 연구실 영작 코치 — 로컬 HTTP/JSON 서버 (내장 http, 의존성 0)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('../shared/config.cjs');
const { runClaude } = require('../shared/claude.cjs');
const { dateParts, parseModelJson, escapeHtml } = require('../shared/util.cjs');
const vault = require('./vault.cjs');
const P = require('./prompts.cjs');
const lab = require('./lab.cjs');
const myNotes = require('./notes.cjs');

const PUBLIC = path.join(__dirname, 'public');
const GRADE_TIMEOUT = 180000; // opus 채점
const GEN_TIMEOUT = 120000;   // 모드5 과제 생성
const SET_TIMEOUT = 240000;   // 7문항 세트 생성(opus)
const LAB_TIMEOUT = 600000;   // 우리 연구실 기준 만들기(논문 여러 편을 읽음)

// ---- 캐시 ------------------------------------------------------------------
let dailyCache = { iso: null, data: null };
let lastSet = null; // 마지막 세트(6개 섹션 + 약점 보완 1)

// ---- 약점 기록·통계 ---------------------------------------------------------
const TYPE_WINDOW = 30;   // 약점 순위: 최근 일반 문항 수(약점 보완 문항은 빼고 셈 — 집중 채점이라 그 유형이 부풀려짐)
const MIN_FOR_FOCUS = 6;  // 일반 문항이 이만큼 쌓이기 전에는 기본 유형(DEFAULT_FOCUS)으로 약점 보완 문항을 냄

function readHistory() {
  let t;
  try { t = fs.readFileSync(cfg.HISTORY_FILE, 'utf-8'); } catch (_) { return []; }
  const out = [];
  for (const line of t.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (_) { /* 깨진 줄은 건너뜀 */ }
  }
  return out;
}
// 기록 폴더 만들기. 앱 폴더 안(예시 노트 examples/sample-vault)에 생길 때만 '*' .gitignore를 두어
// 내 번역 기록이 저장소에 올라가지 않게 한다(내 Obsidian 볼트 같은 바깥 폴더에는 아무것도 더하지 않음)
const APP_ROOT = path.resolve(__dirname, '..');
function makeLogDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const rel = path.relative(APP_ROOT, path.resolve(dir));
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    const gi = path.join(dir, '.gitignore');
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# 예시 노트로 연습한 기록 — 저장소에 올리지 않는다\n*\n', 'utf-8');
  }
}

function appendHistory(rec) {
  makeLogDir(path.dirname(cfg.HISTORY_FILE));
  fs.appendFileSync(cfg.HISTORY_FILE, JSON.stringify(rec) + '\n', 'utf-8');
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

function computeStats() {
  const all = readHistory();
  const regular = all.filter((r) => r.section !== P.FOCUS.key);
  const win = regular.slice(-TYPE_WINDOW);

  // 자주 틀린 유형(최근 일반 문항)
  const counts = {};
  const examples = {};
  for (const r of win) {
    for (const e of r.errors || []) {
      const k = P.ERROR_TYPES[e.type] ? e.type : 'grammar';
      counts[k] = (counts[k] || 0) + 1;
      (examples[k] = examples[k] || []).push({ original: e.original || '', fix: e.fix || '' });
    }
  }
  const types = Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a])
    .map((k) => ({ type: k, ko: P.ERROR_TYPES[k], count: counts[k], examples: examples[k].slice(-2).reverse() }));

  // 섹션별 평균(최근 60문항)
  const bySec = {};
  for (const r of all.slice(-60)) {
    if (typeof r.score !== 'number') continue;
    (bySec[r.section] = bySec[r.section] || []).push(r.score);
  }
  const order = [...P.SECTIONS.map((s) => [s.key, s.ko]), [P.FOCUS.key, P.FOCUS.ko]];
  const sections = order.filter(([k]) => bySec[k])
    .map(([k, ko]) => ({ section: k, ko, n: bySec[k].length, avg: Math.round(mean(bySec[k])) }));

  // 전체 평균: 최근 30문항, 그 전 30문항
  const scored = all.filter((r) => typeof r.score === 'number');
  const recent = scored.slice(-30);
  const prev = scored.slice(-60, -30);

  // 다음 세트의 약점 보완 문항: 상위 유형 2개(2회 이상, '의미 누락·오역'은 문장 연습 대상이 아니라 뺌)
  //   '우리 연구실'(lab-style)도 뺌 — 연구실 기준은 문장 하나로 연습시키기보다 채점에서 계속 고쳐 줌
  let nextFocus = [];
  if (regular.length >= MIN_FOR_FOCUS) {
    nextFocus = types.filter((t) => t.count >= 2 && t.type !== 'meaning' && t.type !== 'lab-style')
      .slice(0, 2).map((t) => t.type);
  }
  const nextFocusDefault = nextFocus.length === 0;
  if (nextFocusDefault) nextFocus = P.DEFAULT_FOCUS.slice();
  // 약점 보완 문항의 섹션 성격: 평균이 가장 낮은 섹션(2문항 이상), 없으면 결과
  const weakSec = sections.filter((s) => s.section !== P.FOCUS.key && s.n >= 2).sort((a, b) => a.avg - b.avg)[0];
  const nextBase = weakSec ? weakSec.section : 'Results';

  return {
    total: all.length,
    recentN: recent.length,
    avg: recent.length ? Math.round(mean(recent.map((r) => r.score))) : null,
    prevAvg: prev.length >= 5 ? Math.round(mean(prev.map((r) => r.score))) : null,
    typeWindow: win.length,
    types,
    sections,
    nextFocus,
    nextFocusKo: nextFocus.map((k) => P.ERROR_TYPES[k] || k),
    nextFocusDefault,
    nextBase,
    labels: P.ERROR_TYPES,
  };
}

// ---- vault 로그 기록 -------------------------------------------------------
function appendLog(entry) {
  const { yymmdd, iso } = dateParts();
  makeLogDir(cfg.WRITING_LOG_DIR);
  const fp = path.join(cfg.WRITING_LOG_DIR, `${yymmdd} 영어라이팅 로그.md`);
  const exists = fs.existsSync(fp);
  const now = new Date();
  const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');

  const L = [];
  if (!exists) {
    L.push('---');
    L.push('tags: [영어라이팅, 학습로그]');
    L.push('created: ' + iso);
    L.push('---');
    L.push('');
    L.push(`# ${yymmdd} 영어라이팅 로그`);
    L.push('');
  }
  const g = entry.grade || {};
  const secTag = entry.section ? ` · ${entry.section}` : '';
  L.push(`## ${hhmm} · ${entry.modeLabel}${secTag} · ${g.score != null ? g.score + '점' : '-'}`);
  if (entry.korean) L.push(`**한국어 원문**: ${entry.korean.replace(/\n/g, ' ')}`);
  if (entry.task) L.push(`**과제/맥락**: ${entry.task.replace(/\n/g, ' ')}`);
  L.push('');
  L.push('**내 번역/작성**:');
  L.push('> ' + String(entry.userText || '').replace(/\n/g, '\n> '));
  L.push('');
  if (g.corrected) { L.push('**교정본**:'); L.push('> ' + String(g.corrected).replace(/\n/g, '\n> ')); L.push(''); }
  if (Array.isArray(g.errors) && g.errors.length) {
    L.push('**주요 교정**:');
    for (const e of g.errors) {
      const head = `- [${P.ERROR_TYPES[e.type] || e.type || 'note'}] ${e.original ? e.original + ' → ' : ''}${e.fix || ''}`.trim();
      L.push(head + (e.explain_ko ? ` : ${e.explain_ko}` : ''));
      if (e.journal_note_ko) L.push(`  - 저널 표현: ${e.journal_note_ko}`);
    }
    L.push('');
  }
  if (g.model_answer) { L.push('**모범답안**: ' + g.model_answer); L.push(''); }
  if (Array.isArray(g.tips_ko) && g.tips_ko.length) { L.push('**반복 팁**: ' + g.tips_ko.join(' / ')); L.push(''); }
  L.push('---');
  L.push('');

  fs.appendFileSync(fp, L.join('\n'), 'utf-8');
}

// ---- HTTP helpers ----------------------------------------------------------
function sendJson(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj), 'utf-8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 2_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
// 업로드 파일 이름: 화면이 encodeURIComponent로 보낸 X-File-Name 헤더를 여기서 한 번만 푼다
function fileNameHeader(req) {
  const h = String(req.headers['x-file-name'] || '');
  try { return decodeURIComponent(h); } catch (_) { return h; }
}
// 파일 올리기용: 본문을 그대로 받음(최대 max바이트 — 넘으면 null)
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    let over = false;
    req.on('data', (c) => { if (over) return; n += c.length; if (n > max) { over = true; chunks.length = 0; } else chunks.push(c); });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const CT = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
function serveStatic(res, file) {
  const fp = path.join(PUBLIC, file);
  if (!fp.startsWith(PUBLIC) || !fs.existsSync(fp)) { res.writeHead(404); res.end('not found'); return; }
  const b = fs.readFileSync(fp);
  res.writeHead(200, { 'Content-Type': CT[path.extname(fp)] || 'application/octet-stream' });
  res.end(b);
}

// ---- API 핸들러 ------------------------------------------------------------
// 모델 답의 모양 맞추기 — 모델이 tips_ko를 목록 대신 "① … ② …" 문자열로 주면 화면이 '채점 실패'가 되던 문제
function tidyGrade(grade, labOn) {
  if (!grade || typeof grade !== 'object') return grade;
  const tips = grade.tips_ko;
  if (typeof tips === 'string') {
    const parts = tips.split(/\s*[①②③④⑤⑥⑦⑧⑨⑩]\s*|\n+/).map((s) => s.trim()).filter(Boolean);
    grade.tips_ko = parts.length ? parts : [tips.trim()];
  } else if (Array.isArray(tips)) {
    grade.tips_ko = tips.map((t) => (typeof t === 'string' ? t : JSON.stringify(t))).filter((t) => t.trim());
  } else {
    grade.tips_ko = [];
  }
  if (!Array.isArray(grade.errors)) grade.errors = [];
  // 연구실 기준으로 고쳤다고 설명한 곳은 유형이 달라도 '우리 연구실'(파란 표시)로 맞춤
  if (labOn) {
    for (const e of grade.errors) {
      if (e && /^\s*연구실 기준/.test(String(e.explain_ko || ''))) e.type = P.LAB_TYPE;
    }
  }
  return grade;
}

async function handleGrade(body) {
  const isDrill = !!body.korean || body.mode === 'drill';
  const mode = isDrill ? 'drill' : (body.mode || 'polish');
  const section = body.section || body.sectionType || '';
  const korean = body.korean || body.koreanSource || '';
  const userText = String(body.userText || '').slice(0, 8000);
  if (!userText.trim()) return { error: '작성한 영어 문장이 비어 있습니다.' };
  // 약점 보완 문항: 집중 유형 + 섹션 성격(baseSection)
  const isFocus = section === P.FOCUS.key;
  const focus = isFocus && Array.isArray(body.focus) ? body.focus.filter((k) => P.ERROR_TYPES[k]) : [];
  const baseSection = isFocus ? String(body.baseSection || '') : '';
  // 우리 연구실 기준(켜져 있을 때만)
  const labGuide = lab.guideForGrade();
  const prompt = P.gradePrompt({
    mode,
    task: body.task || '',
    userText,
    sectionType: baseSection || section,
    koreanSource: korean,
    hints: Array.isArray(body.hints) ? body.hints : [],
    focus,
    labGuide,
  });
  const { text } = await runClaude({
    prompt, model: cfg.MODEL_WRITING, timeout: GRADE_TIMEOUT,
  });
  const grade = tidyGrade(parseModelJson(text), !!labGuide);
  // vault 로그
  try {
    appendLog({
      modeLabel: ((P.MODES[mode] || {}).label || mode) + (labGuide ? ' · 우리 연구실 기준' : ''),
      section: isFocus ? `${P.FOCUS.ko}(${focus.map((k) => P.ERROR_TYPES[k]).join('·')})` : section,
      korean,
      task: body.task || '',
      userText, grade,
    });
  } catch (e) { console.error('[log] 기록 실패:', e.message); }
  // 약점 통계용 기록
  try {
    const score = Number(grade.score);
    appendHistory({
      ts: new Date().toISOString(),
      section,
      ...(isFocus ? { baseSection, focus } : {}),
      ...(labGuide ? { lab: true } : {}),
      score: Number.isFinite(score) ? score : null,
      errors: (Array.isArray(grade.errors) ? grade.errors : [])
        .map((e) => ({ type: e.type || 'grammar', original: e.original || '', fix: e.fix || '' })),
    });
  } catch (e) { console.error('[history] 기록 실패:', e.message); }
  return { grade, labApplied: !!labGuide };
}

// ---- 우리 연구실 ------------------------------------------------------------
let labBuilding = false;

// 올린 논문·첨삭본을 Claude가 읽고 연구실 기준(guide.md)을 만든다 — 몇 분 걸려서 뒤에서 돌리고, 화면은 GET /api/lab으로 확인
function startLabBuild() {
  if (labBuilding) return { error: '이미 연구실 기준을 만들고 있어요.' };
  let files;
  let skipped;
  try { ({ files, skipped } = lab.prepareForBuild()); } catch (e) { return { error: '파일 준비 실패: ' + e.message }; }
  if (!files.length) {
    return { error: skipped.length ? '읽을 수 있는 파일이 없어요(스캔한 PDF는 못 읽어요). Word나 글자가 있는 PDF를 올려 주세요.' : '먼저 연구실 논문을 올려 주세요.' };
  }
  labBuilding = true;
  lab.saveState({ lastError: null });
  runClaude({
    prompt: P.labGuidePrompt(files),
    model: cfg.MODEL_WRITING,
    allowedTools: ['Read'],
    addDir: [cfg.LAB_DIR],
    timeout: LAB_TIMEOUT,
  }).then(({ text }) => {
    const out = parseModelJson(text);
    const guide = String(out.guide_md || '').trim();
    if (!guide) throw new Error('기준이 비어서 돌아왔어요. 다시 만들어 주세요.');
    lab.writeGuide(guide + '\n');
    lab.saveState({
      enabled: true,
      builtAt: new Date().toISOString(),
      builtFrom: files.map((f) => f.file).concat(skipped),
      papersRead: Array.isArray(out.papers_read) ? out.papers_read.slice(0, 20) : [],
      lastError: null,
    });
    console.log(`[lab] 연구실 기준 완료(${files.length}개 파일)`);
  }).catch((e) => {
    console.error('[lab] 기준 만들기 실패:', e.message);
    lab.saveState({ lastError: e.message.slice(0, 300) });
  }).finally(() => { labBuilding = false; });
  return lab.info(true);
}

async function handleLabPost(p, req) {
  if (p === '/api/lab/upload') {
    const buf = await readRaw(req, lab.MAX_BYTES);
    if (buf == null) return { error: '파일이 너무 큽니다(40MB까지).' };
    const r = lab.saveUpload(fileNameHeader(req), buf);
    return r.error ? r : lab.info(labBuilding);
  }
  const body = await readBody(req);
  if (p === '/api/lab/delete') {
    const r = lab.removeFile(body.name);
    return r.error ? r : lab.info(labBuilding);
  }
  if (p === '/api/lab/kind') {
    const r = lab.setKind(body.name, body.kind);
    return r.error ? r : lab.info(labBuilding);
  }
  if (p === '/api/lab/build') return startLabBuild();
  if (p === '/api/lab/save') {
    if (typeof body.guide === 'string') lab.writeGuide(body.guide.slice(0, 20000));
    if (typeof body.enabled === 'boolean') lab.saveState({ enabled: body.enabled });
    return lab.info(labBuilding);
  }
  return null;
}

// 7문항 번역 드릴 세트: 만들고 있는 중에 화면을 새로 고쳐도(같은 요청이 또 와도) Claude를 두 번 부르지 않고 그 결과를 같이 기다림
let setPending = null;
async function handleSet(fresh) {
  if (lastSet && !fresh) return lastSet;
  if (setPending && !fresh) return setPending;
  const run = makeSet();
  setPending = run;
  try { return await run; } finally { if (setPending === run) setPending = null; }
}

// 7문항 번역 드릴 세트 생성: 6개 섹션 + 약점 보완 1
async function makeSet() {
  const stats = computeStats();
  const focusTypes = stats.nextFocus;
  const base = P.SECTIONS.find((s) => s.key === stats.nextBase) || P.SECTIONS[3];
  const nItems = P.SECTIONS.length + 1;
  // 사용자가 고른 소재: 올린 랩노트 또는 노트 폴더(VAULT) — 둘을 섞지 않음
  const from = myNotes.using();
  const notes = from === 'upload' ? myNotes.randomNotes(nItems) : vault.randomNotes(nItems);
  if (!notes.length) return { error: '연구 노트를 찾지 못했습니다.', exercises: [] };
  const items = P.SECTIONS.map((s, i) => {
    const note = notes[i % notes.length];
    return { section: s.key, ko: s.ko, guide: s.guide, source: note.name, excerpt: note.excerpt };
  });
  const fNote = notes[P.SECTIONS.length % notes.length];
  items.push({
    section: P.FOCUS.key, ko: P.FOCUS.ko, guide: base.guide,
    baseSection: base.key, baseKo: base.ko, source: fNote.name, excerpt: fNote.excerpt,
  });
  const { text } = await runClaude({
    prompt: P.setPrompt(items, focusTypes), model: cfg.MODEL_WRITING, timeout: SET_TIMEOUT,
  });
  const parsed = parseModelJson(text);
  const raw = Array.isArray(parsed.exercises) ? parsed.exercises : [];
  const exercises = items.map((it, i) => {
    const e = raw[i] || {};
    const ex = {
      section: it.section,
      sectionKo: it.ko,
      source: it.source || e.source,
      korean: e.korean || '',
      hints: Array.isArray(e.hints) ? e.hints : [],
    };
    if (it.section === P.FOCUS.key) {
      Object.assign(ex, {
        baseSection: it.baseSection,
        baseKo: it.baseKo,
        focus: focusTypes,
        focusKo: stats.nextFocusKo,
        focusDefault: stats.nextFocusDefault,
      });
    }
    return ex;
  });
  lastSet = { exercises, typeLabels: P.ERROR_TYPES, date: dateParts().iso, from };
  return lastSet;
}

async function handleGenerateTask(body) {
  const researchText = String(body.researchText || '').slice(0, 6000);
  if (!researchText.trim()) return { error: '연구 내용이 비어 있습니다.' };
  const { text } = await runClaude({
    prompt: P.generateTaskPrompt(researchText), model: cfg.MODEL_WRITING,
    timeout: GEN_TIMEOUT,
  });
  return { task: parseModelJson(text), researchText };
}

async function handleDaily() {
  const { iso, dayOfYear } = dateParts();
  if (dailyCache.iso === iso && dailyCache.data) return dailyCache.data;
  const stub = P.dailyStub(dayOfYear);
  const { text } = await runClaude({
    prompt: P.generateTaskPrompt(stub.text), model: cfg.MODEL_WRITING,
    timeout: GEN_TIMEOUT,
  });
  const data = { domain: stub.domain, researchText: stub.text, task: parseModelJson(text), date: iso };
  dailyCache = { iso, data };
  return data;
}

// ---- 서버 ------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  // 주소 해석: '//'처럼 이상한 주소는 new URL이 throw하므로 400으로 답함(잡지 않으면 서버가 꺼짐)
  let u;
  try { u = new URL(req.url, 'http://localhost'); } catch (_) { res.writeHead(400); return res.end('bad request'); }
  const p = u.pathname;
  const q = Object.fromEntries(u.searchParams);
  try {
    // 다른 웹사이트가 보낸 요청 막기 — 앱 화면이 보낸 요청만 받는다
    // ① 주소: 브라우저 주소창이 이 PC 주소(127.0.0.1·localhost + 포트)일 때만 받음(DNS 리바인딩으로 들어오는 요청 차단)
    // ② 표식: /api/ 요청은 앱 화면(app.js)이 붙이는 X-WC 헤더가 있어야 받음.
    //    다른 사이트는 이 헤더를 붙이려면 브라우저가 먼저 OPTIONS로 물어야 하는데, 이 서버는 OPTIONS에 답하지 않으므로 보내지 못함
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${cfg.PORT}` && host !== `localhost:${cfg.PORT}`) {
      res.writeHead(403); return res.end('forbidden');
    }
    if (p.startsWith('/api/') && req.headers['x-wc'] !== '1') return sendJson(res, 403, { error: '허용되지 않은 요청입니다.' });

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveStatic(res, 'index.html');
    if (req.method === 'GET' && (p === '/app.js' || p === '/app.css')) return serveStatic(res, p.slice(1));

    if (req.method === 'GET' && p === '/api/writing/set') return sendJson(res, 200, await handleSet(q.fresh === '1'));
    if (req.method === 'GET' && p === '/api/writing/stats') return sendJson(res, 200, computeStats());
    if (req.method === 'GET' && p === '/api/writing/daily') return sendJson(res, 200, await handleDaily());
    if (req.method === 'GET' && p === '/api/notes/recent') return sendJson(res, 200, { notes: vault.recentNotes(25) });
    if (req.method === 'GET' && p === '/api/notes/read') {
      try { return sendJson(res, 200, { text: vault.readNote(q.rel || '') }); }
      catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (req.method === 'POST' && p === '/api/writing/grade') return sendJson(res, 200, await handleGrade(await readBody(req)));
    if (req.method === 'POST' && p === '/api/writing/generate-task') return sendJson(res, 200, await handleGenerateTask(await readBody(req)));

    // 내 랩노트(문제 소재는 사용자가 고름: 노트 폴더 또는 올린 랩노트)
    if (req.method === 'GET' && p === '/api/mynotes') return sendJson(res, 200, myNotes.info());
    if (req.method === 'POST' && p === '/api/mynotes/upload') {
      const buf = await readRaw(req, myNotes.MAX_BYTES);
      if (buf == null) return sendJson(res, 200, { error: '파일이 너무 큽니다(40MB까지).' });
      const r = myNotes.saveUpload(fileNameHeader(req), buf);
      return sendJson(res, 200, r.error ? r : myNotes.info());
    }
    if (req.method === 'POST' && p === '/api/mynotes/source') {
      const r = myNotes.setSource((await readBody(req)).source);
      return sendJson(res, 200, r.error ? r : myNotes.info());
    }
    if (req.method === 'POST' && p === '/api/mynotes/delete') {
      const r = myNotes.removeFile((await readBody(req)).name);
      return sendJson(res, 200, r.error ? r : myNotes.info());
    }

    // 우리 연구실(X-WC 확인은 위에서 모든 /api/ 요청에 함)
    if (req.method === 'GET' && p === '/api/lab') return sendJson(res, 200, lab.info(labBuilding));
    if (req.method === 'POST' && p.startsWith('/api/lab/')) {
      const out = await handleLabPost(p, req);
      if (out) return sendJson(res, 200, out);
    }

    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error('[server] 오류:', e.message);
    sendJson(res, 500, { error: e.message });
  }
});

// 포트를 이미 누가 쓰고 있으면(앱이 벌써 켜져 있거나 다른 프로그램) 알기 쉽게 알리고 끝냄
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error(`포트 ${cfg.PORT}을(를) 이미 다른 프로그램이 쓰고 있어요.
` +
      `- 이 앱이 벌써 켜져 있다면 브라우저에서 http://localhost:${cfg.PORT} 을 여세요.
` +
      `- 다른 번호로 켜려면 Windows: set WC_PORT=8130 뒤 start-writing.bat / Mac: WC_PORT=8130 node writing-coach/server.cjs`);
  } else {
    console.error('서버를 켜지 못했어요: ' + (e && e.message));
  }
  process.exit(1);
});

server.listen(cfg.PORT, cfg.HOST, () => {
  console.log(`우리 연구실 영작 코치 → http://localhost:${cfg.PORT}`);
});
