import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as electron from 'electron';
import type { ForkOptions, UtilityProcess } from 'electron';
import { request as httpRequest } from 'node:http';
import { TOKEN_HEADER } from '@feng/contracts';
import {
  parseHandshakeMessage,
  parseRuntimeAddressExtras,
  parseStoreFaultMessage,
  BASE_RUNTIME_ADDRESS_FILE_NAME,
  BASE_RUNTIME_DIR_NAME,
  isBaseProcessAlive,
  SHUTDOWN_MESSAGE_TYPE,
  START_MODE_ENV_KEY,
  STARTUP_STAGE_FILE_NAME,
  type DaemonStatus,
  type Handshake,
  type SkippedPlugin,
  type StartMode,
  type StartModeSwitch,
  type StoreFaultMessage,
  type StoreRecovery,
  type StartupFailure,
} from '@feng/contracts';
import type { DataDirs } from './data-root';
import { createStartModeTracker, type StartModeTracker } from './recovery';
import { readStartupFailure, readStartupStageSince } from './startup-stage';

/** 基座握手之后出错的失败记录：与 apps/base/src/startup-failure.ts 的同一个名字同值。 */
export const STARTUP_FAILURE_FILE_NAME = '启动失败.json';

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

/** 数据文件夹/运行/基座地址.json：基座单独跑起来后写下的地址，窗口照它先找已经在跑的后台。 */
export function runningBaseAddressFile(dataRoot: string): string {
  return join(dataRoot, BASE_RUNTIME_DIR_NAME, BASE_RUNTIME_ADDRESS_FILE_NAME);
}

/** 地址文件里那份记录；契约里的 BasePipeAddress 还没有程序目录，这里连它一起读。 */
export interface RunningBaseAddress {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly version: string;
  /** 基座入口所在的程序目录（正斜杠、小写盘符）；旧地址文件里没有时读成空串。 */
  readonly programRoot: string;
  /**
   * 档位、跳过清单和备份恢复结果：壳把基座单独拉起来后是照这份文件接管握手的，
   * 这些只写进 parentPort 握手的话，接管出来就只剩正常档。旧地址文件里没有时读成 undefined。
   */
  readonly startMode?: StartMode | undefined;
  readonly skippedPlugins?: readonly SkippedPlugin[] | undefined;
  readonly startModeReason?: string | undefined;
  readonly lastGoodAt?: string | undefined;
  readonly storeRecovery?: StoreRecovery | null | undefined;
}

/**
 * 同步读地址文件：这一帧里就要定下是连旧后台还是起新的，读文件不能异步。
 * 文件不在、写了一半、字段不全都当没有。
 */
export function readRunningBaseAddress(dataRoot: string): RunningBaseAddress | null {
  let text: string;
  try {
    text = readFileSync(runningBaseAddressFile(dataRoot), 'utf8');
  } catch {
    return null;
  }
  let parsed: Partial<RunningBaseAddress>;
  try {
    parsed = JSON.parse(text) as Partial<RunningBaseAddress>;
  } catch {
    return null;
  }
  const { pid, port, token, version } = parsed;
  if (
    typeof pid !== 'number' ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port <= 0 ||
    typeof token !== 'string' ||
    token === '' ||
    typeof version !== 'string'
  ) {
    return null;
  }
  return {
    pid,
    port,
    token,
    version,
    programRoot: typeof parsed.programRoot === 'string' ? parsed.programRoot : '',
    ...parseRuntimeAddressExtras(parsed),
  };
}

/** 程序目录按基座写进地址文件的格式比：正斜杠、小写盘符。 */
export function normalizeProgramRoot(value: string): string {
  return value
    .replace(/\\/gu, '/')
    .replace(/^([A-Za-z]):/u, (_match: string, drive: string) => `${drive.toLowerCase()}:`);
}

/** 地址文件里那个基座：能直接连、是旧的要先停、或者根本没有。 */
export type RunningBaseMatch =
  | { readonly kind: 'none' }
  | { readonly kind: 'usable'; readonly address: RunningBaseAddress }
  | { readonly kind: 'stale'; readonly address: RunningBaseAddress };

/** 这一趟的壳认的版本和程序目录；版本认不出来（单测里没有 Electron app）时就不比版本。 */
export interface RunningBaseExpectation {
  readonly version?: string | undefined;
  readonly programRoot?: string | undefined;
}

/**
 * 地址文件里的基座 pid 还活着、版本和程序目录又都和这一趟的壳对得上，就直接连它，不再起新的；
 * 对不上就是旧后台，交给调用方请它退出。
 */
