'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const state = { exercises: [], idx: 0, drafts: {}, results: {}, typeLabels: {}, lab: null, notes: null, setFrom: null };
const typeKo = (t) => state.typeLabels[t] || t;
const isFocus = (ex) => !!ex && ex.section === 'Focus';

async function api(method, path, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json', 'X-WC': '1' } };
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(path, opt);
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j;
}

// ---- 진행 표시(번호 클릭 이동) --------------------------------------------
function renderProgress() {
  const n = state.exercises.length || 7;
  let html = '';
  for (let i = 0; i < n; i++) {
    const focus = isFocus(state.exercises[i]);
    let cls = 'dot' + (focus ? ' focus' : '');
    if (state.results[i]) cls += ' done';
    else if (i === state.idx) cls += ' active';
    html += `<span class="${cls}" data-i="${i}" title="${i + 1}번으로 이동${focus ? ' (약점 보완)' : ''}">${focus ? '🎯' : i + 1}</span>`;
  }
  $('dots').innerHTML = html;
  $('progText').textContent = `오늘의 ${n}문항 · ${Math.min(state.idx + 1, n)}/${n}`;
}

function saveDraft() {
  if (state.exercises[state.idx]) state.drafts[state.idx] = $('userText').value;
}

// ---- 세트 로드 -------------------------------------------------------------
async function loadSet(fresh) {
  $('progress').hidden = true;
  $('exercise').hidden = true;
  $('done').hidden = true;
  $('loading').hidden = false;
  const where = state.notes && state.notes.using === 'upload' ? '올린 랩노트' : '연구 노트';
  $('loadingText').textContent = fresh
    ? `새 7문항 준비 중… (${where}에서 생성, 최대 1~2분)`
    : `오늘의 7문항 준비 중… (${where}에서 생성, 최대 1~2분)`;
  try {
    const data = await api('GET', '/api/writing/set' + (fresh ? '?fresh=1' : ''));
    state.exercises = data.exercises || [];
    state.typeLabels = data.typeLabels || {};
    state.setFrom = data.from || null;
    if (state.notes && !$('notes').hidden) renderNotes(state.notes);
    state.idx = 0;
    state.drafts = {};
    state.results = {};
    $('loading').hidden = true;
    $('progress').hidden = false;
    renderExercise();
  } catch (e) {
    $('loadingText').innerHTML = '세트 생성 실패: ' + esc(e.message) +
      '<br><button class="btn-ghost sm" onclick="location.reload()">다시 시도</button>';
  }
}

// ---- 문항 렌더 -------------------------------------------------------------
function renderExercise() {
  const ex = state.exercises[state.idx];
  if (!ex) { showDone(); return; }
  $('loading').hidden = true;
  $('progress').hidden = false;
  $('exercise').hidden = false;
  $('done').hidden = true;
  renderProgress();

  const focus = isFocus(ex);
  $('secBadge').textContent = focus ? '🎯 약점 보완' : ex.section;
  $('secBadge').className = 'sec-badge sec-' + (ex.section || '').toLowerCase();
  $('secKo').textContent = focus ? `${ex.baseKo || ''} 문장` : (ex.sectionKo || '');
  $('src').textContent = ex.source ? '출처: ' + ex.source : '';
  if (focus) {
    $('focusNote').hidden = false;
    $('focusNote').innerHTML = `집중: <b>${esc((ex.focusKo || []).join(' · '))}</b> — ` +
      (ex.focusDefault
        ? '아직 채점 기록이 적어서, 한국어 화자가 흔히 틀리는 유형으로 냈어요.'
        : '최근 채점에서 자주 틀린 유형이에요.');
  } else {
    $('focusNote').hidden = true;
  }
  $('korean').textContent = ex.korean || '';
  $('hints').innerHTML = (ex.hints || []).map((h) =>
    `<span class="chip-hint"><b>${esc(h.term_en)}</b>${h.gloss_ko ? ' · ' + esc(h.gloss_ko) : ''}</span>`
  ).join('');

  $('userText').value = state.drafts[state.idx] || '';
  $('status').textContent = '';
  $('gradeBtn').disabled = false;

  const cached = state.results[state.idx];
  if (cached) renderResult(cached);
  else { $('result').hidden = true; $('nextBtn').hidden = true; }

  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('userText').focus();
}

