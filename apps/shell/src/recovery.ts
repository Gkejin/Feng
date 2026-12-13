import type { StartMode, StartupFailure } from '@feng/contracts';
import { START_MODES } from '@feng/contracts';

/** e2e 缩短降档节奏用的环境变量：读不到或值不合理就当没设。 */
export const START_MODE_FAILURES_ENV_KEY = 'FENG_START_MODE_FAILURES';

/** 只认 1~5 的整数：别让一个写错的值把降档关掉，也别放大到等不完。 */
export function readFailuresPerStepOverride(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env[START_MODE_FAILURES_ENV_KEY];
  if (raw === undefined) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
    return null;
  }
  return parsed;
}

/** 同一档连续失败这么多次就降一档。 */
export const START_MODE_FAILURES_PER_STEP = 3;

/**
 * 单趟基座握手的等待上限。apps/shell/main.ts 的 waitForHandshake 默认就是 5000ms；
 * 这里只读抄来参与预算推导，不改 main.ts。
 */
const SINGLE_HANDSHAKE_TIMEOUT_MS = 5_000;

/**
 * 退避参数与 apps/shell/src/daemon.ts 的 RETRY_BASE_MS / RETRY_MAX_MS 保持一致。
 * 不直接 import daemon.ts：daemon.ts 已经依赖 recovery.ts，反向 import 会在模块初始化时撞循环依赖。
 * 单测会 import daemon.ts 的原始常量核对这两个值。
 */
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 3_000;
const STARTUP_HANDSHAKE_MARGIN_MS = 2_000;
const STARTUP_HANDSHAKE_ROUND_MS = 5_000;

function normalizedFailuresPerStep(failuresPerStep: number): number {
  return Number.isFinite(failuresPerStep)
    ? Math.max(1, Math.floor(failuresPerStep))
    : START_MODE_FAILURES_PER_STEP;
}

/** 退避是 500/1000/2000/3000……，封顶在 daemon.ts 的 RETRY_MAX_MS。 */
function maxRetryDelayMs(failuresPerStep: number): number {
  const step = normalizedFailuresPerStep(failuresPerStep);
  return Math.min(RETRY_BASE_MS * 2 ** (step - 1), RETRY_MAX_MS);
}

/**
 * 最坏降档耗时：每个档位最多吃满 failuresPerStep 趟单侧握手超时；每档最多 failuresPerStep 次退避重拉，
 * 单趟退避上界取该档最大失败次数对应的延迟。默认 3 档 × 3 趟 × 5000ms + 3 × 2000ms = 51000ms。
 */
export function worstCaseDowngradeDurationMs(
  failuresPerStep: number = START_MODE_FAILURES_PER_STEP,
): number {
  const step = normalizedFailuresPerStep(failuresPerStep);
  return START_MODES.length * step * SINGLE_HANDSHAKE_TIMEOUT_MS + step * maxRetryDelayMs(step);
}

/**
 * 启动握手总预算：最坏降档耗时 + 2000ms 余量，再向上取到 5000ms 整。
 * 默认 51000ms + 2000ms = 53000ms，取整后 55000ms；改每档失败次数会同步变大。
 */
export function startupHandshakeTimeoutMs(
  failuresPerStep: number = START_MODE_FAILURES_PER_STEP,
): number {
  const needed = worstCaseDowngradeDurationMs(failuresPerStep) + STARTUP_HANDSHAKE_MARGIN_MS;
  return Math.ceil(needed / STARTUP_HANDSHAKE_ROUND_MS) * STARTUP_HANDSHAKE_ROUND_MS;
}

/** 供 apps/shell/main.ts 复用：覆盖降档全过程，而不是拍一个固定秒数。 */
export const STARTUP_HANDSHAKE_TIMEOUT_MS = startupHandshakeTimeoutMs();

/** 沿着降档顺序往下走一格；已经在最后一档就返回 null，表示无处可降。 */
export function nextStartMode(mode: StartMode): StartMode | null {
  const index = START_MODES.indexOf(mode);
  const next = index < 0 ? undefined : START_MODES[index + 1];
  return next ?? null;
}

export interface StartModeFailure {
  /** 记账前的档位，用来报「从哪档降下来」。 */
  readonly from: StartMode;
  /** 记账之后的档位。 */
  readonly mode: StartMode;
  readonly downgraded: boolean;
  readonly stopped: boolean;
  /** 触发这次结果的连败次数；降档与停下时是清零前那一串的次数。 */
  readonly failures: number;
  /** 这次失败从阶段文件读到的信息；没有或读坏时为 null。 */
  readonly startupFailure: StartupFailure | null;
}

export interface StartModeTracker {
  getMode: () => StartMode;
  isStopped: () => boolean;
  /** 握手成功：本档留到这次运行结束，失败计数清零。 */
  recordHandshake: () => void;
  /** 基座还没握手就退出：算一次失败，并把阶段文件里的失败信息带进账本。 */
  recordFailureBeforeHandshake: (startupFailure?: StartupFailure | null) => StartModeFailure;
  /** 只重置壳里的账本，不碰进程；重置后仍按原顺序往下可降。 */
  resetTo: (mode: StartMode) => void;
  /** 当前档已经连续失败几次。 */
  lastFailureCount: () => number;
}

export interface StartModeTrackerOptions {
  readonly initial?: StartMode;
  readonly failuresPerStep?: number;
}

/**
 * 降档账本：只管「现在第几档、这一档连败几次」，不碰进程怎么拉。
 * 降档只往一个方向走：握手成功后不自动升回去，下次打开应用从 normal 重来。
 */
export function createStartModeTracker(options: StartModeTrackerOptions = {}): StartModeTracker {
  const failuresPerStep = options.failuresPerStep ?? START_MODE_FAILURES_PER_STEP;
  let mode: StartMode = options.initial ?? 'normal';
  let failures = 0;
  let stopped = false;

  return {
    getMode: () => mode,
    isStopped: () => stopped,
    recordHandshake: () => {
      failures = 0;
    },
    recordFailureBeforeHandshake: (startupFailure: StartupFailure | null = null) => {
      const from = mode;
      if (stopped) {
        return { from, mode, downgraded: false, stopped: true, failures, startupFailure };
      }
      failures += 1;
      const counted = failures;
      if (failures < failuresPerStep) {
        return { from, mode, downgraded: false, stopped: false, failures: counted, startupFailure };
      }
      failures = 0;
      const next = nextStartMode(mode);
      if (next === null) {
        // 最后一档也连败到底：只能停在 stopped，和原来连续失败到上限一样。
        stopped = true;
        return { from, mode, downgraded: false, stopped: true, failures: counted, startupFailure };
      }
      mode = next;
      return { from, mode, downgraded: true, stopped: false, failures: counted, startupFailure };
    },
    resetTo: (next: StartMode) => {
      // 只改账本：不杀进程、不重拉基座，调用方自己走 switchMode 的软关停通路。
      mode = next;
      failures = 0;
      stopped = false;
    },
    lastFailureCount: () => failures,
  };
}
