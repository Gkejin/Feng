/* global URL */
/**
 * 风改自己（有源码的那条路）：改 Feng 源码的活验收通过、改动并回去以后，派活排队出一次新版。
 * 一次只出一份；出的时候又并进来新改动，等这次出完再出一次。出好、没出成都记进那几件任务、发通知，
 * 「关于与更新」从派活状态里读这一份显示。
 * 真正跑出测试版的是 self-release/runner.mjs：派活经基座的受控执行起它，它在源码里跑本机测试版检查再打包。
 * 到 3 小时只发预警请上级定夺，不强杀进程；只有外部 signal（风关掉、插件卸载）才终止出新版进程。
 * 状态存一份在插件数据目录：风在出新版时被关掉，下次打开标成没出成，能再出一次。
 */
import { fileURLToPath } from 'node:url';

/** 出新版的跑腿程序，经受控执行用风自己带的 Node 起。 */
export const RUNNER = fileURLToPath(new URL('./self-release/runner.mjs', import.meta.url));
/** 测试版只跑受影响的检查再打包，一般几分钟；三个小时还没完就发预警请上级定夺，不强杀。 */
export const RELEASE_TIMEOUT_MS = 3 * 60 * 60 * 1000;
/** 插件数据目录里存这一份状态的文件。 */
export const STATE_FILE = '做新版.json';
/** 插件数据目录里放每次记录的文件夹。 */
export const LOG_DIR = '做新版记录';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 是不是 Feng 的源码：package.json 叫 feng，而且有出发布那条命令。 */
export function isFengSourceManifest(text) {
  try {
    const manifest = JSON.parse(text);
    return (
      isRecord(manifest) &&
      manifest['name'] === 'feng' &&
      isRecord(manifest['scripts']) &&
      typeof manifest['scripts']['pack:发布'] === 'string'
    );
  } catch {
    return false;
  }
}

/** 出发布各阶段（build-release.mjs 打的「== 标题」）用日常话怎么叫。 */
const PHASES = [
  [/^清掉旧产物/u, '编译'],
  [/^整轮检查/u, '整轮检查'],
  [/^测试版检查/u, '测试版检查'],
  [/^electron-builder/u, '打包程序'],
  [/^出包后核对/u, '出包后核对'],
  [/^编启动器/u, '编启动器'],
  [/^打包验收/u, '打包验收'],
  [/^写进「发布」/u, '写进「发布」文件夹'],
];

/** 测试版检查里各条命令（pnpm 打的「$ 命令」）是哪一项检查；从后往前找，第一条认得出的就是没过的那项。 */
const CHECKS = [
  [/playwright/u, '端到端测试'],
  [/vitest/u, '单元测试'],
  [/lint-tokens|check-tokens/u, '设计变量检查'],
  [
    /eslint|prettier|check-private-paths|check-copy|check-readme-status|gen-code-docs/u,
    '代码规范检查',
  ],
  [/tsc .*--noEmit/u, '类型检查'],
  [/vite build|tsc -p|tsc -b|build-shell-preload|copy-migrations/u, '编译'],
];

function nameOf(table, text) {
  return table.find(([pattern]) => pattern.test(text))?.[1];
}

/**
 * 从记录里找卡在哪一步，用日常话说：哪个阶段（整轮检查里再细到哪一项）没过；
 * 端到端没过的再带上最多三条用例名。找不到就说「没跑起来」。
 */