// ---- 결과 렌더 -------------------------------------------------------------
function setStatus(msg, spin) {
  const s = $('status'); s.textContent = msg; s.className = 'status' + (spin ? ' spin' : '');
}
function renderDiff(diff, corrected) {
  const box = $('diff');
  if (Array.isArray(diff) && diff.length) {
    box.innerHTML = diff.map((d) => {
      const cls = d.op === 'del' ? 'del' : d.op === 'ins' ? 'ins' : 'keep';
      return `<span class="${cls}">${esc(d.text)}</span>`;
    }).join('');
  } else {
    box.innerHTML = '<span class="keep">' + esc(corrected || '') + '</span>';
  }
}
function renderErrors(errors) {
  const box = $('errors');
  if (!errors || !errors.length) { box.innerHTML = '<span class="muted">표시할 주요 교정이 없습니다.</span>'; return; }
  box.innerHTML = errors.map((e) => {
    const t = e.type || 'note';
    return `<div class="err">
      <span class="chip ${esc(t)}">${esc(typeKo(t))}</span>
      <div class="fixline">${e.original ? '<span class="o">' + esc(e.original) + '</span> → ' : ''}<span class="f">${esc(e.fix || '')}</span></div>
      ${e.explain_ko ? '<div class="ex">' + esc(e.explain_ko) + '</div>' : ''}
      ${e.journal_note_ko ? '<div class="jn">📚 ' + esc(e.journal_note_ko) + '</div>' : ''}
    </div>`;
  }).join('');
}
function renderResult(grade) {
  $('result').hidden = false;
  $('scoreBadge').textContent = grade.score != null ? grade.score : '–';
  $('scoreReason').textContent = grade.score_reason_ko || '';
  renderDiff(grade.diff, grade.corrected);
  renderErrors(grade.errors);
  $('modelAnswerTitle').textContent = grade.labApplied ? '모범답안 (우리 연구실 문체)' : '모범답안 (저널 문체)';
  $('modelAnswer').textContent = grade.model_answer || '';
  const tips = Array.isArray(grade.tips_ko) ? grade.tips_ko : (grade.tips_ko ? [String(grade.tips_ko)] : []);
  $('tips').innerHTML = tips.map((t) => '<li>' + esc(t) + '</li>').join('');
  $('nextBtn').hidden = false;
  $('nextBtn').textContent = (state.idx >= state.exercises.length - 1) ? '완료하기 →' : '다음 문항 →';
}

async function grade() {
  const ex = state.exercises[state.idx];
  const userText = $('userText').value.trim();
  if (!userText) { alert('영어 번역을 입력하세요.'); return; }
  saveDraft();
  $('gradeBtn').disabled = true;
  setStatus('채점 중… (opus, 최대 1~2분)', true);
  try {
    const { grade, labApplied } = await api('POST', '/api/writing/grade', {
      mode: 'drill',
      section: ex.section,
      korean: ex.korean,
      hints: ex.hints || [],
      userText,
      ...(isFocus(ex) ? { focus: ex.focus || [], baseSection: ex.baseSection || '' } : {}),
    });
    grade.labApplied = !!labApplied;
    state.results[state.idx] = grade;
    renderProgress();
    renderResult(grade);
    setStatus('완료', false);
    $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    $('result').hidden = false;
    $('diff').innerHTML = '<div class="err-banner">채점 실패: ' + esc(e.message) + '</div>';
    setStatus('실패', false);
  } finally {
    $('gradeBtn').disabled = false;
  }
}

function next() {
  saveDraft();
  state.idx++;
  if (state.idx >= state.exercises.length) showDone();
  else renderExercise();
}

function showDone() {
  const n = state.exercises.length;
  $('exercise').hidden = true;
  $('done').hidden = false;
  $('progText').textContent = `오늘의 ${n}문항 · 완료`;
  $('dots').innerHTML = state.exercises.map((ex, i) =>
    `<span class="dot done${isFocus(ex) ? ' focus' : ''}">${isFocus(ex) ? '🎯' : i + 1}</span>`).join('');
  const graded = Object.keys(state.results).length;
  $('doneSub').textContent = `${graded}/${n}문항 채점 완료 · 기록은 영어라이팅 폴더에 저장됐어요.`;
  $('doneWeak').innerHTML = '';
  api('GET', '/api/writing/stats').then((s) => {
    if (!s.types || !s.types.length) return;
    $('doneWeak').innerHTML = '자주 틀린 유형: ' +
      s.types.slice(0, 3).map((t) => `<b>${esc(t.ko)}</b> ${t.count}회`).join(' · ') +
      ' <button class="btn-ghost sm" id="doneStats">📊 자세히</button>';
    $('doneStats').addEventListener('click', openStats);
  }).catch(() => {});
}

