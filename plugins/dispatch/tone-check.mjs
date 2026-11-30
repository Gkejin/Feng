/* global process */
/** M9 口吻检查：脚本路径从配置/环境来，仓库不写死 Ai-Memory 绝对路径；测试可注入假检查器。 */
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

function normalize(result, skipped = false) {
  if (typeof result === 'boolean') {
    return { ok: result, skipped, problems: [], reason: '' };
  }
  const value = result ?? {};
  const problems = Array.isArray(value.problems)
    ? value.problems.filter((item) => item !== '')
    : [];
  return {
    ok: typeof value.ok === 'boolean' ? value.ok : problems.length === 0,
    skipped: typeof value.skipped === 'boolean' ? value.skipped : skipped,
    problems,
    reason: typeof value.reason === 'string' ? value.reason : '',
  };
}

export function configuredScriptPath(options = {}) {
  if (typeof options.scriptPath === 'string' && options.scriptPath !== '') {
    return options.scriptPath;
  }
  const fromEnv = process.env['FENG_TONE_CHECK_SCRIPT'];
  return typeof fromEnv === 'string' && fromEnv !== '' ? fromEnv : '';
}

/**
 * 真脚本用法见脚本头：node 任务卡口吻检查.cjs <任务卡文件>，有问题逐行列出并以 1 退出。
 * 临时任务卡的读写与脚本执行都走调用方从基座拿到的受控能力（ctx.fs / resources.exec），
 * 本模块不直接导入 node:fs / node:child_process。
 */
export async function runScriptCheck(scriptPath, text, deps) {
  if (
    deps === null ||
    typeof deps !== 'object' ||
    typeof deps.fs?.mkdir !== 'function' ||
    typeof deps.fs?.writeText !== 'function' ||
    typeof deps.fs?.remove !== 'function' ||
    typeof deps.exec?.run !== 'function'
  ) {
    return {
      ok: false,
      skipped: false,
      problems: ['口吻检查缺少受控文件/执行能力，无法运行脚本'],
      reason: '',
    };
  }
  const resolved = isAbsolute(scriptPath) ? scriptPath : resolve(process.cwd(), scriptPath);
  const dir = join(
    tmpdir(),
    `pa-tone-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const card = join(dir, 'task-card.md');
  try {
    await deps.fs.mkdir(dir);
    await deps.fs.writeText(card, text);
    const result = await deps.exec.run(process.execPath, [resolved, card]);
    if (result.timedOut === true) {
      return { ok: false, skipped: false, problems: ['口吻检查脚本超时，已终止'], reason: '' };
    }
    if (result.code === 0) {
      return { ok: true, skipped: false, problems: [], reason: '' };
    }
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const problems = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    return {
      ok: false,
      skipped: false,
      problems: problems.length > 0 ? problems : [`口吻检查脚本退出码 ${String(result.code)}`],
      reason: '',
    };
  } catch (error) {
    return {
      ok: false,
      skipped: false,
      problems: [error instanceof Error ? error.message : String(error)],
      reason: '',
    };
  } finally {
    await deps.fs.remove(dir).catch(() => {});
  }
}

export async function checkToneCard(text, options = {}) {
  if (typeof options.checker === 'function') {
    return normalize(await options.checker(text));
  }
  const scriptPath = configuredScriptPath(options);
  if (scriptPath === '') {
    return normalize({
      ok: true,
      skipped: true,
      problems: [],
      reason:
        '没配置口吻检查脚本，本次跳过；可设置 FENG_TONE_CHECK_SCRIPT 或派活时传 toneCheckScript。',
    });
  }
  const result = await runScriptCheck(scriptPath, text, options.deps);
  return normalize(result);
}