export function failedStepOf(log) {
  const lines = String(log ?? '').split(/\r?\n/u);
  let phaseAt = -1;
  let phase = '';
  lines.forEach((line, index) => {
    if (line.startsWith('== ')) {
      phaseAt = index;
      phase = line.slice(3).trim();
    }
  });
  if (phaseAt === -1) return '没跑起来';
  let step = nameOf(PHASES, phase) ?? `「${phase}」这一步`;
  if (step === '整轮检查' || step === '测试版检查') {
    for (let index = lines.length - 1; index > phaseAt; index -= 1) {
      const line = lines[index] ?? '';
      if (!line.startsWith('$ ')) continue;
      const check = nameOf(CHECKS, line.slice(2));
      if (check !== undefined) {
        step = check;
        break;
      }
    }
  }
  const failedTests = [];
  for (const line of lines) {
    const match = /^\s+\d+\) \[[^\]]+\] › (.+?)\s*─*$/u.exec(line);
    if (match === null) continue;
    const title = (match[1] ?? '').split(' › ').at(-1) ?? '';
    if (title !== '' && !failedTests.includes(title)) failedTests.push(title);
  }
  const shown = failedTests.slice(0, 3).join('、');
  const more = failedTests.length > 3 ? ` 等 ${failedTests.length} 条` : '';
  return step === '端到端测试' && shown !== '' ? `端到端测试没过：${shown}${more}` : `${step}没过`;
}

/** 记录文件名：出新版-年月日-时分秒.txt，按时间排得开。 */
export function logFileName(now) {
  const at = new Date(now);
  const two = (value) => String(value).padStart(2, '0');
  return `做新版-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.txt`;
}

function isView(value) {
  return (
    isRecord(value) &&
    ['running', 'done', 'failed'].includes(value['status']) &&
    typeof value['startedAt'] === 'number' &&
    Array.isArray(value['taskIds'])
  );
}

/**
 * deps：
 * - run(repoPath, logFile) → Promise<{ code, timedOut }>：起跑腿程序，等它跑完；
 * - isFengSource(repoPath) → Promise<boolean>；
 * - readRelease(repoPath) → Promise<{ version, builtAt }>：源码「发布」里更新清单写的版本和打包时间；
 * - readText(path)、writeState(text)、readState() → 记录和状态文件的读写，读不到给空串；
 * - logFile(now) → 这次记录写在哪；
 * - emitNotice(kind, message, details)、note(taskIds, text)、changed()、now()；
 * - onTimeoutAlert?({ taskIds, elapsedMs, tailOutput })：到 3 小时只报警不杀进程；setTimeout/clearTimeout 可注入给测试。
 */