// ---- 내 약점 ---------------------------------------------------------------
function openStats() {
  $('stats').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  loadStats();
}
async function loadStats() {
  $('statsSub').textContent = '';
  $('statsBody').innerHTML = '<div class="muted">불러오는 중…</div>';
  try {
    renderStats(await api('GET', '/api/writing/stats'));
  } catch (e) {
    $('statsBody').innerHTML = '<div class="err-banner">불러오기 실패: ' + esc(e.message) + '</div>';
  }
}
function renderStats(s) {
  const nextLine = `<div class="next-focus">🎯 다음 세트의 약점 보완 문항: <b>${esc((s.nextFocusKo || []).join(' · '))}</b>` +
    (s.nextFocusDefault ? ' <span class="muted">(채점 기록이 적어 기본 유형)</span>' : '') + '</div>';
  if (!s.total) {
    $('statsBody').innerHTML = '<div class="muted">아직 채점 기록이 없어요. 문항을 풀고 채점하면 여기에 쌓입니다.</div>' + nextLine;
    return;
  }
  $('statsSub').textContent = `채점 ${s.total}문항 · 최근 ${s.recentN}문항 평균 ${s.avg}점` +
    (s.prevAvg != null ? ` (그 전 30문항 ${s.prevAvg}점)` : '');

  let html = '<div class="stats-block"><div class="block-title">자주 틀린 유형 <span class="hint">최근 ' +
    s.typeWindow + '문항 · 약점 보완 문항은 빼고 셈</span></div>';
  if (s.types.length) {
    const max = Math.max(...s.types.map((t) => t.count));
    html += s.types.map((t) =>
      `<div class="bar-row"><span class="bar-label">${esc(t.ko)}</span>` +
      `<span class="bar"><span class="bar-fill ${esc(t.type)}" style="width:${Math.round(t.count / max * 100)}%"></span></span>` +
      `<span class="bar-n">${t.count}</span></div>` +
      (t.examples.length ? `<div class="bar-ex">${t.examples.map((x) =>
        (x.original ? `<span class="o">${esc(x.original)}</span> → ` : '') + `<span class="f">${esc(x.fix)}</span>`).join(' · ')}</div>` : '')
    ).join('');
  } else {
    html += '<div class="muted">아직 교정 기록이 적어요.</div>';
  }
  html += '</div>';

  if (s.sections.length) {
    html += '<div class="stats-block"><div class="block-title">섹션별 평균 <span class="hint">최근 60문항</span></div><div class="sec-avgs">' +
      s.sections.map((x) => `<span class="sec-avg"><b>${esc(x.ko)}</b> ${x.avg}점 <span class="muted">(${x.n})</span></span>`).join('') +
      '</div></div>';
  }
  $('statsBody').innerHTML = html + nextLine;
}

// ---- 우리 연구실 -------------------------------------------------------------
let labPoll = null;
let labDirty = false; // 기준 글을 고치는 중이면 새로 받아 온 글로 덮지 않음

const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
const fileIcon = (name) => /\.pdf$/i.test(name) ? '📕' : /\.docx$/i.test(name) ? '📘' : '📄';
function fmtTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function applyLab(info) {
  state.lab = info;
  $('labBtn').textContent = info.enabled ? '🏫 우리 연구실 ✓' : '🏫 우리 연구실';
  $('labBtn').classList.toggle('on', !!info.enabled);
  $('labNote').hidden = !info.enabled;
  if (!$('lab').hidden) renderLab(info);
  if (info.building && !labPoll) labPoll = setInterval(pollLab, 4000);
  if (!info.building && labPoll) { clearInterval(labPoll); labPoll = null; }
}
async function pollLab() {
  try { applyLab(await api('GET', '/api/lab')); } catch (_) { /* 다음 번에 다시 */ }
}
function openLab() {
  $('lab').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (state.lab) renderLab(state.lab);
  pollLab();
}

