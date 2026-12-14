/** M9 派活插件：关机准备与孤儿任务重排（从 server/index.mjs 的 apply 闭包里拆出来的一块）。 */
import { isRecord, str } from './util.mjs';

/**
 * 建关机准备与孤儿任务重排这块：基座关停前广播收手，回在跑会话数给基座；
 * 风重启后第一次拿到任务中心状态，把对不上现有会话的在做任务放回队里重派。
 * shared 是各块共用的东西（ctx、resources、state、跟着块走的可变数据、还没拆成块的公共动作），
 * 见 docs/模块/dispatch.md「服务端怎么拆块」。块之间互相调用一律在调用时经 shared 取。
 */
export function createShutdownOrphans(shared) {
  /** 收到准备关停就一直保持收手：不领新活、不起新会话，手上这轮照跑完。 */
  let stoppingForShutdown = false;
  /** 风重启后对账只做一次：拿到任务中心状态后，把对不上会话的在做任务放回队里。 */
  let orphanRequeueStarted = false;

  /** 收到准备关停以后就一直收手：本体和各块据此不领新活、不起新会话。 */
  function isStoppingForShutdown() {
    return stoppingForShutdown;
  }

  /** 回给基座的在跑会话数：closed / idle 不算还占着成员。 */
  function activeShutdownSessionCount() {
    return shared.state.runningSessions.filter(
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
      process.emit(shared.SHUTDOWN_RUNNING_EVENT, payload);
    }
    if (typeof shared.ctx.emit === 'function')
      shared.ctx.emit(shared.SHUTDOWN_RUNNING_EVENT, payload);
  }

  function beginShutdownPrepare(payload) {
    const requestId = isRecord(payload) ? str(payload['requestId']) : '';
    if (!stoppingForShutdown) {
      stoppingForShutdown = true;
      shared.emitState();
    }
    reportShutdownRunning(requestId);
  }

  /**
   * 风重启后对账：任务中心里在做、却对不上现有会话的任务（派活程序领的），放回队里记成「中断了」，
   * 不算谁失败、不自动重派，工作副本留着。
   * 主助手自己标在做的（claim.bySelf 为 true）没有成员会话，不在此列，留着不动。
   * 写法照任务中心派活那边（center-dispatch.mjs 的 requeueOrphans）。
   */
  function requeueOrphanedCenterTasks() {
    const center = shared.centerOf();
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
      if (shared.sessions.isSessionAlive(str(claim['sessionId']))) continue;
      try {
        // 记成「中断了」：不自动重派，等用户或主会话选接着做（原工作副本接着用）还是丢掉。
        center['requeue'](shared.DISPATCHER_ACTOR, {
          taskId: str(task['id']),
          reason: '风重启，原会话没了，中断了，等你选接着做还是丢掉',
          interrupted: true,
        });
      } catch {
        // 这一件刚好被改掉了：跳过，别拦着其余的。
      }
    }
  }

  /** 风重启后只做一次：拿到任务中心状态的第一拍把对不上会话的在做任务放回队里。 */
  function requeueOrphanedCenterTasksOnce() {
    if (orphanRequeueStarted) return;
    orphanRequeueStarted = true;
    requeueOrphanedCenterTasks();
  }

  return {
    activeShutdownSessionCount,
    reportShutdownRunning,
    beginShutdownPrepare,
    isStoppingForShutdown,
    requeueOrphanedCenterTasks,
    requeueOrphanedCenterTasksOnce,
  };
}
