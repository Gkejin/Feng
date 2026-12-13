import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  LOGIN_COMMANDS,
  buildLoginArgs,
  launchLogin,
  type LoginLaunchDeps,
} from './login-launcher';

const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';
const CLAUDE_ARGS = [
  '/d',
  '/s',
  '/c',
  `"start "Claude Code 登录" /wait "${COMSPEC}" /k claude auth login"`,
];

interface FakeLaunch {
  readonly deps: LoginLaunchDeps;
  readonly spawn: ReturnType<typeof vi.fn<LoginLaunchDeps['spawn']>>;
  readonly child: EventEmitter;
}

function createDeps(platform: NodeJS.Platform = 'win32'): FakeLaunch {
  const child = new EventEmitter();
  const spawn = vi.fn<LoginLaunchDeps['spawn']>(() => child);
  return { deps: { platform, comspec: COMSPEC, spawn }, spawn, child };
}

describe('buildLoginArgs', () => {
  it('外层 cmd 不显窗口，start /wait 开新窗口 /k 跑官方登录命令', () => {
    expect(buildLoginArgs(COMSPEC, LOGIN_COMMANDS['claude']!)).toEqual(CLAUDE_ARGS);
  });
});

describe('launchLogin', () => {
  it('不是 Windows 就不开窗口', () => {
    const { deps, spawn } = createDeps('linux');
    const onClosed = vi.fn();

    expect(launchLogin('claude', deps, onClosed)).toEqual({
      ok: false,
      reason: '只有 Windows 上能打开登录窗口',
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['feng', '别的成员', ''])('没有官方登录命令的成员不给按钮：%s', (memberId) => {
    const { deps, spawn } = createDeps();
    const onClosed = vi.fn();

    const result = launchLogin(memberId, deps, onClosed);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('这个成员没有能直接打开的官方登录窗口');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('claude 开一个跑 claude auth login 的终端窗口', () => {
    const { deps, spawn } = createDeps();

    expect(launchLogin('claude', deps, vi.fn())).toEqual({ ok: true });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toBe(COMSPEC);
    expect(spawn.mock.calls[0]?.[1]).toEqual(CLAUDE_ARGS);
    expect(spawn.mock.calls[0]?.[2]).toEqual({
      windowsVerbatimArguments: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  });

  it('codex 跑 codex login', () => {
    const { deps, spawn } = createDeps();

    expect(launchLogin('codex', deps, vi.fn())).toEqual({ ok: true });

    expect(spawn.mock.calls[0]?.[1]).toEqual([
      '/d',
      '/s',
      '/c',
      `"start "Codex 登录" /wait "${COMSPEC}" /k codex login"`,
    ]);
  });

  it('窗口关掉后回调一次', () => {
    const { deps, child } = createDeps();
    const onClosed = vi.fn();

    launchLogin('claude', deps, onClosed);

    expect(onClosed).not.toHaveBeenCalled();
    child.emit('exit', 0);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('先 error 再 exit 也只回调一次', () => {
    const { deps, child } = createDeps();
    const onClosed = vi.fn();

    launchLogin('codex', deps, onClosed);

    child.emit('error', new Error('开不了'));
    child.emit('exit', 1);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('spawn 抛错时回没打开，并带上原因', () => {
    const { deps, spawn } = createDeps();
    spawn.mockImplementationOnce(() => {
      throw new Error('没有 cmd.exe');
    });

    const result = launchLogin('claude', deps, vi.fn());

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('登录窗口没打开：没有 cmd.exe');
  });
});