export function createSelfRelease(deps) {
  let view = null;
  let repoPath = '';
  /** 出的时候又并进来的：这次出完再出一次。 */
  let pending = null;
  let running = Promise.resolve();

  function save() {
    void Promise.resolve()
      .then(() => deps.writeState(JSON.stringify({ view, repoPath }, null, 2)))
      .catch(() => undefined);
  }

  function publish() {
    save();
    deps.changed();
  }

  function start(repo, taskIds) {
    const startedAt = deps.now();
    repoPath = repo;
    view = {
      status: 'running',
      startedAt,
      finishedAt: null,
      version: '',
      failedStep: '',
      logFile: deps.logFile(startedAt),
      queued: false,
      taskIds: [...taskIds],
    };
    publish();
    deps.emitNotice(
      'self_release',
      '改动并回去了，正在做新版：跑受影响的检查再出测试版，一般几分钟',
    );
    deps.note(taskIds, '改动并回去了，开始做新版');
    const logFile = view.logFile;
    let timeoutHandle = null;
    const schedule =
      typeof deps.setTimeout === 'function' ? deps.setTimeout : globalThis.setTimeout;
    const cancel =
      typeof deps.clearTimeout === 'function' ? deps.clearTimeout : globalThis.clearTimeout;
    timeoutHandle = schedule(() => {
      timeoutHandle = null;
      void (async () => {
        const tail = await deps.readText(logFile).catch(() => '');
        if (typeof deps.onTimeoutAlert === 'function') {
          try {
            deps.onTimeoutAlert({
              taskIds: [...taskIds],
              elapsedMs: RELEASE_TIMEOUT_MS,
              tailOutput: String(tail ?? '').slice(-2000),
            });
          } catch {
            // 报警失败也不动出新版进程。
          }
        }
      })();
    }, RELEASE_TIMEOUT_MS);
    running = (async () => {
      let result;
      try {
        result = await deps.run(repo, logFile);
      } catch (error) {
        result = { code: null, timedOut: false, error: messageOf(error) };
      }
      if (timeoutHandle !== null) {
        cancel(timeoutHandle);
        timeoutHandle = null;
      }
      const finishedAt = deps.now();
      // 退出码是 0 还不算数：「发布」里的更新清单得是这次打的，才算出好了。
      // 打包库在退出时把没出成的退出码盖成过 0（2026-11-30），只看退出码会把没出成报成出好了。
      const release = result.code === 0 ? await deps.readRelease(repo).catch(() => null) : null;
      const version = typeof release?.version === 'string' ? release.version : '';
      const builtAt = Date.parse(typeof release?.builtAt === 'string' ? release.builtAt : '');
      if (version !== '' && builtAt >= startedAt) {
        view = { ...view, status: 'done', finishedAt, version };
        const text = `风做好了新版 ${version}，到设置的「关于与更新」点「重启完成更新」换上`;
        deps.emitNotice('self_release_done', text);
        deps.note(taskIds, `风做好了新版 ${version}`);
      } else {
        const log = await deps.readText(logFile).catch(() => '');
        // 记录里写了「没出成」就照记录说卡在哪；没写却也没有新清单，直说清单的毛病，不拿最后一个阶段充数。
        const failedStep = result.timedOut
          ? '做新版进程被外部终止，没出成（到点只报了预警，没强杀）'
          : result.error !== undefined
            ? `跑腿程序起不来：${result.error}`
            : result.code === 0 && !log.includes('没出成')
              ? release === null || version === '' || Number.isNaN(builtAt)
                ? '跑完了，可读不出「发布」里的更新清单'
                : '跑完了，可「发布」里的更新清单不是这次打的'
              : failedStepOf(log);
        view = { ...view, status: 'failed', finishedAt, failedStep };
        deps.emitNotice('self_release_failed', `风没能做成新版：${failedStep}`, [
          `日志在 ${logFile}`,
        ]);
        deps.note(taskIds, `风没能做成新版：${failedStep}`);
      }
      const next = pending;
      pending = null;
      if (next === null) {
        publish();
        return;
      }
      start(next.repo, next.taskIds);
    })();
  }

  return {
    /** 启动时接上次的：上次还在出就是被关掉了，标成没出成，能再出一次。 */
    async restore() {
      try {
        const saved = JSON.parse(await deps.readState());
        // 读的工夫里已经开出了新的一轮：不拿上次的状态盖掉它。
        if (view !== null || !isRecord(saved) || !isView(saved['view'])) return;
        repoPath = typeof saved['repoPath'] === 'string' ? saved['repoPath'] : '';
        view = saved['view'];
        if (view.status === 'running') {
          view = {
            ...view,
            status: 'failed',
            finishedAt: deps.now(),
            failedStep: '做到一半风被关掉了',
            queued: false,
          };
          publish();
        }
      } catch {
        // 第一次用、文件坏了：当没出过。
      }
    },
    /** 改动并回去了：是 Feng 的源码就出一次新版，正在出就排到这次后面。返回 'started'、'queued' 或 'skipped'。 */
    async request(repo, taskId) {
      if (typeof repo !== 'string' || repo === '' || !(await deps.isFengSource(repo))) {
        return 'skipped';
      }
      const taskIds = typeof taskId === 'string' && taskId !== '' ? [taskId] : [];
      if (view?.status === 'running') {
        pending = {
          repo,
          taskIds: [...new Set([...(pending?.taskIds ?? []), ...taskIds])],
        };
        view = { ...view, queued: true };
        publish();
        deps.note(taskIds, '改动并回去了，正在出的那版出完再做一次');
        return 'queued';
      }
      start(repo, taskIds);
      return 'started';
    },
    /** 「关于与更新」里点「再出一次」：用上次那份源码再出；正在出、没出过就不动。 */
    retry() {
      if (view === null || view.status === 'running' || repoPath === '') return false;
      start(repoPath, view.taskIds);
      return true;
    },
    view: () => view,
    /** 给测试等这一轮跑完。 */
    settled: () => running,
  };
}