export function matchRunningBase(
  dataRoot: string,
  expected: RunningBaseExpectation,
): RunningBaseMatch {
  const address = readRunningBaseAddress(dataRoot);
  if (address === null || !isBaseProcessAlive(address.pid)) {
    return { kind: 'none' };
  }
  if (
    expected.version !== undefined &&
    expected.version !== '' &&
    address.version !== expected.version
  ) {
    return { kind: 'stale', address };
  }
  const expectedRoot = expected.programRoot;
  if (expectedRoot !== undefined && expectedRoot !== '') {
    if (normalizeProgramRoot(address.programRoot) !== normalizeProgramRoot(expectedRoot)) {
      return { kind: 'stale', address };
    }
  }
  return { kind: 'usable', address };
}

// 基座等在跑会话的上限是 60 秒，壳等它体面退出的上限不能比这更短。
export const RETIRE_RUNNING_BASE_TIMEOUT_MS = 60_000;
export const RETIRE_RUNNING_BASE_POLL_MS = 100;

/** 脱离窗口起的基座限时写地址文件；窗口拿不到地址就没法连，报错交给守护重拉。 */
export const DETACHED_BASE_START_TIMEOUT_MS = 15_000;
export const DETACHED_BASE_START_POLL_MS = 100;
/**
 * 一段等地址时限（15 秒）到了、基座进程还活着时，最多一共等这么久才判它没起来（走查 55）。
 * 开机冷启动、安全软件首扫时基座一趟要十几二十秒：到 15 秒就结束它、重拉一个，等于白等 15 秒
 * 还把它做了一半的活扔掉。进程活着就接着等，地址一写出来马上连；进程退了照旧当场重拉。
 */
export const DETACHED_BASE_START_PATIENCE_MS = 60_000;
/** 换版后第一次（带 --更新完成）起后台：和启动器等「启动成功」同一个口径，默认 300 秒。 */
export const DETACHED_BASE_UPDATE_TIMEOUT_MS = 300_000;
export const LAUNCHER_HEALTH_SECONDS_ENV_KEY = 'FENG_LAUNCHER_HEALTH_SECONDS';
export const RUN_AS_NODE_ENV_KEY = 'ELECTRON_RUN_AS_NODE';
export const FENG_DATA_DIR_ENV_KEY = 'FENG_DATA_DIR';

/** 换版后第一次启动时等地址的时限：认启动器那个环境变量，没设或不合法就 300 秒。 */
export function updateStartAddressTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[LAUNCHER_HEALTH_SECONDS_ENV_KEY];
  if (raw === undefined || raw.trim() === '') {
    return DETACHED_BASE_UPDATE_TIMEOUT_MS;
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DETACHED_BASE_UPDATE_TIMEOUT_MS;
  }
  return Math.floor(seconds * 1000);
}

/**
 * 等基座地址文件可用。不能只看文件在不在：旧进程留下的死地址也要跳过，
 * 不然窗口会连上一个已经没了的后台。
 */
export interface WaitForDetachedBaseOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly expected?: RunningBaseExpectation;
  readonly match?: (dataRoot: string, expected: RunningBaseExpectation) => RunningBaseMatch;
  readonly wait?: (ms: number) => Promise<void>;
  /**
   * 软时限：到这么久还没地址时问一下 keepWaiting，值得等就接着等到 timeoutMs（硬时限），不值得当场报超时。
   * 不给就只有 timeoutMs 一个时限，和原来一样。
   */
  readonly softTimeoutMs?: number;
  readonly keepWaiting?: () => boolean;
  /** 过了软时限、接着等的那一刻调一次（写日志用）。 */
  readonly onKeepWaiting?: (waitedMs: number) => void;
}

export async function waitForDetachedBaseAddress(
  dataRoot: string,
  options: WaitForDetachedBaseOptions = {},
): Promise<RunningBaseAddress> {
  const timeoutMs = options.timeoutMs ?? DETACHED_BASE_START_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DETACHED_BASE_START_POLL_MS;
  const expected = options.expected ?? {};
  const match = options.match ?? matchRunningBase;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const softDeadline =
    options.softTimeoutMs === undefined || options.softTimeoutMs >= timeoutMs
      ? null
      : startedAt + options.softTimeoutMs;
  let pastSoft = false;
  for (;;) {
    const found = match(dataRoot, expected);
    if (found.kind === 'usable') {
      return found.address;
    }
    const now = Date.now();
    if (!pastSoft && softDeadline !== null && now >= softDeadline) {
      pastSoft = true;
      if (options.keepWaiting?.() !== true) {
        throw new Error(
          `等不到基座地址文件 ${runningBaseAddressFile(dataRoot)}（${String(options.softTimeoutMs)} 毫秒）`,
        );
      }
      options.onKeepWaiting?.(now - startedAt);
    }
    if (now >= deadline) {
      throw new Error(
        `等不到基座地址文件 ${runningBaseAddressFile(dataRoot)}（${String(timeoutMs)} 毫秒）`,
      );
    }
    await wait(pollMs);
  }
}

/**
 * 常驻子进程站在哪：数据文件夹，拿不到（空串、没算出来）就用系统临时目录。
 * 一律不站在「程序」文件夹里：基座和它拉起的插件后端（Gemini 连接器等）比窗口活得久，
 * 风全退后还占着「程序」，启动器换版改名就报「另一个进程正在使用此文件」（a6a8ef9 同一个理由）。
 */
