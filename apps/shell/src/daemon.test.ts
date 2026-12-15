import type { spawn } from 'node:child_process';
import { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { ForkOptions, UtilityProcess } from 'electron';
import { HANDSHAKE_MESSAGE_TYPE, STORE_FAULT_MESSAGE_TYPE } from '@feng/contracts';
import {
  APP_VERSION_ENV_KEY,
  baseForkEnv,
  BUNDLE_ROOT_ENV_KEY,
  buildBaseForkArgs,
  buildStandaloneBaseSpawnPlan,
  bundleRootOf,
  consumeHandshakeMessage,
  forwardBaseStderr,
  ADOPTED_BASE_PROBE_MS,
  DETACHED_BASE_START_PATIENCE_MS,
  DETACHED_BASE_START_TIMEOUT_MS,
  FENG_DATA_DIR_ENV_KEY,
  MAX_RESTART_ATTEMPTS,
  matchRunningBase,
  normalizeProgramRoot,
  RUN_AS_NODE_ENV_KEY,
  readRunningBaseAddress,
  retireRunningBase,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SOURCE_CLIENT_ENV_KEY,
  STARTUP_FAILURE_FILE_NAME,
  type BaseStartFailureReport,
  type SpawnBase,
  startBase,
  startSupervisedBase,
  stopChild,
  updateStartAddressTimeoutMs,
  waitForDetachedBaseAddress,
} from './daemon';
import type { DataDirs } from './data-root';
import { createShellQuitter } from './tray';

// 单测里没有 Electron：给一个固定的外壳版本和开发态标记，「版本随环境变量传给基座」这条才验得到。
const TEST_APP_VERSION = vi.hoisted(() => '9.9.9-test');

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => TEST_APP_VERSION },
  // 退出范围的单测要接上 tray.ts 的 createShellQuitter，托盘那三个导出跟着给上。
  Menu: {},
  nativeImage: {},
  Tray: class {},
  utilityProcess: { fork: vi.fn() },
}));

const DATA_DIRS: DataDirs = {
  folder: 'C:\\data\\风',
  cache: 'C:\\data\\风\\缓存',
  app: 'C:\\data\\风\\缓存\\应用',
  logs: 'C:\\data\\风\\缓存\\日志',
  crashDumps: 'C:\\data\\风\\缓存\\崩溃转储',
  knowledgeIndex: 'C:\\data\\风\\缓存\\知识索引',
  settings: 'C:\\data\\风\\缓存\\设置',
  pluginData: 'C:\\data\\风\\缓存\\插件数据',
  fengHome: 'C:\\data\\风\\设置\\风',
};

interface FakeDetachedChild {
  child: ChildProcess;
  pid: number;
  unref: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  emitExit: () => void;
  /** 像真进程一样把退出码落上去再发 exit。 */
  markExit: (code?: number) => void;
}

function createFakeDetachedChild(pid = 7300): FakeDetachedChild {
  const emitter = Object.assign(new EventEmitter(), {
    pid,
    killed: false,
    exitCode: null as number | null,
    signalCode: null,
    unref: vi.fn(() => emitter),
    kill: vi.fn(() => true),
  });
  return {
    child: emitter as unknown as ChildProcess,
    pid,
    unref: emitter.unref,
    kill: emitter.kill,
    emitExit: () => emitter.emit('exit', 0),
    markExit: (code = 0) => {
      emitter.exitCode = code;
      emitter.emit('exit', code);
    },
  };
}

interface FakeUtility {
  child: UtilityProcess;
  stdout: PassThrough;
  stderr: PassThrough;
  posted: unknown[];
  kill: ReturnType<typeof vi.fn>;
}

function createFakeUtility(pid = 4321): FakeUtility {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const posted: unknown[] = [];
  const kill = vi.fn((): boolean => true);
  const emitter = Object.assign(new EventEmitter(), {
    pid,
    stdout,
    stderr,
    postMessage: (message: unknown): void => {
      posted.push(message);
    },
    kill,
  });
  return { child: emitter, stdout, stderr, posted, kill };
}

function handshakeMessage(port: number) {
  return { type: HANDSHAKE_MESSAGE_TYPE, version: '0.1.0', port, token: 'abc' };
}

describe('buildBaseForkArgs', () => {
  function envOf(result: { options: { env?: unknown } }): Record<string, string> {
    return (result.options.env ?? {}) as Record<string, string>;
  }

  it('旧 utilityProcess 路径仍用模块路径与参数数组，不设 ELECTRON_RUN_AS_NODE', () => {
    const result = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS);
    expect(result.modulePath).toBe(
      join('/repo/apps/shell/dist', '..', '..', 'base', 'dist', 'main.js'),
    );
    expect(result.args).toEqual([
      '--data-dir',
      DATA_DIRS.cache,
      '--settings-dir',
      DATA_DIRS.settings,
      '--plugin-data-dir',
      DATA_DIRS.pluginData,
    ]);
    // 双击打开时壳没有控制台，继承标准错误会让应用一启动就崩：只能走管道。
    expect(result.options.stdio).toEqual(['ignore', 'ignore', 'pipe']);
    // 基座比窗口活得久，工作目录站在数据文件夹，不跟着壳站在「程序」里。
    expect(result.options.cwd).toBe(DATA_DIRS.folder);
    // 旧断言「不再设 ELECTRON_RUN_AS_NODE」是改用 utilityProcess 时加的：那条路本身就是 Node 子进程，
    // 不需要也不设置这个变量；窗口自己起后台现在走 detached spawn，变量在下面的新测试里验。
    expect(envOf(result)[RUN_AS_NODE_ENV_KEY]).toBeUndefined();
    expect(envOf(result)[SOURCE_CLIENT_ENV_KEY]).toBe('0');
  });

  it('带程序文件夹时随启动参数传给基座，不带就不加', () => {
    const withRoot = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      programRoot: 'E:\\风',
    });
    expect(withRoot.args).toEqual([
      '--data-dir',
      DATA_DIRS.cache,
      '--settings-dir',
      DATA_DIRS.settings,
      '--plugin-data-dir',
      DATA_DIRS.pluginData,
      '--program-root',
      'E:\\风',
    ]);

    const withoutRoot = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS);
    expect(withoutRoot.args).not.toContain('--program-root');
  });

  it('开发构建显式打开源码回落，打包态连继承来的环境变量也覆盖成关', () => {
    const inherited = { PATH: '/bin', [SOURCE_CLIENT_ENV_KEY]: '1' };
    const dev = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      allowSourceClientFallback: true,
      env: inherited,
    });
    expect(envOf(dev)[SOURCE_CLIENT_ENV_KEY]).toBe('1');
    expect(envOf(dev)['PATH']).toBe('/bin');

    const prod = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      allowSourceClientFallback: false,
      env: inherited,
    });
    expect(envOf(prod)[SOURCE_CLIENT_ENV_KEY]).toBe('0');
  });

  it('打包版把 FENG_BUNDLE_ROOT 指到 asar 里的 build/bundle，开发版不带', () => {
    const inherited = { PATH: '/bin', [BUNDLE_ROOT_ENV_KEY]: 'D:\\外面\\build' };
    const prod = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      isPackaged: true,
      env: inherited,
    });
    expect(envOf(prod)[BUNDLE_ROOT_ENV_KEY]).toBe(
      join('/repo/apps/shell/dist', '..', '..', '..', 'build', 'bundle'),
    );

    const dev = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      isPackaged: false,
      env: inherited,
    });
    expect(envOf(dev)[BUNDLE_ROOT_ENV_KEY]).toBeUndefined();
  });

  it('把外壳认的版本放进 FENG_APP_VERSION，继承来的旧值一律覆盖', () => {
    const inherited = { PATH: '/bin', [APP_VERSION_ENV_KEY]: '0.0.1-外面设的' };
    const dev = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, { env: inherited });
    expect(envOf(dev)[APP_VERSION_ENV_KEY]).toBe(TEST_APP_VERSION);

    const prod = buildBaseForkArgs('/repo/apps/shell/dist', DATA_DIRS, {
      isPackaged: true,
      env: inherited,
    });
    expect(envOf(prod)[APP_VERSION_ENV_KEY]).toBe(TEST_APP_VERSION);
  });
});

