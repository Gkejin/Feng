import { join } from 'node:path';
import * as electron from 'electron';
import type { ForkOptions, UtilityProcess } from 'electron';
import {
  parseHandshakeMessage,
  parseStoreFaultMessage,
  SHUTDOWN_MESSAGE_TYPE,
  START_MODE_ENV_KEY,
  STARTUP_STAGE_FILE_NAME,
  type DaemonStatus,
  type Handshake,
  type StartMode,
  type StartModeSwitch,
  type StoreFaultMessage,
  type StartupFailure,
} from '@feng/contracts';
import type { DataDirs } from './data-root';
import { createStartModeTracker, type StartModeTracker } from './recovery';
import { readStartupFailure } from './startup-stage';

export interface DaemonState {
  pid: number | null;
  handshake: Handshake | null;
  status: DaemonStatus;
}

export type ForkBase = (modulePath: string, args: string[], options: ForkOptions) => UtilityProcess;

/** 基座读这个环境变量决定要不要从插件源码目录回落；只由窗口壳按打包与否显式给。 */
export const SOURCE_CLIENT_ENV_KEY = 'FENG_ALLOW_SOURCE_CLIENT';

/** 基座读这个环境变量决定装 build/bundle 里的打包产物；只由窗口壳按打包与否显式给。 */
export const BUNDLE_ROOT_ENV_KEY = 'FENG_BUNDLE_ROOT';

/** 外壳把自己认的版本放进这个变量给基座：发布版里基座在 asar 里读不到根 package.json，靠它报真实版本。 */
export const APP_VERSION_ENV_KEY = 'FENG_APP_VERSION';

/** 基座和它拉起的插件后端读这两个环境变量，用发布包里预生成的 Node 编译缓存。 */
export const COMPILE_CACHE_ENV_KEY = 'NODE_COMPILE_CACHE';
export const COMPILE_CACHE_PORTABLE_ENV_KEY = 'NODE_COMPILE_CACHE_PORTABLE';

/**
 * 打包版产物在 asar 的 build/bundle：壳源码在 <asar>/apps/shell/dist，往上三级到 asar 根再拼。
 * 开发版返回空串，由 baseForkEnv 统一不写这个变量。
 */
export function bundleRootOf(shellDir: string, isPackaged: boolean): string {
  return isPackaged ? join(shellDir, '..', '..', '..', 'build', 'bundle') : '';
}

/** 继承的环境原样带下去，但源码回落和打包产物这两项必须被壳覆盖，不能让外部变量在生产态打开。 */
export function baseForkEnv(
  allowSourceClientFallback: boolean,
  inheritedEnv: NodeJS.ProcessEnv = process.env,
  bundleRoot = '',
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(inheritedEnv)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  env[SOURCE_CLIENT_ENV_KEY] = allowSourceClientFallback ? '1' : '0';
  // 开发时不带这个变量：连继承来的也删掉，免得外面设了值让基座装产物却不开热重载。
  if (bundleRoot === '') {
    delete env[BUNDLE_ROOT_ENV_KEY];
  } else {
    env[BUNDLE_ROOT_ENV_KEY] = bundleRoot;
  }
  return env;
}

/** 单测里 electron 包没有 app；只在真起基座时读打包标记，读不到按开发态算。 */
function packagedApp(): boolean {
  return electron.app?.isPackaged === true;
}

/** 壳认的版本就是 electron.app.getVersion()；单测里没有 app，读不到当没有，不带这个变量。 */
function appVersion(): string {
  return electron.app?.getVersion() ?? '';
}

const forkUtility: ForkBase = (modulePath, args, options) =>
  electron.utilityProcess.fork(modulePath, args, options);

export interface BaseForkOptions {
  readonly allowSourceClientFallback?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  /** 这一趟要基座按哪一档装插件；壳降档后每次重新拉起都改这个值。 */
  readonly startMode?: StartMode;
  /** 程序文件夹：基座按它解析换了盘符的外部路径。 */
  readonly programRoot?: string;
  /** 打包与否由壳给；不给时现读 Electron 的标记（单测里没有 Electron app，按开发版算）。 */
  readonly isPackaged?: boolean;
}