function residentCwd(folder: string | undefined): string {
  return typeof folder === 'string' && folder.trim() !== '' ? folder.trim() : tmpdir();
}

/**
 * 窗口自己起后台改成脱离窗口的独立进程：process.execPath + ELECTRON_RUN_AS_NODE 跑基座入口。
 * 入口路径照旧沿用 buildBaseForkArgs 的算法，打包前后都对。
 */
export function buildStandaloneBaseSpawnPlan(
  shellDir: string,
  dirs: DataDirs,
  options: BaseForkOptions = {},
): { file: string; args: string[]; options: SpawnOptions } {
  const plan = buildBaseForkArgs(shellDir, dirs, options);
  const env: Record<string, string> = { ...(plan.options.env ?? {}) };
  // 旧路走 utilityProcess.fork，本来就是 Node 子进程，不需要也不会设这个变量。
  // 现在用 electron.exe 当 Node 跑：fuses 里 runAsNode 已开，stdio 全 ignore 不继承句柄，
  // 当初「双击打开没控制台、继承标准错误会崩」的理由不再成立。
  env[RUN_AS_NODE_ENV_KEY] = '1';
  env[FENG_DATA_DIR_ENV_KEY] = dirs.folder;
  // 版本由壳给：基座在 asar 里读不到根 package.json，报给窗口的仍是壳认的版本。
  env[APP_VERSION_ENV_KEY] = appVersion();
  return {
    file: process.execPath,
    args: [plan.modulePath, '--standalone', ...plan.args],
    options: {
      env,
      cwd: residentCwd(dirs.folder),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  };
}

export type SpawnBase = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

// 壳拉基座一律带 windowsHide：否则每次开风都会在桌面上闪一个终端黑窗。
const defaultSpawnBase: SpawnBase = (file, args, options) =>
  spawn(file, [...args], { ...options, windowsHide: true });

export interface RetireRunningBaseOptions {
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  /** 地址与令牌：有它们就先发 HTTP 关停；没有则只发信号（兼容旧调用）。 */
  readonly address?: { readonly port: number; readonly token: string };
  /** 发关停信号；默认 SIGTERM，HTTP 失败或等超时才用它兜底。 */
  readonly signal?: (pid: number) => void;
  readonly alive?: (pid: number) => boolean;
  readonly wait?: (ms: number) => Promise<void>;
  /** 测试注入：发一次关停 POST，默认走本机 HTTP。 */
  readonly requestShutdown?: (port: number, token: string, timeoutMs: number) => Promise<boolean>;
}

/** 默认 HTTP 关停请求：回 202 算发出去；请求失败或超时返回 false，交给信号兜底。 */
async function postShutdown(port: number, token: string, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };
    try {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/shutdown',
          method: 'POST',
          headers: { [TOKEN_HEADER]: token, host: `127.0.0.1:${port}` },
        },
        (response) => {
          response.resume();
          response.on('end', () => finish(response.statusCode === 202));
        },
      );
      request.setTimeout(timeoutMs, () => request.destroy());
      request.on('error', () => finish(false));
      request.end();
    } catch {
      finish(false);
    }
  });
}

/**
 * 请已经在跑的旧基座退出，等它真的退了。Windows 上 SIGTERM 等于强杀，所以先走
 * HTTP /shutdown 请基座自己卸插件、关内核、关库、删锁，再等 pid；失败或超时才发信号兜底。
 * 等不到也照样返回，由新基座照单实例锁自己判断，别把窗口卡死在这里。
 */
export async function retireRunningBase(
  pid: number,
  options: RetireRunningBaseOptions = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? RETIRE_RUNNING_BASE_TIMEOUT_MS;
  const pollMs = options.pollMs ?? RETIRE_RUNNING_BASE_POLL_MS;
  const alive = options.alive ?? isBaseProcessAlive;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const signal =
    options.signal ??
    ((target: number): void => {
      process.kill(target, 'SIGTERM');
    });
  const waitedOut = async (limitMs: number): Promise<boolean> => {
    const deadline = Date.now() + limitMs;
    while (Date.now() < deadline) {
      if (!alive(pid)) {
        return true;
      }
      await wait(pollMs);
    }
    return !alive(pid);
  };
  if (options.address?.port !== undefined && options.address.token !== '') {
    const requestShutdown = options.requestShutdown ?? postShutdown;
    // 等候上限用调用方的 timeoutMs（接管时按基座等会话的上限给），请求本身只给一小截，
    // 别把整段预算耗在连接上。
    const sent = await requestShutdown(
      options.address.port,
      options.address.token,
      Math.min(timeoutMs, 1000),
    );
    if (sent && (await waitedOut(timeoutMs))) {
      return true;
    }
  }
  try {
    signal(pid);
  } catch {
    // 信号发不出去（进程已经退了、或者没权限）：照 pid 判断就行，不必再等。
    return !alive(pid);
  }
  // 强关兜底再给一小段确认时间；HTTP 那段已经用掉的预算不必重复等。
  return waitedOut(Math.min(timeoutMs, 1000));
}