describe('buildStandaloneBaseSpawnPlan', () => {
  it('用 process.execPath 加基座入口和 --standalone 起，env 带 ELECTRON_RUN_AS_NODE', () => {
    const result = buildStandaloneBaseSpawnPlan('/repo/apps/shell/dist', DATA_DIRS);
    expect(result.file).toBe(process.execPath);
    expect(result.args).toEqual([
      join('/repo/apps/shell/dist', '..', '..', 'base', 'dist', 'main.js'),
      '--standalone',
      '--data-dir',
      DATA_DIRS.cache,
      '--settings-dir',
      DATA_DIRS.settings,
      '--plugin-data-dir',
      DATA_DIRS.pluginData,
    ]);
    // 脱离窗口：不继承任何句柄，也不弹控制台窗口；当初不用 ELECTRON_RUN_AS_NODE 的理由是
    // utilityProcess 里本来就是 Node 子进程，且 stdio inherit 会在没控制台时崩；这里 ignore 不再继承。
    expect(result.options.detached).toBe(true);
    expect(result.options.stdio).toBe('ignore');
    expect(result.options.windowsHide).toBe(true);
    // 常驻进程的工作目录一律是数据文件夹：站在「程序」里会挡启动器换版改名。
    expect(result.options.cwd).toBe(DATA_DIRS.folder);
    const env = result.options.env as Record<string, string>;
    expect(env[RUN_AS_NODE_ENV_KEY]).toBe('1');
    expect(env[FENG_DATA_DIR_ENV_KEY]).toBe(DATA_DIRS.folder);
    expect(env[APP_VERSION_ENV_KEY]).toBe(TEST_APP_VERSION);
  });

  it('数据文件夹拿不到时站系统临时目录，两条拉起路径都不落到「程序」', () => {
    const emptyDirs: DataDirs = { ...DATA_DIRS, folder: '' };
    expect(buildStandaloneBaseSpawnPlan('/repo/apps/shell/dist', emptyDirs).options.cwd).toBe(
      tmpdir(),
    );
    expect(buildBaseForkArgs('/repo/apps/shell/dist', emptyDirs).options.cwd).toBe(tmpdir());

    // 带程序文件夹也一样：cwd 是数据文件夹，和「程序」不是同一个地方。
    const withProgramRoot = buildStandaloneBaseSpawnPlan('/repo/apps/shell/dist', DATA_DIRS, {
      programRoot: 'E:\\风\\程序',
    });
    expect(withProgramRoot.options.cwd).toBe(DATA_DIRS.folder);
    expect(withProgramRoot.options.cwd).not.toBe('E:\\风\\程序');
  });

  it('spawn 用的就是计划里的命令和参数', () => {
    const result = buildStandaloneBaseSpawnPlan('/repo/apps/shell/dist', DATA_DIRS);
    const child = { unref: () => undefined } as ChildProcess;
    const fakeSpawn = vi.fn<SpawnBase>(() => child);
    fakeSpawn(result.file, result.args, result.options);
    expect(fakeSpawn).toHaveBeenCalledWith(result.file, result.args, result.options);
  });
});

