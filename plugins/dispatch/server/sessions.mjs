/** M9 派活插件：会话登记、进程存活、对账与失联收口（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { parseGroupsSessionDeletedEvent } from '@feng/contracts';
import { killProcessTree, readProcessCreationTime } from '../../../packages/job-object/index.mjs';
import { join } from 'node:path';
import { setTimeout, clearTimeout } from 'node:timers';
import { closeOrphanRunningSessions, isFinishedTaskStatus } from '../session-registry.mjs';
import {
  SESSION_PROBE_TIMEOUT_MS,
  SESSION_REGISTRY_FILE,
  parseSessionRegistry,
  reclaimLiveSessions,
  reconcileSessionRegistry,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionExitInfo,
  sessionsToProbe,
  upsertRunningSession,
  upsertSessionRegistry,
} from '../state.mjs';
import { isRecord, str } from './util.mjs';
import { watchAlertNotice } from './watch-alert-text.mjs';

/**
 * 建会话登记这块：登记表、进程判活、对账、失联收口都在里面。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createSessions(shared) {
  // 会话登记存插件数据目录（和出新版那份状态一样）：风重启后据此认领还活着的成员会话。
  const sessionRegistry = [];
  /** 成员报错（Marvis 那类）先按会话留一句，关会话时写进退出原因。 */
  const sessionErrors = new Map();
  /** 诊断兼容：历史版本的意外退出计数表（现行规范改为意外退出即标失联报上级、不攒重试账）。 */
  const unexpectedExits = new Map();
  /** 任务收口或会话彻底关闭：把这件任务的意外退出账清掉，不再只加不删。 */
  function forgetUnexpectedExits(taskId) {
    const id = str(taskId);
    if (id !== '') unexpectedExits.delete(id);
  }
  /** 已经处理过的看门狗事件（任务号|种类|发生时间）：任务中心每次回状态都会重放最近的事件。 */
  const handledHung = new Set();
  const HANDLED_HUNG_LIMIT = 400;
  function rememberHandledHung(key) {
    handledHung.add(key);
    if (handledHung.size > HANDLED_HUNG_LIMIT) {
      const oldest = handledHung.values().next().value;
      if (typeof oldest === 'string') handledHung.delete(oldest);
    }
  }
  /** 正在替 hung 补写任务中心 watchAlert 的任务（任务号 → 预警正文）：防同步 onChange 重入重复推送。 */
  const writingWatchAlertDetail = new Map();
  /** 已经处理过的上级指令（任务号|指令序号）：只受控停一次，不重复停。 */
  const handledWatchDecisions = new Set();
  /** 本程序按上级指令结束的会话：随后那个关闭事件不再当成又一次意外退出。 */
  const suppressedExits = new Set();
  /** 启动时重派的会话：调度器接好后补记它的会话表，免得被当成没会话的又放回队里。 */
  const startupRedispatchSessions = new Map();
  const registryPath = join(shared.pluginDataDir, SESSION_REGISTRY_FILE);
  const registryFs = typeof shared.ctx.fs === 'function' ? shared.ctx.fs() : null;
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
  /**
   * 会话判活：有 pid 的看进程；认不出 pid 的（Marvis 那类）问成员插件，等不到回话就按失联收口。
   * 问活只问自己会回答的成员：其余成员的会话由 acp-driver 起进程、回 acp/state 帧，对不上就不用问。
   */
  const PROBE_ALIVE_MEMBERS = new Set(['marvis']);
  /** 本程序确认过还活着的会话：回帧说在跑、成员答「还在」都记这里。 */
  const memberAliveSessions = new Set();
  /** 问过成员、还没回话的会话：到点就按失联收口。 */
  const probeDeadlines = new Map();
  /** 问活的定时器：插件关掉时一起收掉。 */
  const probeTimers = new Set();
  /** 进程表可注入：单测塞假表，不真读进程、不真杀；生产走 job-object 的真 Windows 进程表。 */
  const processTable =
    isRecord(shared.resources) && isRecord(shared.resources['processTable'])
      ? shared.resources['processTable']
      : undefined;
  /** 问成员等多久：默认 20 秒；单测经 shared.resources 调小。 */
  const probeTimeoutMs = shared.durationFromResources(
    'sessionProbeTimeoutMs',
    SESSION_PROBE_TIMEOUT_MS,
  );
  /** 右栏「停下」的软停等多久：这段时间没关会话就硬停。单测经 shared.resources 调小。 */
  const stopSoftTimeoutMs = shared.durationFromResources('stopSoftTimeoutMs', 5_000);
  /** 硬停再等多久：等不到关闭回帧就照实说明，不一直挂着。 */
  const stopHardTimeoutMs = shared.durationFromResources('stopHardTimeoutMs', 5_000);
  /** 等会话停下的登记：会话编号 → 各个等它关闭的人，关闭帧一到一起结。 */
  const stopWaiters = new Map();
  /** 等停下的定时器：插件关掉时一起收掉。 */
  const stopWaiterTimers = new Set();
  /** pid 从派活命令里带；没带就从 pid 文件读（数字或 { pid/ grand }）。读不到记 0，改问成员插件判活。 */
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
  /**
   * 会话起步：把这条会话连同进程创建时刻登记进登记表。
   * 命令里已经带着进程号（进程早起来了）就当场登记，不排到异步那一步——报卡死的事件可能紧跟着派活来，
   * 登记和结束不能靠先后碰运气；进程号只能等 pid 文件读出来的时候，读完再登记。
   */
  function noteSessionStarted(config) {
    if (!isRecord(config)) return;
    const sessionId = str(config['sessionId']);
    if (sessionId === '') return;
    // 同一个会话编号重派：上一次的问活结论不算数，按这次的回帧重新判。
    memberAliveSessions.delete(sessionId);
    probeDeadlines.delete(sessionId);
    const entry = {
      taskId: str(config['taskId']),
      memberId: str(config['memberId'], 'fake-member'),
      sessionId,
      startedAt: Date.now(),
    };
    // 一条登记连创建时刻一起落进内存登记。创建时刻只放内存（序列化不保留）：
    // 重启后认领的旧登记没这个字段，按老办法单进程结束。
    const remember = (pid) => {
      upsertSessionRegistry(sessionRegistry, { ...entry, pid });
      if (pid > 0) {
        // 记下进程创建时刻：卡死结束前据此认出编号被复用的进程，不误杀新人。
        const createdAt = processTable
          ? readProcessCreationTime(pid, processTable)
          : readProcessCreationTime(pid);
        const stored = sessionRegistry.find((row) => row.sessionId === sessionId);
        if (stored !== undefined && createdAt > 0) stored['createdAt'] = createdAt;
      }
      return saveSessionRegistry();
    };
    const directPid = Number(config['pid']);
    if (Number.isInteger(directPid) && directPid > 0) {
      void remember(directPid);
      return;
    }
    void readPidFromFile(
      shared.fileFor(config['pidFile'], entry.memberId) ||
        (typeof config['pidFile'] === 'string' ? config['pidFile'] : ''),
    ).then(remember);
  }
  /**
   * 把会话记进调度器会话表，免得下一拍被当成没会话跟着的又放回队里。
   * external：这条会话是派活按中心里已有的编号领下来起的，交回由派活这一侧写回中心，那边只续租、放登记。
   */
  function rememberCenterSession(nextTask, sessionId, taskId, memberId, external = false) {
    if (shared.centerDispatcher === null) return;
    shared.centerDispatcher.sessions.set(sessionId, {
      ...(external ? { external: true } : {}),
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

  /**
   * 会话进程真退了：只报任务中心并通知上级，保留工作副本，不擅自重派、不标脏。
   * 风重启时发现会话没了、风正在关时会话关掉的，不是成员自己出事：记成「中断了」（不是失联），
   * 原副本留着，等用户或主会话选接着做还是丢掉，和开机对账（shutdown-orphans）同一个结果。
   */
  function reportProcessExited(taskId, reason, tail, sessionId = '', options = {}) {
    if (taskId === '') return false;
    const center = shared.centerOf();
    const interrupted =
      options.interrupted === true || shared.shutdownOrphans?.isStoppingForShutdown?.() === true;
    if (interrupted) return reportInterrupted(center, taskId, reason, sessionId);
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
      const result = center['processExited'](shared.DISPATCHER_ACTOR, { taskId, reason, tail });
      if (result?.ok !== true) return false;
      if (sessionId !== '') {
        const mirror = shared.centerMirror.get(sessionId);
        if (mirror !== undefined) mirror.exited = true;
      }
      const title = str(
        tasks.find((item) => isRecord(item) && item['id'] === taskId)?.['title'],
        taskId,
      );
      shared.emitNotice(
        'dispatch_exit_lost',
        `「${title}」会话意外退出（${reason}），已报上级等待决定，工作副本保留`,
        [],
        taskId,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** 重启、关机时会话没了：在做的这件放回队里记「中断了」。任务中心还没起来就留给开机对账。 */
  function reportInterrupted(center, taskId, reason, sessionId) {
    if (center === null || typeof center['requeue'] !== 'function') return false;
    let tasks;
    try {
      tasks = typeof center['view'] === 'function' ? center['view']().tasks : [];
    } catch {
      return false;
    }
    const task = (Array.isArray(tasks) ? tasks : []).find(
      (item) => isRecord(item) && item['id'] === taskId && item['status'] === 'claimed',
    );
    if (task === undefined) return false;
    try {
      const result = center['requeue'](shared.DISPATCHER_ACTOR, {
        taskId,
        reason: `${reason}，中断了，等你选接着做还是丢掉`,
        interrupted: true,
      });
      if (result?.ok !== true) return false;
      if (sessionId !== '') {
        const mirror = shared.centerMirror.get(sessionId);
        if (mirror !== undefined) mirror.exited = true;
      }
      return true;
    } catch {
      return false;
    }
  }

  /** 看门狗预警：第一时间推给上级（主会话/派活方），只报警、不杀进程、不动状态、保留现场。 */
  function notifyWatchAlert(taskId, text) {
    const conversationId = shared.mirror.requesterConversationOf(taskId);
    if (conversationId !== '') {
      shared.mirror.notifyRequester({ requesterConversationId: conversationId }, text);
    }
    shared.emitNotice('watch_alert', text, [], taskId);
  }

  /**
   * 任务中心记了 hung（90 秒没报平安）或已经发了 watch_alert：只把预警推给上级，
   * 不杀进程、不动任务状态、不关会话、不碰工作副本。处置由上级用 watch_decision 下指令。
   * 事件会随任务状态反复回帧，按任务号加种类加发生时间记下处理过的，不重复报警。
   */
  function handleHungEvents(centerView) {
    const events = Array.isArray(centerView?.events) ? centerView.events : [];
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const item of events) {
      if (!isRecord(item)) continue;
      const kind = str(item['kind']);
      if (kind !== 'hung' && kind !== 'watch_alert') continue;
      const taskId = str(item['taskId']);
      if (taskId === '') continue;
      const key = `${taskId}|${kind}|${Number(item['at'])}`;
      if (handledHung.has(key)) continue;
      // 同步调用 center.watchAlert 若当场广播 task-board/state 触发重入：
      // 本函数刚补写进去的那条同正文 watch_alert 是同一件事，登记进已处理表并跳过，不重复推。
      if (kind === 'watch_alert' && writingWatchAlertDetail.get(taskId) === str(item['text'])) {
        rememberHandledHung(key);
        continue;
      }
      rememberHandledHung(key);
      const task = tasks.find((row) => isRecord(row) && row['id'] === taskId);
      const title = str(task?.['title'], taskId);
      const detail = str(item['text']);
      // 领取记录上的结构化预警和这条事件对得上（同一句原文）才拿它的种类和时长；对不上就只按事件种类说。
      const claimAlert = isRecord(task?.['claim']) ? task['claim']['watchAlert'] : undefined;
      const alert =
        isRecord(claimAlert) && (kind === 'hung' || str(claimAlert['detail']) === detail)
          ? claimAlert
          : null;
      const notice = watchAlertNotice({
        title,
        kind: kind === 'hung' ? 'hung' : str(alert?.['kind']),
        alert,
        at: Number(item['at']),
        raw: detail,
      });
      // 已自动处理好的（还在自动重问次数内这类）：任务事件里已经记着，不弹提示条、不推群聊。
      if (notice.quiet) continue;
      const text = notice.text;
      // hung 先写进任务中心的看门狗预警（上级据此能下 watch_decision）；watch_alert 本身已经是预警，不再重复写。
      if (kind === 'hung' && shared.centerOf() !== null) {
        const center = shared.centerOf();
        if (typeof center['watchAlert'] === 'function') {
          // 写进预警的是原文（供后台排查），给人看的两行话只走通知。
          const hungDetail = detail === '' ? '好一阵没报平安，疑似卡死' : detail;
          writingWatchAlertDetail.set(taskId, hungDetail);
          try {
            const raised = center['watchAlert'](shared.DISPATCHER_ACTOR, {
              taskId,
              kind: 'hung',
              reason: 'hung',
              detail: hungDetail,
            });
            // 把这次补写生成的 watch_alert 记进已处理表：下一帧状态回放时不再当成新预警再推一遍。
            const created = Array.isArray(raised?.events) ? raised.events : [];
            for (const ev of created) {
              if (!isRecord(ev)) continue;
              const evKind = str(ev['kind']);
              const evTaskId = str(ev['taskId']);
              if (evTaskId !== '' && evKind !== '') {
                rememberHandledHung(`${evTaskId}|${evKind}|${Number(ev['at'])}`);
              }
            }
          } catch {
            // 报不上去也不动现场。
          } finally {
            writingWatchAlertDetail.delete(taskId);
          }
        }
      }
      notifyWatchAlert(taskId, text);
    }
  }

  /**
   * 上级的 watch_decision（action === 'stop_session'）才允许停会话：按指令停进程树，
   * 默认保留工作副本（只有指令明说 discardWorktree 才标脏），按 requeue 决定放回队里还是标卡住。
   * 没下指令一律不碰会话。
   */
  function handleWatchDecisions(centerView) {
    const tasks = Array.isArray(centerView?.tasks) ? centerView.tasks : [];
    for (const task of tasks) {
      if (!isRecord(task)) continue;
      const command = isRecord(task['claim']) ? task['claim']['watchCommand'] : undefined;
      if (!isRecord(command) || str(command['action']) !== 'stop_session') continue;
      const taskId = str(task['id']);
      const seq = Number(command['seq']) || 0;
      const key = `${taskId}|${seq}`;
      if (handledWatchDecisions.has(key)) continue;
      handledWatchDecisions.add(key);
      const sessionId = str(task['claim']?.['sessionId']);
      const entry = sessionRegistry.find((row) => row.sessionId === sessionId);
      if (sessionId === '' || entry === undefined) continue;
      suppressedExits.add(sessionId);
      const pid = Number(entry['pid']);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        const createdAt = Number(entry['createdAt']);
        if (Number.isFinite(createdAt) && createdAt > 0) {
          killProcessTree(pid, processTable ? { createdAt, processTable } : { createdAt });
        } else {
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // 进程已经没了也照旧收口。
          }
        }
      }
      const discard = command['discardWorktree'] === true;
      if (discard && typeof shared.markDirtyWorktree === 'function') {
        shared.markDirtyWorktree(taskId);
      }
      const center = shared.centerOf();
      if (center !== null) {
        try {
          if (command['requeue'] === true) {
            center['requeue']?.(shared.DISPATCHER_ACTOR, {
              taskId,
              reason: '上级下令停会话并放回重派',
            });
          } else {
            center['stuck']?.(shared.DISPATCHER_ACTOR, {
              taskId,
              reason: `上级下令停会话：${str(command['guidance'], '看门狗处置')}`,
            });
          }
        } catch {
          // 这件刚好被改掉了：跳过。
        }
      }
      shared.emitNotice(
        'watch_decision_stop',
        `「${str(task['title'], taskId)}」按上级指令停了会话，工作副本${discard ? '标脏待换' : '保留'}`,
        [],
        taskId,
      );
    }
  }

  /**
   * 会话起停共用的清账：报错、判活、登记和落盘只写这一份，别按来源抄第二遍。
   * 登记一律清掉：卡死那条也是本程序结束的，留着它下次启动还会被认成在跑。
   */
  function clearSessionBookkeeping(sessionId) {
    sessionErrors.delete(sessionId);
    forgetSessionAlive(sessionId);
    if (removeSessionRegistry(sessionRegistry, sessionId)) void saveSessionRegistry();
  }

  function noteSessionEnded(sessionId, payload) {
    const suppressed = suppressedExits.delete(sessionId);
    const entry = sessionRegistry.find((item) => item.sessionId === sessionId);
    if (!suppressed && entry !== undefined && str(entry['taskId']) !== '') {
      const info = sessionExitInfo(payload, str(sessionErrors.get(sessionId)));
      reportProcessExited(str(entry['taskId']), info.reason, info.tail, sessionId);
    }
    clearSessionBookkeeping(sessionId);
  }

  function registryEntryOf(sessionId) {
    return sessionRegistry.find((item) => item.sessionId === sessionId);
  }

  /** 这条登记现在还活着吗：pid 认得出就看进程；认不出就看成员回帧、问活的结果。 */
  function entryAliveNow(entry) {
    if (!isRecord(entry)) return false;
    if (entry.status === 'closed' || entry.status === 'idle') return false;
    if (entry.pid > 0) {
      try {
        return pidIsAlive(entry.pid) === true;
      } catch {
        return false;
      }
    }
    if (memberAliveSessions.has(entry.sessionId)) return true;
    const deadline = probeDeadlines.get(entry.sessionId);
    if (deadline !== undefined) return Date.now() < deadline;
    // 刚起的会话还没回帧：留一个问活的窗口，别当场判失联。
    return entry.startedAt > 0 && Date.now() - entry.startedAt <= probeTimeoutMs;
  }

  /** 会话回帧说还在跑：记下来，问活的等待当场结掉。 */
  function noteSessionAlive(sessionId) {
    const id = str(sessionId);
    if (id === '') return;
    memberAliveSessions.add(id);
    probeDeadlines.delete(id);
  }

  /** 会话关了或重开了：上一次的判活结论作废。 */
  function forgetSessionAlive(sessionId) {
    const id = str(sessionId);
    if (id === '') return;
    memberAliveSessions.delete(id);
    probeDeadlines.delete(id);
  }

  /**
   * 等会话真停下：关闭帧一到就结；到点还没关就算没停，由调用方硬停。
   * 单测和停机都不会留定时器在外面：句柄记在 stopWaiterTimers，卸载时一并收掉。
   */
  function waitSessionStopped(sessionId, timeoutMs) {
    if (sessionId === '' || !isSessionAlive(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = null;
      const settle = (stopped) => {
        const waiters = stopWaiters.get(sessionId);
        waiters?.delete(settle);
        if (waiters !== undefined && waiters.size === 0) stopWaiters.delete(sessionId);
        if (timer !== null) {
          clearTimeout(timer);
          stopWaiterTimers.delete(timer);
        }
        resolve(stopped);
      };
      timer = setTimeout(() => settle(!isSessionAlive(sessionId)), Math.max(0, timeoutMs));
      timer?.unref?.();
      stopWaiterTimers.add(timer);
      const waiters = stopWaiters.get(sessionId) ?? new Set();
      waiters.add(settle);
      stopWaiters.set(sessionId, waiters);
    });
  }

  /** 这个会话关了：等它停下的人当场结掉。 */
  function settleStopWaiters(sessionId) {
    const waiters = stopWaiters.get(sessionId);
    if (waiters === undefined) return;
    for (const settle of [...waiters]) settle(true);
  }

  /** 问成员插件这些没有 pid 的会话还在吗：活着的会回 acp/state 帧，到点没回话就算失联。 */
  function probeMemberSessions(entries) {
    const now = Date.now();
    const byMember = new Map();
    for (const entry of entries) {
      probeDeadlines.set(entry.sessionId, now + probeTimeoutMs);
      if (!PROBE_ALIVE_MEMBERS.has(entry.memberId)) continue;
      const list = byMember.get(entry.memberId) ?? [];
      list.push(entry.sessionId);
      byMember.set(entry.memberId, list);
    }
    for (const [memberId, sessionIds] of byMember) {
      shared.ctx.emit(shared.ACP_COMMAND_EVENT, { op: 'probe-alive', memberId, sessionIds });
    }
    const timer = shared.resources?.timer?.setTimeout?.(() => {
      probeTimers.delete(timer);
      reconcileSessions();
    }, probeTimeoutMs);
    if (timer !== undefined && timer !== null) probeTimers.add(timer);
  }

  /** 扫一遍没人判过的登记：没有 pid、本程序又没有它的回帧的会话，问成员插件。 */
  function probeSilentSessions() {
    const now = Date.now();
    const candidates = sessionsToProbe(sessionRegistry).filter(
      (entry) =>
        !memberAliveSessions.has(entry.sessionId) &&
        !probeDeadlines.has(entry.sessionId) &&
        !(entry.startedAt > 0 && now - entry.startedAt <= probeTimeoutMs),
    );
    if (candidates.length > 0) probeMemberSessions(candidates);
  }

  /**
   * 会话登记对账：成员说会话不在了、或任务中心说这件已交回，登记和在跑表一起收 closed，
   * 不再算在跑；收掉的是失联（不是已交回）的，把任务放回队里重派，不一挂着就一直算在跑。
   * 在跑表里不在登记、任务又已经收口（或查不到这件）的孤儿行一并收掉，别一直占着名额。
   */
  function reconcileSessions() {
    const center = shared.centerOf();
    let tasks = [];
    if (center !== null && typeof center['view'] === 'function') {
      try {
        const view = center['view']();
        tasks = Array.isArray(view?.tasks) ? view.tasks : [];
      } catch {
        tasks = [];
      }
    }
    const statusOf = (taskId) => {
      const row = tasks.find((item) => isRecord(item) && item['id'] === taskId);
      return isRecord(row) ? str(row['status']) : '';
    };
    // 任务中心查不到这件也算收口：登记和会话都不可信的孤儿行，留着只会一直算在跑。
    const taskFinishedOrGone = (taskId) => {
      const row = tasks.find((item) => isRecord(item) && item['id'] === taskId);
      return isRecord(row) ? isFinishedTaskStatus(str(row['status'])) : true;
    };
    const closedSessions = [
      ...reconcileSessionRegistry({
        registry: sessionRegistry,
        state: shared.state,
        sessionAlive: (sessionId) => entryAliveNow(registryEntryOf(sessionId)),
        taskStatusOf: statusOf,
      }),
      ...closeOrphanRunningSessions({
        runningSessions: shared.state.runningSessions,
        registry: sessionRegistry,
        taskFinished: taskFinishedOrGone,
      }),
    ];
    if (closedSessions.length === 0) return [];
    // 会话彻底收口：对应的意外退出账一并清掉。
    for (const sessionId of closedSessions) {
      const taskId =
        str(registryEntryOf(sessionId)?.['taskId']) ||
        str(
          tasks.find(
            (item) =>
              isRecord(item) &&
              isRecord(item['claim']) &&
              str(item['claim']['sessionId']) === sessionId,
          )?.['id'],
        );
      forgetUnexpectedExits(taskId);
    }
    for (const sessionId of closedSessions) forgetSessionAlive(sessionId);
    void saveSessionRegistry();
    for (const sessionId of closedSessions) {
      const row = tasks.find(
        (item) =>
          isRecord(item) &&
          isRecord(item['claim']) &&
          str(item['claim']['sessionId']) === sessionId,
      );
      if (!isRecord(row) || str(row['status']) !== 'claimed') continue;
      try {
        center['watchAlert']?.(shared.DISPATCHER_ACTOR, {
          taskId: str(row['id']),
          kind: 'session_silent',
          reason: 'session_silent',
          detail: '成员会话问活没回话，已报上级等待决定，不自动重派，工作副本保留',
        });
      } catch {
        // 这一件刚好被改掉了：跳过，别拦着其余的。
      }
    }
    shared.emitState();
    return closedSessions;
  }
  /**
   * 会话被彻底删掉（不是进「最近删除」）：登记和在跑表那行一起收口，名额当场还回去，
   * 不等那件任务自己收口。别的插件各清各的，这里只管派活自己的账。
   */
  function forgetDeletedSession(payload) {
    const deleted = parseGroupsSessionDeletedEvent(payload);
    if (deleted === null) return;
    const sessionId = deleted.sessionId;
    // 收口前先取成员编号：非 Marvis 的登记随后就删了，找不着了。
    const memberId = str(
      registryEntryOf(sessionId)?.['memberId'],
      str(
        shared.state.runningSessions.find((item) => item.sessionId === sessionId)?.memberId,
        'fake-member',
      ),
    );
    clearSessionBookkeeping(sessionId);
    upsertRunningSession(shared.state, { sessionId, memberId, status: 'closed' });
    settleStopWaiters(sessionId);
    shared.emitState();
    void shared.drainDeferred?.(memberId);
  }
  const pidIsAlive =
    isRecord(shared.resources) && typeof shared.resources['pidIsAlive'] === 'function'
      ? shared.resources['pidIsAlive']
      : (pid) => {
          if (!Number.isInteger(pid) || pid <= 0) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            return error?.code === 'EPERM';
          }
        };

  /** 插件起来时对一次账：读回登记，认领还活着的会话，没进程的问成员判活。 */
  async function restore() {
    if (registryFs !== null && typeof registryFs.readText === 'function') {
      try {
        const text = await registryFs.readText(registryPath);
        sessionRegistry.push(...parseSessionRegistry(text));
      } catch {
        // 没有登记文件就按老办法对账。
      }
    }
    const reclaimed = reclaimLiveSessions(shared.state, sessionRegistry, pidIsAlive);
    // 没有 pid 的登记不判死：先问成员插件还在不在，等不到回话由问活定时器收口。
    if (reclaimed.pending.length > 0) probeMemberSessions(reclaimed.pending);
    if (reclaimed.dead.length > 0) {
      for (const entry of reclaimed.dead) {
        reportProcessExited(
          str(entry['taskId']),
          '风重启时发现会话进程已经没了',
          '',
          str(entry['sessionId']),
          { interrupted: true },
        );
      }
      await saveSessionRegistry();
    }
  }

  /** 会话还在不在：风重启后会话表是空的，闭掉的也不算。 */
  function isSessionAlive(sessionId) {
    if (sessionId === '') return false;
    if (
      shared.state.runningSessions.some(
        (item) => item.sessionId === sessionId && item.status !== 'closed',
      )
    ) {
      return true;
    }
    // 没有 pid 的会话还没回帧：登记里认得出活着就不当孤儿重排。
    const entry = registryEntryOf(sessionId);
    return entry !== undefined && entryAliveNow(entry);
  }

  /** 成员报错（Marvis 那类）先按会话留一句，关会话时写进退出原因。 */
  function noteSessionError(sessionId, text) {
    const id = str(sessionId);
    if (id !== '') sessionErrors.set(id, text);
  }

  /** 这条会话的登记撤掉并落盘：没起来的、彻底删掉的会话，留着下次启动会被当成还在跑。 */
  function forgetSession(sessionId) {
    const removed = removeSessionRegistry(sessionRegistry, sessionId);
    if (removed) void saveSessionRegistry();
    return removed;
  }

  /** 这一次关闭是本程序叫停的：随后那条关闭帧不再算意外退出。 */
  function suppressExit(sessionId) {
    const id = str(sessionId);
    if (id !== '') suppressedExits.add(id);
  }

  /** 这个成员判活要问它自己（Marvis 这类自己拉起会话、不发进程的）。 */
  function asksMemberAlive(memberId) {
    return PROBE_ALIVE_MEMBERS.has(memberId);
  }

  /** 登记里还有活着的会话吗：扫描定时器据此决定还要不要挂。 */
  function anyAlive() {
    return sessionRegistry.some((entry) => entryAliveNow(entry));
  }

  /** 启动时排队的重派：调度器接好后由 index 取走补记会话表，取完即清。 */
  function takeStartupRedispatch() {
    const queued = [...startupRedispatchSessions];
    startupRedispatchSessions.clear();
    return queued;
  }

  /** 右栏停下要等的两个时长：软停（ACP 取消）和硬停各等多久。 */
  function stopTimeouts() {
    return { soft: stopSoftTimeoutMs, hard: stopHardTimeoutMs };
  }

  /** 意外退出计数（任务收口后清零）：随派活状态发出去，用例据此核对没有只加不删。 */
  function unexpectedExitSnapshot() {
    return Object.fromEntries(unexpectedExits);
  }

  /** 插件关掉：等停下的定时器和等它的人、问活的定时器一并收掉，不留悬着的 Promise。 */
  function dispose() {
    for (const handle of [...stopWaiterTimers]) clearTimeout(handle);
    stopWaiterTimers.clear();
    for (const waiters of [...stopWaiters.values()])
      for (const settle of [...waiters]) settle(false);
    stopWaiters.clear();
    for (const handle of probeTimers) handle?.dispose?.();
    probeTimers.clear();
    probeDeadlines.clear();
    memberAliveSessions.clear();
    handledHung.clear();
    writingWatchAlertDetail.clear();
    handledWatchDecisions.clear();
  }

  return {
    entries: () => sessionRegistry,
    restore,
    noteSessionStarted,
    noteSessionEnded,
    noteSessionAlive,
    forgetSessionAlive,
    forgetSession,
    forgetUnexpectedExits,
    unexpectedExitSnapshot,
    noteSessionError,
    rememberCenterSession,
    takeStartupRedispatch,
    reportProcessExited,
    handleHungEvents,
    handleWatchDecisions,
    registryEntryOf,
    entryAliveNow,
    anyAlive,
    isSessionAlive,
    asksMemberAlive,
    suppressExit,
    waitSessionStopped,
    settleStopWaiters,
    stopTimeouts,
    probeSilentSessions,
    reconcileSessions,
    forgetDeletedSession,
    dispose,
  };
}