function renderLab(info) {
  const files = info.files || [];
  $('labMax').textContent = info.maxFiles || 6;
  $('labSub').textContent = info.enabled ? '채점에 반영 중' : info.guide ? '기준은 있지만 꺼 둠' : '아직 기준 없음';

  let html = files.length
    ? files.map((f) =>
      `<div class="lab-file"><span class="lab-fname">${fileIcon(f.name)} ${esc(f.name)}` +
      `${f.note ? `<span class="lab-fnote">⚠ ${esc(f.note)}</span>` : ''}</span>` +
      `<span class="lab-fsize">${fmtSize(f.size)}</span>` +
      `<select class="lab-kind" data-name="${esc(f.name)}"${info.building ? ' disabled' : ''}>` +
      `<option value="paper"${f.kind === 'paper' ? ' selected' : ''}>논문</option>` +
      `<option value="edit"${f.kind === 'edit' ? ' selected' : ''}>교수님 첨삭본</option></select>` +
      `<button class="btn-ghost sm lab-del" data-name="${esc(f.name)}"${info.building ? ' disabled' : ''} title="이 앱에서만 지워요">✕</button></div>`
    ).join('')
    : '<div class="muted">아직 올린 파일이 없어요.</div>';
  if (info.changed && info.guide) {
    html += '<div class="lab-changed">올린 파일이 기준을 만든 뒤에 바뀌었어요. <b>다시 만들기</b>를 누르면 반영돼요.</div>';
  }
  $('labFiles').innerHTML = html;

  const b = $('labBuildBtn');
  b.textContent = info.building ? '만드는 중…' : info.guide ? '연구실 기준 다시 만들기' : '연구실 기준 만들기';
  b.disabled = info.building || !files.length;
  $('labFile').disabled = !!info.building;
  if (info.building) setLabStatus('논문을 읽고 기준을 만드는 중… (파일 수에 따라 1~3분, 창을 닫아도 계속돼요)', true);
  else if (info.lastError) setLabStatus('만들기 실패: ' + info.lastError, false);
  else setLabStatus('', false);

  $('labGuideWrap').hidden = !info.guide;
  if (info.guide) {
    if (!labDirty) $('labGuide').value = info.guide;
    $('labEnabled').checked = !!info.enabled;
    const read = (info.papersRead || []).map((p) => p.title || p.file).filter(Boolean);
    $('labMeta').innerHTML = (info.builtAt ? `${esc(fmtTime(info.builtAt))} 만듦` : '') +
      (read.length ? ` · 읽은 파일 ${read.length}개 <span class="muted" title="${esc(read.join('\n'))}">ⓘ</span>` : '');
  }
}
function setLabStatus(msg, spin) {
  const s = $('labStatus'); s.textContent = msg; s.className = 'status' + (spin ? ' spin' : '');
}