/** 请退等不到退出时强杀：Windows 上 kill 就是 TerminateProcess，不能留基座占着数据和单实例锁。 */
function forceKillBase(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // 已经退了或者没权限：没有别的办法，不再重试。
  }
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
      // 基座和它拉起的插件后端都比窗口活得久，工作目录不能跟着壳站在「程序」里。
      cwd: residentCwd(dirs.folder),
      // 标准错误走管道、由壳转出，不用继承（inherit）：双击打开时壳没有控制台，
      // Electron 拉起基座要复制一个不存在的句柄，整个应用当场崩掉（2026-11-27 实测）。
      stdio: ['ignore', 'ignore', 'pipe'],
      serviceName: '风基座',
      env,
    },
  };
}

/** 基座标准错误另存一份的文件名前缀：数据/缓存/日志/基座-stderr-<日期>.log。 */
const BASE_STDERR_LOG_PREFIX = '基座-stderr';
/** 这份副本单文件上限和保留份数，和基座自己的日志同一套规矩。 */
const STDERR_LOG_MAX_BYTES = 20 * 1024 * 1024;
const STDERR_LOG_KEEP = 3;

function stderrLogStamp(now: Date): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function fileSizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** 写满上限就把当前文件改成 .1.log，旧的往后挪，超出保留份数的删掉。 */
function rotateStderrLog(path: string): void {
  rmSync(`${path}.${STDERR_LOG_KEEP}`, { force: true });
  for (let index = STDERR_LOG_KEEP - 1; index >= 1; index -= 1) {
    const from = `${path}.${index}`;
    if (existsSync(from)) {
      renameSync(from, `${path}.${index + 1}`);
    }
  }
  renameSync(path, `${path}.1`);
}

/**
 * 基座标准错误另存一份：数据/缓存/日志/基座-stderr-<日期>.log，单文件 20 MB 轮转 3 份。
 * 目录由外壳启动时探过并建好（main.ts 的 probeDataDirs），这里只写不建；写不进去就只丢这一份，不抛错。
 */
