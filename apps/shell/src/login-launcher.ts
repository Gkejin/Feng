import type { PortableActionResult } from '@feng/contracts';

/**
 * 「去登录」：开一个终端窗口跑那一家官方程序自己的登录命令，账号和登录文件应用一概不碰。
 * 窗口关掉后回调一次，调用方据此叫体检重查。命令只收有官方出处的，查不到出处的成员不给这个按钮。
 */

export interface LoginCommand {
  /** 终端窗口的标题。 */
  readonly title: string;
  /** 在新窗口里跑的命令行。 */
  readonly command: string;
}

/**
 * 成员编号对应的官方登录命令：
 * Claude Code 用 `claude auth login`（订阅账号）；Codex 用 `codex login`（ChatGPT 登录）。
 */
export const LOGIN_COMMANDS: Readonly<Record<string, LoginCommand>> = {
  claude: { title: 'Claude Code 登录', command: 'claude auth login' },
  codex: { title: 'Codex 登录', command: 'codex login' },
};

export interface ChildLike {
  once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): unknown;
}

export interface LoginLaunchDeps {
  readonly platform: NodeJS.Platform;
  /** cmd.exe 的完整路径，取 %ComSpec%。 */
  readonly comspec: string;
  readonly spawn: (
    file: string,
    args: readonly string[],
    options: {
      readonly windowsVerbatimArguments: true;
      readonly windowsHide: true;
      readonly stdio: 'ignore';
    },
  ) => ChildLike;
}

/**
 * 拼给 cmd.exe 的参数：外层 cmd 不显示窗口，只负责 `start /wait` 开一个新终端窗口，
 * 新窗口 `/k` 跑完登录命令后留着给用户看结果，用户关掉它时外层 cmd 才退出。
 */
export function buildLoginArgs(comspec: string, login: LoginCommand): readonly string[] {
  return ['/d', '/s', '/c', `"start "${login.title}" /wait "${comspec}" /k ${login.command}"`];
}

export function launchLogin(
  memberId: string,
  deps: LoginLaunchDeps,
  onClosed: () => void,
): PortableActionResult {
  if (deps.platform !== 'win32') {
    return { ok: false, reason: '只有 Windows 上能打开登录窗口' };
  }
  const login = LOGIN_COMMANDS[memberId];
  if (login === undefined) {
    return { ok: false, reason: '这个成员没有能直接打开的官方登录窗口' };
  }
  let child: ChildLike;
  try {
    child = deps.spawn(deps.comspec, buildLoginArgs(deps.comspec, login), {
      windowsVerbatimArguments: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch (error: unknown) {
    return {
      ok: false,
      reason: `登录窗口没打开：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let settled = false;
  const settle = (): void => {
    if (!settled) {
      settled = true;
      onClosed();
    }
  };
  child.once('exit', settle);
  child.once('error', settle);
  return { ok: true };
}
