/** 任务中心：核提交号的异步核对（经基座执行器跑 git）。 */

import { outOfScope } from '../center/scope.mjs';
import { str } from '../center/core.mjs';

/**
 * 用基座注入的执行器跑 git 的参数：exec.run('git', ['-C', dir, ...args], { timeoutMs: 5000 })。
 * 核提交号的几条命令都是很快的只读命令，5 秒到点算核不了。
 */
export const COMMIT_CHECK_TIMEOUT_MS = 5_000;

/**
 * 起进程能力由基座注入，本模块不直接引 child_process。
 * exec 为空、起不来、超时都返回 null，调用方按核不了放行，不当成提交号不存在。
 */
export function runGitWith(exec) {
  return async function runGit(dir, args) {
    if (typeof exec !== 'object' || exec === null || typeof exec.run !== 'function') return null;
    let result;
    try {
      result = await exec.run('git', ['-C', dir, ...args], {
        timeoutMs: COMMIT_CHECK_TIMEOUT_MS,
      });
    } catch {
      return null;
    }
    if (result?.timedOut === true) return null;
    if (typeof result?.code !== 'number') return null;
    return { ok: result.code === 0, out: String(result?.stdout ?? '').trim() };
  };
}

/**
 * git 在 core.quotepath 默认开着时，会把非 ASCII 文件名写成 "docs/\350\257\264..."。
 * 退回原因和 files 要给人看，按 C 风格转义还原成 UTF-8 原路径。
 */
export function decodeGitPath(raw) {
  const text = str(raw);
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const inner = text.slice(1, -1);
  const bytes = [];
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char !== '\\') {
      const code = char.codePointAt(0) ?? 0;
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000)
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      continue;
    }
    const next = inner[index + 1] ?? '';
    const octal = inner.slice(index + 1, index + 4);
    if (/^[0-7]{3}$/u.test(octal)) {
      bytes.push(Number.parseInt(octal, 8));
      index += 3;
      continue;
    }
    const escapes = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 };
    bytes.push(escapes[next] ?? next.charCodeAt(0));
    index += 1;
  }
  try {
    return decodeURIComponent(
      bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''),
    );
  } catch {
    return text;
  }
}

/**
 * 交回核真：提交号得在任务仓库里真实存在，提交改的文件也得在这件的写范围里
 * （12-06 t1180 交回贴了个不存在的 a3f9c21、目录也不存在，任务中心照收成待验收）。
 * 写范围判定和交回时同一套（center/scope.mjs 的 outOfScope），git 改由参数 runGit(dir, args) 异步跑。
 * 返回 { reason, verified, files }：reason 是退回原因，verified 表示确实核过，files 是提交改动文件及 A/M/D 状态。
 * 核不了时 reason 空、verified 假，照旧放行（仓库位置不是能读的工作副本时）。
 */
export async function checkCommits(task, hashes, summary, runGit) {
  const result = { reason: '', verified: false, files: [] };
  const dir = str(task.workspace?.path) || str(task.repoPath);
  if (dir === '') return result;
  // 顺便问出仓库根到这层目录的前缀：git show 报的是仓库根相对的路径。
  // 问不出来（没克隆、路径瞎写、git 起不来）就是核不了：照旧放行，不自作主张拦。
  const probe = await runGit(dir, ['rev-parse', '--show-prefix']);
  if (probe === null || !probe.ok) return result;
  result.verified = true;
  if (hashes.length === 0) {
    // 要改文件的件在能核的仓库里写着做完，却一个提交号都没贴：没编号无从核改动，退回重交。
    if (!task.readOnly && summary.includes('做完')) {
      result.reason = '交回写了做完，却没写提交号：贴 git log -1 原文重交';
    }
    return result;
  }
  const prefix = probe.out === '' ? '' : `${probe.out.replace(/\/+$/u, '')}/`;
  const outside = [];
  for (const hash of hashes) {
    const typed = await runGit(dir, ['cat-file', '-t', hash]);
    if (typed === null) {
      result.verified = false;
      return result;
    }
    if (!typed.ok || typed.out === '') {
      result.reason = `提交号 ${hash} 在仓库里不存在，贴 git log -1 原文重交`;
      return result;
    }
    // 只读件不改文件，核到存在就够了；要改文件的件还得看改动在不在写范围里。
    if (task.readOnly) continue;
    const shown = await runGit(dir, ['show', '--name-status', '--pretty=format:', hash]);
    if (shown === null) {
      result.verified = false;
      return result;
    }
    if (!shown.ok) {
      result.reason = `提交号 ${hash} 改了哪些文件读不出来，贴 git log -1 原文重交`;
      return result;
    }
    const files = shown.out
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line) => {
        const [status, ...rest] = line.split('\t');
        const raw = decodeGitPath(rest[rest.length - 1] ?? '');
        const path = prefix !== '' && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
        return { status: str(status).trim(), path };
      })
      .filter((file) => file.path !== '');
    result.files.push(...files);
    outside.push(
      ...outOfScope(
        task,
        files.map((file) => file.path),
      ).map((file) => `${hash} 改了 ${file}`),
    );
  }
  if (outside.length > 0) {
    result.reason = `提交号改的文件在写范围以外：${outside.join('、')}。改回去再交，确实要改就报卡住让调度改范围`;
  }
  return result;
}