describe('waitForDetachedBaseAddress', () => {
  it('默认最多等 15 秒', () => {
    expect(DETACHED_BASE_START_TIMEOUT_MS).toBe(15_000);
  });

  it('15 秒是软时限：到点基座进程还活着就接着等，地址一出来就连，一共最多 60 秒', async () => {
    vi.useFakeTimers();
    try {
      expect(DETACHED_BASE_START_PATIENCE_MS).toBe(60_000);
      const startedAt = Date.now();
      const address = {
        pid: process.pid,
        port: 52135,
        token: 'token',
        version: TEST_APP_VERSION,
        programRoot: '',
      };
      const kept: number[] = [];
      const found = waitForDetachedBaseAddress('C:data', {
        expected: { version: TEST_APP_VERSION },
        timeoutMs: DETACHED_BASE_START_PATIENCE_MS,
        softTimeoutMs: DETACHED_BASE_START_TIMEOUT_MS,
        keepWaiting: () => true,
        onKeepWaiting: (waitedMs) => kept.push(waitedMs),
        // 冷启动的基座 20 秒才写出地址：老做法 15 秒就判超时、结束它重拉。
        match: () =>
          Date.now() - startedAt >= 20_000 ? { kind: 'usable', address } : { kind: 'none' },
      });
      await vi.advanceTimersByTimeAsync(20_200);
      await expect(found).resolves.toEqual(address);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toBeGreaterThanOrEqual(DETACHED_BASE_START_TIMEOUT_MS);
      expect(kept[0]).toBeLessThan(20_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('软时限到点进程已经不在（keepWaiting 为假）：当场报超时，不多等', async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      let rejectedAt = 0;
      const waiting = waitForDetachedBaseAddress('C:data', {
        timeoutMs: DETACHED_BASE_START_PATIENCE_MS,
        softTimeoutMs: DETACHED_BASE_START_TIMEOUT_MS,
        keepWaiting: () => false,
        match: () => ({ kind: 'none' }),
      }).catch((error: unknown) => {
        rejectedAt = Date.now() - startedAt;
        throw error;
      });
      const settled = expect(waiting).rejects.toThrow('15000 毫秒');
      await vi.advanceTimersByTimeAsync(16_000);
      await settled;
      expect(rejectedAt).toBeLessThan(16_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('一直等不到：到 60 秒硬时限报超时', async () => {
    vi.useFakeTimers();
    try {
      const waiting = waitForDetachedBaseAddress('C:data', {
        timeoutMs: DETACHED_BASE_START_PATIENCE_MS,
        softTimeoutMs: DETACHED_BASE_START_TIMEOUT_MS,
        keepWaiting: () => true,
        match: () => ({ kind: 'none' }),
      });
      const settled = expect(waiting).rejects.toThrow('60000 毫秒');
      await vi.advanceTimersByTimeAsync(61_000);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  it('换版后第一次按启动器口径等，认 FENG_LAUNCHER_HEALTH_SECONDS，没设就 300 秒', () => {
    expect(updateStartAddressTimeoutMs({})).toBe(300_000);
    expect(updateStartAddressTimeoutMs({ FENG_LAUNCHER_HEALTH_SECONDS: '2' })).toBe(2_000);
    expect(updateStartAddressTimeoutMs({ FENG_LAUNCHER_HEALTH_SECONDS: '不是数字' })).toBe(300_000);
    expect(updateStartAddressTimeoutMs({ FENG_LAUNCHER_HEALTH_SECONDS: '0' })).toBe(300_000);
  });

  it('地址文件对不上就一直等，读到了就返回', async () => {
    let matchCount = 0;
    const address = {
      pid: process.pid,
      port: 52134,
      token: 'token',
      version: TEST_APP_VERSION,
      programRoot: '',
    };
    const found = await waitForDetachedBaseAddress('C:data', {
      expected: { version: TEST_APP_VERSION },
      match: () => {
        matchCount += 1;
        return matchCount < 3 ? { kind: 'none' } : { kind: 'usable', address };
      },
      wait: () => Promise.resolve(),
    });
    expect(found).toBe(address);
    expect(matchCount).toBe(3);
  });

  it('等不到地址文件就报错', async () => {
    await expect(
      waitForDetachedBaseAddress('C:data', {
        timeoutMs: 0,
        match: () => ({ kind: 'none' }),
      }),
    ).rejects.toThrow(/等不到基座地址文件/);
  });
});

describe('bundleRootOf', () => {
  it('打包版从壳目录往上三级拼到 asar 根的 build/bundle', () => {
    const shellDir = 'D:\\程序\\resources\\app.asar\\apps\\shell\\dist';
    expect(bundleRootOf(shellDir, true)).toBe(join(shellDir, '..', '..', '..', 'build', 'bundle'));
  });

  it('开发版不给路径', () => {
    expect(bundleRootOf('/repo/apps/shell/dist', false)).toBe('');
  });
});

describe('baseForkEnv', () => {
  it('把 undefined 的继承项丢掉，只给字符串值', () => {
    const env = baseForkEnv(true, { PATH: '/bin', EMPTY: undefined });
    expect(env).toEqual({ PATH: '/bin', [SOURCE_CLIENT_ENV_KEY]: '1' });
  });

  it('给了 bundleRoot 就写进环境变量，没给就连继承来的也删掉', () => {
    const inherited = { PATH: '/bin', [BUNDLE_ROOT_ENV_KEY]: 'D:\\旧\\build' };
    expect(baseForkEnv(false, inherited, 'D:\\新\\build\\bundle')).toEqual({
      PATH: '/bin',
      [SOURCE_CLIENT_ENV_KEY]: '0',
      [BUNDLE_ROOT_ENV_KEY]: 'D:\\新\\build\\bundle',
    });
    expect(baseForkEnv(true, inherited)).toEqual({
      PATH: '/bin',
      [SOURCE_CLIENT_ENV_KEY]: '1',
    });
  });
});

describe('consumeHandshakeMessage', () => {
  it('合法握手消息写入状态', () => {
    const state = { pid: 4321, handshake: null, status: 'running' as const };
    const next = consumeHandshakeMessage(handshakeMessage(52134), state);
    expect(next.handshake).toEqual({
      type: HANDSHAKE_MESSAGE_TYPE,
      version: '0.1.0',
      port: 52134,
      token: 'abc',
    });
  });

  it('非法消息保持原状态', () => {
    const state = { pid: 4321, handshake: null, status: 'running' as const };
    expect(consumeHandshakeMessage({ type: 'other' }, state)).toBe(state);
  });
});

describe('startBase', () => {
  it('起基座时环境变量里带着外壳认的版本', () => {
    const fake = createFakeUtility();
    const seen: ForkOptions[] = [];
    startBase('/repo/apps/shell/dist', DATA_DIRS, (_modulePath, _args, options) => {
      seen.push(options);
      return fake.child;
    });

    expect(seen).toHaveLength(1);
    // electron 的 Env 是个空接口：按仓库里 envOf 的老办法收成字符串表再看。
    const env = seen[0]?.env as Record<string, string> | undefined;
    expect(env?.[APP_VERSION_ENV_KEY]).toBe(TEST_APP_VERSION);
  });

  it('用假 utility 子进程验证握手消费，不真起进程', () => {
    const fake = createFakeUtility();
    const onHandshake = vi.fn();
    const daemon = startBase('/repo/apps/shell/dist', DATA_DIRS, () => fake.child, onHandshake);
    expect(daemon.getState().pid).toBe(4321);
    expect(daemon.getState().handshake).toBeNull();

    fake.child.emit('message', handshakeMessage(52134));

    expect(daemon.getState().handshake).toEqual({
      type: HANDSHAKE_MESSAGE_TYPE,
      version: '0.1.0',
      port: 52134,
      token: 'abc',
    });
    expect(onHandshake).toHaveBeenCalledTimes(1);
  });

  it('停写消息交给 onStoreFault，不当握手', () => {
    const fake = createFakeUtility();
    const onHandshake = vi.fn();
    const onStoreFault = vi.fn();
    const daemon = startBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      () => fake.child,
      onHandshake,
      false,
      'normal',
      { onStoreFault },
    );

    fake.child.emit('message', {
      type: STORE_FAULT_MESSAGE_TYPE,
      code: 'ENOSPC',
      reason: '盘满了',
      at: 1760000000000,
    });

    expect(onStoreFault).toHaveBeenCalledWith({
      type: STORE_FAULT_MESSAGE_TYPE,
      code: 'ENOSPC',
      reason: '盘满了',
      at: 1760000000000,
    });
    expect(onHandshake).not.toHaveBeenCalled();
    expect(daemon.getState().handshake).toBeNull();
  });

  it('基座的标准错误经管道转给壳', async () => {
    const fake = createFakeUtility();
    const write = vi.fn();
    forwardBaseStderr(fake.child, write);
    fake.stderr.write('插件 x 启动失败\n');
    await new Promise((resolve) => setImmediate(resolve));
    expect(write).toHaveBeenCalledWith(Buffer.from('插件 x 启动失败\n'));
  });

  it('起基座时就接上标准错误，转到壳自己的标准错误', async () => {
    const fake = createFakeUtility();
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      startBase('/repo/apps/shell/dist', DATA_DIRS, () => fake.child);
      fake.stderr.write('基座输出\n');
      await new Promise((resolve) => setImmediate(resolve));
      expect(spy).toHaveBeenCalledWith(Buffer.from('基座输出\n'));
    } finally {
      spy.mockRestore();
    }
  });

  it('pid 在 spawn 后才可用，状态读取时现取', () => {
    const fake = createFakeUtility();
    const utility = fake.child as unknown as { pid: number | undefined };
    utility.pid = undefined;
    const daemon = startBase('/repo/apps/shell/dist', DATA_DIRS, () => fake.child);
    expect(daemon.getState().pid).toBeNull();

    utility.pid = 4321;
    expect(daemon.getState().pid).toBe(4321);
  });
});

describe('stopChild', () => {
  it('先经 parentPort 发关停消息，收到退出后不再强杀', () => {
    vi.useFakeTimers();
    const fake = createFakeUtility();
    stopChild(fake.child, 3000);
    expect(fake.posted).toEqual([{ type: 'shutdown' }]);
    fake.child.emit('exit', 0);
    expect(fake.kill).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('超时没退出才强杀', async () => {
    vi.useFakeTimers();
    const fake = createFakeUtility();
    stopChild(fake.child, 3000);
    await vi.advanceTimersByTimeAsync(3001);
    expect(fake.kill).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('已退出（pid 为空）时什么都不做', () => {
    const fake = createFakeUtility();
    fake.child.pid = undefined;
    stopChild(fake.child, 3000);
    expect(fake.posted).toEqual([]);
    expect(fake.kill).not.toHaveBeenCalled();
  });

  it('发消息失败立即强杀', () => {
    const fake = createFakeUtility();
    const emitter = fake.child as unknown as EventEmitter & { postMessage: () => void };
    emitter.postMessage = (): void => {
      throw new Error('通道已断开');
    };
    stopChild(fake.child, 3000);
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });
});

describe('startSupervisedBase', () => {
  it('基座退出后按退避重启并继续消费握手', async () => {
    vi.useFakeTimers();
    const first = createFakeUtility(7001);
    const second = createFakeUtility(7002);
    const forkBase = vi.fn().mockReturnValueOnce(first.child).mockReturnValueOnce(second.child);
    const handshakes: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      (handshake) => handshakes.push(handshake.port.toString()),
      forkBase,
    );

    expect(daemon.getState().pid).toBe(7001);
    first.child.emit('message', handshakeMessage(52134));
    expect(handshakes).toEqual(['52134']);

    first.child.emit('exit', 1);
    expect(forkBase).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    expect(forkBase).toHaveBeenCalledTimes(2);
    expect(daemon.getState().pid).toBe(7002);

    second.child.emit('message', handshakeMessage(52135));
    expect(handshakes).toEqual(['52134', '52135']);

    daemon.stop();
    vi.useRealTimers();
  });

  it('握手成功清零崩溃次数', async () => {
    vi.useFakeTimers();
    const queue = Array.from({ length: MAX_RESTART_ATTEMPTS + 3 }, (_unused, index) =>
      createFakeUtility(7000 + index),
    );
    let spawnIndex = 0;
    const forkBase = vi.fn(() => queue[spawnIndex++]!.child);
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      () => undefined,
    );

    for (let i = 0; i < MAX_RESTART_ATTEMPTS + 2; i += 1) {
      const current = queue[i]!;
      current.child.emit('message', handshakeMessage(52134 + i));
      await vi.advanceTimersByTimeAsync(0);
      current.child.emit('exit', 1);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }

    expect(forkBase).toHaveBeenCalledTimes(MAX_RESTART_ATTEMPTS + 3);
    expect(daemon.getState().status).not.toBe('stopped');
    daemon.stop();
    vi.useRealTimers();
  });

  it('连续崩溃超过上限后停下并上报 stopped', async () => {
    vi.useFakeTimers();
    const queue = Array.from({ length: MAX_RESTART_ATTEMPTS + 4 }, (_unused, index) =>
      createFakeUtility(7000 + index),
    );
    let spawnIndex = 0;
    const forkBase = vi.fn(() => queue[spawnIndex++]!.child);
    const statuses: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      (status) => statuses.push(status),
    );

    for (let i = 0; i <= MAX_RESTART_ATTEMPTS + 3; i += 1) {
      queue[i]!.child.emit('exit', 1);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }

    expect(forkBase).toHaveBeenCalledTimes(MAX_RESTART_ATTEMPTS + 4);
    expect(statuses[statuses.length - 1]).toBe('stopped');
    expect(daemon.getState().status).toBe('stopped');
    vi.useRealTimers();
  });

  it('重拉耗尽停下时把握手后的失败记录带进上报的状态', async () => {
    vi.useFakeTimers();
    // 数据文件夹临时建在系统临时目录，跑完当场删。
    const root = mkdtempSync(join(tmpdir(), 'feng-shell-stopped-failure-'));
    const cache = join(root, '缓存');
    mkdirSync(cache, { recursive: true });
    // 握手之后出错：阶段文件已被基座删掉，只剩这份失败记录。
    const record = {
      stage: '装插件',
      message: 'userPlugins.start() 抛错',
      file: 'apps/base/src/main.ts',
      line: 664,
    };
    writeFileSync(join(cache, STARTUP_FAILURE_FILE_NAME), `${JSON.stringify(record)}\n`, 'utf8');
    try {
      const queue = Array.from({ length: MAX_RESTART_ATTEMPTS + 4 }, (_unused, index) =>
        createFakeUtility(7200 + index),
      );
      let spawnIndex = 0;
      const forkBase = vi.fn(() => queue[spawnIndex++]!.child);
      const dirs: DataDirs = { ...DATA_DIRS, folder: root, cache };
      const failures: unknown[] = [];
      const statuses: string[] = [];
      startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        (status) => statuses.push(status),
        false,
        { onStartupFailure: (failure) => failures.push(failure) },
      );

      for (let i = 0; i <= MAX_RESTART_ATTEMPTS + 3; i += 1) {
        queue[i]!.child.emit('exit', 1);
        await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
      }

      expect(statuses[statuses.length - 1]).toBe('stopped');
      // 停下的这一刻交给界面的是失败记录里的原因，不是「不知道怎么了」。
      expect(failures[failures.length - 1]).toEqual(record);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      vi.useRealTimers();
    }
  });

  it('这一趟的阶段文件也在时报的是这一趟的阶段详情，不被旧的失败记录顶掉', async () => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), 'feng-shell-stopped-stage-'));
    const cache = join(root, '缓存');
    mkdirSync(cache, { recursive: true });
    // 上一趟握手后留下的旧记录；这一趟错在握手前，阶段文件已经写了这一趟的详情。
    writeFileSync(
      join(cache, STARTUP_FAILURE_FILE_NAME),
      `${JSON.stringify({ stage: '装插件', message: '上一趟的错', file: '', line: 0 })}\n`,
      'utf8',
    );
    writeFileSync(
      join(cache, '启动阶段.json'),
      `${JSON.stringify({ stage: '启动基座', message: '端口被占', file: '', line: 0 })}\n`,
      'utf8',
    );
    try {
      const queue = Array.from({ length: MAX_RESTART_ATTEMPTS + 4 }, (_unused, index) =>
        createFakeUtility(7300 + index),
      );
      let spawnIndex = 0;
      const forkBase = vi.fn(() => queue[spawnIndex++]!.child);
      const dirs: DataDirs = { ...DATA_DIRS, folder: root, cache };
      const failures: unknown[] = [];
      const statuses: string[] = [];
      startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        (status) => statuses.push(status),
        false,
        { onStartupFailure: (failure) => failures.push(failure) },
      );

      for (let i = 0; i <= MAX_RESTART_ATTEMPTS + 3; i += 1) {
        queue[i]!.child.emit('exit', 1);
        await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
      }

      expect(statuses[statuses.length - 1]).toBe('stopped');
      expect(failures[failures.length - 1]).toMatchObject({
        stage: '启动基座',
        message: '端口被占',
      });
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      vi.useRealTimers();
    }
  });

  it('restart 走同一套软关停与守护重拉', async () => {
    vi.useFakeTimers();
    const first = createFakeUtility(7101);
    const second = createFakeUtility(7102);
    const forkBase = vi.fn().mockReturnValueOnce(first.child).mockReturnValueOnce(second.child);
    const statuses: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      (status) => statuses.push(status),
    );

    daemon.restart();
    expect(first.posted).toEqual([{ type: 'shutdown' }]);
    expect(forkBase).toHaveBeenCalledTimes(1);
    first.child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    expect(forkBase).toHaveBeenCalledTimes(2);
    expect(daemon.getState().pid).toBe(7102);
    expect(statuses).toContain('restarting');
    daemon.stop();
    vi.useRealTimers();
  });

  it('重拉耗尽停下后 restart 从第一拍重新拉起', async () => {
    vi.useFakeTimers();
    const queue = Array.from({ length: MAX_RESTART_ATTEMPTS + 5 }, (_unused, index) =>
      createFakeUtility(7400 + index),
    );
    let spawnIndex = 0;
    const forkBase = vi.fn(() => queue[spawnIndex++]!.child);
    const statuses: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      (status) => statuses.push(status),
    );

    for (let i = 0; i <= MAX_RESTART_ATTEMPTS + 3; i += 1) {
      queue[i]!.child.emit('exit', 1);
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    }
    expect(daemon.getState().status).toBe('stopped');
    const before = forkBase.mock.calls.length;

    expect(daemon.restart()).toBe(true);
    expect(statuses[statuses.length - 1]).toBe('restarting');
    // attempt 从 0 重新算：第一拍是基础退避，不是耗尽时的 3 秒。
    await vi.advanceTimersByTimeAsync(RETRY_BASE_MS - 1);
    expect(forkBase).toHaveBeenCalledTimes(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(forkBase).toHaveBeenCalledTimes(before + 1);
    expect(daemon.getState().pid).toBe(7400 + MAX_RESTART_ATTEMPTS + 4);
    daemon.stop();
    vi.useRealTimers();
  });

  it('手动停之后 restart 返回 false 且不再拉起', () => {
    vi.useFakeTimers();
    const fake = createFakeUtility(7500);
    const forkBase = vi.fn(() => fake.child);
    const statuses: string[] = [];
    const daemon = startSupervisedBase(
      '/repo/apps/shell/dist',
      DATA_DIRS,
      undefined,
      forkBase,
      (status) => statuses.push(status),
    );

    daemon.stop();
    expect(daemon.restart()).toBe(false);
    expect(forkBase).toHaveBeenCalledTimes(1);
    expect(fake.posted).toEqual([{ type: 'shutdown' }]);
    expect(statuses[statuses.length - 1]).toBe('stopped');
    fake.child.emit('exit', 0);
    expect(forkBase).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('stop 走同一套软关停', () => {
    const fake = createFakeUtility();
    const forkBase = vi.fn(() => fake.child);
    const daemon = startSupervisedBase('/repo/apps/shell/dist', DATA_DIRS, undefined, forkBase);
    daemon.stop();
    expect(fake.posted).toEqual([{ type: 'shutdown' }]);
    fake.child.emit('exit', 0);
    expect(fake.kill).not.toHaveBeenCalled();
  });
});

describe('基座地址文件', () => {
  function tempDirs(): { root: string; dirs: DataDirs } {
    const root = mkdtempSync(join(tmpdir(), 'feng-shell-daemon-'));
    return { root, dirs: { ...DATA_DIRS, folder: root, cache: join(root, '缓存') } };
  }

  function writeAddress(cache: string, address: Record<string, unknown>): void {
    mkdirSync(join(cache, '运行'), { recursive: true });
    writeFileSync(join(cache, '运行', '基座地址.json'), JSON.stringify(address), 'utf8');
  }

  function liveAddress(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      pid: process.pid,
      port: 52134,
      token: 'file-token',
      version: TEST_APP_VERSION,
      startedAt: '2026-01-01T00:00:00.000Z',
      programRoot: 'e:/风',
      ...overrides,
    };
  }

  it('字段不全的地址文件当没有', () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, { pid: process.pid, port: 52134 });
      expect(readRunningBaseAddress(dirs.cache)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('老地址文件缺 programRoot 时读成空串', () => {
    const { root, dirs } = tempDirs();
    try {
      const address = liveAddress();
      delete address['programRoot'];
      writeAddress(dirs.cache, address);
      expect(readRunningBaseAddress(dirs.cache)?.programRoot).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('程序目录按正斜杠、小写盘符比', () => {
    expect(normalizeProgramRoot('E:\\风')).toBe('e:/风');
    expect(normalizeProgramRoot('e:/风')).toBe('e:/风');
  });

  it('地址文件对得上：不起新基座，端口和令牌就是文件里的', () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress());
      const forkBase = vi.fn(() => createFakeUtility().child);
      const retire = vi.fn(() => Promise.resolve(true));
      const handshakes: unknown[] = [];
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        (handshake) => handshakes.push(handshake),
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' }, retire },
      );

      expect(forkBase).not.toHaveBeenCalled();
      expect(handshakes).toEqual([{ version: TEST_APP_VERSION, port: 52134, token: 'file-token' }]);
      expect(daemon.getState()).toEqual({
        pid: process.pid,
        handshake: { version: TEST_APP_VERSION, port: 52134, token: 'file-token' },
        status: 'running',
      });
      daemon.stop();
      // 连上的后台也归 stop 管：托盘「彻底退出（含后台）」要连它一起停。
      expect(retire).toHaveBeenCalledWith(process.pid, { port: 52134, token: 'file-token' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('接管来的基座死了：探活按退避重拉，状态经 restarting 回 running', async () => {
    vi.useFakeTimers();
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress());
      const relaunched = createFakeUtility(7502);
      const forkBase = vi.fn(() => relaunched.child);
      const statuses: string[] = [];
      let alive = true;
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        (status) => statuses.push(status),
        false,
        {
          hooks: { programRoot: 'E:\\风' },
          retire: vi.fn(() => Promise.resolve(true)),
          alive: () => alive,
        },
      );

      expect(forkBase).not.toHaveBeenCalled();
      expect(daemon.getState().status).toBe('running');
      await vi.advanceTimersByTimeAsync(ADOPTED_BASE_PROBE_MS);
      expect(forkBase).not.toHaveBeenCalled();

      alive = false;
      await vi.advanceTimersByTimeAsync(ADOPTED_BASE_PROBE_MS);
      expect(daemon.getState().status).toBe('restarting');
      expect(forkBase).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
      expect(forkBase).toHaveBeenCalledTimes(1);
      expect(daemon.getState().pid).toBe(7502);
      expect(daemon.getState().status).toBe('restarting');

      relaunched.child.emit('message', handshakeMessage(52135));
      expect(daemon.getState()).toEqual({
        pid: 7502,
        handshake: {
          type: HANDSHAKE_MESSAGE_TYPE,
          version: '0.1.0',
          port: 52135,
          token: 'abc',
        },
        status: 'running',
      });
      expect(statuses).toContain('restarting');
      daemon.stop();
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('stop 后不再探活接管来的基座', async () => {
    vi.useFakeTimers();
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress());
      const forkBase = vi.fn(() => createFakeUtility(7503).child);
      const setProbeTimer = vi.fn((handler: () => void, ms: number) => setInterval(handler, ms));
      const clearProbeTimer = vi.fn((timer: NodeJS.Timeout) => clearInterval(timer));
      let alive = false;
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        undefined,
        false,
        {
          hooks: { programRoot: 'E:\\风' },
          retire: vi.fn(() => Promise.resolve(true)),
          alive: () => alive,
          setProbeTimer,
          clearProbeTimer,
        },
      );

      expect(setProbeTimer).toHaveBeenCalledTimes(1);
      const probe = setProbeTimer.mock.results[0]?.value as NodeJS.Timeout;
      daemon.stop();
      expect(clearProbeTimer).toHaveBeenCalledWith(probe);

      alive = true;
      await vi.advanceTimersByTimeAsync(ADOPTED_BASE_PROBE_MS * 5);
      expect(forkBase).not.toHaveBeenCalled();
      expect(daemon.getState().status).toBe('stopped');
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('地址文件里的档位、跳过清单和备份恢复随接管带回来', () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(
        dirs.cache,
        liveAddress({
          startMode: 'safe',
          skippedPlugins: [{ id: 'chat', title: '对话' }],
          startModeReason: '按安全模式启动',
          lastGoodAt: '2026-11-20T06:03:00.000Z',
          storeRecovery: { restoredFrom: 'e:/风/数据/设置/备份/settings-1.db', at: 1766000000000 },
        }),
      );
      const forkBase = vi.fn(() => createFakeUtility().child);
      const handshakes: unknown[] = [];
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        (handshake) => handshakes.push(handshake),
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' }, retire: vi.fn(() => Promise.resolve(true)) },
      );

      // 接管出来的握手要和基座自己发的那份一样全，界面才看得到档位和恢复横幅。
      expect(handshakes).toEqual([
        {
          version: TEST_APP_VERSION,
          port: 52134,
          token: 'file-token',
          startMode: 'safe',
          skippedPlugins: [{ id: 'chat', title: '对话' }],
          startModeReason: '按安全模式启动',
          lastGoodAt: '2026-11-20T06:03:00.000Z',
          storeRecovery: { restoredFrom: 'e:/风/数据/设置/备份/settings-1.db', at: 1766000000000 },
        },
      ]);
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('版本对不上：先请旧基座退出，等它退了再起新的', async () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress({ version: '0.0.1-旧' }));
      const fake = createFakeUtility(7201);
      const forkBase = vi.fn(() => fake.child);
      const retire = vi.fn(() => Promise.resolve(true));
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' }, retire },
      );

      expect(retire).toHaveBeenCalledWith(process.pid, { port: 52134, token: 'file-token' });
      expect(forkBase).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(forkBase).toHaveBeenCalledTimes(1);
      });
      expect(daemon.getState().pid).toBe(7201);
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('程序目录对不上：同样先停旧的再起', async () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress({ programRoot: 'f:/风' }));
      const fake = createFakeUtility(7202);
      const forkBase = vi.fn(() => fake.child);
      const retire = vi.fn(() => Promise.resolve(true));
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' }, retire },
      );

      expect(retire).toHaveBeenCalledWith(process.pid, { port: 52134, token: 'file-token' });
      await vi.waitFor(() => {
        expect(forkBase).toHaveBeenCalledTimes(1);
      });
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('没有地址文件：照旧起基座', () => {
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeUtility(7203);
      const forkBase = vi.fn(() => fake.child);
      const daemon = startSupervisedBase('/repo/apps/shell/dist', dirs, undefined, forkBase);

      expect(forkBase).toHaveBeenCalledTimes(1);
      expect(daemon.getState().pid).toBe(7203);
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('地址文件里的 pid 已经死了：照旧起基座', () => {
    const { root, dirs } = tempDirs();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('没有这个进程'), { code: 'ESRCH' });
    });
    try {
      writeAddress(dirs.cache, liveAddress());
      const fake = createFakeUtility(7204);
      const forkBase = vi.fn(() => fake.child);
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' } },
      );

      expect(forkBase).toHaveBeenCalledTimes(1);
      daemon.stop();
    } finally {
      kill.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('matchRunningBase：版本和程序目录都对得上才给 usable', () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress());
      expect(
        matchRunningBase(dirs.cache, { version: TEST_APP_VERSION, programRoot: 'E:\\风' }).kind,
      ).toBe('usable');
      expect(
        matchRunningBase(dirs.cache, { version: '9.9.9-别的', programRoot: 'E:\\风' }).kind,
      ).toBe('stale');
      expect(matchRunningBase(dirs.cache, { version: TEST_APP_VERSION }).kind).toBe('usable');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('retireRunningBase：发信号后等到 pid 不再活着', async () => {
    let alive = true;
    const signal = vi.fn();
    const result = await retireRunningBase(1234, {
      signal,
      alive: () => alive,
      wait: () => {
        alive = false;
        return Promise.resolve();
      },
      pollMs: 1,
    });
    expect(signal).toHaveBeenCalledWith(1234);
    expect(result).toBe(true);
  });

  it('retireRunningBase：关停先发 HTTP，进程按时退出就不发信号', async () => {
    let alive = true;
    const signal = vi.fn();
    const requestShutdown = vi.fn(() => {
      alive = false;
      return Promise.resolve(true);
    });
    const result = await retireRunningBase(1234, {
      address: { port: 52134, token: 'file-token' },
      requestShutdown,
      signal,
      alive: () => alive,
      wait: () => Promise.resolve(),
      pollMs: 1,
    });
    expect(requestShutdown).toHaveBeenCalledWith(52134, 'file-token', 1000);
    expect(signal).not.toHaveBeenCalled();
    expect(result).toBe(true);
  });

  it('retireRunningBase：HTTP 请求失败才发信号兜底', async () => {
    const signal = vi.fn();
    const result = await retireRunningBase(1234, {
      address: { port: 52134, token: 'file-token' },
      requestShutdown: () => Promise.resolve(false),
      signal,
      alive: () => false,
    });
    expect(signal).toHaveBeenCalledWith(1234);
    expect(result).toBe(true);
  });

  it('retireRunningBase：等不到退出也返回，不把窗口卡死', async () => {
    const result = await retireRunningBase(1234, {
      signal: () => undefined,
      alive: () => true,
      wait: () => Promise.resolve(),
      timeoutMs: 0,
    });
    expect(result).toBe(false);
  });

  it('retireRunningBase：信号发不出去就按 pid 判断', async () => {
    const result = await retireRunningBase(1234, {
      signal: () => {
        throw Object.assign(new Error('没有这个进程'), { code: 'ESRCH' });
      },
      alive: () => false,
    });
    expect(result).toBe(true);
  });

  it('连上外面起的基座后 stop 也请它退出', () => {
    const { root, dirs } = tempDirs();
    try {
      writeAddress(dirs.cache, liveAddress());
      const forkBase = vi.fn(() => createFakeUtility().child);
      const retire = vi.fn(() => Promise.resolve(true));
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        forkBase,
        undefined,
        false,
        { hooks: { programRoot: 'E:\\风' }, retire },
      );
      daemon.stop();
      expect(forkBase).not.toHaveBeenCalled();
      // 托盘「彻底退出（含后台）」：外面起的那个基座也一起停，不能留着继续占数据目录。
      expect(retire).toHaveBeenCalledWith(process.pid, { port: 52134, token: 'file-token' });
      expect(daemon.getState().handshake).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('窗口自己起后台（脱离窗口）', () => {
  function tempDirs(): { root: string; dirs: DataDirs } {
    const root = mkdtempSync(join(tmpdir(), 'feng-shell-detached-'));
    return { root, dirs: { ...DATA_DIRS, folder: root, cache: join(root, '缓存') } };
  }

  function writeAddress(cache: string, address: Record<string, unknown>): void {
    mkdirSync(join(cache, '运行'), { recursive: true });
    writeFileSync(join(cache, '运行', '基座地址.json'), JSON.stringify(address), 'utf8');
  }

  it('没有后台时用 detached 起，环境变量带 ELECTRON_RUN_AS_NODE，读到地址文件就连上', async () => {
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7401);
      const seen: {
        file: string;
        args: readonly string[];
        options: Parameters<typeof spawn>[2];
      }[] = [];
      const spawnBase = vi.fn(
        (file: string, args: readonly string[], options: Parameters<typeof spawn>[2]) => {
          seen.push({ file, args, options });
          writeAddress(dirs.cache, {
            pid: fake.pid,
            port: 52135,
            token: 'detached-token',
            version: TEST_APP_VERSION,
            startedAt: '2026-01-01T00:00:00.000Z',
            programRoot: 'e:/风',
          });
          return fake.child;
        },
      );
      const handshakes: unknown[] = [];
      const retire = vi.fn(() => Promise.resolve(true));
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        (handshake) => handshakes.push(handshake),
        undefined,
        undefined,
        false,
        {
          spawnBase,
          retire,
          hooks: { programRoot: 'E:\\风' },
          // 假 pid 不是真进程：让等待直接用刚写下的地址文件，跳过 isBaseProcessAlive 检查。
          waitForAddress: () =>
            Promise.resolve({
              pid: fake.pid,
              port: 52135,
              token: 'detached-token',
              version: TEST_APP_VERSION,
              programRoot: 'e:/风',
            }),
        },
      );

      expect(spawnBase).toHaveBeenCalledTimes(1);
      expect(seen[0]?.file).toBe(process.execPath);
      expect(seen[0]?.args[1]).toBe('--standalone');
      expect(seen[0]?.options?.detached).toBe(true);
      expect(seen[0]?.options?.stdio).toBe('ignore');
      expect(seen[0]?.options?.windowsHide).toBe(true);
      // 脱离窗口起的基座要活过窗口：cwd 落在数据文件夹，不在「程序」（hooks 里给的是 E:\风）。
      expect(seen[0]?.options?.cwd).toBe(dirs.folder);
      const env = seen[0]?.options?.env as Record<string, string>;
      expect(env[RUN_AS_NODE_ENV_KEY]).toBe('1');
      expect(env[FENG_DATA_DIR_ENV_KEY]).toBe(dirs.folder);
      expect(fake.unref).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        expect(handshakes).toEqual([
          { version: TEST_APP_VERSION, port: 52135, token: 'detached-token' },
        ]);
      });
      expect(daemon.getState()).toEqual({
        pid: 7401,
        handshake: { version: TEST_APP_VERSION, port: 52135, token: 'detached-token' },
        status: 'running',
      });

      daemon.stop();
      // 托盘「彻底退出（含后台）」：脱离窗口起的基座也一起停，只请它收手，不发 parentPort 消息。
      expect(retire).toHaveBeenCalledWith(7401, { port: 52135, token: 'detached-token' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('起完等不到地址文件就报错，并按失败守护重拉', async () => {
    vi.useFakeTimers();
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7402);
      const spawnBase = vi.fn(() => fake.child);
      const onStartupFailure = vi.fn();
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        { spawnBase, addressTimeoutMs: 0, onStartupFailure },
      );

      await vi.advanceTimersByTimeAsync(0);
      expect(onStartupFailure).toHaveBeenCalled();
      expect(spawnBase).toHaveBeenCalledTimes(1);
      // 超时按退避重拉：500ms 后就有第二次，之后继续退避。
      await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
      expect(spawnBase.mock.calls.length).toBeGreaterThanOrEqual(2);
      daemon.stop();
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('后台还没写地址就退了：立刻记一笔退出，不干等到时限，也不杀它', async () => {
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7406);
      const onStartFailure = vi.fn();
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        { spawnBase: () => fake.child, addressTimeoutMs: 100_000, onStartFailure },
      );
      await vi.waitFor(() => expect(fake.unref).toHaveBeenCalled());

      fake.markExit(0);
      await vi.waitFor(() => expect(onStartFailure).toHaveBeenCalledTimes(1));
      const report = onStartFailure.mock.calls[0]?.[0] as BaseStartFailureReport;
      expect(report.attempt).toBe(1);
      expect(report.mode).toBe('normal');
      expect(report.reason).toBe('exit');
      expect(report.exitCode).toBe(0);
      expect(report.waitedMs).toBeGreaterThanOrEqual(0);
      expect(fake.kill).not.toHaveBeenCalled();
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('等地址超时先结束挂起基座，再按失败重拉，不让单实例锁留给下一个', async () => {
    vi.useFakeTimers();
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7405);
      const events: string[] = [];
      fake.kill.mockImplementation(() => {
        events.push('kill');
        return true;
      });
      const spawnBase = vi.fn(() => {
        events.push('spawn');
        if (spawnBase.mock.calls.length === 2) {
          // 第二次拉起发生时，上一趟挂起的基座已经先被杀掉了。
          expect(fake.kill).toHaveBeenCalledTimes(1);
        }
        return fake.child;
      });
      const waitForAddress = vi.fn(() => Promise.reject(new Error('地址超时')));
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        { spawnBase, waitForAddress },
      );

      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual(['spawn', 'kill']);
      expect(fake.kill).toHaveBeenCalledTimes(1);
      expect(waitForAddress).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(RETRY_BASE_MS);
      expect(spawnBase).toHaveBeenCalledTimes(2);
      expect(events.slice(0, 3)).toEqual(['spawn', 'kill', 'spawn']);
      daemon.stop();
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('等地址超时：报上基座这一趟走到的阶段；没写阶段文件报 null，好看出卡在拿锁之前', async () => {
    const { root, dirs } = tempDirs();
    try {
      const reports: BaseStartFailureReport[] = [];
      let round = 0;
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        {
          spawnBase: () => createFakeDetachedChild(7420 + round).child,
          waitForAddress: () => {
            round += 1;
            // 基座拿到锁、写了阶段「开库」后挂住。
            if (round === 1) {
              mkdirSync(dirs.cache, { recursive: true });
              writeFileSync(
                join(dirs.cache, '启动阶段.json'),
                JSON.stringify({ stage: '开库', message: '', file: '', line: 0 }),
                'utf8',
              );
            }
            return Promise.reject(new Error('地址超时'));
          },
          onStartFailure: (report) => reports.push(report),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reports[0]).toMatchObject({ reason: 'address-timeout', stage: '开库' });
      daemon.stop();

      // 阶段文件一直没写（卡在进程起来或拿锁之前）：报 null。
      rmSync(join(dirs.cache, '启动阶段.json'), { force: true });
      const stale: BaseStartFailureReport[] = [];
      const second = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        {
          spawnBase: () => createFakeDetachedChild(7430).child,
          waitForAddress: () => Promise.reject(new Error('地址超时')),
          onStartFailure: (report) => stale.push(report),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stale[0]).toMatchObject({ reason: 'address-timeout', stage: null });
      second.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('等地址时退出：刚拉起的基座子进程被结束，stopAndWait 等它真退才 resolve', async () => {
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7410);
      const retire = vi.fn(() => Promise.resolve(true));
      const spawnBase = vi.fn(() => fake.child);
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        {
          spawnBase,
          retire,
          // 一直没写地址：子进程还没被接管，只能靠 pid 结束它。
          waitForAddress: () => new Promise<never>(() => undefined),
        },
      );
      await vi.waitFor(() => expect(spawnBase).toHaveBeenCalledTimes(1));

      let resolved = false;
      const stopping = daemon.stopAndWait().then(() => {
        resolved = true;
      });
      expect(fake.kill).toHaveBeenCalledTimes(1);
      expect(retire).not.toHaveBeenCalled();
      await Promise.resolve();
      // 子进程还在：托盘不能在这时候关界面。
      expect(resolved).toBe(false);

      fake.emitExit();
      await stopping;
      expect(resolved).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('托盘退出（含后台）：连上的基座被请退，等不到退出再强杀', async () => {
    const { root, dirs } = tempDirs();
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const fake = createFakeDetachedChild(7403);
      const retire = vi.fn(() => Promise.resolve(false));
      const spawnBase = vi.fn(() => fake.child);
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        {
          spawnBase,
          retire,
          hooks: { programRoot: 'E:\\风' },
          waitForAddress: () =>
            Promise.resolve({
              pid: fake.pid,
              port: 52136,
              token: 'detached-token',
              version: TEST_APP_VERSION,
              programRoot: 'e:/风',
            }),
        },
      );
      await vi.waitFor(() => {
        expect(daemon.getState().pid).toBe(7403);
      });

      daemon.stop();
      // 先请它自己收手。
      expect(retire).toHaveBeenCalledWith(7403, { port: 52136, token: 'detached-token' });
      // 等不到它退就强杀，不让基座留在后台占着数据和单实例锁。
      await vi.waitFor(() => {
        expect(signal).toHaveBeenCalledWith(7403, 'SIGKILL');
      });
    } finally {
      signal.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('只关窗口（ui-only）不进 stop：连上的基座照旧继续跑', async () => {
    const { root, dirs } = tempDirs();
    try {
      const fake = createFakeDetachedChild(7404);
      const retire = vi.fn(() => Promise.resolve(true));
      const spawnBase = vi.fn(() => fake.child);
      const daemon = startSupervisedBase(
        '/repo/apps/shell/dist',
        dirs,
        undefined,
        undefined,
        undefined,
        false,
        {
          spawnBase,
          retire,
          hooks: { programRoot: 'E:\\风' },
          waitForAddress: () =>
            Promise.resolve({
              pid: fake.pid,
              port: 52137,
              token: 'detached-token',
              version: TEST_APP_VERSION,
              programRoot: 'e:/风',
            }),
        },
      );
      await vi.waitFor(() => {
        expect(daemon.getState().pid).toBe(7404);
      });

      // 关窗口、Alt+F4 这些只退界面：main.ts 里只有范围是 with-base 才调 stopBase，基座不该被动。
      const shutdownShell = vi.fn();
      const quit = createShellQuitter({
        prepareBaseShutdown: () => Promise.resolve(),
        stopBase: () => daemon.stop(),
        shutdownShell,
      });
      quit('close-window');

      expect(shutdownShell).toHaveBeenCalledTimes(1);
      expect(retire).not.toHaveBeenCalled();
      expect(fake.kill).not.toHaveBeenCalled();
      expect(daemon.getState().pid).toBe(7404);
      daemon.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
