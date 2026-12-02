import { EventEmitter } from 'node:events';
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
  bundleRootOf,
  consumeHandshakeMessage,
  forwardBaseStderr,
  MAX_RESTART_ATTEMPTS,
  RETRY_MAX_MS,
  SOURCE_CLIENT_ENV_KEY,
  startBase,
  startSupervisedBase,
  stopChild,
} from './daemon';
import type { DataDirs } from './data-root';

// 单测里没有 Electron：给一个固定的外壳版本和开发态标记，「版本随环境变量传给基座」这条才验得到。
const TEST_APP_VERSION = vi.hoisted(() => '9.9.9-test');

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => TEST_APP_VERSION },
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

  it('用 utilityProcess 的模块路径与参数数组，不再设 ELECTRON_RUN_AS_NODE', () => {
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
    expect(JSON.stringify(result)).not.toContain('ELECTRON_RUN_AS_NODE');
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
    expect((seen[0]?.env ?? {})[APP_VERSION_ENV_KEY]).toBe(TEST_APP_VERSION);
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