export function createBaseStderrLog(
  logsDir: string,
  now: () => Date = () => new Date(),
): (chunk: Buffer | string) => void {
  let dirReady = false;
  let stamp = '';
  let file = '';
  let size = 0;
  return (chunk) => {
    try {
      if (!dirReady) {
        if (!existsSync(logsDir)) {
          return;
        }
        dirReady = true;
      }
      const current = stderrLogStamp(now());
      if (current !== stamp) {
        stamp = current;
        file = join(logsDir, `${BASE_STDERR_LOG_PREFIX}-${current}.log`);
        size = fileSizeOf(file);
      }
      const bytes = Buffer.byteLength(chunk);
      if (size > 0 && size + bytes > STDERR_LOG_MAX_BYTES) {
        rotateStderrLog(file);
        size = 0;
      }
      appendFileSync(file, chunk);
      size += bytes;
    } catch {
      // 盘满、只读、没权限：stderr 那一份照常走，这里只丢文件副本。
    }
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
  // 打包版壳没有控制台，父进程 stderr 等于黑洞：另存一份到 数据/缓存/日志，画布这类插件报错才查得到。
  const stderrLog = createBaseStderrLog(dirs.logs);
  forwardBaseStderr(child, (chunk) => {
    process.stderr.write(chunk);
    stderrLog(chunk);
  });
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
/** 「含后台」退出时等基座真退的总预算；到点强杀，不让外壳挂在退出链上。 */
export const STOP_WAIT_TIMEOUT_MS = 15_000;
/** 接管外部基座后按这个间隔探活：它没有子进程 exit 可挂，只能自己看 pid 还在不在。 */
export const ADOPTED_BASE_PROBE_MS = 1000;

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
  /** 托盘「彻底退出（含后台）」用：停完再等基座真退，强杀兜底后才 resolve。 */
  stopAndWait: () => Promise<void>;
  /** 复用崩溃守护的软关停＋退避重拉，不新开第二条重启通路；返回是否真的发起了重启。 */
  restart: () => boolean;
  /** 换档重新加载的唯一入口：界面「回到正常启动」与托盘都走这里。 */
  switchMode: (mode: StartMode) => void;
}

/** 等满一段时限、基座进程还活着、接着等的那一刻：只用来写日志。 */
export interface BaseStartSlowReport {
  readonly attempt: number;
  readonly mode: StartMode;
  readonly waitedMs: number;
  /** 一共最多等多久（毫秒）。 */
  readonly patienceMs: number;
  /** 基座阶段文件里记的阶段；没写过（还没跑到拿锁之后）为 null。 */
  readonly stage: string | null;
}

/** 一趟没连上的明细：只用来写日志，不参与退避和降档判断。 */
export interface BaseStartFailureReport {
  readonly attempt: number;
  readonly mode: StartMode;
  readonly waitedMs: number;
  readonly reason: 'address-timeout' | 'exit' | 'spawn-error';
  readonly exitCode: number | null;
  /** 等地址超时那一刻基座阶段文件里记的阶段；没写过（还没跑到拿锁之后）为 null。 */
  readonly stage?: string | null;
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
  /** 每趟没连上都报一笔：第几趟、哪一档、等了多久、是等地址超时还是进程退出。壳写进窗口日志。 */
  readonly onStartFailure?: (report: BaseStartFailureReport) => void;
  /** 请旧基座退出；只给单测换成假的，平时先 POST /shutdown，失败才发 SIGTERM。 */
  readonly retire?: (
    pid: number,
    address?: { readonly port: number; readonly token: string },
  ) => Promise<boolean>;
  /** 脱离窗口起的那个进程；只在单测里换成假的。 */
  readonly spawnBase?: SpawnBase;
  /** 等地址文件：只在单测里换成假的。 */
  readonly waitForAddress?: (
    dataRoot: string,
    expected: RunningBaseExpectation,
  ) => Promise<RunningBaseAddress>;
  readonly addressTimeoutMs?: number;
  readonly addressPollMs?: number;
  /**
   * 软时限（15 秒，给了 addressTimeoutMs 按它）到了、基座进程还活着时一共最多等多久；
   * 不给按 {@link DETACHED_BASE_START_PATIENCE_MS}。给了 addressTimeoutMs（换版后第一次那趟，
   * 本来就等得长）又没给这个时，不再加软时限。只管默认的等地址，换成假的 waitForAddress 时不管。
   */
  readonly addressPatienceMs?: number;
  /** 软时限到了、进程还活着、接着等时报一笔，壳写进窗口日志。 */
  readonly onStartSlow?: (report: BaseStartSlowReport) => void;
  /** 探接管来的基座是否还活着；只给单测换成假的。 */
  readonly alive?: (pid: number) => boolean;
  /** 探活定时器；只给单测换成假的，平时就是 setInterval/clearInterval。 */
  readonly setProbeTimer?: (handler: () => void, ms: number) => NodeJS.Timeout;
  readonly clearProbeTimer?: (timer: NodeJS.Timeout) => void;
}

/** 接管来的基座：没有 UtilityProcess 可挂 exit，死活只能靠探活。 */
interface AdoptedBase {
  readonly pid: number;
  readonly handshake: Handshake;
  readonly child?: ChildProcess;
}

export function startSupervisedBase(
  shellDir: string,
  dirs: DataDirs,
  onHandshake?: (handshake: Handshake) => void,
  forkBase?: ForkBase,
  onStatus?: (status: DaemonStatus) => void,
  allowSourceClientFallback = false,
  options: SupervisedDaemonOptions = {},
): SupervisedDaemon {
  const tracker: StartModeTracker = createStartModeTracker({
    ...(options.startMode !== undefined ? { initial: options.startMode } : {}),
    ...(options.failuresPerStep !== undefined ? { failuresPerStep: options.failuresPerStep } : {}),
  });
  // 不传 forkBase 是生产路径：窗口自己起后台一律脱离窗口。传了才走旧的 utilityProcess 通路（单测兼容）。
  const detached = forkBase === undefined;
  const alive = options.alive ?? isBaseProcessAlive;
  const startProbeTimer =
    options.setProbeTimer ?? ((handler: () => void, ms: number) => setInterval(handler, ms));
  const stopProbeTimer =
    options.clearProbeTimer ?? ((timer: NodeJS.Timeout) => clearInterval(timer));
  let current: { child: UtilityProcess; getState: () => DaemonState } | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let adoptedProbeTimer: NodeJS.Timeout | null = null;
  let attempt = 0;
  let stopped = false;
  /** 停下原因：重拉耗尽可以再来，手动停（含退出）不能再拉。 */
  let stopReason: 'exhausted' | 'manual' | null = null;
  let status: DaemonStatus = 'running';
  /** 壳主动 restart 引发的退出不算降档失败，只按退避把基座拉回来。 */
  let restartPending = false;
  /** 连上的后台：外面起的、或自己 detached 起的；窗口退了都不停它。 */
  let adopted: AdoptedBase | null = null;
  /** 刚 spawn、还在等地址文件的那个子进程：没写地址就没法接管，退出时也要连它一起结束。 */
  let pendingChild: ChildProcess | null = null;
  /** 最近一次 stop 发起的等候，stopAndWait 拿它等基座真退。 */
  let stopWaits: Promise<void>[] = [];
  /** 只有第一趟先找已在跑的后台；之后重新拉起都是壳自己要换基座，不能又连回旧的那个。 */
  let firstLaunch = true;
  const retire =
    options.retire ??
    ((pid: number, address?: { readonly port: number; readonly token: string }): Promise<boolean> =>
      retireRunningBase(pid, { ...(address === undefined ? {} : { address }) }));

  const setStatus = (next: DaemonStatus): void => {
    if (status === next) {
      return;
    }
    status = next;
    onStatus?.(next);
  };

  const clearAdoptedProbe = (): void => {
    if (adoptedProbeTimer !== null) {
      stopProbeTimer(adoptedProbeTimer);
      adoptedProbeTimer = null;
    }
  };

  /**
   * 重拉耗尽、进 stopped 前把握手失败的详情一并交出去：先看这一趟的阶段文件，
   * 握手之后出错的那种阶段文件已删，改读基座另写的失败记录。界面据此说明停在哪一步、什么错。
   */
  const stopWithFailure = (): void => {
    const failure =
      readStartupFailure(join(dirs.cache, STARTUP_STAGE_FILE_NAME)) ??
      readStartupFailure(join(dirs.cache, STARTUP_FAILURE_FILE_NAME));
    options.onStartupFailure?.(failure);
    stopReason = 'exhausted';
    setStatus('stopped');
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

  /** 没连上就把阶段文件里的失败和档位一起记账，再按退避重拉。 */
  const recordFailureAndRetry = (detail?: {
    readonly waitedMs: number;
    readonly reason: BaseStartFailureReport['reason'];
    readonly exitCode: number | null;
    readonly stage?: string | null;
  }): void => {
    if (detail !== undefined) {
      options.onStartFailure?.({
        attempt: attempt + 1,
        mode: tracker.getMode(),
        waitedMs: detail.waitedMs,
        reason: detail.reason,
        exitCode: detail.exitCode,
        ...(detail.stage === undefined ? {} : { stage: detail.stage }),
      });
    }
    const startupFailure = readStartupFailure(join(dirs.cache, STARTUP_STAGE_FILE_NAME));
    options.onStartupFailure?.(startupFailure);
    const failure = tracker.recordFailureBeforeHandshake(startupFailure);
    if (failure.stopped) {
      stopWithFailure();
      return;
    }
    if (failure.downgraded) {
      attempt = 0;
      options.onDowngrade?.({
        from: failure.from,
        to: failure.mode,
        at: Date.now(),
        failures: failure.failures,
      });
    }
    scheduleRelaunch();
  };

  function handleExit(daemon: { child: UtilityProcess; getState: () => DaemonState }): void {
    if (stopped || current !== daemon) {
      return;
    }
    current = null;
    handleBaseGone(daemon.getState());
  }

  /** 接管来的基座没有子进程 exit 可挂：探活发现它没了也走同一条退避重拉。 */
  function handleAdoptedExit(target: AdoptedBase): void {
    if (stopped || adopted !== target) {
      return;
    }
    clearAdoptedProbe();
    adopted = null;
    handleBaseGone({ pid: target.pid, handshake: target.handshake, status: 'running' });
  }

  function handleBaseGone(state: DaemonState): void {
    if (restartPending) {
      restartPending = false;
      scheduleRelaunch();
      return;
    }
    if (state.handshake === null) {
      recordFailureAndRetry();
      return;
    }
    if (attempt >= MAX_RESTART_ATTEMPTS) {
      stopWithFailure();
      return;
    }
    scheduleRelaunch();
  }

  /** 接管成功后起探活；基座死了就清掉定时器并走现成退出处理。 */
  function watchAdoptedBase(target: AdoptedBase): void {
    clearAdoptedProbe();
    adoptedProbeTimer = startProbeTimer(() => {
      if (stopped || adopted !== target) {
        return;
      }
      if (alive(target.pid)) {
        return;
      }
      handleAdoptedExit(target);
    }, ADOPTED_BASE_PROBE_MS);
  }

  /** 照旧 fork 一个基座，挂上握手和退出处理。 */
  function forkBaseNow(): void {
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

  /** 脱离窗口起基座：spawn 后 unref，等地址文件出现再按地址连上，不走 parentPort 握手。 */
  function spawnBaseNow(): void {
    const plan = buildStandaloneBaseSpawnPlan(shellDir, dirs, {
      allowSourceClientFallback,
      startMode: tracker.getMode(),
      ...(options.hooks?.programRoot === undefined
        ? {}
        : { programRoot: options.hooks.programRoot }),
    });
    let child: ChildProcess;
    try {
      child = (options.spawnBase ?? defaultSpawnBase)(plan.file, plan.args, plan.options);
      child.unref();
      // 它已经拿着单实例锁：等地址的这段时间里用户点退出，也必须把这个子进程结束掉。
      pendingChild = child;
    } catch {
      recordFailureAndRetry({ waitedMs: 0, reason: 'spawn-error', exitCode: null });
      return;
    }
    const expected: RunningBaseExpectation = {
      version: appVersion(),
      ...(options.hooks?.programRoot === undefined
        ? {}
        : { programRoot: options.hooks.programRoot }),
    };
    const startedAt = Date.now();
    const stageFile = join(dirs.cache, STARTUP_STAGE_FILE_NAME);
    const childAlive = (): boolean =>
      !child.killed && child.exitCode === null && child.signalCode === null;
    // 平时：15 秒是软时限，到点进程还活着就接着等，一共最多 60 秒；地址一写出来马上连。
    // 换版后第一次那趟给了 addressTimeoutMs（本来就等 300 秒）：不再加软时限。
    const patienceMs =
      options.addressPatienceMs ??
      (options.addressTimeoutMs === undefined ? DETACHED_BASE_START_PATIENCE_MS : undefined);
    const waitAddress =
      options.waitForAddress ??
      ((dataRoot: string, expectation: RunningBaseExpectation) =>
        waitForDetachedBaseAddress(dataRoot, {
          expected: expectation,
          ...(patienceMs === undefined
            ? options.addressTimeoutMs === undefined
              ? {}
              : { timeoutMs: options.addressTimeoutMs }
            : {
                timeoutMs: patienceMs,
                softTimeoutMs: options.addressTimeoutMs ?? DETACHED_BASE_START_TIMEOUT_MS,
                keepWaiting: childAlive,
                onKeepWaiting: (waitedMs: number) => {
                  options.onStartSlow?.({
                    attempt: attempt + 1,
                    mode: tracker.getMode(),
                    waitedMs,
                    patienceMs,
                    stage: readStartupStageSince(stageFile, startedAt),
                  });
                },
              }),
          ...(options.addressPollMs === undefined ? {} : { pollMs: options.addressPollMs }),
        }));
    // 等地址的这段时间里进程先退了就别干等到时限：早点记账重拉。
    const exitedEarly = new Promise<never>((_resolve, reject) => {
      child.once('exit', (code) => {
        reject(Object.assign(new Error('基座还没写地址就退了'), { exitCode: code }));
      });
    });
    void Promise.race([waitAddress(dirs.cache, expected), exitedEarly]).then(
      (address) => {
        if (stopped) {
          return;
        }
        pendingChild = null;
        adoptRunningBase(address, child);
        child.once('exit', () => {
          if (stopped || adopted?.child !== child) {
            return;
          }
          adopted = null;
          clearAdoptedProbe();
          if (attempt >= MAX_RESTART_ATTEMPTS) {
            stopWithFailure();
            return;
          }
          scheduleRelaunch();
        });
      },
      () => {
        if (stopped) {
          return;
        }
        const timedOut = child.exitCode === null && child.signalCode === null;
        // 结束它之前先看它走到哪一步：阶段文件在拿到单实例锁后才写，没写就是卡在更早（进程没起来或拿锁）。
        const stage = timedOut ? readStartupStageSince(stageFile, startedAt) : null;
        // 基座起来后迟迟不写地址：它已经拿着单实例锁，不先结束它，重拉的新基座只会 busy 退出。
        if (childAlive()) {
          child.kill();
        }
        if (pendingChild === child) {
          pendingChild = null;
        }
        recordFailureAndRetry({
          waitedMs: Date.now() - startedAt,
          reason: timedOut ? 'address-timeout' : 'exit',
          exitCode: child.exitCode,
          ...(timedOut ? { stage } : {}),
        });
      },
    );
  }

  function startNow(): void {
    if (detached) {
      spawnBaseNow();
    } else {
      forkBaseNow();
    }
  }

  /** 连地址文件里那个已经在跑的基座：把它的端口和令牌当握手结果，后续流程照旧。 */
  function adoptRunningBase(address: RunningBaseAddress, child?: ChildProcess): void {
    const handshake: Handshake = {
      version: address.version,
      port: address.port,
      token: address.token,
      ...(address.startMode !== undefined ? { startMode: address.startMode } : {}),
      ...(address.skippedPlugins !== undefined ? { skippedPlugins: address.skippedPlugins } : {}),
      ...(address.startModeReason !== undefined
        ? { startModeReason: address.startModeReason }
        : {}),
      ...(address.lastGoodAt !== undefined ? { lastGoodAt: address.lastGoodAt } : {}),
      ...(address.storeRecovery !== undefined ? { storeRecovery: address.storeRecovery } : {}),
    };
    clearAdoptedProbe();
    adopted = {
      pid: address.pid,
      handshake,
      ...(child === undefined ? {} : { child }),
    };
    handleHandshake(handshake);
    const target = adopted;
    if (!stopped && target !== null) {
      watchAdoptedBase(target);
    }
  }

  /** 外面起的基座要先请它退出，否则新基座会撞上同数据文件夹的单实例锁。 */
  function replaceAdoptedBase(): void {
    if (adopted === null) {
      return;
    }
    clearAdoptedProbe();
    const pid = adopted.pid;
    const address = { port: adopted.handshake.port, token: adopted.handshake.token };
    adopted = null;
    setStatus('restarting');
    void retire(pid, address).then(() => {
      if (!stopped) {
        startNow();
      }
    });
  }

  function launch(): void {
    if (stopped) {
      return;
    }
    const firstLook = firstLaunch;
    firstLaunch = false;
    if (!firstLook) {
      startNow();
      return;
    }
    const found = matchRunningBase(dirs.cache, {
      version: appVersion(),
      programRoot: options.hooks?.programRoot,
    });
    if (found.kind === 'usable') {
      adoptRunningBase(found.address);
      return;
    }
    if (found.kind === 'none') {
      startNow();
      return;
    }
    // 版本或程序目录对不上：先请旧基座退出，等它退了再起新的。
    setStatus('restarting');
    void retire(found.address.pid, {
      port: found.address.port,
      token: found.address.token,
    }).then(() => {
      if (!stopped) {
        startNow();
      }
    });
  }

  launch();

  /** 没写地址就退出：拿不到令牌请它收手，直接结束子进程并等它真退。 */
  function endPendingChild(child: ChildProcess): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (child.pid !== undefined) forceKillBase(child.pid);
        finish();
      }, STOP_WAIT_TIMEOUT_MS);
      child.once('exit', finish);
      if (child.exitCode !== null || child.signalCode !== null) {
        finish();
        return;
      }
      try {
        child.kill();
      } catch {
        if (child.pid !== undefined) forceKillBase(child.pid);
        finish();
      }
    });
  }

  /** 请托管的基座收手；15 秒还没真退就强杀，Promise 到这步才算停干净。 */
  function endAdoptedBase(
    pid: number,
    address?: { readonly port: number; readonly token: string },
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        forceKillBase(pid);
        finish();
      }, STOP_WAIT_TIMEOUT_MS);
      void retire(pid, address).then((retired) => {
        if (!retired) {
          forceKillBase(pid);
        }
        finish();
      });
    });
  }

  /** 停监管并请基座收手；发起的等候记下来给 stopAndWait 用。 */
  function stopDaemon(): void {
    stopped = true;
    stopReason = 'manual';
    setStatus('stopped');
    clearAdoptedProbe();
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    stopWaits = [];
    const adoptedPid = adopted?.pid ?? null;
    const adoptedAddress =
      adopted === null ? null : { port: adopted.handshake.port, token: adopted.handshake.token };
    adopted = null;
    const child = current?.child;
    current = null;
    const pending = pendingChild;
    pendingChild = null;
    if (child !== undefined) {
      stopChild(child);
    }
    if (pending !== null) {
      stopWaits.push(endPendingChild(pending));
    }
    if (adoptedPid !== null) {
      // 托盘「彻底退出（含后台）」要连脱离窗口起的基座一起停：以前这里一律放手，用户以为全退了，
      // 后台其实还占着数据和单实例锁。现在照样先请它收手，等不到退出再强杀。
      // 只关窗口、Alt+F4 这些只退界面的出口不进 stop，基座照旧继续跑。
      stopWaits.push(endAdoptedBase(adoptedPid, adoptedAddress ?? undefined));
    }
  }

  return {
    getState: () => {
      const base = current?.getState();
      return {
        pid: base?.pid ?? adopted?.pid ?? null,
        handshake: base?.handshake ?? adopted?.handshake ?? null,
        status,
      };
    },
    stop: stopDaemon,
    stopAndWait: () => {
      stopDaemon();
      const waits = stopWaits;
      stopWaits = [];
      return Promise.all(waits).then(() => undefined);
    },
    restart: () => {
      if (stopped) {
        if (stopReason !== 'exhausted') {
          return false;
        }
        // 重拉耗尽停下不是用户要停：清掉旧退避，attempt 归零后从第一拍重新拉起。
        stopped = false;
        stopReason = null;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        restartPending = false;
        attempt = 0;
        scheduleRelaunch();
        return true;
      }
      if (adopted !== null) {
        replaceAdoptedBase();
        return true;
      }
      const child = current?.child;
      if (child === undefined) {
        // 子进程不在（包含等重拉窗口）：照 switchMode 从第一拍重新拉起，不再空转回成功。
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        restartPending = false;
        attempt = 0;
        scheduleRelaunch();
        return true;
      }
      setStatus('restarting');
      // 不把 stopped 置真：子进程的 exit 事件走原有退避重拉，也不计降档失败。
      restartPending = true;
      stopChild(child);
      return true;
    },
    switchMode: (mode: StartMode) => {
      // 与 restart 共用一套软关停与退避重拉，不再开第二条重新加载通路。
      stopped = false;
      stopReason = null;
      clearAdoptedProbe();
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      tracker.resetTo(mode);
      attempt = 0;
      setStatus('restarting');
      restartPending = true;
      if (adopted !== null) {
        replaceAdoptedBase();
        return;
      }
      const child = current?.child;
      if (child === undefined) {
        scheduleRelaunch();
        return;
      }
      stopChild(child);
    },
  };
}
