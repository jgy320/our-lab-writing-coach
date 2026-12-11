// claude.exe -p 헤드리스 스폰 래퍼
//  - 네이티브 exe 직접 spawn(shell:false) + 프롬프트는 stdin(한글/인용부호/긴 입력 안전)
//  - --output-format json → .result 반환, is_error 처리
//  - 타임아웃(SIGTERM→SIGKILL), 인프로세스 세마포어로 동시 실행 제한
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const cfg = require('./config.cjs');
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch (_) { return false; } };

let active = 0;
const queue = [];
function acquire() {
  return new Promise((resolve) => {
    if (active < cfg.MAX_CONCURRENT) { active++; resolve(); }
    else queue.push(resolve);
  });
}
function release() {
  active--;
  const next = queue.shift();
  if (next) { active++; next(); }
}

/**
 * @param {object} o
 * @param {string} o.prompt           stdin 으로 전달할 프롬프트
 * @param {string[]} [o.allowedTools]  예: ['WebSearch'] (없으면 도구 미부여)
 * @param {string} [o.model]
 * @param {string[]} [o.addDir]        --add-dir 대상(기본 vault)
 * @param {number} [o.timeout]         ms
 * @param {object} [o.jsonSchema]      --json-schema (구조 강제)
 * @returns {Promise<{text:string, raw:object}>}
 */
function runClaude(o) {
  const {
    prompt,
    allowedTools = [],
    model = cfg.MODEL_WRITING,
    addDir = [cfg.VAULT],
    timeout = cfg.SPAWN_TIMEOUT_MS,
    jsonSchema = null,
  } = o || {};

  if (!prompt || typeof prompt !== 'string') {
    return Promise.reject(new Error('runClaude: prompt(string) 필요'));
  }

  return acquire().then(() => new Promise((resolve, reject) => {
    const args = [
      '-p',
      '--output-format', 'json',
      '--model', model,
      '--permission-mode', 'bypassPermissions',
      '--no-session-persistence', // 호출마다 Claude Code 세션 기록이 쌓이지 않게. claude --help에 없으면 이 줄을 지운다
    ];
    if (allowedTools.length) args.push('--allowedTools', allowedTools.join(','));
    for (const d of addDir) if (isDir(d)) args.push('--add-dir', d); // 없는 폴더는 넘기지 않음
    if (jsonSchema) args.push('--json-schema', JSON.stringify(jsonSchema));

    let settled = false;
    const finish = (fn, val) => { if (!settled) { settled = true; release(); fn(val); } };

    let child;
    try {
      child = spawn(cfg.CLAUDE_EXE, args, {
        cwd: isDir(cfg.VAULT) ? cfg.VAULT : path.join(__dirname, '..'), // 노트 폴더가 없으면 앱 폴더에서(없는 폴더로 띄우면 ENOENT)
        shell: false,
        windowsHide: true,
        env: { ...process.env }, // ~/.claude 구독 OAuth 상속
      });
    } catch (e) {
      return finish(reject, e);
    }

    let out = '';
    let err = '';
    const killer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch (_) {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 3000);
    }, timeout);

    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });

    child.on('error', (e) => {
      clearTimeout(killer);
      finish(reject, new Error('claude 실행 실패: ' + e.message));
    });

    child.on('close', (code) => {
      clearTimeout(killer);
      if (code !== 0 && !out) {
        return finish(reject, new Error(`claude 종료코드 ${code}: ${err.slice(0, 500)}`));
      }
      let env;
      try {
        env = JSON.parse(out);
      } catch (e) {
        return finish(reject, new Error('claude JSON 파싱 실패: ' + out.slice(0, 300)));
      }
      if (env.is_error) {
        return finish(reject, new Error('claude is_error: ' + (env.result || env.subtype || 'unknown')));
      }
      finish(resolve, { text: env.result, raw: env });
    });

    child.stdin.on('error', () => {}); // EPIPE 방어
    child.stdin.write(prompt);
    child.stdin.end();
  }));
}

module.exports = { runClaude };