export function buildBaseForkArgs(
  shellDir: string,
  dirs: DataDirs,
  options: BaseForkOptions = {},
): {
  modulePath: string;
  args: string[];
  options: ForkOptions;
} {
  const isPackaged = options.isPackaged ?? packagedApp();
  const env = baseForkEnv(
    options.allowSourceClientFallback === true,
    options.env,
    bundleRootOf(shellDir, isPackaged),
  );
  // 版本由壳给：发布版基座跑在 asar 里，读不到根 package.json 就只能报开发占位版本，窗口认不出旧后台。
  // 继承来的同名变量一律覆盖，免得外面设的旧版本串进生产态。
  const version = appVersion();
  if (version === '') {
    delete env[APP_VERSION_ENV_KEY];
  } else {
    env[APP_VERSION_ENV_KEY] = version;
  }
  // 打包版把基座和它拉起的插件后端指到发布包里预生成的 Node 编译缓存；portable 让换盘符安装也能命中。
  // 目录不存在或 Node 版本对不上时 Node 自己会忽略缓存，照常启动。
  if (isPackaged) {
    env[COMPILE_CACHE_ENV_KEY] = join(shellDir, '..', '..', '..', 'build', 'compile-cache');
    env[COMPILE_CACHE_PORTABLE_ENV_KEY] = '1';
  } else {
    delete env[COMPILE_CACHE_ENV_KEY];
    delete env[COMPILE_CACHE_PORTABLE_ENV_KEY];
  }
  // 档位由壳算好再告诉基座：基座自己不再判断该不该降档，只按收到的值装插件。
  env[START_MODE_ENV_KEY] = options.startMode ?? 'normal';
  return {
    modulePath: join(shellDir, '..', '..', 'base', 'dist', 'main.js'),
    // 基座的设置与插件数据目录都由窗口壳算好后随启动参数传下去，基座自己不再算用户目录。
    args: [
      '--data-dir',
      dirs.cache,
      '--settings-dir',
      dirs.settings,
      '--plugin-data-dir',
      dirs.pluginData,
      ...(options.programRoot === undefined ? [] : ['--program-root', options.programRoot]),
    ],
    options: {
      // 标准错误走管道、由壳转出，不用继承（inherit）：双击打开时壳没有控制台，
      // Electron 拉起基座要复制一个不存在的句柄，整个应用当场崩掉（2026-11-27 实测）。
      stdio: ['ignore', 'ignore', 'pipe'],
      serviceName: '风基座',
      env,
    },
  };
}

/** 基座的标准错误转到壳的标准错误：开发和测试时照常看得到；双击打开时壳的标准错误只是空写入，丢掉也不崩。 */
export function forwardBaseStderr(
  child: UtilityProcess,
  write: (chunk: Buffer | string) => void = (chunk) => {
    process.stderr.write(chunk);
  },
): void {
  child.stderr?.on('data', write);
}

export function consumeHandshakeMessage(message: unknown, state: DaemonState): DaemonState {
  const handshake = parseHandshakeMessage(message);
  if (handshake === null) {
    return state;
  }
  return { ...state, handshake };
}

/** 基座除握手之外报给壳的事，和随启动参数带下去的程序文件夹。 */
export interface BaseHooks {
  readonly programRoot?: string;
  /** 数据盘读写出错、基座已停写。 */
  readonly onStoreFault?: (fault: StoreFaultMessage) => void;
}

export function startBase(
  shellDir: string,
  dirs: DataDirs,
  forkBase: ForkBase = forkUtility,
  onHandshake?: (handshake: Handshake) => void,
  allowSourceClientFallback = false,
  startMode: StartMode = 'normal',
  hooks: BaseHooks = {},
): { child: UtilityProcess; getState: () => DaemonState } {
  const { modulePath, args, options } = buildBaseForkArgs(shellDir, dirs, {
    allowSourceClientFallback,
    env: process.env,
    startMode,
    ...(hooks.programRoot === undefined ? {} : { programRoot: hooks.programRoot }),
  });
  const child = forkBase(modulePath, args, options);
  forwardBaseStderr(child);
  let state: DaemonState = { pid: child.pid ?? null, handshake: null, status: 'running' };
  child.on('message', (message: unknown) => {
    const fault = parseStoreFaultMessage(message);
    if (fault !== null) {
      hooks.onStoreFault?.(fault);
      return;
    }
    const previous = state.handshake;
    state = consumeHandshakeMessage(message, state);
    if (onHandshake !== undefined && state.handshake !== previous && state.handshake !== null) {
      onHandshake(state.handshake);
    }
  });
  return {
    child,
    getState: () => ({
      pid: child.pid ?? state.pid,
      handshake: state.handshake,
      status: state.status,
    }),
  };
}

export const RETRY_BASE_MS = 500;
export const RETRY_MAX_MS = 3000;
export const MAX_RESTART_ATTEMPTS = 5;
export const SHUTDOWN_TIMEOUT_MS = 3000;

/**
 * 先经 parentPort 请基座优雅关闭，等不到退出再强杀。
 * Windows 上 kill() 走 TerminateProcess，所以必须留这条软关停通路。
 */
export function stopChild(child: UtilityProcess, timeoutMs = SHUTDOWN_TIMEOUT_MS): void {
  if (child.pid === undefined) {
    return;
  }
  let timer: NodeJS.Timeout | null = null;
  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  child.once('exit', clearTimer);
  try {
    child.postMessage({ type: SHUTDOWN_MESSAGE_TYPE });
  } catch {
    clearTimer();
    child.kill();
    return;
  }
  timer = setTimeout(() => {
    child.kill();
  }, timeoutMs);
}

export interface SupervisedDaemon {
  getState: () => DaemonState;
  stop: () => void;
  /** 复用崩溃守护的软关停＋退避重拉，不新开第二条重启通路。 */
  restart: () => void;
  /** 换档重新加载的唯一入口：界面「回到正常启动」与托盘都走这里。 */
  switchMode: (mode: StartMode) => void;
}

