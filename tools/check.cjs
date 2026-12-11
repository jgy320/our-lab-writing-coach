// 설치 점검 — node tools/check.cjs          설정·노트·포트 점검
//              node tools/check.cjs --ping   Claude 연결과 모델까지 짧게 불러 봄
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PING = process.argv.includes('--ping');
let bad = 0;
function show(pass, label, detail) {
  if (!pass) bad++;
  console.log(`${pass ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`);
}
function note(label, detail) {
  console.log(`⚠️  ${label}${detail ? ' — ' + detail : ''}`);
}

// 파일들에서 '〔'가 남은 줄 찾기 (md 파일은 `〔 〕`처럼 코드 표시로 적은 설명은 셈에서 뺌)
function leftovers(files) {
  const out = [];
  for (const f of files) {
    let t;
    try { t = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { continue; }
    t.split(/\r?\n/).forEach((line, i) => {
      const l = f.endsWith('.md') ? line.replace(/`〔[^`]*`/g, '') : line;
      if (l.includes('〔')) out.push(`${f}:${i + 1}`);
    });
  }
  return out;
}

(async () => {
  // 1) Node
  const major = parseInt(process.versions.node.split('.')[0], 10);
  show(major >= 18, 'Node.js 18 이상', process.version);

  // 2) 채울 자리
  const CODE = [
    'shared/config.cjs', 'shared/claude.cjs', 'shared/util.cjs',
    'writing-coach/server.cjs', 'writing-coach/prompts.cjs', 'writing-coach/vault.cjs',
    'writing-coach/public/index.html', 'writing-coach/public/app.js', 'writing-coach/public/app.css',
  ];
  const codeLeft = leftovers(CODE);
  show(codeLeft.length === 0, '코드의 채울 자리(〔 〕)',
    codeLeft.length ? `${codeLeft.length}곳 남음 → ${codeLeft.join(', ')}` : '없음');

  // 3) 설정 — claude 실행 파일, 노트 폴더
  const cfg = require(path.join(ROOT, 'shared', 'config.cjs'));
  const exeOk = fs.existsSync(cfg.CLAUDE_EXE);
  show(exeOk, 'claude 실행 파일', cfg.CLAUDE_EXE);
  if (exeOk) {
    const r = spawnSync(cfg.CLAUDE_EXE, ['--version'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    show(r.status === 0, 'claude --version', String(r.stdout || r.stderr || r.error || '').trim().split(/\r?\n/)[0]);
  }
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
  // 화면에서 문제 소재로 '올린 랩노트'를 골랐으면 노트 폴더는 안 읽으므로, 노트 폴더 문제는 경고로만 보여 준다
  const myNotes = require(path.join(ROOT, 'writing-coach', 'notes.cjs')).info();
  const uploaded = myNotes.using === 'upload';
  if (uploaded) show(true, '내 랩노트(화면에서 올린 노트)', `${myNotes.files.length}개 · 문제 소재 ${myNotes.totalPieces}곳 — 화면에서 '올린 랩노트'를 골라 이 노트로 문제를 냄`);
  else if (myNotes.canUpload) note('내 랩노트', `${myNotes.files.length}개 올려 둠 — 지금 문제 소재는 노트 폴더(화면에서 바꿀 수 있음)`);
  const vshow = uploaded ? (pass, label, detail) => (pass ? show(true, label, detail) : note(label, `${detail} (올린 랩노트를 쓰므로 괜찮음)`)) : show;
  vshow(isDir(cfg.VAULT), '노트 폴더(VAULT)', cfg.VAULT);
  for (const f of cfg.RESEARCH_FOLDERS || []) {
    const p = path.join(cfg.VAULT, f);
    vshow(isDir(p), '문제로 쓸 폴더', p);
  }

  // 4) 고를 수 있는 노트
  const vault = require(path.join(ROOT, 'writing-coach', 'vault.cjs'));
  const P = require(path.join(ROOT, 'writing-coach', 'prompts.cjs'));
  const notes = vault.recentNotes(1e6);
  const need = P.SECTIONS.length;
  vshow(notes.length >= need, `고를 수 있는 노트 ${need}개 이상`, `${notes.length}개`);
  for (const n of notes.slice(0, 5)) console.log('     · ' + n.rel);
  if (notes.length > 5) console.log(`     · … 외 ${notes.length - 5}개 (최근에 고친 순)`);

  // 5) 포트
  const free = await new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(cfg.PORT, cfg.HOST);
  });
  if (free) show(true, `포트 ${cfg.PORT}`, '비어 있음');
  else note(`포트 ${cfg.PORT}`, '이미 쓰는 중 — 앱이 켜져 있거나 다른 프로그램이 씀(README "잘 안 될 때"의 포트 바꾸기)');

  // 6) Claude 연결
  if (PING) {
    if (!exeOk) {
      show(false, 'Claude 연결', 'claude 실행 파일이 없어 건너뜀');
    } else {
      const { runClaude } = require(path.join(ROOT, 'shared', 'claude.cjs'));
      const { parseModelJson } = require(path.join(ROOT, 'shared', 'util.cjs'));
      const t0 = Date.now();
      try {
        const { text } = await runClaude({
          prompt: 'Output only this JSON and nothing else: {"ok": true}',
          model: cfg.MODEL_WRITING, timeout: 120000,
        });
        const j = parseModelJson(text);
        show(!!(j && j.ok === true), `Claude 연결(모델 ${cfg.MODEL_WRITING})`, `${((Date.now() - t0) / 1000).toFixed(1)}초`);
      } catch (e) {
        show(false, `Claude 연결(모델 ${cfg.MODEL_WRITING})`, String(e.message).slice(0, 300));
      }
    }
  } else {
    console.log('   (Claude 연결까지 보려면: node tools/check.cjs --ping)');
  }

  console.log(bad ? `\n❌ ${bad}개 문제` : '\n✅ 모두 통과');
  process.exitCode = bad ? 1 : 0;
})();
