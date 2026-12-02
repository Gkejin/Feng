/** M9 派活插件：MCP 工具后端、口吻检查、决策门编排、暂停/只读开关与假成员交接。 */
import {
  ACP_DRIVER_PLUGIN_ID,
  BUTLER_GROUP_ID,
  EXTRA_SKILL_DIRS_ENV,
  FENG_MODEL_LAUNCH_SERVICE,
  HEALTH_REPORT_EVENT,
  MEMORY_COMPOSE_SERVICE,
  MEMORY_MCP_DIR_NAME,
  MEMORY_SKILLS_DIR_NAME,
  PLUGIN_TARGET_FIELD,
  RELEASE_MANIFEST_NAME,
  USER_MCP_DIR_ENV,
  fengModelEnv,
  parseDispatchQuota,
  restStatusAt,
} from '@feng/contracts';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SESSION_REGISTRY_FILE,
  beginPause,
  createDispatchState,
  endPause,
  parseSessionRegistry,
  reclaimLiveSessions,
  recordDecisionRejection,
  recordDispatchFailure,
  recordDispatchPlan,
  recordOperation,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionExitInfo,
  setMcpServers,
  setReadOnly,
  setQueuedTasks,
  setToneScript,
  upsertRunningSession,
  upsertSessionRegistry,
  viewState,
} from '../state.mjs';
import { checkToneCard } from '../tone-check.mjs';
import { wireCenterDispatcher } from '../center-wiring.mjs';
import { classifyFailure } from '../center-dispatch.mjs';
import {
  LOG_DIR as SELF_RELEASE_LOG_DIR,
  RELEASE_TIMEOUT_MS,
  RUNNER,
  STATE_FILE as SELF_RELEASE_STATE_FILE,
  createSelfRelease,
  isFengSourceManifest,
  logFileName,
} from '../self-release.mjs';
import { createScheduleTable } from '../schedules.mjs';
import {
  concurrencyLimit,
  concurrencyBlockedMessage,
  concurrencyMessage,
  countRunningSessions,
  buildDualPlanOptions,
  restBlockedMessage,
  restMessage,
} from '../concurrency.mjs';
import { FENG_LABEL, FENG_MEMBER_ID, registerFengMember } from '../../member-feng/register.mjs';
import { normalizeGroupMembers, resolveMentions } from '../../groups/mentions.mjs';
import { TASK_BOARD_HANDOFF_EVENT, validateDecision } from '../../task-board/state.mjs';

const DISPATCH_COMMAND_EVENT = 'dispatch/command';
const DISPATCH_STATE_EVENT = 'dispatch/state';
const DISPATCH_NOTICE_EVENT = 'dispatch/notice';
const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const TASK_BOARD_STATE_EVENT = 'task-board/state';
/** 任务清单的「任务中心」服务：出新版的开始和结果记到那几件任务上。 */
const TASK_CENTER_SERVICE = 'task-board:center';
const ACP_COMMAND_EVENT = 'acp/command';
const ACP_STATE_EVENT = 'acp/state';
const ACP_PAUSE_EVENT = 'acp/pause';
const ACP_READ_ONLY_EVENT = 'acp/read-only';
const APPROVAL_READ_ONLY_EXITED_EVENT = 'approvals/read-only-exited';
const APPROVAL_STATE_EVENT = 'approvals/state';
const WORKTREES_COMMAND_EVENT = 'worktrees/command';
const WORKTREES_STATE_EVENT = 'worktrees/state';
/** 发话前打点后等多久回帧：没等到就收掉监听，不算失败也不挡活。 */
const CHECKPOINT_WATCH_TIMEOUT_MS = 30_000;
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const GROUPS_COMMAND_EVENT = 'groups/command';
const GROUPS_STATE_EVENT = 'groups/state';
const PLUGIN_ID = 'dispatch';
/** 基座关停前广播的收手事件；字符串照 base/src/http.ts 写死，跨 .mjs 不引 TS。 */
const SHUTDOWN_PREPARE_EVENT = 'shutdown/prepare';
const SHUTDOWN_RUNNING_EVENT = 'shutdown/running';
/** 进程级只挂一个监听，多个派活实例共用，免得测试或热重载把事件发射器撑爆。 */
const liveShutdownPrepareHandlers = new Set();
function broadcastProcessShutdownPrepare(payload) {
  for (const handler of [...liveShutdownPrepareHandlers]) {
    try {
      handler(payload);
    } catch {
      // 单个实例收手失败不挡别家。
    }
  }
}
if (typeof process !== 'undefined' && typeof process.on === 'function') {
  process.on(SHUTDOWN_PREPARE_EVENT, broadcastProcessShutdownPrepare);
}
const SCHEDULES_STORE_SERVICE = 'dispatch:schedules-store';
const WORKTREES_STORE_SERVICE = 'worktrees:store';
const DISPATCH_RULES_SERVICE = 'dispatch-rules:service';
/** 成员注册表经服务取，不直接 import 注册表插件的文件；清单 requires 写了它，装载器先装注册表。 */
const MEMBER_REGISTRY_SERVICE = 'member-registry:registry';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

const READ_FILTER =
  /^(?:head|tail|wc|uniq|sort|cut|tr|column|more|select-object|select-string|measure-object)\b/i;
const READ_COMMAND =
  /^(?:type|cat|ls|dir|findstr|grep|rg|get-content|get-childitem|test-path|get-item|get-location|resolve-path|git (?:status|diff|log|show))\b/i;