export interface SupervisedDaemonOptions {
  /** 起始档位；壳每次启动都从 normal 开始，之后的降档由本函数自己记账。 */
  readonly startMode?: StartMode;
  /** 同一档连败几次降一档，只给单测改小。 */
  readonly failuresPerStep?: number;
  /** 每次拉起基座都带上的程序文件夹和停写回调。 */
  readonly hooks?: BaseHooks;
  /** 连败降档那一刻上报给壳，壳再推给界面。 */
  readonly onDowngrade?: (event: StartModeSwitch) => void;
  /** 基座没握手就退出时上报阶段文件里的失败；握手成功时上报 null。 */
  readonly onStartupFailure?: (failure: StartupFailure | null) => void;
}

export function startSupervisedBase(
  shellDir: string,
  dirs: DataDirs,
  onHandshake?: (handshake: Handshake) => void,
  forkBase: ForkBase = forkUtility,
  onStatus?: (status: DaemonStatus) => void,
  allowSourceClientFallback = false,
  options: SupervisedDaemonOptions = {},
): SupervisedDaemon {
  const tracker: StartModeTracker = createStartModeTracker({
    ...(options.startMode !== undefined ? { initial: options.startMode } : {}),
    ...(options.failuresPerStep !== undefined ? { failuresPerStep: options.failuresPerStep } : {}),
  });
  let current: { child: UtilityProcess; getState: () => DaemonState } | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let attempt = 0;
  let stopped = false;
  let status: DaemonStatus = 'running';
  /** 壳主动 restart 引发的退出不算降档失败，只按退避把基座拉回来。 */
  let restartPending = false;

  const setStatus = (next: DaemonStatus): void => {
    if (status === next) {
      return;
    }
    status = next;
    onStatus?.(next);
  };

  const handleHandshake = (handshake: Handshake): void => {
    attempt = 0;
    // 握手成功就把这次运行的档位定下来：不自动升档，下次打开应用重新从 normal 起。
    tracker.recordHandshake();
    options.onStartupFailure?.(null);
    setStatus('running');
    onHandshake?.(handshake);
  };

  const scheduleRelaunch = (): void => {
    attempt += 1;
    setStatus('restarting');
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS);
    retryTimer = setTimeout(launch, delay);
  };

  function handleExit(daemon: { child: UtilityProcess; getState: () => DaemonState }): void {
    if (stopped || current !== daemon) {
      return;
    }
    current = null;
    if (restartPending) {
      restartPending = false;
      scheduleRelaunch();
      return;
    }
    if (daemon.getState().handshake === null) {
      // 还没握手就退出：读基座留下的阶段文件，和失败次数一起进账本。
      const startupFailure = readStartupFailure(join(dirs.cache, STARTUP_STAGE_FILE_NAME));
      options.onStartupFailure?.(startupFailure);
      const failure = tracker.recordFailureBeforeHandshake(startupFailure);
      if (failure.stopped) {
        setStatus('stopped');
        return;
      }
      if (failure.downgraded) {
        // 换档后重新记退避次数：新档位是全新的尝试，不该背着上一档的退避延迟。
        attempt = 0;
        options.onDowngrade?.({
          from: failure.from,
          to: failure.mode,
          at: Date.now(),
          failures: failure.failures,
        });
      }
      scheduleRelaunch();
      return;
    }
    if (attempt >= MAX_RESTART_ATTEMPTS) {
      setStatus('stopped');
      return;
    }
    scheduleRelaunch();
  }

  function launch(): void {
    const daemon = startBase(
      shellDir,
      dirs,
      forkBase,
      handleHandshake,
      allowSourceClientFallback,
      tracker.getMode(),
      options.hooks ?? {},
    );
    current = daemon;
    daemon.child.once('exit', () => {
      handleExit(daemon);
    });
  }

  launch();

  return {
    getState: () => {
      const base = current?.getState();
      return {
        pid: base?.pid ?? null,
        handshake: base?.handshake ?? null,
        status,
      };
    },
    stop: () => {
      stopped = true;
      setStatus('stopped');
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const child = current?.child;
      current = null;
      if (child !== undefined) {
        stopChild(child);
      }
    },
    restart: () => {
      if (stopped) {
        return;
      }
      const child = current?.child;
      if (child === undefined) {
        return;
      }
      setStatus('restarting');
      // 不把 stopped 置真：子进程的 exit 事件走原有退避重拉，也不计降档失败。
      restartPending = true;
      stopChild(child);
    },
    switchMode: (mode: StartMode) => {
      // 与 restart 共用一套软关停与退避重拉，不再开第二条重新加载通路。
      stopped = false;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      tracker.resetTo(mode);
      attempt = 0;
      setStatus('restarting');
      restartPending = true;
      const child = current?.child;
      if (child === undefined) {
        scheduleRelaunch();
        return;
      }
      stopChild(child);
    },
  };
}
