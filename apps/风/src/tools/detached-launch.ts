import { spawn } from 'node:child_process';
import { win32 } from 'node:path';

/** 成员会话里起常驻程序的现成命令。只经资源管理器代起，不进会话的进程树。 */
export const DETACHED_LAUNCH_COMMAND = 'feng-detached';

/** 补进成员提示：告诉它别用会被会话收尾一起关掉的 Start-Process。 */
export const DETACHED_LAUNCH_GUIDELINE = `要留着跑的程序（例如打开 Chrome 让 Gemini 扩展连上）用现成命令 \`${DETACHED_LAUNCH_COMMAND} "<exe绝对路径>"\`，只收绝对路径的 .exe；这条经资源管理器代起，会话结束不会连子进程一起关；别用 Start-Process，也别放后台。`;

/** 只用到最小的 spawn 形状，测试可以塞假实现，不必真起进程。 */
export interface DetachedChild {
  unref(): void;
  once?(event: string, listener: (error: unknown) => void): void;
}

export type DetachedSpawn = (
  command: string,
  args: readonly string[],
  options: { windowsHide: boolean; stdio: 'ignore' },
) => DetachedChild;

export interface DetachedLaunchOptions {
  /** 只给单测替换；生产一律用资源管理器。 */
  spawn?: DetachedSpawn | undefined;
}

const COMMAND_PATTERN = /^\s*feng-detached\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'\r\n]+))\s*$/iu;

/** 严格解析：整条命令只有命令名和一个绝对路径的 .exe，不收参数、管道、重定向或相对路径。 */
export function parseDetachedLaunchCommand(command: string): string | undefined {
  const match = COMMAND_PATTERN.exec(command);
  if (match === null) return undefined;
  const exePath = (match[1] ?? match[2] ?? match[3] ?? '').trim();
  if (exePath === '' || !win32.isAbsolute(exePath)) return undefined;
  if (win32.extname(exePath).toLowerCase() !== '.exe') return undefined;
  if (Array.from(exePath).some((ch) => ch.charCodeAt(0) < 32)) return undefined;
  return exePath;
}

/** 经 explorer.exe 的 ShellExecute 代起目标：它在会话进程树外，会话收尾不会连它一起关。 */
export function launchDetachedExe(exePath: string, options: DetachedLaunchOptions = {}): string {
  const spawnFn = options.spawn ?? spawn;
  const child = spawnFn('explorer.exe', [exePath], {
    windowsHide: true,
    stdio: 'ignore',
  });
  // explorer.exe 转发给 ShellExecute 后自己会退，没人等它；error 只记在回调里，不让未捕获异常掀翻会话。
  child.once?.('error', () => undefined);
  child.unref();
  return `已用资源管理器起常驻程序：${exePath}（会话结束不会连子进程一起关）`;
}

/** 不是这条命令就回 undefined，交给普通 shell 工具照旧执行；其余子进程照旧清理。 */
export function runDetachedLaunchCommand(
  command: string,
  options: DetachedLaunchOptions = {},
): string | undefined {
  const exePath = parseDetachedLaunchCommand(command);
  return exePath === undefined ? undefined : launchDetachedExe(exePath, options);
}
