// 覆盖：plugins/member-marvis、plugins/member-marvis/server
import { describe, expect, it, vi } from 'vitest';

/** 真模块只要这几个入口；插件是 .mjs 没有声明文件，用 URL 动态导入免得 tsc 报 TS7016。 */
interface MarvisServerModule {
  readonly detectMarvisProcess: (exec: unknown, platform?: string) => Promise<string>;
  readonly hasMarvisProcess: (exec: unknown, platform?: string) => Promise<boolean>;
}

interface MarvisConnectionModule {
  readonly USER_MARVIS_MESSAGE: string;
  readonly resolveMarvisConnection: (options: {
    portUp?: boolean;
    hasProcess?: boolean;
    launch?: (args: readonly string[]) => Promise<void>;
    waitForPort?: () => Promise<boolean>;
    args?: readonly string[];
  }) => Promise<{ action: string; launched: boolean }>;
}

const connectionUrl = new URL('../../plugins/member-marvis/connection.mjs', import.meta.url).href;
const serverUrl = new URL('../../plugins/member-marvis/server/index.mjs', import.meta.url).href;
const connectionPromise = import(connectionUrl) as Promise<MarvisConnectionModule>;
const serverPromise = import(serverUrl) as Promise<MarvisServerModule>;

interface FakeProcess {
  readonly name: string;
  readonly commandLine: string | null;
}

interface FakeResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** 假 exec：powershell 给 TSV（名字 / 编号 / 命令行），tasklist 给 CSV，和真命令的形状一致。 */
function fakeExec(processes: readonly FakeProcess[], options: { powershellFails?: boolean } = {}) {
  return (command: string): Promise<FakeResult> => {
    if (command === 'powershell.exe') {
      if (options.powershellFails === true) {
        return Promise.resolve({ code: 1, stdout: '', stderr: '拒绝访问', timedOut: false });
      }
      const lines = processes.map((item) => item.name + '\t4242\t' + (item.commandLine ?? ''));
      return Promise.resolve({
        code: 0,
        stdout: lines.join('\r\n'),
        stderr: '',
        timedOut: false,
      });
    }
    if (command === 'tasklist') {
      const lines = processes.map((item) => '"' + item.name + '","4242","Console","1","80,000 K"');
      return Promise.resolve({
        code: 0,
        stdout: lines.join('\r\n'),
        stderr: '',
        timedOut: false,
      });
    }
    return Promise.resolve({
      code: 1,
      stdout: '',
      stderr: '没认出来的命令 ' + command,
      timedOut: false,
    });
  };
}

/** 本机真实的 Marvis 命令行：MarvisSvr.exe，没带调试端口。 */
const MARVIS_SVR_CMDLINE =
  '"C:\\Program Files\\Tencent\\Marvis\\Application\\1.60.3700.78\\win32-native\\MarvisSvr.exe" --from 10 --launch-proc-name Marvis.exe --silent';

describe('Marvis 进程探测：认 MarvisSvr.exe，并看命令行带没带调试端口', () => {
  it('本机跑的是 MarvisSvr.exe：不带调试端口也认得出来', async () => {
    const { detectMarvisProcess, hasMarvisProcess } = await serverPromise;
    const exec = fakeExec([{ name: 'MarvisSvr.exe', commandLine: MARVIS_SVR_CMDLINE }]);
    expect(await detectMarvisProcess(exec, 'win32')).toBe('without-port');
    expect(await hasMarvisProcess(exec, 'win32')).toBe(true);
  });

  it('老名字 Marvis.exe 一样认', async () => {
    const { detectMarvisProcess } = await serverPromise;
    const exec = fakeExec([{ name: 'Marvis.exe', commandLine: '"C:\\Marvis\\Marvis.exe"' }]);
    expect(await detectMarvisProcess(exec, 'win32')).toBe('without-port');
  });

  it('命令行带着 --remote-debugging-port：放行，照常拉起', async () => {
    const { resolveMarvisConnection } = await connectionPromise;
    const { hasMarvisProcess } = await serverPromise;
    const exec = fakeExec([
      {
        name: 'MarvisSvr.exe',
        commandLine: MARVIS_SVR_CMDLINE + ' --remote-debugging-port=9222',
      },
    ]);
    const launch = vi.fn(() => Promise.resolve());
    const result = await resolveMarvisConnection({
      portUp: false,
      hasProcess: await hasMarvisProcess(exec, 'win32'),
      launch,
      waitForPort: () => Promise.resolve(true),
      args: [],
    });
    expect(result).toEqual({ action: 'launched', launched: true });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('开着但没带调试端口：当场报「先退出再用风打开」，一次都不拉起', async () => {
    const { resolveMarvisConnection, USER_MARVIS_MESSAGE } = await connectionPromise;
    const { hasMarvisProcess } = await serverPromise;
    const exec = fakeExec([{ name: 'MarvisSvr.exe', commandLine: MARVIS_SVR_CMDLINE }]);
    const launch = vi.fn(() => Promise.reject(new Error('不该重复拉起 Marvis')));
    await expect(
      resolveMarvisConnection({
        portUp: false,
        hasProcess: await hasMarvisProcess(exec, 'win32'),
        launch,
        waitForPort: () => Promise.resolve(false),
        args: [],
      }),
    ).rejects.toThrow('Marvis 开着但没带调试端口，请退出 Marvis 后再用风打开');
    expect(USER_MARVIS_MESSAGE).toContain('再用风打开');
    expect(launch).not.toHaveBeenCalled();
  });

  it('powershell 查不动时退回 tasklist：照样认 MarvisSvr.exe，读不到命令行按没带端口处理', async () => {
    const { detectMarvisProcess } = await serverPromise;
    const exec = fakeExec([{ name: 'MarvisSvr.exe', commandLine: null }], {
      powershellFails: true,
    });
    expect(await detectMarvisProcess(exec, 'win32')).toBe('without-port');
  });

  it('没有 Marvis 进程：返回 none，交给拉起的流程', async () => {
    const { detectMarvisProcess, hasMarvisProcess } = await serverPromise;
    const exec = fakeExec([]);
    expect(await detectMarvisProcess(exec, 'win32')).toBe('none');
    expect(await hasMarvisProcess(exec, 'win32')).toBe(false);
  });
});
