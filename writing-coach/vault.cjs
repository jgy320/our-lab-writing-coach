// vault 읽기 전용 헬퍼 — 모드5(데이터 기반 코칭)에서 실제 연구 노트를 컨텍스트로
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('../shared/config.cjs');

const VAULT_ABS = path.resolve(cfg.VAULT);
// 채점 기록 폴더(영어라이팅/)는 문제 소재에서 뺌 — 문제로 쓸 폴더를 볼트 전체('')로 잡아도 기록 노트가 섞이지 않게
const LOG_ABS = path.resolve(cfg.WRITING_LOG_DIR).toLowerCase();

// 날짜로 시작하는 노트 이름: "26.11.10 …" / "261119 …" / "2026-11-20 …"
const DATED = /^(\d{2}\.\d{2}\.\d{2}|\d{6}(?=[\s_])|\d{4}-\d{2}-\d{2})/;

// 최근 날짜형 .md 노트 목록, mtime 내림차순
//  - vault 루트는 바로 아래만, 연구 폴더(RESEARCH_FOLDERS)는 하위 폴더까지
//  - '.'·'_'로 시작하는 폴더(.obsidian, _archive, _템플릿 등)는 건너뜀
//  - OneDrive 파일은 reparse point라 Dirent 종류가 틀릴 수 있어 statSync로 판별
function recentNotes(limit) {
  limit = limit || 20;
  const out = [];
  const walk = (dir, depth) => {
    let names;
    try { names = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of names) {
      if (/^[._]/.test(name)) continue;
      const isNote = name.endsWith('.md');
      if (!isNote && depth <= 0) continue; // A1 ②: 문제로 쓸 폴더 안의 모든 .md (이름 날짜 검사 안 함)
      const fp = path.join(dir, name);
      let st;
      try { st = fs.statSync(fp); } catch (_) { continue; }
      if (isNote && st.isFile()) {
        out.push({ name: name.replace(/\.md$/, ''), rel: path.relative(cfg.VAULT, fp), mtime: st.mtimeMs });
      } else if (!isNote && st.isDirectory()) {
        if (path.resolve(fp).toLowerCase() === LOG_ABS) continue;
        walk(fp, depth - 1);
      }
    }
  };
  // 볼트 루트는 보지 않음 — 문제로 쓸 폴더(RESEARCH_FOLDERS)만
  for (const f of cfg.RESEARCH_FOLDERS) walk(path.join(cfg.VAULT, f), 5);
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

// rel 경로 노트 본문 읽기 (vault 밖 접근 차단)
function readNote(rel) {
  const fp = path.resolve(VAULT_ABS, rel);
  if (fp !== VAULT_ABS && !fp.startsWith(VAULT_ABS + path.sep)) {
    throw new Error('vault 밖 경로 접근 거부');
  }
  let text = fs.readFileSync(fp, 'utf-8');
  if (text.length > 8000) text = text.slice(0, 8000) + '\n…(생략)';
  return text;
}

// 프론트매터/이미지·CSV 임베드 제거 후 본문 발췌(번역 소재용)
function excerpt(text, max) {
  max = max || 1200;
  let t = String(text || '');
  t = t.replace(/^---[\s\S]*?---\s*/, '');          // YAML 프론트매터
  t = t.replace(/!\[\[[^\]]*\]\]/g, '');             // 임베드
  t = t.replace(/```[\s\S]*?```/g, '');              // 코드블록
  t = t.replace(/\n{3,}/g, '\n\n').trim();
  if (t.length > max) t = t.slice(0, max) + ' …';
  return t;
}

// 모든 YY.MM.DD*.md 노트 중 무작위 n개 (중복 없이), 발췌 포함
function randomNotes(n) {
  n = n || 6;
  const all = recentNotes(1000);                     // 루트+연구폴더 전체
  // Fisher–Yates 셔플 (일반 서버라 Math.random 사용 가능)
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  const out = [];
  for (const note of all) {
    if (out.length >= n) break;
    let body;
    try { body = readNote(note.rel); } catch (_) { continue; }
    const ex = excerpt(body, 1200);
    if (ex.length < 40) continue;                    // 내용이 거의 없는 노트 스킵
    out.push({ name: note.name, rel: note.rel, excerpt: ex });
  }
  return out;
}

module.exports = { recentNotes, readNote, randomNotes, excerpt };
