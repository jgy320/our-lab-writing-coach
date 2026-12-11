// 공용 설정 — 경로/연구 분야/모델/포트 (한글·공백 경로 때문에 한 곳에서 관리)
//   처음에는 저장소 안의 예시 노트(examples/sample-vault)와 예시 분야로 바로 돌아간다.
//   내 노트·분야로 바꾸려면 아래 '내 노트'와 '내 연구 분야'를 고친다(README '자신의 연구 노트로 쓰기').
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = os.homedir(); // 예: C:\Users\내이름  /  /Users/내이름
const ROOT = path.join(__dirname, '..');

// ---- 내 노트 -----------------------------------------------------------------
// 노트 폴더: 내 노트가 모여 있는 맨 위 폴더(Obsidian이면 .obsidian 폴더가 있는 곳)
//   예) path.join(HOME, 'Documents', 'Obsidian Vault')
const VAULT = path.join(ROOT, 'examples', 'sample-vault');

// ---- claude 실행 파일 찾기: 환경 변수 CLAUDE_EXE → 흔한 설치 위치 → PATH -----------
function findClaude() {
  if (process.env.CLAUDE_EXE) return process.env.CLAUDE_EXE;
  const win = process.platform === 'win32';
  const cands = win
    ? [
      path.join(HOME, '.local', 'bin', 'claude.exe'), // 공식 설치 스크립트
      path.join(HOME, 'AppData', 'Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), // npm
    ]
    : [
      path.join(HOME, '.local', 'bin', 'claude'),
      path.join(HOME, '.claude', 'local', 'claude'),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (dir) cands.push(path.join(dir, win ? 'claude.exe' : 'claude'));
  }
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c; } catch (_) { /* 다음 후보 */ }
  }
  return cands[0]; // 못 찾으면 tools/check.cjs가 알려 준다
}

module.exports = {
  HOME,
  // shell:false 로 직접 실행할 claude 실행 파일. 못 찾으면 `where claude`(Windows) / `which claude`(Mac) 결과의 절대 경로를 넣는다.
  CLAUDE_EXE: findClaude(),
  NODE_EXE: process.execPath,

  VAULT,
  WRITING_LOG_DIR: path.join(VAULT, '영어라이팅'),                  // 학습 기록(채점 로그) 폴더
  HISTORY_FILE: path.join(VAULT, '영어라이팅', '약점기록.jsonl'),   // 약점 통계용 기록(채점마다 한 줄)
  // 문제 소재로 쓸 폴더 — VAULT 기준, 하위 폴더까지 찾는다. 예) ['실험 노트', '미팅']
  RESEARCH_FOLDERS: ['연구노트'],
  // 우리 연구실: 올린 논문·첨삭본(papers/)과 연구실 기준(guide.md)을 두는 폴더 — 노트 폴더 밖, 앱 폴더 안
  LAB_DIR: path.join(ROOT, 'lab'),
  // 내 랩노트: 화면에서 올린 랩노트(PDF·Word·txt·md)를 두는 폴더 — 앱 폴더 안.
  //   문제 소재는 화면에서 고른다: 위 노트 폴더(VAULT) 또는 올린 랩노트(처음엔 노트 폴더)
  NOTES_DIR: path.join(ROOT, 'my-notes'),

  // ---- 내 연구 분야 — 문제 만들기·채점 프롬프트에 들어간다 ---------------------------
  FIELD_KO: '광촉매 수처리(TiO2 나노입자, 수중 염료 분해)',             // 연구 분야 한 줄
  RESEARCHER_KO: 'TiO2 광촉매로 수중 염료를 분해하는 연구를 하는 대학원생',   // 연구자 소개
  JOURNALS: [                                                            // 기준으로 삼을 대표 저널 3~8개
    'Applied Catalysis B: Environmental',
    'Chemical Engineering Journal',
    'Journal of Hazardous Materials',
    'Water Research',
    'ACS ES&T Engineering',
  ],
  HINT_EXAMPLE: { en: 'pseudo-first-order rate constant', ko: '유사 1차 속도 상수' }, // 힌트 용어 예시

  // 모델
  MODEL_WRITING: 'opus',    // 라이팅: 세트 생성/채점 (최고 모델). 빠르게 쓰려면 'sonnet'

  // 서버
  PORT: Number(process.env.WC_PORT) || 8123, // 다른 앱이 8123을 쓰면 환경 변수 WC_PORT로 바꿔 띄운다(start-writing.bat 참고)
  HOST: '127.0.0.1',

  // 스폰 제어
  SPAWN_TIMEOUT_MS: 180000, // 기본 타임아웃
  MAX_CONCURRENT: 2,
};
