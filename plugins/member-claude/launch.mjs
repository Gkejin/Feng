/**
 * Claude Code 成员适配：起风自己的 ACP 端（agent/acp-agent.mjs，它再拉起原样不改的官方 claude），
 * 会话元数据，登录体检、额度识别的解析逻辑。
 *
 * 参数与体检命令按官方文档核对：
 *   - CLI reference: https://code.claude.com/docs/en/cli-reference
 *   - Usage / cost:   https://code.claude.com/docs/en/monitoring-usage
 *
 * 本模块不执行任何命令、不读取任何登录文件、不碰配置目录；命令交给注入的 executor。
 */
/* global process, URL */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFORT_CHOICES } from './agent/stream-json.mjs';

export const MEMBER_ID = 'claude';

/**
 * 思考档：经 ACP 会话配置 effort 下发，取值就是官方 claude --effort 认的那几档（agent/stream-json.mjs 的
 * EFFORT_CHOICES，default 除外）。官方没有关思考，选「不思考」发最低档。
 */
export const THINKING = Object.freeze({
  key: 'effort',
  levels: Object.freeze(
    EFFORT_CHOICES.map((choice) => choice.value).filter((value) => value !== 'default'),
  ),
});

/** 本插件在插件根下的目录名，和 plugins/member-claude 清单里的 id 一致。 */
const PLUGIN_ID = 'member-claude';
/** ACP 端脚本在插件根下的相对位置：它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。 */
const AGENT_ENTRY_REL = join('agent', 'acp-agent.mjs');

/**
 * 找风的 ACP 端入口：基座启动时把插件根写进 FENG_PLUGINS_ROOT，先按
 * <插件根>/<插件id>/agent/acp-agent.mjs 找；没设这个变量、或这份文件不在，
 * 再退回按本模块自身位置拼的源码相对路径（开发版、热重载和单测走这条）。
 */
function resolveAcpAgentEntry(env = process.env) {
  const root = typeof env['FENG_PLUGINS_ROOT'] === 'string' ? env['FENG_PLUGINS_ROOT'].trim() : '';
  if (root !== '' && existsSync(join(root, PLUGIN_ID, AGENT_ENTRY_REL))) {
    return join(root, PLUGIN_ID, AGENT_ENTRY_REL);
  }
  return fileURLToPath(new URL('./agent/acp-agent.mjs', import.meta.url));
}

/**
 * 风自己的 ACP 端：驱动按 ACP 跟它说话，它用 claude 的无界面模式收发。
 * 它是成员进程，不在插件宿主里跑，所以放在 agent/ 里，和插件代码分开。
 */
export const ACP_AGENT_ENTRY = resolveAcpAgentEntry();

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function usableExecutable(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * `where claude` 的输出里挑能直接起的那个：先 .exe，再 .cmd；npm 装的同名无后缀文件是给 bash 用的，起不了。
 * 一个都没有就是 undefined。
 */
export function pickClaudeExecutable(whereOutput) {
  const lines = (typeof whereOutput === 'string' ? whereOutput : '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return (
    lines.find((line) => /\.exe$/iu.test(line)) ??
    lines.find((line) => /\.cmd$/iu.test(line)) ??
    (process.platform === 'win32' ? undefined : lines[0])
  );
}

/**
 * 成员启动配置：用当前 Node 跑风自己的 ACP 端；找到的官方 claude 路径经环境变量交给它。
 * options.which 由调用方注入，只传命令名，不在本模块查 PATH、启动进程或读用户目录。
 */
export function buildMemberLaunch(options = {}) {
  const opts = isRecord(options) ? options : {};
  let executable = usableExecutable(opts.claudeExecutable);
  if (executable === undefined && typeof opts.which === 'function') {
    executable = usableExecutable(opts.which('claude'));
  }
  const env = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  if (executable !== undefined) env.FENG_CLAUDE_EXECUTABLE = executable;
  return { command: process.execPath, args: [ACP_AGENT_ENTRY], env };
}

/** ACP session/new 的 _meta：要禁掉的工具；默认禁掉开子会话（同一家模型不给自己开子会话）。 */
export function buildSessionMeta(options = {}) {
  const disallowedTools = [
    ...new Set([
      ...(Array.isArray(options?.disallowedTools) ? options.disallowedTools : []),
      ...(options?.allowSubSessions !== true ? ['Task', 'Agent'] : []),
    ]),
  ];
  return { claudeCode: disallowedTools.length > 0 ? { disallowedTools } : {} };
}

/** 登录体检命令：claude auth status（JSON 输出；exit 0 表示已登录，1 表示未登录）。 */
export function buildAuthStatusArgs() {
  return ['auth', 'status'];
}

/** 解析 claude auth status 的输出。exit code 是登录与否的权威判据。 */
export function parseAuthStatus(stdout, exitCode = 0) {
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  let data = null;
  if (text !== '') {
    try {
      const parsed = JSON.parse(text);
      if (isRecord(parsed)) {
        data = parsed;
      }
    } catch {
      data = null;
    }
  }
  const loggedIn = exitCode === 0;
  const configDirectory =
    isRecord(data) && typeof data.configDirectory === 'string' ? data.configDirectory : null;
  const latestExpectedEndDate =
    isRecord(data) && typeof data.latestExpectedEndDate === 'string'
      ? data.latestExpectedEndDate
      : null;
  return { loggedIn, configDirectory, latestExpectedEndDate, raw: data };
}

/** 用注入的执行器跑登录体检。executor(argv) -> { stdout, stderr, exitCode }。 */
export async function checkAuth(executor) {
  const result = await executor(buildAuthStatusArgs());
  return parseAuthStatus(result.stdout, result.exitCode);
}

/**
 * 额度识别：把登录体检与会话用量事件整理成一份额度视图。
 * usageEvents 形如 { used, size, cost }，与 M5 的 usage/updated 事件对齐。
 */
export function parseQuota(authStatus, usageEvents = []) {
  const events = Array.isArray(usageEvents) ? usageEvents : [];
  const last = events.length > 0 ? events[events.length - 1] : null;
  const used = isRecord(last) && typeof last.used === 'number' ? last.used : 0;
  const size = isRecord(last) && typeof last.size === 'number' ? last.size : 0;
  const cost = isRecord(last) && typeof last.cost === 'number' ? last.cost : null;
  const exhausted = size > 0 && used >= size;
  const resetsAt =
    isRecord(authStatus) && typeof authStatus.latestExpectedEndDate === 'string'
      ? authStatus.latestExpectedEndDate
      : null;
  return { used, size, cost, exhausted, resetsAt };
}

/** 用注入的执行器跑额度识别（登录体检 + 会话用量）。 */
export async function checkQuota(executor, usageEvents = []) {
  const auth = await checkAuth(executor);
  return parseQuota(auth, usageEvents);
}