const SHELL_WRITE = /[><;&`\r\n]|\$\(/;
const GIT_WRITE_OPTION =
  /(?:^|\s)(?:--output(?:=|\s)|-o(?:=|\s|$)|--output-indicator-[^\s]+|--ext-diff|--textconv)/i;
const SED_WRITE = /\b[0-9,]*w\s+/i;

function isReadSegment(segment) {
  const text = segment.trim();
  if (READ_FILTER.test(text)) return true;
  if (/^find\s/i.test(text)) {
    return /^find\s+(?:"[^"]+"|'[^']+'|\S+)(?:\s+-(?:name|type|maxdepth)\s+(?:"[^"]+"|'[^']+'|\S+))*$/i.test(
      text,
    );
  }
  if (/^sed\s/i.test(text)) {
    return /^sed\s+-n(?:\s|$)/i.test(text) && !SED_WRITE.test(text);
  }
  if (/^git\s+(?:diff|log|show)\b/i.test(text)) {
    return READ_COMMAND.test(text) && !GIT_WRITE_OPTION.test(text);
  }
  return READ_COMMAND.test(text);
}

function isReadOnlyCommand(command, paths, requestedKind) {
  if (requestedKind !== 'read' || paths.length > 0 || command === '') return false;
  if (SHELL_WRITE.test(command)) return false;
  return command.split('|').every(isReadSegment);
}

export default async function apply(ctx, resources) {
  const state = createDispatchState();
  // 风改自己：改 Feng 源码的活并回去以后排队出新版（self-release.mjs），状态跟着派活状态发出去。
  const pluginDataDir =
    isRecord(resources) && typeof resources.dataDir === 'string' ? resources.dataDir : '';
  // 会话登记存插件数据目录（和出新版那份状态一样）：风重启后据此认领还活着的成员会话。
  const sessionRegistry = [];
  /** 成员报错（Marvis 那类）先按会话留一句，关会话时写进退出原因。 */
  const sessionErrors = new Map();
  const SCHEDULER_ACTOR = Object.freeze({ role: 'scheduler' });
  const DISPATCHER_ACTOR = Object.freeze({ role: 'dispatcher' });
  const centerMirror = new Map();
  /** 同一件任务意外退出过几次、每次什么原因：第一次接着原会话重派，第二次标卡住等人看。 */
  const unexpectedExits = new Map();
  /** 已经处理过的 hung 事件（任务号|发生时间）：任务中心每次回状态都会重放最近的事件。 */
  const handledHung = new Set();
  /** 因卡死被本程序结束的会话：随后那个关闭事件不再当成又一次意外退出。 */
  const suppressedExits = new Set();
  /** 中心调度器在下面才接好；启动时对账重派先排进待派队列，接好后再起会话。 */
  let centerDispatcher = null;
  /** 启动时重派的会话：调度器接好后补记它的会话表，免得被当成没会话的又放回队里。 */
  const startupRedispatchSessions = new Map();
  const registryPath = join(pluginDataDir, SESSION_REGISTRY_FILE);
  const registryFs = typeof ctx.fs === 'function' ? ctx.fs() : null;
  let registryWrites = Promise.resolve();
  function saveSessionRegistry() {
    if (
      registryFs === null ||
      (typeof registryFs.writeTextAtomic !== 'function' &&
        typeof registryFs.writeText !== 'function')
    ) {
      return Promise.resolve();
    }
    const text = serializeSessionRegistry(sessionRegistry);
    registryWrites = registryWrites.then(async () => {
      try {
        if (typeof registryFs.writeTextAtomic === 'function') {
          await registryFs.writeTextAtomic(registryPath, text);
        } else {
          await registryFs.writeText(registryPath, text);
        }
      } catch {
        // 登记写不进去不影响派活，只是重启后认不回来。
      }
    });
    return registryWrites;
  }
  /** pid 从派活命令里带；没带就从 pid 文件读（数字或 { pid/ grand }）。读不到记 0，重启按死了处理。 */
  function readPidFromFile(pidFile) {
    if (pidFile === '' || registryFs === null || typeof registryFs.readText !== 'function') {
      return Promise.resolve(0);
    }
    return Promise.resolve(registryFs.readText(pidFile))
      .then((text) => {
        let parsed;
        try {
          parsed = JSON.parse(String(text));
        } catch {
          parsed = Number(String(text).trim());
        }
        const pid = Number(
          isRecord(parsed) ? (parsed['pid'] ?? parsed['grand'] ?? parsed['child']) : parsed,
        );
        return Number.isInteger(pid) && pid > 0 ? pid : 0;
      })
      .catch(() => 0);
  }
  function noteSessionStarted(config) {
    if (!isRecord(config)) return;
    const sessionId = str(config['sessionId']);
    if (sessionId === '') return;
    const entry = {
      taskId: str(config['taskId']),
      memberId: str(config['memberId'], 'fake-member'),
      sessionId,
      startedAt: Date.now(),
    };
    const directPid = Number(config['pid']);
    const pidReady =
      Number.isInteger(directPid) && directPid > 0
        ? Promise.resolve(directPid)
        : readPidFromFile(
            fileFor(config['pidFile'], entry.memberId) ||
              (typeof config['pidFile'] === 'string' ? config['pidFile'] : ''),
          );
    void pidReady.then((pid) => {
      upsertSessionRegistry(sessionRegistry, { ...entry, pid });
      return saveSessionRegistry();
    });
  }
  /** 退出原因是不是意外断：没登录、额度用完、起不来、被叫停照原来的失败计数走，不算。 */
  function isUnexpectedExit(reason) {
    // 没写原因的普通关闭不当成意外断：那种多半是会话正常收尾，照原来的登记清理走。
    if (reason === '' || reason === '会话进程退出') return false;
    return classifyFailure('', reason) === 'crashed';
  }

  /**
   * 意外断了又接着原会话：任务中心那件已经失联，先放回待领，再用同一个会话编号领回来。
   * 顺手记进调度器的会话表，免得下一拍被当成没会话跟着的又放回队里。
   */
  function redispatchInSameSession(center, task, sessionId, reason, reasons, markStuck) {
    const taskId = str(task['id']);
    const memberId = str(task['lastMemberId']) || str(task['claim']?.['memberId']);
    if (taskId === '' || memberId === '' || sessionId === '') return false;
    const reopened = center['reassign']?.(SCHEDULER_ACTOR, { taskId, memberId: '' });
    if (reopened?.ok !== true) return false;
    const claimed = center['claim']?.(DISPATCHER_ACTOR, { taskId, memberId, sessionId });
    if (claimed?.ok !== true) return false;
    const nextTask = isRecord(claimed['task']) ? claimed['task'] : {};
    if (markStuck) {
      center['stuck']?.(DISPATCHER_ACTOR, {
        taskId,
        reason: `两次意外退出：第 1 次：${reasons[0] ?? ''}；第 2 次：${reasons[1] ?? ''}`,
      });
      emitNotice(
        'dispatch_exit_stuck',
        `「${str(nextTask['title'], taskId)}」两次意外退出，标成遇到问题等人看`,
      );
      return true;
    }
    const card = typeof center['card'] === 'function' ? center['card'](taskId) : '';
    const config = {
      taskId,
      sessionId,
      memberId,
      title: str(nextTask['title'], taskId),
      text: card,
    };
    const prompt = `【任务中心】会话意外中断（${reason}），接着原会话重做这一件：\n${card}`;
    if (centerDispatcher === null) {
      // 派活程序刚起、成员还没就绪：排进待派队列，接好后再起，不当场失败。
      startupRedispatchSessions.set(taskId, { nextTask, sessionId, memberId });
      state.deferredDispatches.set(taskId, { config, prompt });
    } else {
      rememberCenterSession(nextTask, sessionId, taskId, memberId);
      // 走普通派活那条路：成员还没就绪（不在岗、休息、额度、并发满了）就排进待派队列，等空出来再起。
      tryDispatch(config, prompt);
    }
    emitNotice(
      'dispatch_exit_redispatch',
      `「${str(nextTask['title'], taskId)}」意外退出，接着原会话重派一次`,
    );
    return true;
  }

  /** 把重派的会话记进调度器会话表，免得下一拍被当成没会话跟着的又放回队里。 */
  function rememberCenterSession(nextTask, sessionId, taskId, memberId) {
    if (centerDispatcher === null) return;
    centerDispatcher.sessions.set(sessionId, {
      taskId,
      memberId,
      model: str(nextTask['claim']?.['model']),
      worktreePath: str(nextTask['claim']?.['worktreePath']),
      targetBranch: str(nextTask['workspace']?.['targetBranch']),
      baseline: null,
      reply: '',
      round: null,
      version: Number(nextTask['version']) || 0,
      reviewAt: Number(nextTask['review']?.['at']) || 0,
      renewedAt: Date.now(),
      pausedAt: 0,
      waitingAt: 0,
      busy: true,
      seenRunning: false,
      settling: false,
    });
  }

  /** 进程退出报完中心后：意外断的第一次原会话重派、第二次标卡住；其余照原来的失败计数走。 */
  function handleUnexpectedExit(center, taskId, reason, sessionId, allowRedispatch) {
    if (!allowRedispatch || !isUnexpectedExit(reason)) return;
    let task;
    try {
      const current = typeof center['view'] === 'function' ? center['view']() : null;
      task = (Array.isArray(current?.tasks) ? current.tasks : []).find(
        (item) => isRecord(item) && item['id'] === taskId,
      );
    } catch {
      return;
    }
    if (task === undefined) return;
    const reasons = unexpectedExits.get(taskId) ?? [];
    reasons.push(reason);
    unexpectedExits.set(taskId, reasons);
    redispatchInSameSession(
      center,
      task,
      str(sessionId) || str(task['lastSessionId']),
      reason,
      reasons,
      reasons.length >= 2,
    );
  }

  /** 会话进程没交回就退了：当场报任务中心，还在做的标失联、放开文件；已交的中心不动作。 */
  function reportProcessExited(taskId, reason, tail, sessionId = '', allowRedispatch = true) {
    if (taskId === '') return false;
    const center = centerOf();
    if (center === null || typeof center['processExited'] !== 'function') return false;
    let current;
    try {
      current = typeof center['view'] === 'function' ? center['view']() : null;
    } catch {
      return false;
    }
    const tasks = Array.isArray(current?.tasks) ? current.tasks : [];
    if (
      !tasks.some((item) => isRecord(item) && item['id'] === taskId && item['status'] === 'claimed')
    ) {
      return false;
    }
    try {
      const result = center['processExited'](DISPATCHER_ACTOR, { taskId, reason, tail });
      if (result?.ok !== true) return false;
      if (sessionId !== '') {
        const mirror = centerMirror.get(sessionId);
        if (mirror !== undefined) mirror.exited = true;
      }
      handleUnexpectedExit(center, taskId, reason, sessionId, allowRedispatch);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 任务中心记了 hung（90 秒没报平安）：只结束登记里这个会话的进程，再按进程退出那条路走。
   * 事件会随任务状态反复回帧，按任务号加发生时间记下处理过的，不重复结束。
   */
  function handleHungEvents(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const item of events) {
      if (!isRecord(item) || item['kind'] !== 'hung') continue;
      const taskId = str(item['taskId']);
      const key = `${taskId}|${Number(item['at'])}`;
      if (handledHung.has(key)) continue;
      handledHung.add(key);
      const task = tasks.find((row) => isRecord(row) && row['id'] === taskId);
      if (task?.['status'] !== 'claimed') continue;
      const sessionId = str(task['claim']?.['sessionId']);
      const entry = sessionRegistry.find((row) => row.sessionId === sessionId);
      // 没在本程序登记里的（主脑自己接的、别处起的）不碰别人的进程。
      if (sessionId === '' || entry === undefined || entry.pid <= 0 || entry.pid === process.pid)
        continue;
      suppressedExits.add(sessionId);
      try {
        process.kill(entry.pid, 'SIGTERM');
      } catch {
        // 进程已经没了也照旧报退出，任务中心那件不会一直挂在做。
      }
      reportProcessExited(taskId, '会话卡死，派活程序结束了会话进程', str(item['text']), sessionId);
    }
  }

  function noteSessionEnded(sessionId, payload) {
    const suppressed = suppressedExits.delete(sessionId);
    const entry = sessionRegistry.find((item) => item.sessionId === sessionId);
    if (!suppressed && entry !== undefined && str(entry['taskId']) !== '') {
      const info = sessionExitInfo(payload, str(sessionErrors.get(sessionId)));
      reportProcessExited(str(entry['taskId']), info.reason, info.tail, sessionId);
    }
    sessionErrors.delete(sessionId);
    if (!suppressed && removeSessionRegistry(sessionRegistry, sessionId))
      void saveSessionRegistry();
  }
  const pidIsAlive =
    isRecord(resources) && typeof resources['pidIsAlive'] === 'function'
      ? resources['pidIsAlive']
      : (pid) => {
          if (!Number.isInteger(pid) || pid <= 0) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            return error?.code === 'EPERM';
          }
        };
  if (registryFs !== null && typeof registryFs.readText === 'function') {
    try {
      const text = await registryFs.readText(registryPath);
      sessionRegistry.push(...parseSessionRegistry(text));
    } catch {
      // 没有登记文件就按老办法对账。
    }
  }
  const reclaimed = reclaimLiveSessions(state, sessionRegistry, pidIsAlive);
  if (reclaimed.dead.length > 0) {
    for (const entry of reclaimed.dead) {
      reportProcessExited(
        str(entry['taskId']),
        '派活程序重启时发现会话进程已经没了',
        '',
        str(entry['sessionId']),
      );
    }
    await saveSessionRegistry();
  }
  const selfRelease = createSelfRelease({
    run: (repo, logFile) => {
      if (typeof resources?.exec?.run !== 'function') {
        return Promise.reject(new Error('风的后台服务还没开启安全执行功能，暂时无法运行'));
      }
      return resources.exec.run(process.execPath, [RUNNER, repo, logFile], {
        cwd: repo,
        env: { ELECTRON_RUN_AS_NODE: '1' },
        timeoutMs: RELEASE_TIMEOUT_MS,
      });
    },
    isFengSource: async (repo) => {
      try {
        const fs = ctx.fs({ readonlyAllow: [repo] });
        return isFengSourceManifest(await fs.readText(join(repo, 'package.json')));
      } catch {
        return false;
      }
    },
    readRelease: async (repo) => {
      const fs = ctx.fs({ readonlyAllow: [repo] });
      const manifest = JSON.parse(await fs.readText(join(repo, '发布', RELEASE_MANIFEST_NAME)));
      const text = (key) =>
        isRecord(manifest) && typeof manifest[key] === 'string' ? manifest[key] : '';
      return { version: text('version'), builtAt: text('builtAt') };
    },
    readText: (path) => ctx.fs().readText(path),
    readState: () => ctx.fs().readText(join(pluginDataDir, SELF_RELEASE_STATE_FILE)),
    writeState: (text) =>
      ctx.fs().writeTextAtomic(join(pluginDataDir, SELF_RELEASE_STATE_FILE), text),
    logFile: (now) => join(pluginDataDir, SELF_RELEASE_LOG_DIR, logFileName(now)),
    emitNotice: (kind, message, details) => emitNotice(kind, message, details),
    note: (taskIds, text) => noteTasks(taskIds, text),
    changed: () => emitState(),
    now: () => Date.now(),
  });

  /** 往任务中心那几件任务上记一条：出新版开始了、出好了、没出成。任务中心没起来就不记。 */
  function noteTasks(taskIds, text) {
    let center;
    try {
      const reflect = ctx['reflect'];
      center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
    } catch {
      return;
    }
    if (!isRecord(center) || typeof center['note'] !== 'function') return;
    for (const taskId of taskIds) {
      try {
        center['note']({ role: 'dispatcher' }, { taskId, kind: 'self_release', text });
      } catch {
        // 任务删掉了、存不上：出新版照样出，只是任务上少一条记录。
      }
    }
  }

  /**
   * 经 dispatch_task 派出的活同时记进任务中心（旧任务队列那件照发）。
   * 任务中心只有调度能改任务，所以这几笔用调度身份记：发布、标成在做、做完验收、失败作废。
   * sessionId 到任务中心那件的对照留着，成员那一轮出了结果照着改它。
   */
  /** 续租最多一分钟一次：和任务中心派活那边一样，不每拍都写盘。 */
  const MIRROR_RENEW_EVERY_MS = 60_000;

  /** 任务中心服务：热重载后取到的是新登记的那份，没起来就是 null。 */
  function centerOf() {
    try {
      const reflect = ctx['reflect'];
      const center =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get'](TASK_CENTER_SERVICE)
          : ctx[TASK_CENTER_SERVICE];
      return isRecord(center) ? center : null;
    } catch {
      return null;
    }
  }

  /** 派活命令里写了改哪些文件就照写；没写就按整个仓库记，不猜。 */
  function centerWriteScope(record, readOnly) {
    if (readOnly) return [];
    const scope = Array.isArray(record['writeScope'])
      ? record['writeScope'].filter((item) => typeof item === 'string' && item !== '')
      : [];
    return scope.length > 0 ? scope : ['*'];
  }

  /** 发旧队列的同时往任务中心发布一件，记清标题、派给谁、只读还是改文件。 */
  function publishToCenter(record, taskId, sessionId, memberId) {
    const center = centerOf();
    if (center === null || typeof center['publish'] !== 'function') return null;
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    const readOnly = record['readOnly'] === true;
    const published = center['publish'](SCHEDULER_ACTOR, {
      id: taskId,
      title,
      goal: text === '' ? title : text,
      readOnly,
      writeScope: centerWriteScope(record, readOnly),
      steps: [`按派活说明做（说明在旧任务队列那件 ${taskId} 里）`],
      verify: '成员做完由派活按会话结果记验收',
      pinnedMember: memberId,
      taskType: '派活',
      notes: `经 dispatch_task 派出；同一件也记在旧任务队列里（${taskId}）`,
      // 这几笔是派活程序替成员记的，不算主脑（主会话）在场。
      fromDispatch: true,
    });
    if (published?.ok !== true) {
      emitNotice('task_center', `任务中心没记上「${title}」：${str(published?.error, '没回应')}`);
      return null;
    }
    const mirror = {
      taskId,
      memberId,
      title,
      doing: false,
      renewedAt: 0,
      requesterConversationId: str(record['requesterConversationId']),
    };
    centerMirror.set(sessionId, mirror);
    return mirror;
  }

  /** 派出去就标成在做：任务中心别再把这件当待领的活派一遍（同一件活起两个会话白花钱）。 */
  function markCenterDoing(mirror) {
    const center = centerOf();
    if (center === null || typeof center['startBySelf'] !== 'function') return;
    const started = center['startBySelf'](SCHEDULER_ACTOR, {
      taskId: mirror.taskId,
      who: mirror.memberId,
      note: `经 dispatch_task 派出，${memberLabel(mirror.memberId)} 在做`,
    });
    mirror.doing = started?.ok === true;
  }

  /** 没标成在做的接着标，在做着的续上租，别让任务中心把还在跑的那件当成失联。 */
  function syncCenterMirrors() {
    const center = centerOf();
    if (center === null) return;
    const now = Date.now();
    for (const [sessionId, mirror] of centerMirror) {
      if (!mirror.doing) {
        markCenterDoing(mirror);
        continue;
      }
      // 会话已经关了：不再续租，让任务中心照常把它当无响应，别一直挂着「在做」。
      if (state.runningSessions.find((item) => item.sessionId === sessionId)?.status === 'closed') {
        continue;
      }
      if (now - mirror.renewedAt < MIRROR_RENEW_EVERY_MS) continue;
      center['renew']?.(DISPATCHER_ACTOR, { taskId: mirror.taskId, memberId: mirror.memberId });
      mirror.renewedAt = now;
    }
  }

  /** 成员交回结果时，往派活方的对话发一句；memberId 用 app，以风的名义说，不冒充成员。 */
  function notifyRequester(mirror, text) {
    const conversationId = mirror['requesterConversationId'];
    if (typeof conversationId !== 'string' || conversationId === '') return;
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: conversationId,
      memberId: 'app',
      text,
      at: Date.now(),
    });
  }

  /** 成员那一轮出了结果：任务中心那件跟着变——做完验收带说明，失败作废带原因。 */
  function followCenterMirror(payload, sessionClosedWithoutResult = false) {
    const record = isRecord(payload) ? payload : {};
    const sessionId = str(record['sessionId']);
    const mirror = centerMirror.get(sessionId);
    if (mirror === undefined) return;
    // 走自己通道的成员（Marvis）收尾失败时只发 dispatch/notice，不发 member/attention；
    // 会话关了还没交回结果就按作废收尾，别让中心那件一直挂在「在做」、旧队列一直 queued。
    const reason = sessionClosedWithoutResult ? 'aborted' : str(record['reason']);
    // 等用户批准、等回答：会话还在，不动作。
    if (reason !== 'completed' && reason !== 'aborted') return;
    const center = centerOf();
    if (center === null) return;
    centerMirror.delete(sessionId);
    if (reason === 'completed') {
      const accepted = center['accept']?.(SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        note: `成员做完，按会话结果验收（经 dispatch_task 派出）：${mirror.title}`,
        fromDispatch: true,
      });
      const handoff = str(record['body']).split('\n')[0].slice(0, 80);
      notifyRequester(
        mirror,
        `${memberLabel(mirror.memberId)}做完了「${mirror.title}」：${handoff}`,
      );
      if (accepted?.ok !== true) {
        // 已经验收过的（重复验收）不再发提示，只有真没记上才提示。
        const current = typeof center['view'] === 'function' ? center['view']() : null;
        const alreadyAccepted =
          current?.tasks?.find((item) => item['id'] === mirror.taskId)?.status === 'accepted';
        if (!alreadyAccepted) {
          emitNotice(
            'task_center',
            `任务中心没记上「${mirror.title}」验收：${str(accepted?.error, '没回应')}`,
          );
        }
      }
      return;
    }
    const detail = [str(record['title']), str(record['body'])]
      .filter((item) => item !== '')
      .join('：');
    const cancelReason = detail === '' ? '会话中断，没交回结果' : detail;
    notifyRequester(
      mirror,
      `${memberLabel(mirror.memberId)}没做完「${mirror.title}」：${cancelReason.slice(0, 80)}`,
    );
    if (mirror.exited !== true) {
      // 已经报过进程退出的不用再作废：任务中心那件已是失联，再作废会盖掉退出原因。
      const cancelled = center['cancel']?.(SCHEDULER_ACTOR, {
        taskId: mirror.taskId,
        reason: cancelReason,
        fromDispatch: true,
      });
      if (cancelled?.ok !== true) {
        emitNotice(
          'task_center',
          `任务中心没记上「${mirror.title}」作废：${str(cancelled?.error, '没回应')}`,
        );
      }
    }
  }

  /** 会话还在不在：风重启后会话表是空的，闭掉的也不算。 */
  function isSessionAlive(sessionId) {
    if (sessionId === '') return false;
    return state.runningSessions.some(
      (item) => item.sessionId === sessionId && item.status !== 'closed',
    );
  }

  /** 回给基座的在跑会话数：closed / idle 不算还占着成员。 */
  function activeShutdownSessionCount() {
    return state.runningSessions.filter(
      (session) => session.status !== 'closed' && session.status !== 'idle',
    ).length;
  }

  function reportShutdownRunning(requestId) {
    const payload = {
      pluginId: 'dispatch',
      count: activeShutdownSessionCount(),
      ...(typeof requestId === 'string' && requestId !== '' ? { requestId } : {}),
    };
    if (typeof process !== 'undefined' && typeof process.emit === 'function') {
      process.emit(SHUTDOWN_RUNNING_EVENT, payload);
    }
    if (typeof ctx.emit === 'function') ctx.emit(SHUTDOWN_RUNNING_EVENT, payload);
  }

  function beginShutdownPrepare(payload) {
    const requestId = isRecord(payload) ? str(payload['requestId']) : '';
    if (!stoppingForShutdown) {
      stoppingForShutdown = true;
      emitState();
    }
    reportShutdownRunning(requestId);
  }

  /**
   * 风重启后对账：任务中心里在做、却对不上现有会话的任务（派活程序领的），放回队里重派，不算谁失败。
   * 主助手自己标在做的（claim.bySelf 为 true）没有成员会话，不在此列，留着不动。
   * 写法照任务中心派活那边（center-dispatch.mjs 的 requeueOrphans）。
   */
  function requeueOrphanedCenterTasks() {
    const center = centerOf();
    if (center === null || typeof center['view'] !== 'function') return;
    if (typeof center['requeue'] !== 'function') return;
    let view;
    try {
      view = center['view']();
    } catch {
      return;
    }
    const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
    for (const task of tasks) {
      if (!isRecord(task) || task['status'] !== 'claimed') continue;
      const claim = isRecord(task['claim']) ? task['claim'] : {};
      // 主助手自己标在做的没有成员会话，不算孤儿。
      if (claim['bySelf'] === true) continue;
      if (isSessionAlive(str(claim['sessionId']))) continue;
      try {
        center['requeue'](DISPATCHER_ACTOR, {
          taskId: str(task['id']),
          reason: '风重启，原会话没了，放回队里',
        });
      } catch {
        // 这一件刚好被改掉了：跳过，别拦着其余的。
      }
    }
  }

  const settings = ctx['settings:service'];
  // 每次用时再取：注册表插件热重载后拿到的是新登记的那份。
  const registry = () => ctx[MEMBER_REGISTRY_SERVICE] ?? null;
  /** 成员显示名：注册表登记的名字优先；风、Marvis 没登记时也叫得出名字。 */
  function memberLabel(memberId) {
    const label = registry()?.get?.(memberId)?.label;
    if (typeof label === 'string' && label !== '') return label;
    if (memberId === FENG_MEMBER_ID) return FENG_LABEL;
    return memberId === 'marvis' ? 'Marvis' : String(memberId ?? '');
  }
  // 风是常驻成员：装好就登记，建群时就勾得到；派活时再按群换成管家或风自己的模型。
  const startupRegistry = registry();
  if (startupRegistry !== null) {
    registerFengMember(startupRegistry, () => ({
      env: { ...fengModelEnv(fengModelLaunch('feng')), ...fengMemoryEnv() },
    }));
  }
  // 口吻检查的临时任务卡与脚本执行都借用基座的受控能力，不在插件里直接用 fs / child_process。
  const toneDeps =
    typeof ctx?.fs === 'function' &&
    resources?.exec !== null &&
    typeof resources?.exec === 'object' &&
    typeof resources.exec.run === 'function'
      ? { fs: ctx.fs({ allow: [tmpdir()] }), exec: resources.exec }
      : null;
  const groupRosters = new Map();
  let scheduleTable;
  const scheduledDispatchTask =
    typeof resources?.dispatchTask === 'function' ? resources.dispatchTask : null;
  // 定时/补跑派活后，要等任务清单回一帧含该任务的状态才算被接收；没回就不记 lastRun，下次照样补。
  const BOARD_ACK_TIMEOUT_MS = 15_000;
  const BOARD_ACK_MAX_PENDING = 64;
  const awaitingBoardAck = new Map();
  let startupCatchUpStarted = false;
  let lastScheduleCatchUpAt = null;
  /** 风重启后对账只做一次：拿到任务中心状态后，把对不上会话的在做任务放回队里。 */
  let orphanRequeueStarted = false;
  /** 收到准备关停就一直保持收手：不领新活、不起新会话，手上这轮照跑完。 */
  let stoppingForShutdown = false;
  let lastReadOnlySnapshot = '';
  const queuedTaskTitles = new Map();
  let readOnlyStartedAt = null;
  let readOnlyDetails = [];
  const seenReadOnlyCards = new Set();
  const quotaBlockedMembers = new Set();
  const deferredScheduleNotices = new Map();

  function scheduleService() {
    const service = ctx[SCHEDULES_STORE_SERVICE];
    return service !== null && typeof service === 'object' ? service : null;
  }

  /** 用 worktrees 插件现有 store 服务把 worktree 编号/任务号解析成工作副本路径。 */
  function worktreeCwdOf(worktree) {
    if (worktree === undefined || worktree === null || worktree === '') {
      return { ok: true, cwd: undefined };
    }
    const key = typeof worktree === 'string' ? worktree : '';
    if (key === '') {
      return { ok: false, message: '工作副本编号无效，任务未派发' };
    }
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') {
      return { ok: false, message: `工作副本记录暂时不可用，任务未派发（编号：${key}）` };
    }
    let row = null;
    try {
      if (typeof store.getById === 'function') {
        row = store.getById(key);
      }
      if ((row === null || row === undefined) && typeof store.getByTask === 'function') {
        row = store.getByTask(key);
      }
      if ((row === null || row === undefined) && typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          row =
            rows.find(
              (item) =>
                isRecord(item) &&
                (item['worktreePath'] === key || item['id'] === key || item['taskId'] === key),
            ) ?? null;
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `查看工作副本失败（原因：${reason}）` };
    }
    if (!isRecord(row) || typeof row['worktreePath'] !== 'string' || row['worktreePath'] === '') {
      return { ok: false, message: `找不到工作副本（编号：${key}），任务未派发` };
    }
    return { ok: true, cwd: row['worktreePath'] };
  }

  function writerOf(service) {
    if (typeof service.put === 'function') {
      return service.put.bind(service);
    }
    if (typeof service.upsert === 'function') {
      return service.upsert.bind(service);
    }
    return null;
  }

  async function saveSchedule(service, id) {
    const write = writerOf(service);
    if (write === null) {
      emitNotice('schedule_storage', '调度存档服务不能写入，调度指令未执行');
      return false;
    }
    const record = scheduleTable.toJSON().find((item) => item.id === id);
    if (record === undefined) {
      emitNotice('schedule_error', `找不到调度条目：${String(id)}`);
      return false;
    }
    await write({ ...record });
    return true;
  }
  function scheduleInput(record) {
    return {
      ...record,
      timezone: str(record['timezone'], 'Asia/Shanghai'),
      sessionMode: str(record['sessionMode'], 'new'),
      memberId: str(record['memberId'], 'fake-member'),
      text: str(record['text'], ''),
    };
  }

  function hasRunningSessionFor(memberId) {
    return state.runningSessions.some(
      (session) =>
        session.memberId === memberId && session.status !== 'closed' && session.status !== 'idle',
    );
  }

  function quotaBlocked(memberId) {
    return quotaBlockedMembers.has(memberId);
  }

  function applyHealthReport(payload) {
    const report = isRecord(payload?.['report']) ? payload['report'] : {};
    const rows = Array.isArray(report['rows']) ? report['rows'] : [];
    const blocked = new Set();
    for (const row of rows) {
      if (!isRecord(row) || typeof row['id'] !== 'string') continue;
      const checks = Array.isArray(row['checks']) ? row['checks'] : [];
      if (
        checks.some(
          (check) => isRecord(check) && check['name'] === 'quota' && check['status'] === '有问题',
        )
      ) {
        blocked.add(row['id']);
      }
    }
    quotaBlockedMembers.clear();
    for (const memberId of blocked) quotaBlockedMembers.add(memberId);
    for (const memberId of new Set(
      [...blocked, ...state.deferredDispatches.values()].map((item) =>
        typeof item === 'string' ? item : item.config.memberId,
      ),
    )) {
      if (!quotaBlocked(memberId)) drainDeferred(memberId);
    }
    emitState();
  }

  function buildScheduledDispatchPayload(entry, at) {
    const text = str(entry.text);
    const memberId = str(entry.memberId, 'fake-member');
    let sessionId;
    if (entry.sessionMode === 'resume') {
      sessionId = str(entry.sessionId);
    } else {
      sessionId = `sched-${entry.id}-${at.getTime()}`;
    }
    const title = `定时：${text.slice(0, 20)}`;
    return {
      taskId: `sched-${entry.id}-${at.getTime()}`,
      sessionId,
      memberId,
      title,
      text,
      ...(entry.worktree === undefined || entry.worktree === null || entry.worktree === ''
        ? {}
        : { worktree: entry.worktree }),
    };
  }

  async function dispatchScheduledEntry(entry, at) {
    const memberId = str(entry.memberId, 'fake-member');
    if (hasRunningSessionFor(memberId) || quotaBlocked(memberId)) {
      const key = `${entry.id}|${at.toISOString()}`;
      if (deferredScheduleNotices.get(entry.id) !== key) {
        deferredScheduleNotices.set(entry.id, key);
        emitNotice(
          'schedule_running',
          quotaBlocked(memberId)
            ? `调度条目「${entry.id}」的成员额度有问题，等额度恢复或成员空闲再派`
            : `调度条目「${entry.id}」的上一次还没结束，等成员空闲再派`,
        );
      }
      return;
    }
    deferredScheduleNotices.delete(entry.id);
    const payload = buildScheduledDispatchPayload(entry, at);
    const runDispatch = scheduledDispatchTask ?? dispatchTask;
    // 先登记再接派活：任务清单可能在派活调用内同步回帧，晚登记会漏掉这次确认。
    rememberBoardAck(payload['taskId'], entry.id, at);
    try {
      await runDispatch(payload);
    } catch (error) {
      awaitingBoardAck.delete(payload['taskId']);
      emitNotice(
        'schedule_error',
        `调度派活「${entry.id}」失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function rememberBoardAck(taskId, entryId, at) {
    const key = str(taskId);
    if (key === '') {
      return;
    }
    awaitingBoardAck.set(key, { entryId, at, deadline: Date.now() + BOARD_ACK_TIMEOUT_MS });
    while (awaitingBoardAck.size > BOARD_ACK_MAX_PENDING) {
      const oldest = awaitingBoardAck.keys().next();
      if (oldest.done === true) {
        break;
      }
      awaitingBoardAck.delete(oldest.value);
    }
  }

  /** 任务清单回帧时结账：含该任务就记 lastRun，超时仍没有就当没被接收、这次不记。 */
  function settleBoardAcks(tasks) {
    if (awaitingBoardAck.size === 0) {
      return { recorded: false };
    }
    const now = Date.now();
    const taskIds = new Set();
    for (const task of tasks) {
      if (isRecord(task)) {
        const id = str(task['id']);
        if (id !== '') {
          taskIds.add(id);
        }
      }
    }
    let recorded = false;
    for (const [taskId, ack] of [...awaitingBoardAck]) {
      if (taskIds.has(taskId)) {
        scheduleTable.markRun(ack.entryId, ack.at);
        awaitingBoardAck.delete(taskId);
        recorded = true;
        continue;
      }
      if (now >= ack.deadline) {
        awaitingBoardAck.delete(taskId);
        emitNotice(
          'schedule_error',
          `调度条目「${ack.entryId}」派活后任务清单没回状态，这次不记运行时间，下次照样补`,
        );
      }
    }
    return { recorded };
  }

  /** 首次拿到任务清单状态再补跑；只跑一次，装载期不再直接跑。 */
  function startStartupCatchUp() {
    if (startupCatchUpStarted) {
      return;
    }
    startupCatchUpStarted = true;
    void runMissedOnStartup().catch((error) => {
      emitNotice(
        'schedule_error',
        `启动补跑失败：${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  async function saveSchedules(service) {
    if (service === null || service === undefined) {
      return;
    }
    const write = writerOf(service);
    if (write === null) {
      return;
    }
    for (const record of scheduleTable.toJSON()) {
      await write({ ...record });
    }
  }

  async function runMissedOnStartup() {
    if (stoppingForShutdown) return;
    if (state.paused) {
      return;
    }
    const service = scheduleService();
    if (service === null || typeof service.list !== 'function') {
      return;
    }
    const now = new Date();
    const missed = scheduleTable.missedOnStartup(now);
    for (const missedRun of missed) {
      await dispatchScheduledEntry(missedRun.entry, now);
    }
    await saveSchedules(service);
    // 补跑挪了锚点，下一次到点变了，重排一次。
    rescheduleScheduleTick();
  }

  async function runScheduledDispatch() {
    if (stoppingForShutdown) return;
    if (state.paused) {
      return;
    }
    const service = scheduleService();
    if (service === null || typeof service.list !== 'function') {
      return;
    }
    const now = new Date();
    const due = scheduleTable.due(now);
    if (due.length === 0) {
      return;
    }
    for (const entry of due) {
      await dispatchScheduledEntry(entry, now);
    }
    await saveSchedules(service);
  }

  // 定时派活的节拍按下一次到点算，不再 30 秒轮询：挂起一支递归 setTimeout，
  // 间隔取「离最近一条到点还有多少毫秒」和 60 秒里小的那个；没有条目、全部暂停时 60 秒。
  const SCHEDULE_TICK_MAX_MS = 60_000;
  // 已经到点却没派成的（成员忙、任务清单没回确认）会一直停在 overdue，
  // 按 0 毫秒重排会原地打转，这种情况回落到老的 30 秒节拍重试。
  const SCHEDULE_TICK_RETRY_MS = 30_000;
  let scheduleTickHandle = null;
  let scheduleTicksStopped = false;

  /** 离最近一条到点还有多少毫秒；下一次到点用 scheduleTable 现有的 nextRun，不另算一套。 */
  function nextScheduleTickDelay() {
    const now = Date.now();
    let earliest = null;
    for (const view of scheduleTable.list()) {
      if (view.nextRun === null || view.nextRun === undefined) continue;
      const at = Date.parse(view.nextRun);
      if (!Number.isFinite(at)) continue;
      earliest = earliest === null ? at : Math.min(earliest, at);
    }
    if (earliest === null) return SCHEDULE_TICK_MAX_MS;
    const delta = earliest - now;
    if (delta <= 0) return SCHEDULE_TICK_RETRY_MS;
    return Math.min(delta, SCHEDULE_TICK_MAX_MS);
  }

  function armScheduleTick(delay) {
    if (scheduleTicksStopped) return;
    scheduleTickHandle?.dispose();
    const setTimeoutFn = resources.timer?.setTimeout;
    if (typeof setTimeoutFn !== 'function') {
      scheduleTickHandle = null;
      return;
    }
    scheduleTickHandle = setTimeoutFn(() => {
      scheduleTickHandle = null;
      if (scheduleTicksStopped) return;
      // 跑完再算下一次：链不能断，派活出错也要接着排。
      void runScheduledDispatch()
        .catch((error) => {
          emitNotice(
            'schedule_error',
            `定时任务出错：${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .then(() => armScheduleTick(nextScheduleTickDelay()));
    }, delay);
  }

  /** 条目新建、暂停、恢复、删除和补跑之后都重排一次，免得新条目要等满 60 秒。 */
  function rescheduleScheduleTick() {
    armScheduleTick(nextScheduleTickDelay());
  }

  async function handleScheduleCommand(op, record) {
    try {
      if (op === 'schedule-catch-up') {
        if (!state.paused) {
          const now = Date.now();
          if (lastScheduleCatchUpAt === null || now - lastScheduleCatchUpAt >= 30_000) {
            lastScheduleCatchUpAt = now;
            await runMissedOnStartup();
          }
        }
        emitState();
        return;
      }
      const service = scheduleService();
      if (service === null || typeof service.list !== 'function') {
        emitNotice('schedule_storage', '调度存档服务不可用，调度指令未执行');
        emitState();
        return;
      }
      const needsWrite = op !== 'schedule-list' && op !== 'schedule-remove';
      if (needsWrite && writerOf(service) === null) {
        emitNotice('schedule_storage', '调度存档服务不能写入，调度指令未执行');
        emitState();
        return;
      }
      if (op === 'schedule-remove' && typeof service.remove !== 'function') {
        emitNotice('schedule_storage', '调度存档服务不能删除，调度指令未执行');
        emitState();
        return;
      }
      if (op === 'schedule-add') {
        const at = record['at'] === undefined ? undefined : new Date(String(record['at']));
        const added = scheduleTable.add(scheduleInput(record), at);
        await saveSchedule(service, added.id);
        rescheduleScheduleTick();
      } else if (op === 'schedule-pause') {
        const id = str(record['id']);
        scheduleTable.pause(id);
        await saveSchedule(service, id);
        rescheduleScheduleTick();
      } else if (op === 'schedule-resume') {
        const at = record['at'] === undefined ? undefined : new Date(String(record['at']));
        const id = str(record['id']);
        scheduleTable.resume(id, at);
        await saveSchedule(service, id);
        rescheduleScheduleTick();
      } else if (op === 'schedule-remove') {
        const id = str(record['id']);
        scheduleTable.remove(id);
        await service.remove(id);
        rescheduleScheduleTick();
      } else if (op !== 'schedule-list') {
        return;
      } else {
        // 壳在握手后才接插件事件；启动补跑早于握手，任务清单那帧状态到不了壳侧。
        // 列表查询时让任务清单重发一帧，保证补跑出来的任务在界面与调试快照里都看得到。
        emitTaskBoard('state', {});
      }
    } catch (error) {
      emitNotice(
        'schedule_error',
        `任务安排没能完成（操作：${op}，原因：${error instanceof Error ? error.message : String(error)}）`,
      );
    }
    emitState();
  }
  function emitState() {
    ctx.emit(DISPATCH_STATE_EVENT, {
      type: DISPATCH_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        ...viewState(state),
        schedules: scheduleTable === undefined ? [] : scheduleTable.list(),
        selfRelease: selfRelease.view(),
      },
    });
  }

  function emitNotice(kind, message, details = []) {
    ctx.emit(DISPATCH_NOTICE_EVENT, {
      type: DISPATCH_NOTICE_EVENT,
      pluginId: PLUGIN_ID,
      kind,
      message,
      ...(details.length > 0 ? { details } : {}),
      at: Date.now(),
    });
  }

  function durationText(startedAt, now = Date.now()) {
    if (startedAt === null) return '不到 1 分钟';
    const durationMs = Math.max(0, now - startedAt);
    // 数字两侧留半角空格：恢复提示模板里的「只读了」紧贴本函数返回值。
    return durationMs < 60_000
      ? '不到 1 分钟'
      : ` ${Math.max(1, Math.floor(durationMs / 60_000))} 分钟`;
  }

  function fileFor(value, memberId) {
    if (isRecord(value)) {
      return str(value[memberId]);
    }
    if (typeof value === 'string' && value !== '') {
      return value.replaceAll('{memberId}', memberId).replaceAll('*', memberId);
    }
    return '';
  }

  /** 单次覆盖只交给注册表判断；不支持的成员照样启动，但参数一个都不加。 */
  function launchOverridesFor(config, memberId) {
    const requests = {};
    const model = str(config.model);
    const effort = str(config.effort);
    if (model !== '') {
      requests.model = model;
    }
    if (effort !== '') {
      requests.effort = effort;
    }
    if (Object.keys(requests).length === 0) {
      return {};
    }
    const resolved = registry()?.resolveLaunchWithOverrides(memberId, requests) ?? {};
    if (resolved.unsupported) {
      emitNotice('model_override', resolved.message);
      return {};
    }
    const configOverrides = isRecord(resolved['configOverrides'])
      ? resolved['configOverrides']
      : {};
    if (Object.keys(configOverrides).length > 0) {
      return { configOverrides: { ...configOverrides } };
    }
    return requests;
  }

  /** 出方案稿的会话只出方案不动手：成员登记了出稿模式就切过去，没登记的照常起（话里也写明只出方案）。 */
  function withDraftMode(overrides, config, memberId) {
    if (config.draft !== true) return overrides;
    const mode = registry()?.get?.(memberId)?.draftMode;
    if (typeof mode !== 'string' || mode === '') return overrides;
    const configOverrides = isRecord(overrides['configOverrides'])
      ? overrides['configOverrides']
      : {};
    return { ...overrides, configOverrides: { ...configOverrides, mode } };
  }

  function emitTaskBoard(op, payload) {
    ctx.emit(TASK_BOARD_COMMAND_EVENT, { ...payload, op });
  }

  function emitAcp(op, payload) {
    ctx.emit(ACP_COMMAND_EVENT, {
      ...payload,
      type: ACP_COMMAND_EVENT,
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op,
    });
  }

  /** 发话前打点的回帧监听：挂着的都记在这，回帧、超时或卸载时收掉。 */
  const checkpointWatches = new Set();

  function emitWorktree(op, payload) {
    ctx.emit(WORKTREES_COMMAND_EVENT, { ...payload, op });
  }

  /** 发话轮数按任务记：同一件活每发一次话就算一轮，退回重说、接着做都接着涨。 */
  const promptRounds = new Map();
  function nextPromptRound(taskId) {
    const round = (promptRounds.get(taskId) ?? 0) + 1;
    promptRounds.set(taskId, round);
    return round;
  }

  /** 同一个目录在 Windows 上可能大小写、斜杠写法不同，比之前先规范一下。 */
  function samePath(left, right) {
    if (left === '' || right === '') return false;
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /** 发话用的 cwd 是不是工作副本：按路径在 worktrees 存档里找那一行；原仓库、默认目录找不到，不打点。 */
  function worktreeRowForCwd(cwd) {
    if (cwd === '') return null;
    const store = ctx[WORKTREES_STORE_SERVICE];
    if (store === null || typeof store !== 'object') return null;
    try {
      if (typeof store.list === 'function') {
        const rows = store.list();
        if (Array.isArray(rows)) {
          return (
            rows.find((item) => isRecord(item) && samePath(str(item['worktreePath']), cwd)) ?? null
          );
        }
      }
      if (typeof store.getById === 'function') {
        const row = store.getById(cwd);
        if (isRecord(row)) return row;
      }
      if (typeof store.getByTask === 'function') {
        const row = store.getByTask(cwd);
        if (isRecord(row)) return row;
      }
    } catch {
      return null;
    }
    return null;
  }

  /** 检查点成没成要等 worktrees 回帧：挂一支一次性监听，失败帧到了发通知；超时没回帧就收掉。 */
  function watchCheckpointFailure(taskId, round) {
    let stop = null;
    let cancel = null;
    const settle = () => {
      cancel?.dispose?.();
      if (stop !== null) {
        checkpointWatches.delete(settle);
        stop();
        stop = null;
      }
    };
    stop = ctx.on(WORKTREES_STATE_EVENT, (payload) => {
      const state = isRecord(payload?.state) ? payload.state : {};
      if (state.op !== 'checkpoint') return;
      settle();
      const errors = Array.isArray(state.errors) ? state.errors : [];
      if (errors.length === 0) return;
      emitNotice(
        'checkpoint_failed',
        `「第 ${round} 轮开始前」恢复点没打上${taskId === '' ? '' : `（任务 ${taskId}）`}：${errors.join('；')}，这一轮照常发话`,
      );
    });
    checkpointWatches.add(settle);
    cancel = resources?.timer?.setTimeout?.(settle, CHECKPOINT_WATCH_TIMEOUT_MS);
  }

  /** 发话前给在工作副本里干活的成员打一个检查点；打不上不挡活，回帧说没打上再补一条通知。 */
  function checkpointBeforePrompt(config) {
    const taskId = str(config?.taskId);
    const row = worktreeRowForCwd(str(config?.cwd));
    if (taskId === '' || row === null) return;
    const worktreeTaskId = str(row['taskId']);
    if (worktreeTaskId === '') return;
    const round = nextPromptRound(taskId);
    emitWorktree('checkpoint', {
      taskId: worktreeTaskId,
      label: `第 ${round} 轮开始前`,
      memberId: str(config?.memberId),
    });
    watchCheckpointFailure(taskId, round);
  }

  /** 任务中心续聊前也打点：轮数和普通派活记在同一处，按任务接着涨。 */
  function promptCheckpoint(payload) {
    checkpointBeforePrompt({
      taskId: payload?.taskId,
      cwd: payload?.worktreePath,
      memberId: payload?.memberId,
    });
  }

  /** 在不在岗：命令里带了（外壳从界面派活时带上）就照命令，没带就照外壳交来的名额；都没有算在岗。 */
  function dutyOf(record) {
    if (isRecord(record?.['duty'])) return record['duty'];
    return state.memberQuota?.duty ?? {};
  }

  /** 这个成员此刻在不在休息：名额里给它设了休息时段、此刻落在里面，就给出休到几点；否则 null。 */
  function restingUntil(memberId, now = Date.now()) {
    const rule = state.memberQuota?.members?.[memberId]?.rest ?? null;
    if (rule === null) return null;
    const status = restStatusAt(rule, now);
    return status?.resting === true ? status.until : null;
  }

  /** 交给任务中心挑成员用的在岗表：休息中的成员也当不在岗，这一件先给别人或等它休完。 */
  function centerDuty() {
    const duty = { ...(state.memberQuota?.duty ?? {}) };
    for (const memberId of Object.keys(state.memberQuota?.members ?? {})) {
      if (restingUntil(memberId) !== null) duty[memberId] = false;
    }
    return duty;
  }

  function emitTimelineNotice(sessionId, memberId, messageText, detail) {
    if (sessionId === '' || sessionId === 'idle') return;
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId,
      groupId: groupRosters.has(sessionId) ? sessionId : undefined,
      memberId,
      role: 'concurrency',
      text: messageText,
      detail,
      at: Date.now(),
    });
  }

  /** 并发上限：先照外壳交来的派活配置，没写的照设置里的兜底（只有 Marvis 有），再没有就 2。 */
  function limitOf(memberId) {
    const configured = state.memberQuota?.members?.[memberId]?.limit;
    if (Number.isInteger(configured) && configured > 0) return configured;
    return concurrencyLimit(settings, memberId, 2);
  }

  /** 到上限就留排队并提示；提示里的数字来自设置，文案不写死 2。 */
  function tryDispatch(config, prompt) {
    const memberId = str(config.memberId, 'fake-member');
    const duty = dutyOf(config);
    if (duty[memberId] === false) {
      state.deferredDispatches.delete(config.taskId);
      emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活');
      return false;
    }
    // 休息时段里不派新活：先排着，每 30 秒那一拍会再试，休完就派出去。
    const restUntil = restingUntil(memberId);
    if (restUntil !== null) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['resting'] !== true) {
        config['resting'] = true;
        emitNotice('rest', restMessage(memberLabel(memberId), restUntil));
        emitTimelineNotice(
          config.sessionId,
          memberId,
          restBlockedMessage(memberLabel(memberId), restUntil),
          { kind: 'rest', memberId, until: restUntil },
        );
      }
      return false;
    }
    config['resting'] = false;
    if (quotaBlocked(memberId)) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['quotaBlocked'] !== true) {
        config['quotaBlocked'] = true;
        emitNotice(
          'quota_blocked',
          `${memberLabel(memberId)} 的额度有问题，这件先排队，恢复后自动派`,
        );
      }
      return false;
    }
    config['quotaBlocked'] = false;
    const limit = limitOf(memberId);
    if (countRunningSessions(state.runningSessions, memberId) >= limit) {
      state.deferredDispatches.set(config.taskId, { config, prompt });
      if (config['limited'] !== true) {
        config['limited'] = true;
        emitNotice('concurrency', concurrencyMessage(memberLabel(memberId), limit));
        emitTimelineNotice(
          config.sessionId,
          memberId,
          concurrencyBlockedMessage(memberLabel(memberId), limit),
          { kind: 'concurrency', memberId, limit },
        );
      }
      return false;
    }
    config['limited'] = false;
    state.deferredDispatches.delete(config.taskId);
    startAndPrompt(config, prompt);
    return true;
  }

  /** 一个会话关闭后，把这家被挡下的任务按原顺序补派出去。 */
  function drainDeferred(memberId) {
    if (stoppingForShutdown) return;
    for (const [taskId, deferred] of [...state.deferredDispatches]) {
      if (deferred.config.memberId !== memberId) {
        continue;
      }
      if (!tryDispatch(deferred.config, deferred.prompt)) {
        break;
      }
      state.deferredDispatches.delete(taskId);
    }
  }

  function mcpServersFor(payload) {
    const port = str(payload?.['basePort'], process.env['FENG_BASE_PORT'] ?? '');
    const token = str(payload?.['baseToken'], process.env['FENG_BASE_TOKEN'] ?? '');
    const role = str(payload?.['mcpRole']);
    const executor = role === 'executor';
    // 主会话（群里被设为主会话的成员）：拿完整的调度工具，身份交给任务中心认。
    const scheduler = role === 'scheduler';
    // 管家群里的风是管家：多给它读日志、跑体检、改设置（要你确认）这些修复工具，卡挂在这个会话里。
    const butler =
      payload?.['groupId'] === BUTLER_GROUP_ID && str(payload?.['memberId']) === 'feng';
    const servers = [
      {
        name: state.mcpServerName,
        command: process.execPath,
        args: [join(resources.pluginDir, 'mcp', 'server.mjs')],
        env: {
          FENG_BASE_PORT: port,
          FENG_BASE_TOKEN: token,
          // 任务中心派出去的会话只当辅助蜂群：工具只剩看任务卡、报卡住、报一声还在做。
          ...(executor || scheduler
            ? {
                FENG_TASK_ROLE: role,
                FENG_MEMBER_ID: str(payload?.['memberId']),
                FENG_SESSION_ID: str(payload?.['sessionId']),
              }
            : {}),
          ...(butler
            ? {
                FENG_BUTLER_TOOLS: '1',
                FENG_SESSION_ID: str(payload?.['sessionId']),
                FENG_CONVERSATION_ID: str(payload?.['conversationId']),
              }
            : {}),
        },
      },
    ];
    // 状态里亮出来的是主脑那一份；辅助蜂群那份只给它自己的会话，不盖掉主脑的。
    if (!executor && !scheduler) setMcpServers(state, servers);
    return servers;
  }

  /**
   * 用户给风选的模型（基座内存里的那份）：管家群里的风先用管家那一位，没选再用风这个成员的；
   * 都没选或取不到就是 null，风走默认。
   */
  function fengModelLaunch(role = 'feng') {
    try {
      const service = ctx[FENG_MODEL_LAUNCH_SERVICE];
      if (typeof service?.get !== 'function') return null;
      const own = service.get(role) ?? null;
      return own ?? (role === 'butler' ? (service.get('feng') ?? null) : null);
    } catch {
      return null;
    }
  }

  function startAndPrompt(config, prompt) {
    if (stoppingForShutdown) return;
    const servers = mcpServersFor(config);
    const memberId = str(config.memberId, 'fake-member');
    const logFile =
      fileFor(config.logFile, memberId) ||
      (typeof config.logFile === 'string' ? config.logFile : '');
    const pidFile =
      fileFor(config.pidFile, memberId) ||
      (typeof config.pidFile === 'string' ? config.pidFile : '');
    const members = registry();
    if (memberId === FENG_MEMBER_ID && members !== null) {
      const role = config.groupId === BUTLER_GROUP_ID ? 'butler' : 'feng';
      // 话和会话编号经 ACP 交给风，启动配置里只有它用哪个模型。
      registerFengMember(members, () => ({
        env: { ...fengModelEnv(fengModelLaunch(role)), ...fengMemoryEnv() },
      }));
    }
    // 发话前给在工作副本里干活的成员打检查点：标签记第几轮；打不上不挡活。
    checkpointBeforePrompt(config);
    emitAcp('start', {
      sessionId: config.sessionId,
      memberId,
      allowSubSessions: config.allowSubSessions === true,
      logFile,
      pidFile,
      mcpServers: servers,
      // 成员自己也挡并发（Marvis 插件），交给它同一个上限，两边不会一个放一个挡。
      limit: limitOf(memberId),
      ...(typeof config.cwd === 'string' && config.cwd !== '' ? { cwd: config.cwd } : {}),
      ...withDraftMode(launchOverridesFor(config, memberId), config, memberId),
    });
    noteSessionStarted(config);
    // 同一条成员会话只在头一件活带规则和记忆：后面接着在这条会话里做的，成员早读过，不再塞一遍。
    const firstText = sessionsGivenMemory.has(config.sessionId)
      ? null
      : firstMessageWithMemory(config, memberId, prompt);
    sessionsGivenMemory.add(config.sessionId);
    emitAcp('prompt', {
      sessionId: config.sessionId,
      memberId,
      text: prompt,
      ...(firstText === null ? {} : { firstText }),
    });
  }

  /** 这次运行里已经带过规则和记忆的成员会话（应用重启后，头一件活会再带一次）。 */
  const sessionsGivenMemory = new Set();

  /**
   * 记忆插件拼的新对话第一条（勾了「新对话带上规则」就带规则，再带群记忆、成员私有记忆）。
   * 装载顺序不按依赖排，运行时经 reflect 再取一次；记忆插件关着、取不到或什么都没带上，就是 null，照发原话。
   */
  /** 记忆插件给派活用的那份服务；记忆插件没装、没起来就是 undefined。 */
  function memoryComposeService() {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](MEMORY_COMPOSE_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[MEMORY_COMPOSE_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return service;
  }

  /**
   * 交给风这个成员的「我的」：里面的「技能」进它的技能索引，「MCP」里打开着的接给它。
   * 还没接上记忆文件夹、记忆插件没起来就什么都不带，风照旧只用自带的。
   */
  function fengMemoryEnv() {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['homeDir'] !== 'function') return {};
    let home;
    try {
      home = str(service['homeDir']());
    } catch {
      return {};
    }
    if (home === '') return {};
    return {
      [EXTRA_SKILL_DIRS_ENV]: join(home, MEMORY_SKILLS_DIR_NAME),
      [USER_MCP_DIR_ENV]: join(home, MEMORY_MCP_DIR_NAME),
    };
  }

  function firstMessageWithMemory(config, memberId, prompt) {
    const service = memoryComposeService();
    if (!isRecord(service) || typeof service['firstMessage'] !== 'function') return null;
    try {
      const text = service['firstMessage']({
        groupId: str(config.groupId),
        memberId,
        taskText: prompt,
      });
      return typeof text === 'string' && text !== '' ? text : null;
    } catch {
      return null;
    }
  }

  /**
   * 派活规则服务；规则插件和派活插件的装载顺序不按依赖排序，所以运行时经 reflect 再取一次。
   * 没有或不能用时返回 null，调用方照旧按请求里的成员和模型派活。
   */
  function dispatchRulesService() {
    let service = undefined;
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        service = reflect['get'](DISPATCH_RULES_SERVICE);
      } catch {
        service = undefined;
      }
    }
    if (service === undefined) {
      try {
        service = ctx[DISPATCH_RULES_SERVICE];
      } catch {
        service = undefined;
      }
    }
    return isRecord(service) && typeof service['plan'] === 'function' ? service : null;
  }

  /** 在跑数按成员数：已关闭或空闲的会话不算占名额。 */
  function runningCountsByMember() {
    const counts = {};
    for (const session of state.runningSessions) {
      if (!isRecord(session)) {
        continue;
      }
      const status = str(session['status']);
      if (status === 'closed' || status === 'idle') {
        continue;
      }
      const memberId = str(session['memberId'], 'fake-member');
      counts[memberId] = (counts[memberId] ?? 0) + 1;
    }
    return counts;
  }

  /** 把请求原样交给派活规则算方案；算不出来返回 null，由调用方回退到旧行为并提示。 */
  function planOf(record, text) {
    const service = dispatchRulesService();
    if (service === null) {
      emitNotice('dispatch_rules_missing', '派活规则服务不可用，这次照旧按请求里的成员和模型派活');
      return null;
    }
    let result;
    try {
      result = service['plan'](
        {
          text,
          tags: Array.isArray(record['tags']) ? record['tags'] : [],
          memberId: str(record['memberId']),
          model: str(record['model']),
          effort: str(record['effort']),
          duty: dutyOf(record),
        },
        runningCountsByMember(),
      );
    } catch (error) {
      emitNotice(
        'dispatch_rules_missing',
        `派活规则服务算方案时出错，这次照旧派活：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    if (!isRecord(result)) {
      emitNotice('dispatch_rules_missing', '派活规则服务没有给出方案，这次照旧派活');
      return null;
    }
    return {
      memberId: str(result['memberId']),
      model: str(result['model']),
      effort: str(result['effort']),
      allowSubSessions: result['allowSameVendorSubSessions'] === true,
      queued: result['queued'] === true,
      ruleId: str(result['ruleId']),
      reasons: Array.isArray(result['reasons'])
        ? result['reasons'].filter((item) => typeof item === 'string' && item !== '')
        : [],
    };
  }

  function reasonTextOf(plan) {
    return plan.reasons.join('；');
  }

  async function dispatchTask(payload) {
    if (stoppingForShutdown) return;
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId'], `task-${Date.now()}`);
    const sessionId = str(record['sessionId'], `m9-${taskId}`);
    const text = str(record['text']);
    const rulePlan = planOf(record, text);
    const requestedMemberId = str(record['memberId']);
    const ruleMemberId = rulePlan === null ? '' : rulePlan.memberId;
    let failureReason = '';
    if (rulePlan !== null && ruleMemberId === '') {
      failureReason = `派活规则没有定下成员：${reasonTextOf(rulePlan)}`;
    } else if (
      requestedMemberId !== '' &&
      rulePlan !== null &&
      ruleMemberId !== requestedMemberId
    ) {
      failureReason = `点名成员 ${requestedMemberId} 不能被派活规则改派给 ${ruleMemberId}`;
    }
    if (failureReason !== '') {
      recordDispatchFailure(state, {
        taskId,
        memberId: requestedMemberId,
        ruleId: rulePlan?.ruleId ?? '',
        reasons: rulePlan?.reasons ?? [],
      });
      emitTaskBoard('queue', {
        taskId,
        title: str(record['title'], '未命名任务'),
        groupId: str(record['groupId'], 'unknown'),
        memberIds: requestedMemberId === '' ? [] : [requestedMemberId],
        sessionIds: [sessionId],
        text,
        createdAt: Date.now(),
        status: 'failed',
        failureReason,
      });
      // 没派成也在任务中心记一件再作废：看得见「这件派过、没派出去、为什么」。
      const failedMirror = publishToCenter(record, taskId, sessionId, requestedMemberId);
      if (failedMirror !== null) {
        centerMirror.delete(sessionId);
        centerOf()?.['cancel']?.(SCHEDULER_ACTOR, {
          taskId: failedMirror.taskId,
          reason: failureReason,
          fromDispatch: true,
        });
      }
      emitNotice('dispatch_rules_blocked', failureReason);
      emitState();
      return;
    }
    const plannedMemberId =
      requestedMemberId !== ''
        ? requestedMemberId
        : rulePlan === null
          ? 'fake-member'
          : ruleMemberId;
    const plannedModel = rulePlan === null ? record['model'] : str(rulePlan.model) || undefined;
    const plannedEffort = rulePlan === null ? record['effort'] : str(rulePlan.effort) || undefined;
    const plannedAllowSubSessions =
      requestedMemberId === '' && rulePlan !== null && rulePlan.allowSubSessions === true;
    const worktreeCwd = worktreeCwdOf(record['worktree']);
    if (!worktreeCwd.ok) {
      emitNotice('worktree_missing', worktreeCwd.message);
      emitState();
      return;
    }
    const decisionInput = record['decision'];
    const decisionRecord = isRecord(decisionInput) ? decisionInput : null;
    const decisionId =
      decisionRecord === null ? '' : str(decisionRecord['decisionId'], `gate-${taskId}`);
    const tone = await checkToneCard(text, {
      scriptPath: state.toneCheck.scriptPath,
      ...(toneDeps === null ? {} : { deps: toneDeps }),
    });
    state.toneCheck.lastProblem = tone.problems.join('；');
    if (!tone.ok) {
      emitNotice('tone_blocked', `派活被口吻检查挡下：${state.toneCheck.lastProblem}`);
      emitState();
      return;
    }
    if (decisionInput !== undefined) {
      const checked = validateDecision(decisionInput);
      if (!checked.ok) {
        recordDecisionRejection(state, checked.error);
        emitNotice('decision_invalid', checked.error);
        emitState();
        return;
      }
      state.pendingDispatches.set(taskId, {
        taskId,
        sessionId,
        memberId: plannedMemberId,
        logFile: record['logFile'],
        pidFile: record['pidFile'],
        pid: record['pid'],
        model: plannedModel,
        effort: plannedEffort,
        allowSubSessions: plannedAllowSubSessions,
        title: str(record['title'], '未命名任务'),
        text,
        cwd: worktreeCwd.cwd,
        basePort: record['basePort'],
        baseToken: record['baseToken'],
        decisionId,
        waitingDecision: true,
      });
    }
    emitTaskBoard('queue', {
      taskId,
      title: str(record['title'], '未命名任务'),
      groupId: str(record['groupId'], 'unknown'),
      memberIds: Array.isArray(record['memberIds']) ? record['memberIds'] : [],
      sessionIds: [sessionId],
      text,
      createdAt: Date.now(),
    });
    // 旧队列照发，同时也往任务中心记一件，成员做完或失败时它跟着变。
    const centerMirrorOfTask = publishToCenter(record, taskId, sessionId, plannedMemberId);
    if (centerMirrorOfTask !== null) markCenterDoing(centerMirrorOfTask);
    emitTaskBoard('staticContext', { taskId, sessionId });
    emitTaskBoard('dynamicContext', { taskId, sessionId, text: `派活前取动态层：${taskId}` });
    if (decisionInput !== undefined) {
      emitTaskBoard('decision', {
        taskId,
        decisionId,
        ...decisionRecord,
      });
      emitNotice('decision_invalid', `任务 ${taskId} 的决策门未决，任务保持阻塞`);
      emitState();
      return;
    }
    const config = {
      taskId,
      sessionId,
      memberId: plannedMemberId,
      duty: record['duty'],
      logFile: record['logFile'],
      pidFile: record['pidFile'],
      pid: record['pid'],
      model: plannedModel,
      effort: plannedEffort,
      allowSubSessions: plannedAllowSubSessions,
      cwd: worktreeCwd.cwd,
      basePort: record['basePort'],
      baseToken: record['baseToken'],
    };
    const prompt = `【任务卡】${str(record['title'], '未命名任务')}\n${text}`;
    if (rulePlan !== null) {
      const dispatchRecord = recordDispatchPlan(state, {
        taskId,
        memberId: config.memberId,
        model: str(config.model),
        effort: str(config.effort),
        ruleId: rulePlan.ruleId,
        queued: rulePlan.queued,
        reasons: rulePlan.reasons,
      });
      // 原样留下派活方会话编号，下一轮成员交回时通知它用；这轮不发通知。
      if (typeof record['requesterConversationId'] === 'string') {
        dispatchRecord['requesterConversationId'] = record['requesterConversationId'];
      }
    }
    if (rulePlan !== null && rulePlan.queued) {
      state.deferredDispatches.set(taskId, { config, prompt });
      emitNotice(
        'dispatch_rules_queued',
        `派活规则判定排队，这次先不派：${reasonTextOf(rulePlan)}`,
      );
      emitState();
      return;
    }
    tryDispatch(config, prompt);
    emitState();
  }

  async function dualDispatch(payload) {
    if (stoppingForShutdown) return;
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId'], `dual-${Date.now()}`);
    const requested = Array.isArray(record['memberIds'])
      ? record['memberIds'].filter((item) => typeof item === 'string' && item !== '')
      : [];
    const memberIds = [...new Set(requested)];
    const duty = dutyOf(record);
    if (memberIds.some((memberId) => duty[memberId] === false)) {
      emitNotice('duty_blocked', '双方案需要两个在岗成员，这次没有派活');
      emitState();
      return;
    }
    const repoPath = str(record['repoPath']);
    if (memberIds.length !== 2 || repoPath === '') {
      emitNotice(
        'decision_invalid',
        '同时对比两套方案需要选两位不同的群成员，并指定一个文件夹位置',
      );
      emitState();
      return;
    }
    const title = str(record['title'], '未命名任务');
    const text = str(record['text']);
    const targetBranch = str(record['targetBranch'], 'main');
    const decisionId = str(record['decisionId'], `dual-gate-${taskId}`);
    const childTaskIds = memberIds.map((memberId) => `${taskId}-${memberId}`);
    state.dualPlans.set(taskId, {
      taskId,
      decisionId,
      memberIds,
      childTaskIds,
      title,
      text,
      targetBranch,
      diffs: new Map(),
    });
    emitTaskBoard('queue', {
      taskId,
      title,
      groupId: str(record['groupId'], 'unknown'),
      memberIds,
      sessionIds: memberIds.map((memberId) => `dual-${taskId}-${memberId}`),
      text,
      createdAt: Date.now(),
    });
    for (let index = 0; index < memberIds.length; index += 1) {
      const memberId = memberIds[index];
      const childTaskId = childTaskIds[index];
      emitWorktree('create', {
        taskId: childTaskId,
        repoPath,
        targetBranch,
        memberId,
      });
      tryDispatch(
        {
          taskId: childTaskId,
          sessionId: `dual-${taskId}-${memberId}`,
          memberId,
          duty,
          logFile: record['logFile'],
          pidFile: record['pidFile'],
          pid: record['pid'],
          model: record['model'],
          effort: record['effort'],
          basePort: record['basePort'],
          baseToken: record['baseToken'],
        },
        `【双方案】${title}\n${text}\n请按 ${memberLabel(memberId)} 的思路做一版。`,
      );
    }
    emitState();
  }

  function compareDualPlans(payload) {
    const record = isRecord(payload) ? payload : {};
    const taskId = str(record['taskId']);
    const plan = state.dualPlans.get(taskId);
    if (plan === undefined) {
      emitNotice('decision_invalid', `找不到双方案任务：${taskId}`);
      emitState();
      return;
    }
    plan['targetBranch'] = str(record['targetBranch'], plan['targetBranch']);
    for (const childTaskId of plan['childTaskIds']) {
      emitWorktree('diff', { taskId: childTaskId, targetBranch: plan['targetBranch'] });
    }
    emitState();
  }

  function runOperation(payload) {
    const record = isRecord(payload) ? payload : {};
    const command = str(record['command']);
    const paths = Array.isArray(record['paths']) ? record['paths'] : [];
    // 不信调用方自报 kind：命令与管道过滤都只放行穷举出的只读子集，拿不准一律按写处理。
    const kind = isReadOnlyCommand(command, paths, record['kind']) ? 'read' : 'write';
    if (kind === 'write' && state.readOnly) {
      const approvalId = `ap-m9-${state.seq + 1}`;
      const approvalTaskId = `${str(record['taskId'], 'task-readonly')}-${approvalId}`;
      ctx.emit(APPROVAL_COMMAND_EVENT, {
        op: 'enqueue',
        sessionId: str(record['sessionId'], 'm9-readonly'),
        taskId: approvalTaskId,
        approvalId,
        source: 'dispatch',
        category: 'write',
        command,
        paths: Array.isArray(record['paths']) ? record['paths'] : [],
        workCopy: str(record['workCopy'], 'C:\\work\\copy'),
        reversible: false,
        readOnly: true,
        why: '禁止改文件时，写操作一件件给你批',
        ifNot: '不批准，这一步就不会执行',
        alternative: '先允许改文件，或改成只看不改的操作',
      });
      recordOperation(state, { kind, command, allowed: false, approvalId });
    } else {
      recordOperation(state, { kind, command, allowed: true, approvalId: '' });
    }
    emitState();
  }

  function resolveDualPlan(record) {
    const decisionId = str(record['decisionId']);
    const optionId = str(record['optionId']);
    let plan = null;
    for (const candidate of state.dualPlans.values()) {
      if (candidate['decisionId'] === decisionId) {
        plan = candidate;
        break;
      }
    }
    if (plan === null) {
      return;
    }
    state.dualPlans.delete(plan['taskId']);
    const selected = plan['memberIds'].includes(optionId) ? optionId : '';
    if (selected === '') {
      emitNotice('decision_invalid', '两套方案都没选中，工作副本里的内容原样保留');
      return;
    }
    for (const memberId of plan['memberIds']) {
      const childTaskId = `${plan['taskId']}-${memberId}`;
      emitWorktree(memberId === selected ? 'merge' : 'discard', {
        taskId: childTaskId,
        targetBranch: plan['targetBranch'],
      });
    }
    const discarded = plan['memberIds'].find((memberId) => memberId !== selected) ?? '';
    emitNotice('plan_merged', `已并回 ${memberLabel(selected)} 的方案`);
    emitNotice('plan_discarded', `已放弃 ${memberLabel(discarded)} 的方案，并清理了它的工作副本`);
  }

  /** 群消息先过点名解析；同一句去掉点名后的正文发给解析出来的每个成员。 */
  async function groupMessage(payload) {
    const record = isRecord(payload) ? payload : {};
    const groupId = str(record['groupId']);
    const text = str(record['text']);
    const members = Array.isArray(record['members'])
      ? record['members']
      : (groupRosters.get(groupId) ?? []);
    const parsed = resolveMentions(text, members);
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: str(record['sessionId'], 'idle'),
      groupId,
      text: parsed.text,
      memberId: str(record['memberId'], 'main-brain'),
      at: Date.now(),
    });
    const baseSessionId = str(record['sessionId'], `m18-${groupId || 'group'}`);
    const duty = dutyOf(record);
    const onDutyIds = parsed.memberIds.filter((memberId) => duty[memberId] !== false);
    if (onDutyIds.length < parsed.memberIds.length) {
      emitNotice('duty_blocked', '点名的成员不在岗，这次没有派活给他');
    }
    for (const [index, memberId] of onDutyIds.entries()) {
      const sessionId =
        baseSessionId.includes('{memberId}') || baseSessionId.includes('*')
          ? baseSessionId.replaceAll('{memberId}', memberId).replaceAll('*', memberId)
          : `${baseSessionId}-${memberId}`;
      tryDispatch(
        {
          taskId: `m18-${groupId || 'group'}-${Date.now()}-${index}-${memberId}`,
          sessionId,
          memberId,
          groupId,
          conversationId: baseSessionId,
          duty,
          logFile: record['logFile'],
          pidFile: record['pidFile'],
          model: record['model'],
          effort: record['effort'],
          basePort: record['basePort'],
          baseToken: record['baseToken'],
        },
        parsed.text,
      );
    }
  }

  async function handleCommand(payload) {
    const record = isRecord(payload) ? payload : {};
    const op = str(record['op']);

    if (op.startsWith('schedule-')) {
      await handleScheduleCommand(op, record);
      return;
    }

    if (op === 'state' || op === 'summary') {
      // 只读快照；带 taskId 时顺手问一次任务清单，供 MCP query_task 走同一条壳侧白名单。
      if (typeof record['taskId'] === 'string' && record['taskId'] !== '') {
        emitTaskBoard('state', { taskId: record['taskId'] });
      }
    } else if (op === 'configure') {
      setToneScript(state, record['toneCheckScript']);
    } else if (op === 'queue') {
      emitTaskBoard('queue', record);
    } else if (op === 'decision') {
      const checked = validateDecision(record);
      if (!checked.ok) {
        recordDecisionRejection(state, checked.error);
        emitNotice('decision_invalid', checked.error);
      } else {
        emitTaskBoard('decision', record);
      }
    } else if (op === 'resolveDecision') {
      for (const [taskId, config] of [...state.pendingDispatches]) {
        if (config['decisionId'] === record['decisionId']) {
          state.pendingDispatches.set(taskId, { ...config, waitingDecision: false });
        }
      }
      resolveDualPlan(record);
      emitTaskBoard('resolve', record);
    } else if (op === 'dispatch') {
      await dispatchTask(record);
      return;
    } else if (op === 'dualDispatch') {
      await dualDispatch(record);
      return;
    } else if (op === 'compareDualPlans') {
      compareDualPlans(record);
      return;
    } else if (op === 'handoff') {
      const taskId = str(record['taskId']);
      state.pendingHandoffs.set(taskId, {
        taskId,
        sessionId: str(record['sessionId'], `m9-handoff-${taskId}`),
        memberId: str(record['memberId'], 'fake-member'),
        logFile: record['logFile'],
        pidFile: record['pidFile'],
        title: str(record['title'], '接着上一位做'),
        basePort: record['basePort'],
        baseToken: record['baseToken'],
      });
      emitTaskBoard('handoff', { taskId, memberId: str(record['memberId'], 'fake-member') });
    } else if (op === 'pause') {
      beginPause(state);
      emitAcp('pause-all');
    } else if (op === 'resume') {
      // 恢复提示由 driver 的 acp/pause 事件生成，那里带的是真杀掉的轮数。
      emitAcp('resume-all');
    } else if (op === 'setReadOnly') {
      const enabled = record['value'] === true;
      emitAcp('set-read-only', { value: enabled });
      if (!enabled) {
        ctx.emit(APPROVAL_COMMAND_EVENT, { op: 'mark-read-only-exited' });
      }
    } else if (op === 'operation') {
      runOperation(record);
      return;
    } else if (op === 'groupMessage') {
      await groupMessage(record);
    } else if (op === 'mcpConfig') {
      mcpServersFor(record);
    } else if (op === 'selfRelease') {
      // 「关于与更新」里点「再出一次」：用上次那份源码再出；正在出就不动。
      selfRelease.retry();
    } else if (op === 'memberQuota') {
      // 外壳交来的名额：上限可能调高了、休息可能取消了，排着的活马上按新的再试一遍。
      state.memberQuota = parseDispatchQuota(record['quota']);
      for (const memberId of new Set(
        [...state.deferredDispatches.values()].map((item) => item.config.memberId),
      )) {
        drainDeferred(memberId);
      }
    } else {
      return;
    }
    emitState();
  }

  const startupService = scheduleService();
  let storedSchedules = [];
  if (startupService === null || typeof startupService.list !== 'function') {
    emitNotice('schedule_storage', '调度存档服务不可用，已按空表启动；调度指令暂不可用');
  } else {
    try {
      const listed = await startupService.list();
      if (Array.isArray(listed)) {
        storedSchedules = listed;
      } else {
        emitNotice('schedule_storage', '调度存档服务返回的数据不对，已按空表启动');
      }
    } catch (error) {
      emitNotice(
        'schedule_storage',
        `调度存档读取失败，已按空表启动：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  scheduleTable = createScheduleTable({ initial: storedSchedules });
  for (const skipped of scheduleTable.skipped) {
    emitNotice('schedule_skipped', `调度存档条目「${skipped.id}」已跳过：${skipped.reason}`);
  }
  // 补跑不在这里跑：此时任务清单插件还没订阅，补跑派出去的活会被丢掉（M19 用例二的根因）。
  // 改为等任务清单回第一帧状态再跑，见 startStartupCatchUp。
  // 走基座登记的定时器，卸载时由基座收回，泄漏检查也数得到。
  const startupCatchUpFallback = resources.timer?.setTimeout?.(
    () => startStartupCatchUp(),
    BOARD_ACK_TIMEOUT_MS,
  );
  // 任务中心：有能领的活、成员有空位就替它领一件起会话，说完交上去等调度验收。
  // 上次风在出新版时被关掉的，接上来标成没出成，「关于与更新」里能再出一次。
  if (pluginDataDir !== '' && typeof ctx?.fs === 'function') void selfRelease.restore();
  centerDispatcher = wireCenterDispatcher({
    ctx,
    resources,
    startAndPrompt,
    emitAcp,
    emitWorktree,
    promptCheckpoint,
    // 改动并回去了：并回的是 Feng 的源码就排队出新版。
    onMerged: (task, repo) => {
      selfRelease.request(repo, task.id).catch((error) => {
        emitNotice(
          'self_release_failed',
          `新版没排上：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
    dispatchRulesService,
    runningCountsByMember,
    limitOf,
    duty: centerDuty,
    resting: (memberId) => restingUntil(memberId) !== null,
    labelOf: memberLabel,
    paused: () => state.paused,
    log: (message) =>
      ctx.emit('plugin/log', { type: 'plugin/log', pluginId: 'dispatch', level: 'info', message }),
  });
  // 启动时排队的重派：调度器接好了，补记会话表，再按待派队列起会话。
  for (const [queuedTaskId, { nextTask, sessionId, memberId }] of startupRedispatchSessions) {
    rememberCenterSession(nextTask, sessionId, queuedTaskId, memberId);
  }
  startupRedispatchSessions.clear();
  for (const memberId of new Set(
    [...state.deferredDispatches.values()].map((item) => item.config.memberId),
  )) {
    drainDeferred(memberId);
  }
  const runCenter = (job) => {
    if (stoppingForShutdown) return;
    void Promise.resolve()
      .then(job)
      .catch((error) => {
        emitNotice(
          'task_center',
          `任务中心派活出错：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };
  // 另外两件照旧每 30 秒：按成员清欠着的派活、任务中心领活。定时派活不搭这班车，见 armScheduleTick。
  const timer = resources.timer?.setInterval(() => {
    if (stoppingForShutdown) return;
    for (const memberId of new Set(
      [...state.deferredDispatches.values()].map((item) => item.config.memberId),
    )) {
      drainDeferred(memberId);
    }
    syncCenterMirrors();
    runCenter(() => centerDispatcher.tick());
  }, 30_000);
  // 定时派活单独走递归 setTimeout，同样走基座登记、卸载收回；装载完先排第一拍。
  rescheduleScheduleTick();
  ctx.effect(() => {
    const stopShutdownPrepare = ctx.on(SHUTDOWN_PREPARE_EVENT, beginShutdownPrepare);
    liveShutdownPrepareHandlers.add(beginShutdownPrepare);
    const stopCommand = ctx.on(DISPATCH_COMMAND_EVENT, (payload) => {
      void handleCommand(payload).catch((error) => {
        emitNotice('tone_blocked', error instanceof Error ? error.message : String(error));
        emitState();
      });
    });
    const stopReadOnlyExited = ctx.on(APPROVAL_READ_ONLY_EXITED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const remaining = typeof record['remaining'] === 'number' ? record['remaining'] : 0;
      const duration = durationText(readOnlyStartedAt);
      const arrived = readOnlyDetails.length;
      // 数是 0 的那半句不写：先落时长，再按有数的分句补，计数为 0 的半句整句省去。
      let message = `已允许改文件，之前禁止了${duration}`;
      if (arrived > 0) {
        message += `。期间来了 ${arrived} 件事`;
      }
      if (remaining > 0) {
        message += `，还有 ${remaining} 条在等你批`;
      }
      message += '。';
      emitNotice('read_only', message, readOnlyDetails);
      readOnlyStartedAt = null;
      readOnlyDetails = [];
      seenReadOnlyCards.clear();
    });
    const stopApprovals = ctx.on(APPROVAL_STATE_EVENT, (payload) => {
      if (!state.readOnly || readOnlyStartedAt === null) return;
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      const queue = Array.isArray(view['queue']) ? view['queue'] : [];
      for (const item of queue) {
        if (!isRecord(item) || item['readOnly'] !== true) continue;
        const id = str(item['approvalId'], str(item['id']));
        if (id === '' || seenReadOnlyCards.has(id)) continue;
        seenReadOnlyCards.add(id);
        const command = str(item['command']).split(/\r?\n/)[0]?.trim() ?? '';
        readOnlyDetails.push(
          command === '' ? `待批：${str(item['taskId'], id)}` : command.slice(0, 160),
        );
      }
    });
    const stopReadOnly = ctx.on(ACP_READ_ONLY_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const enabled = record['enabled'] === true;
      const pending = record['pending'] === true;
      const stoppedMembers = Array.isArray(record['stoppedMembers'])
        ? record['stoppedMembers'].filter((member) => typeof member === 'string')
        : [];
      const snapshot = JSON.stringify([enabled, stoppedMembers]);
      const wasReadOnly = state.readOnly;
      if (enabled && !wasReadOnly) {
        readOnlyStartedAt = Date.now();
        readOnlyDetails = [];
        seenReadOnlyCards.clear();
      }
      setReadOnly(state, enabled);
      if (!enabled && wasReadOnly) readOnlyStartedAt = null;
      state.readOnlyPending = pending;
      state.readOnlyStoppedMembers = stoppedMembers;
      if (pending) {
        emitNotice('read_only', '已排队，恢复后生效');
      } else if (record['announce'] !== false && enabled && snapshot !== lastReadOnlySnapshot) {
        const stopped = stoppedMembers.join('、');
        emitNotice(
          'read_only',
          stopped === '' ? '已禁止改文件' : `已禁止改文件；这几个成员没法禁止，已停：${stopped}`,
        );
      }
      if (!pending && (record['announce'] !== false || !enabled)) {
        lastReadOnlySnapshot = snapshot;
      }
      const modeFailures = Array.isArray(record['modeFailures'])
        ? record['modeFailures'].filter((member) => typeof member === 'string')
        : [];
      if (!enabled && modeFailures.length > 0) {
        emitNotice('read_only', `允许改文件后没能恢复原来的模式：${modeFailures.join('、')}`);
      }
      emitState();
    });
    const stopPause = ctx.on(ACP_PAUSE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const wasPaused = state.paused;
      const nextPaused = record['paused'] === true;
      state.pauseStoppedRounds =
        typeof record['stoppedRounds'] === 'number'
          ? record['stoppedRounds']
          : state.pauseStoppedRounds;
      state.pauseBlockedPrompts =
        typeof record['blockedPrompts'] === 'number'
          ? record['blockedPrompts']
          : state.pauseBlockedPrompts;
      if (wasPaused && !nextPaused) {
        const stoppedMembers = Array.isArray(record['stoppedMembers'])
          ? record['stoppedMembers'].filter((member) => typeof member === 'string')
          : [];
        const details = Array.isArray(record['details'])
          ? record['details'].filter((item) => typeof item === 'string')
          : [];
        for (const taskId of state.queuedTasks) {
          details.push(`排队任务：${queuedTaskTitles.get(taskId) ?? '这件排队的活'}`);
        }
        const ended = endPause(state, Date.now(), { stoppedMembers, details });
        emitNotice('resumed', ended.message, ended.details);
      } else {
        state.paused = nextPaused;
        state.pauseStartedAt =
          typeof record['startedAt'] === 'number' ? record['startedAt'] : state.pauseStartedAt;
      }
      emitState();
    });
    const stopAcpState = ctx.on(ACP_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const status = record['status'];
      const session = {
        sessionId: str(record['sessionId']),
        memberId: str(record['memberId'], 'fake-member'),
        status: status === 'closed' || status === 'idle' ? status : 'running',
      };
      upsertRunningSession(state, session);
      if (session.status === 'closed') {
        noteSessionEnded(session.sessionId, payload);
        drainDeferred(session.memberId);
        // 会话关闭即没有再做的一轮：还有派活镜像就按失败作废（完成的那件上面已删镜像，这里不重复动）。
        followCenterMirror(
          { sessionId: session.sessionId, title: '', body: '会话已关闭，没交回结果' },
          true,
        );
      }
      if (session.status === 'running') {
        centerDispatcher.onAlive(session.sessionId);
      } else {
        // 有会话停下或关了，空出位置：看看任务中心有没有能派的。
        runCenter(() => centerDispatcher.tick());
      }
      if (!state.paused) {
        emitState();
      }
    });
    const stopGroups = ctx.on(GROUPS_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      if (!Array.isArray(view['groups'])) {
        return;
      }
      for (const group of view['groups']) {
        if (!isRecord(group) || str(group['id']) === '') {
          continue;
        }
        const roster = Array.isArray(group['roster'])
          ? group['roster']
          : Array.isArray(group['members'])
            ? group['members']
            : [];
        groupRosters.set(str(group['id']), normalizeGroupMembers(roster));
      }
    });
    const stopHealth = ctx.on(HEALTH_REPORT_EVENT, applyHealthReport);
    const stopBoard = ctx.on(TASK_BOARD_STATE_EVENT, (payload) => {
      // 任务清单第一次回状态说明它已经订阅好了，这时才补跑，补跑事件不会再丢。
      startStartupCatchUp();
      const record = isRecord(payload) ? payload : {};
      // ACK 必须来自任务清单自身：派活状态里也有完整的 schedules/tasks 快照，
      // 拿它当回帧会让派出去却没进任务清单的任务被当成已接收。
      if (str(record['pluginId']) !== 'task-board') {
        return;
      }
      const board = isRecord(record['state']) ? record['state'] : {};
      if (isRecord(board['center'])) {
        handleHungEvents(board['center']);
        runCenter(() => centerDispatcher.onCenterChanged());
        // 风重启后第一次拿到任务中心状态：把对不上会话的在做任务放回队里，只做一次。
        if (!orphanRequeueStarted) {
          orphanRequeueStarted = true;
          requeueOrphanedCenterTasks();
        }
      }
      const tasks = Array.isArray(board['tasks']) ? board['tasks'] : [];
      for (const task of tasks) {
        if (isRecord(task) && str(task['id']) !== '') {
          queuedTaskTitles.set(str(task['id']), str(task['title'], str(task['id'])));
        }
      }
      setQueuedTasks(state, tasks);
      if (settleBoardAcks(tasks).recorded) {
        void saveSchedules(scheduleService());
      }
      for (const [taskId, config] of [...state.pendingDispatches]) {
        const task = tasks.find((item) => isRecord(item) && item['id'] === taskId);
        if (!isRecord(task) || task['status'] !== 'queued' || config['waitingDecision'] === true) {
          continue;
        }
        state.pendingDispatches.delete(taskId);
        if (!state.paused) {
          tryDispatch(config, `【任务卡】${config.title}\n${config.text}`);
        }
      }
    });
    const stopWorktrees = ctx.on(WORKTREES_STATE_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const view = isRecord(record['state']) ? record['state'] : {};
      if (
        str(view['op']) !== 'diff' ||
        (Array.isArray(view['errors']) && view['errors'].length > 0)
      ) {
        return;
      }
      const merge = isRecord(view['merge']) ? view['merge'] : null;
      if (merge === null) {
        return;
      }
      const childTaskId = str(merge['taskId']);
      let plan = null;
      for (const candidate of state.dualPlans.values()) {
        if (candidate['childTaskIds'].includes(childTaskId)) {
          plan = candidate;
          break;
        }
      }
      if (plan === null || plan['decisionId'] === '') {
        return;
      }
      plan['diffs'].set(childTaskId, {
        stat: str(merge['stat']),
        files: Array.isArray(merge['files'])
          ? merge['files'].filter((item) => typeof item === 'string')
          : [],
      });
      if (plan['diffs'].size !== plan['memberIds'].length) {
        return;
      }
      const options = buildDualPlanOptions({
        memberIds: plan['memberIds'],
        diffs: Object.fromEntries(
          plan['childTaskIds'].map((id, index) => [
            plan['memberIds'][index],
            plan['diffs'].get(id),
          ]),
        ),
        labelOf: memberLabel,
      });
      emitTaskBoard('decision', {
        taskId: plan['taskId'],
        decisionId: plan['decisionId'],
        options,
      });
      emitNotice('plan_merged', '双方案并排放好，等用户选一份');
      emitState();
    });
    const stopHandoff = ctx.on(TASK_BOARD_HANDOFF_EVENT, (payload) => {
      const event = isRecord(payload) ? payload : {};
      const taskId = str(event['taskId']);
      const config = state.pendingHandoffs.get(taskId);
      if (config === undefined) {
        return;
      }
      state.pendingHandoffs.delete(taskId);
      const memberId = str(event['memberId'], config.memberId);
      const recap = str(event['recap']);
      // S28：接手提示先落进会话（在成员回话之前），界面照它画提示和提要；
      // 提要原文只有这里和任务清单有，不让界面自己再编一份摘要。
      ctx.emit(GROUPS_COMMAND_EVENT, {
        op: 'handoff',
        sessionId: config.sessionId,
        memberId,
        text: recap,
        taskTitle: str(event['taskTitle'], config.title),
        detail: {
          taskId,
          taskTitle: str(event['taskTitle'], config.title),
          previousMemberId: str(event['previousMemberId']),
          previousSessionId: str(event['previousSessionId']),
          recap,
        },
        at: Date.now(),
      });
      startAndPrompt({ ...config, memberId }, `${recap}\n请接着做：${config.title}`);
    });

    const stopMemberUpdate = ctx.on('member/update', (payload) => {
      centerDispatcher.onUpdate(payload);
    });
    const stopMemberAttention = ctx.on('member/attention', (payload) => {
      const attention = isRecord(payload) ? payload : {};
      const attentionSessionId = str(attention['sessionId']);
      if (attentionSessionId !== '' && str(attention['reason']) !== 'completed') {
        const text =
          [str(attention['title']), str(attention['body'])]
            .filter((item) => item !== '')
            .join('：') || str(attention['reason']);
        if (text !== '') sessionErrors.set(attentionSessionId, text);
      }
      followCenterMirror(payload);
      runCenter(() => centerDispatcher.onAttention(payload));
    });

    return () => {
      stopShutdownPrepare?.();
      liveShutdownPrepareHandlers.delete(beginShutdownPrepare);
      // 卸载后不再排下一次：挂起的这支当场收回，回掉里再进来也直接返回。
      scheduleTicksStopped = true;
      scheduleTickHandle?.dispose();
      startupCatchUpFallback?.dispose();
      // 发话前打点的回帧监听还在等的，卸载时一并收掉。
      for (const settle of [...checkpointWatches]) settle();
      stopMemberUpdate?.();
      stopMemberAttention?.();
      stopCommand?.();
      stopReadOnlyExited?.();
      stopApprovals?.();
      stopReadOnly?.();
      stopPause?.();
      stopAcpState?.();
      stopGroups?.();
      stopHealth?.();
      stopBoard?.();
      stopWorktrees?.();
      stopHandoff?.();
      timer?.dispose();
      stopService?.();
    };
  }, 'dispatch:events');

  // 对外提供主会话用的任务中心 MCP 配置；端口、令牌、脚本路径都留在本插件里。
  const stopService =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('service', {
          schedulerMcpServers(payload) {
            return mcpServersFor({ ...(isRecord(payload) ? payload : {}), mcpRole: 'scheduler' });
          },
        })
      : null;

  emitState();
  return undefined;
}