async function uploadLabFiles(list) {
  const files = Array.from(list || []);
  if (!files.length) return;
  let ok = 0;
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    setLabStatus(`올리는 중… ${i + 1}/${files.length} ${f.name}`, true);
    try {
      const r = await fetch('/api/lab/upload', {
        method: 'POST',
        headers: { 'X-WC': '1', 'X-File-Name': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' },
        body: f,
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      applyLab(j);
      renderLab(j);
      ok++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  const head = failed.length ? `${ok}개 올림 · ${failed.length}개 못 올림 — ${failed.join(' / ')}` : `${ok}개 올림`;
  setLabStatus(ok ? `${head}${failed.length ? '' : ` — 이제 '연구실 기준 ${state.lab && state.lab.guide ? '다시 ' : ''}만들기'를 누르세요.`}` : head, false);
}

async function buildLab() {
  if (state.lab && state.lab.guide && !confirm('지금 기준을 새로 만든 기준으로 바꿀까요? (직접 고친 내용도 바뀌어요)')) return;
  try {
    labDirty = false;
    applyLab(await api('POST', '/api/lab/build', {}));
    renderLab(state.lab);
  } catch (e) { setLabStatus('만들기 실패: ' + e.message, false); }
}

async function saveLab(patch, msg) {
  try {
    const info = await api('POST', '/api/lab/save', patch);
    if ('guide' in patch) labDirty = false;
    applyLab(info);
    renderLab(info);
    $('labSaveStatus').textContent = msg || '';
  } catch (e) { $('labSaveStatus').textContent = '저장 실패: ' + e.message; }
}

$('labBtn').addEventListener('click', () => { if ($('lab').hidden) openLab(); else $('lab').hidden = true; });
$('labClose').addEventListener('click', () => { $('lab').hidden = true; });
$('labFile').addEventListener('change', (e) => { uploadLabFiles(e.target.files); e.target.value = ''; });
const drop = $('labDrop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => { if (!(state.lab && state.lab.building)) uploadLabFiles(e.dataTransfer.files); });
$('labFiles').addEventListener('click', async (e) => {
  const b = e.target.closest('.lab-del'); if (!b) return;
  if (!confirm(`'${b.dataset.name}'을(를) 우리 연구실에서 지울까요?\n(원래 갖고 있던 파일은 그대로 있어요)`)) return;
  try { const info = await api('POST', '/api/lab/delete', { name: b.dataset.name }); applyLab(info); renderLab(info); }
  catch (err) { setLabStatus('지우기 실패: ' + err.message, false); }
});
$('labFiles').addEventListener('change', async (e) => {
  const s = e.target.closest('.lab-kind'); if (!s) return;
  try { const info = await api('POST', '/api/lab/kind', { name: s.dataset.name, kind: s.value }); applyLab(info); renderLab(info); }
  catch (err) { setLabStatus('바꾸기 실패: ' + err.message, false); }
});
$('labBuildBtn').addEventListener('click', buildLab);
$('labGuide').addEventListener('input', () => { labDirty = true; $('labSaveStatus').textContent = '저장 안 됨'; });
$('labSaveBtn').addEventListener('click', () => saveLab({ guide: $('labGuide').value }, '저장했어요 — 다음 채점부터 반영'));
$('labEnabled').addEventListener('change', (e) =>
  saveLab({ enabled: e.target.checked }, e.target.checked ? '채점에 반영해요' : '채점에 반영하지 않아요'));

// ---- 내 랩노트 ---------------------------------------------------------------
function applyNotes(info) {
  state.notes = info;
  const up = info.using === 'upload';
  $('notesBtn').textContent = up ? '📒 내 랩노트 ✓' : '📒 내 랩노트';
  $('notesBtn').classList.toggle('on', up);
  if (!$('notes').hidden) renderNotes(info);
}
async function pollNotes() {
  try { applyNotes(await api('GET', '/api/mynotes')); } catch (_) { /* 다음 번에 다시 */ }
}
function openNotes() {
  $('notes').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (state.notes) renderNotes(state.notes);
  pollNotes();
}
function renderNotes(info) {
  const files = info.files || [];
  const up = info.using === 'upload';
  $('notesMax').textContent = info.maxFiles || 30;
  $('notesSub').textContent = up ? '올린 랩노트로 문제를 내요' : '노트 폴더로 문제를 내요';
  // 문제 소재 고르기(올린 노트가 없으면 '올린 랩노트'는 못 고름)
  for (const b of document.querySelectorAll('#srcSeg .seg-btn')) {
    b.classList.toggle('on', b.dataset.src === info.using);
    if (b.dataset.src === 'upload') {
      b.disabled = !info.canUpload;
      b.title = info.canUpload ? '' : '먼저 아래에 랩노트를 올려 주세요';
    }
  }
  $('notesFiles').innerHTML = files.length
    ? files.map((f) =>
      `<div class="lab-file"><span class="lab-fname">${fileIcon(f.name)} ${esc(f.name)}</span>` +
      `<span class="lab-fsize">${fmtSize(f.size)} · 문제 소재 ${f.pieces}곳</span>` +
      `<button class="btn-ghost sm notes-del" data-name="${esc(f.name)}" title="이 앱에서만 지워요">✕</button></div>`
    ).join('')
    : '<div class="muted">아직 올린 랩노트가 없어요.</div>';
  $('notesSource').innerHTML = up
    ? `<b>올린 랩노트 ${files.length}개</b> · 문제로 쓸 수 있는 곳 ${info.totalPieces}곳`
    : `<b>노트 폴더</b> ${esc(info.vaultLabel || '')} · 노트 ${info.vaultCount}개`;
  // 지금 세트가 지금 소재와 다를 때만 새 세트 버튼을 보여 줌
  const mismatch = state.setFrom && state.setFrom !== info.using;
  $('notesSetBtn').hidden = !mismatch;
  $('notesSetBtn').textContent = up ? '올린 랩노트로 새 세트 만들기' : '노트 폴더로 새 세트 만들기';
}
function setNotesStatus(msg, spin) {
  const s = $('notesStatus'); s.textContent = msg; s.className = 'status' + (spin ? ' spin' : '');
}
async function uploadNoteFiles(list) {
  const files = Array.from(list || []);
  if (!files.length) return;
  let ok = 0;
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    setNotesStatus(`올리는 중… ${i + 1}/${files.length} ${f.name}`, true);
    try {
      const r = await fetch('/api/mynotes/upload', {
        method: 'POST',
        headers: { 'X-WC': '1', 'X-File-Name': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' },
        body: f,
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      applyNotes(j);
      renderNotes(j);
      ok++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  if (failed.length) {
    setNotesStatus(`${ok}개 올림 · ${failed.length}개 못 올림 — ${failed.join(' / ')}`, false);
    return;
  }
  setNotesStatus(state.notes && state.notes.using === 'upload'
    ? `${ok}개 올림 — 다음 새 세트부터 반영돼요.`
    : `${ok}개 올림 — 위에서 '📒 올린 랩노트'를 고르면 이 노트로 문제를 내요.`, false);
}

$('notesBtn').addEventListener('click', () => { if ($('notes').hidden) openNotes(); else $('notes').hidden = true; });
$('notesClose').addEventListener('click', () => { $('notes').hidden = true; });
$('notesFile').addEventListener('change', (e) => { uploadNoteFiles(e.target.files); e.target.value = ''; });
const notesDrop = $('notesDrop');
['dragenter', 'dragover'].forEach((ev) => notesDrop.addEventListener(ev, (e) => { e.preventDefault(); notesDrop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => notesDrop.addEventListener(ev, (e) => { e.preventDefault(); notesDrop.classList.remove('over'); }));
notesDrop.addEventListener('drop', (e) => uploadNoteFiles(e.dataTransfer.files));
$('notesFiles').addEventListener('click', async (e) => {
  const b = e.target.closest('.notes-del'); if (!b) return;
  if (!confirm(`'${b.dataset.name}'을(를) 내 랩노트에서 지울까요?
(원래 갖고 있던 파일은 그대로 있어요)`)) return;
  try {
    const info = await api('POST', '/api/mynotes/delete', { name: b.dataset.name });
    applyNotes(info); renderNotes(info);
    setNotesStatus(info.canUpload ? '지웠어요.' : '지웠어요 — 올린 랩노트가 없어 노트 폴더로 문제를 내요.', false);
  } catch (err) { setNotesStatus('지우기 실패: ' + err.message, false); }
});
$('srcSeg').addEventListener('click', async (e) => {
  const b = e.target.closest('.seg-btn'); if (!b || b.disabled || b.classList.contains('on')) return;
  try {
    const info = await api('POST', '/api/mynotes/source', { source: b.dataset.src });
    applyNotes(info); renderNotes(info);
    setNotesStatus(info.using === 'upload' ? '올린 랩노트로 바꿨어요.' : '노트 폴더로 바꿨어요.', false);
  } catch (err) { setNotesStatus('바꾸기 실패: ' + err.message, false); }
});
$('notesSetBtn').addEventListener('click', () => { $('notes').hidden = true; setNotesStatus('', false); loadSet(true); });

// ---- 이벤트 ----------------------------------------------------------------
$('dots').addEventListener('click', (e) => {
  const t = e.target.closest('.dot'); if (!t || t.dataset.i == null) return;
  const i = parseInt(t.dataset.i, 10);
  if (isNaN(i) || i === state.idx) return;
  saveDraft();
  state.idx = i;
  renderExercise();
});
$('gradeBtn').addEventListener('click', grade);
$('nextBtn').addEventListener('click', next);
$('newSetBtn').addEventListener('click', () => loadSet(true));
$('newSetTop').addEventListener('click', () => {
  if (confirm('지금 세트를 버리고 새 7문항을 만들까요?')) loadSet(true);
});
$('statsBtn').addEventListener('click', () => { if ($('stats').hidden) openStats(); else $('stats').hidden = true; });
$('statsClose').addEventListener('click', () => { $('stats').hidden = true; });

pollLab();
api('GET', '/api/mynotes').then(applyNotes).catch(() => {}).finally(() => loadSet(false));
