// 공용 유틸 — 날짜 포맷, 모델 JSON 파싱, HTML 이스케이프
'use strict';

// 로컬 날짜를 vault 규칙(YY.MM.DD)과 ISO(YYYY-MM-DD)로
function dateParts(d) {
  const dt = d || new Date();
  const yy = String(dt.getFullYear()).slice(2);
  const yyyy = String(dt.getFullYear());
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return {
    yymmdd: `${yy}.${mm}.${dd}`,   // 26.06.19
    iso: `${yyyy}-${mm}-${dd}`,      // 2026-06-19
    dayOfYear: dayOfYear(dt),
  };
}

function dayOfYear(dt) {
  const start = new Date(dt.getFullYear(), 0, 0);
  const diff = dt - start;
  return Math.floor(diff / 86400000);
}

// 모델이 코드펜스/잡설을 붙여도 JSON만 뽑아 파싱
function parseModelJson(text) {
  if (text && typeof text === 'object') return text;
  let t = String(text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first === -1 || last === -1 || last < first) {
    throw new Error('JSON 객체를 찾지 못함: ' + t.slice(0, 200));
  }
  return JSON.parse(t.slice(first, last + 1));
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = { dateParts, dayOfYear, parseModelJson, escapeHtml };
