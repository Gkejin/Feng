/**
 * 自动记录要求：按设置里的频率，在后台起一次记忆文件夹里的 要求账本.cjs。
 * 定时、起进程、上次成功的时刻都在这里；index.mjs 只负责接上、卸载和把状态发出去。
 * 进程经基座 exec.run 起（超时、卸载时由基座结束），定时器经 resources.timer（卸载时 dispose）。
 */
import { isAbsolute, resolve } from 'node:path';

/** 记忆文件夹下脚本的位置；脚本不在就不起进程，状态里说清缺什么。 */
const SCRIPT_SEGMENTS = ['技能', 'ai-memory', 'scripts', '维护', '要求账本.cjs'];
const STATE_FILE_NAME = 'auto-record.json';
/** 风打开或换档后最早两分钟才跑：该跑的（没成功过、关着时错过的）也等风先起稳。 */
const FIRST_DELAY_MS = 2 * 60 * 1000;
const RUN_TIMEOUT_MS = 15 * 60 * 1000;
/** 退出码 2：有几批没拿到，下次会自动接着来；不算成功，不更新「上次成功」。 */
const PARTIAL_EXIT_CODE = 2;
const INTERVAL_MS = Object.freeze({
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '3h': 3 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function intOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 频率档位对应的毫秒数；关着或不认识的档位为 0。 */
export function intervalMsOf(interval) {
  return Object.hasOwn(INTERVAL_MS, interval) ? INTERVAL_MS[interval] : 0;
}

/** 脚本标准输出的最后一行是一行 JSON；解析不出来返回 null，不抛错。 */
export function parseRunOutput(stdout) {
  const lines = String(stdout ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const last = lines[lines.length - 1];
  if (last === undefined) return null;
  let parsed;
  try {
    parsed = JSON.parse(last);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return {
    text: typeof parsed['结果'] === 'string' ? parsed['结果'] : '',
    original: intOf(parsed['原话']),
    added: intOf(parsed['新记']),
    reopened: intOf(parsed['重开']),
    failedBatches: intOf(parsed['失败批']),
  };
}

/**
 * 建一份自动记录。
 * - fs(scope)：基座的受控文件能力（ctx.fs）；timer：resources.timer；exec：resources.exec。
 * - dataDir：插件私有数据文件夹（存上次成功的时刻）；readSettings() 每次现读设置。
 * - publish()：状态变了就调用，由 index.mjs 发成记忆状态事件；emitLog(level, message) 写 plugin/log。
 */
export function createAutoRecord({
  fs,
  timer,
  exec,
  dataDir,
  readSettings,
  publish,
  emitLog,
  now = () => Date.now(),
}) {
  let disposed = false;
  let armedKey = '';
  let tickTimer = null;
  let running = false;
  let lastOk = null;
  let note = '';

  function settingsNow() {
    const values = readSettings();
    const raw = values['memory.autoRecord'];
    const interval = typeof raw === 'string' && Object.hasOwn(INTERVAL_MS, raw) ? raw : 'off';
    const rawPath = values['memory.rulesPath'];
    const rulesPath = typeof rawPath === 'string' ? rawPath.trim() : '';
    return { interval, rulesPath };
  }

  function keyOf({ interval, rulesPath }) {
    return `${interval}|${rulesPath}`;
  }

  function status() {
    return {
      interval: settingsNow().interval,
      running,
      lastOkAt: lastOk === null ? null : lastOk.at,
      added: lastOk === null ? 0 : lastOk.added,
      reopened: lastOk === null ? 0 : lastOk.reopened,
      note,
    };
  }

  function announce() {
    if (disposed) return;
    publish();
  }

  function cancel(handle) {
    try {
      if (typeof handle?.dispose === 'function') handle.dispose();
    } catch {
      // 定时器已经没了。
    }
  }

  function clearTicks() {
    cancel(tickTimer);
    tickTimer = null;
  }

  function schedule(ms) {
    tickTimer =
      timer?.setTimeout?.(() => {
        tickTimer = null;
        void runAndReschedule();
      }, ms) ?? null;
  }

  /**
   * 离下一次还有多久：按上次成功的时刻算，不从风打开那一刻重数。
   * 否则选「每天一次」、电脑又天天关的，永远等不到。
   */
  function untilNext(interval) {
    const left = lastOk === null ? 0 : lastOk.at + intervalMsOf(interval) - now();
    return Math.min(Math.max(left, FIRST_DELAY_MS), intervalMsOf(interval));
  }

  /** 按当前设置重排：档位或记忆文件夹变了就清掉旧定时器照新值排。 */
  function arm(quiet) {
    clearTicks();
    if (disposed) return;
    const current = settingsNow();
    armedKey = keyOf(current);
    if (current.interval === 'off') {
      note = '';
    } else {
      schedule(untilNext(current.interval));
    }
    if (!quiet) announce();
  }

  function refresh() {
    if (disposed) return;
    if (keyOf(settingsNow()) === armedKey) return;
    arm(false);
  }

  /** 缺什么就说什么；都齐了返回空串。 */
  async function missingProblem(rulesPath) {
    if (rulesPath === '') return '还没设记忆文件夹，去设置里填上';
    if (!isAbsolute(rulesPath)) return '记忆文件夹要写完整位置';
    const root = resolve(rulesPath);
    const readable = fs({ readonlyAllow: [root] });
    try {
      await readable.list(root);
    } catch {
      return '记忆文件夹不存在，或者不是文件夹';
    }
    if (!(await readable.exists(resolve(root, ...SCRIPT_SEGMENTS)))) {
      return '记忆文件夹里找不到 技能/ai-memory/scripts/维护/要求账本.cjs';
    }
    return '';
  }

  /** 跑完一次的结果落进状态；返回是否更新了「上次成功」（要存盘）。 */
  function settle(result, elapsed) {
    if (result.timedOut === true || result.code === null) {
      note = '跑太久，已停掉，这次没记上';
      emitLog('warn', `自动记录没跑成：超时或被停掉，用时 ${elapsed} 毫秒`);
      return false;
    }
    const out = parseRunOutput(result.stdout);
    if (result.code === PARTIAL_EXIT_CODE) {
      const batches = out !== null && out.failedBatches > 0 ? `${out.failedBatches} 批` : '几批';
      note = `有${batches}没拿到，下次会自动接着来`;
      emitLog('info', `自动记录：有批次没拿到，用时 ${elapsed} 毫秒，下次接着来`);
      return false;
    }
    if (result.code !== 0) {
      note = `没跑成（退出码 ${result.code}）`;
      emitLog('warn', `自动记录没跑成，退出码 ${result.code}，用时 ${elapsed} 毫秒`);
      return false;
    }
    const added = out === null ? 0 : out.added;
    const reopened = out === null ? 0 : out.reopened;
    lastOk = { at: now(), added, reopened };
    if (out === null) {
      note = '记完了，但脚本输出看不懂，只按退出码算';
    } else {
      note = out.text !== '' ? out.text : `记完了：新记 ${added} 条`;
    }
    emitLog('info', `自动记录完成：新记 ${added} 条，重开 ${reopened} 条，用时 ${elapsed} 毫秒`);
    return true;
  }

  async function runOnce() {
    if (running || disposed) return;
    const { interval, rulesPath } = settingsNow();
    if (interval === 'off') return;
    const problem = await missingProblem(rulesPath);
    if (problem !== '') {
      note = problem;
      announce();
      return;
    }
    if (typeof exec?.run !== 'function') {
      note = '风的后台服务还没开启安全执行功能，这次没跑';
      announce();
      return;
    }
    const root = resolve(rulesPath);
    const scriptPath = resolve(root, ...SCRIPT_SEGMENTS);
    running = true;
    note = '';
    announce();
    const started = now();
    let saved = false;
    try {
      const result = await exec.run(process.execPath, [scriptPath, '抽', '--自动'], {
        cwd: root,
        env: { ELECTRON_RUN_AS_NODE: '1' },
        timeoutMs: RUN_TIMEOUT_MS,
      });
      saved = settle(result, now() - started);
    } catch (error) {
      note = `没跑成：${messageOf(error)}`;
      emitLog('warn', `自动记录没跑成：${messageOf(error)}`);
    } finally {
      running = false;
    }
    if (saved) await persist().catch(() => undefined);
    announce();
  }

  /** 跑一次（前一次还没完就跳过），再排下一次；中途改了设置时 arm() 已经排过，这里不重复排。 */
  async function runAndReschedule() {
    if (disposed) return;
    if (!running) await runOnce();
    if (disposed || tickTimer !== null) return;
    if (keyOf(settingsNow()) !== armedKey) return;
    const { interval } = settingsNow();
    if (interval !== 'off') schedule(intervalMsOf(interval));
  }

  function stateDirectory() {
    return dataDir === '' ? '' : resolve(dataDir);
  }

  async function loadLast() {
    const directory = stateDirectory();
    if (directory === '') return;
    const store = fs({ allow: [directory] });
    const file = resolve(directory, STATE_FILE_NAME);
    try {
      if (!(await store.exists(file))) return;
      const parsed = JSON.parse(await store.readText(file));
      if (isRecord(parsed) && typeof parsed['lastOkAt'] === 'number') {
        lastOk = {
          at: parsed['lastOkAt'],
          added: intOf(parsed['added']),
          reopened: intOf(parsed['reopened']),
        };
      }
    } catch {
      // 文件坏了就当没有上次成功，照常排定时器。
      lastOk = null;
    }
  }

  async function persist() {
    const directory = stateDirectory();
    if (directory === '' || lastOk === null) return;
    const store = fs({ allow: [directory] });
    await store.mkdir(directory, { recursive: true });
    await store.writeTextAtomic(
      resolve(directory, STATE_FILE_NAME),
      `${JSON.stringify({ lastOkAt: lastOk.at, added: lastOk.added, reopened: lastOk.reopened }, null, 2)}\n`,
    );
  }

  return {
    async start() {
      await loadLast();
      arm(true);
    },
    refresh,
    status,
    dispose() {
      disposed = true;
      clearTicks();
    },
  };
}
