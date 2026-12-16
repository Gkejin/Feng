/**
 * 定时任务插件：按 cron 到点经派活插件派一件活；条目存在基座的调度存档服务里，数据位置和以前一样。
 * 不读写派活插件的内部文件：派活、忙闲、额度、整体暂停都问派活插件的服务，任务清单的回帧也走事件。
 */
import {
  DISPATCH_SERVICE,
  MEMBER_ATTENTION_EVENT,
  SCHEDULE_LOCAL_TIMEZONE,
  SCHEDULES_STORE_SERVICE,
  SCHEDULE_COMMAND_EVENT,
  SCHEDULE_NOTICE_EVENT,
  SCHEDULE_STATE_EVENT,
  TASK_BOARD_COMMAND_EVENT,
  TASK_BOARD_STATE_EVENT,
} from '@feng/contracts';
import {
  createScheduleTable,
  SCHEDULE_TICK_MAX_MS,
  SCHEDULE_TICK_RETRY_MS,
} from '../schedules.mjs';
import { createRunHistory } from './run-history.mjs';

const PLUGIN_ID = 'schedule';
// 定时/补跑派活后先记「已派未确认」，等任务清单回一帧含该任务的状态；
// 等不到确认就按计划时刻记成已派、发提醒，不再重派同一件。
const BOARD_ACK_TIMEOUT_MS = 15_000;
const BOARD_ACK_MAX_PENDING = 64;
// 电脑连着醒来两次只补一次。
const CATCH_UP_THROTTLE_MS = 30_000;
/** 改任务能改的字段，从命令里原样挑出来交给调度表的 update。 */
const UPDATE_FIELDS = [
  'name',
  'text',
  'cron',
  'timezone',
  'memberId',
  'catchUp',
  'resultSessionId',
  'worktree',
  'sessionMode',
  'sessionId',
];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 提醒里怎么称呼一条任务：有名字用名字，没有用「做什么」那句的开头。 */
function scheduleLabel(entry) {
  const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
  if (name !== '') return name;
  const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
  return text === '' ? String(entry?.id ?? '') : text.slice(0, 20);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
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

export default async function apply(ctx, resources) {
  const timer = isRecord(resources) ? resources.timer : undefined;
  const setTimeoutFn = typeof timer?.setTimeout === 'function' ? timer.setTimeout : null;
  let stopping = false;
  let scheduleTickHandle = null;
  let startupCatchUpFallback = null;
  let startupCatchUpStarted = false;
  let lastCatchUpAt = null;
  /** 补跑中：节拍与 schedule-catch-up 共用这把锁，同一次错过只由一处派。 */
  let catchUpInProgress = false;
  /** 派活整体上一次的暂停状态：由暂停转恢复的那一拍补暂停期间错过的。 */
  let lastDispatchPaused = null;
  /** 补跑被拒的错过：条目 id → 错过时刻；节拍在成员空了时重派同一个 taskId，派成了挪锚点。只在内存里。 */
  const pendingMissed = new Map();
  /** 已经为哪一次派活提醒过「等成员空闲」：同一时刻只提醒一次。 */
  const deferredNotices = new Map();
  /** 派出即登记的「已派未确认」：确认或超时都按计划时刻记账，期间不再重派。 */
  const awaitingBoardAck = new Map();
  /** 节拍试派过哪一次：条目 id → 计划时刻毫秒。只在内存里，进程重启即清空。 */
  const tickAttemptedAt = new Map();
  let scheduleTable;
  const runHistory = createRunHistory({
    store: () => storeService(),
    onError: (message) => emitNotice('schedule_storage', message),
  });

  /** 状态里每条带上历次运行记录（最新的在前），界面按次打开。 */
  function scheduleViews() {
    return scheduleTable.list().map((view) => ({ ...view, runs: runHistory.runsOf(view.id) }));
  }

  /** 服务都经基座现取：插件开关、热加载之后同一个 ctx 上的服务可能换过。 */
  function serviceOf(name) {
    const reflect = ctx['reflect'];
    if (isRecord(reflect) && typeof reflect['get'] === 'function') {
      try {
        const service = reflect['get'](name);
        if (service !== null && service !== undefined) {
          return service;
        }
      } catch {
        // 取不到就当没有，下面按「没有这个服务」处理。
      }
    }
    try {
      return ctx[name] ?? null;
    } catch {
      return null;
    }
  }

  function storeService() {
    const service = serviceOf(SCHEDULES_STORE_SERVICE);
    return service !== null && typeof service === 'object' ? service : null;
  }

  function dispatchService() {
    const service = serviceOf(DISPATCH_SERVICE);
    return service !== null &&
      typeof service === 'object' &&
      typeof service['dispatchScheduled'] === 'function'
      ? service
      : null;
  }

  /** 派活插件整体暂停时不派：到点的活留到恢复之后按补跑规则处理。 */
  function dispatchPaused() {
    const service = dispatchService();
    if (service === null || typeof service['paused'] !== 'function') {
      return false;
    }
    try {
      return service['paused']() === true;
    } catch {
      return false;
    }
  }

  function emitNotice(kind, message) {
    ctx.emit(SCHEDULE_NOTICE_EVENT, {
      type: SCHEDULE_NOTICE_EVENT,
      pluginId: PLUGIN_ID,
      kind,
      message,
      at: Date.now(),
    });
  }

  function emitState(requestId, failure) {
    ctx.emit(SCHEDULE_STATE_EVENT, {
      type: SCHEDULE_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        schedules: scheduleViews(),
        // 命令没成时把 ok:false 和原因随这次回执带回去；办成了不带这两项，回执照旧。
        ...(failure === null || failure === undefined ? {} : { ok: false, error: failure.error }),
      },
      // 命令回执：原样回显外壳给的 requestId，主动播报的状态不带这个字段。
      ...(typeof requestId === 'string' && requestId !== '' ? { requestId } : {}),
    });
  }

  function emitTaskBoard(op, payload) {
    ctx.emit(TASK_BOARD_COMMAND_EVENT, { ...payload, op });
  }

  /**
   * 先写存档成功再改内存：在调度表副本上算出要写的记录，写成功才由调用方改真实表。
   * 写失败时内存不动，这里发提醒；返回 { ok: false, error } 把原因交给命令回执。
   */
  async function writeMutatedSchedule(service, mutate) {
    const write = writerOf(service);
    if (write === null) {
      const error = '调度存档服务不能写入，调度指令未执行';
      emitNotice('schedule_storage', error);
      return { ok: false, error };
    }
    let record;
    try {
      record = mutate(createScheduleTable({ initial: scheduleTable.toJSON() }));
    } catch (error) {
      const message = `任务安排没能完成：${errorMessage(error)}`;
      emitNotice('schedule_error', message);
      return { ok: false, error: message };
    }
    if (record === undefined || record === null) {
      const error = '任务安排没能完成：找不到调度条目';
      emitNotice('schedule_error', error);
      return { ok: false, error };
    }
    try {
      await write({ ...record });
    } catch (error) {
      const message = `调度存档写入失败，调度指令未执行：${errorMessage(error)}`;
      emitNotice('schedule_storage', message);
      return { ok: false, error: message };
    }
    return { ok: true, record };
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

  function scheduleInput(record) {
    return {
      ...record,
      // 不填时区按本机时区算（存 local，每次算时间现取本机时区）。
      timezone: str(record['timezone'], SCHEDULE_LOCAL_TIMEZONE),
      sessionMode: str(record['sessionMode'], 'new'),
      memberId: str(record['memberId'], 'fake-member'),
      text: str(record['text'], ''),
    };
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
      // 目标会话（条目里的 resultSessionId）原样带下去：派活插件据此在成员交回时把正文发回这个会话。
      ...(str(entry.resultSessionId) === '' ? {} : { resultSessionId: str(entry.resultSessionId) }),
      ...(entry.worktree === undefined || entry.worktree === null || entry.worktree === ''
        ? {}
        : { worktree: entry.worktree }),
    };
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

  function hasPendingAck(entryId) {
    for (const ack of awaitingBoardAck.values()) {
      if (ack.entryId === entryId) {
        return true;
      }
    }
    return false;
  }

  /**
   * 记账时条目可能已经被删：静默丢弃这次确认，不让一条已删的回帧打断同帧别的条目结账。
   */
  function tryMarkRun(entryId, at) {
    try {
      scheduleTable.markRun(entryId, at);
      return true;
    } catch {
      return false;
    }
  }

  /** 超时没回确认：按计划时刻记成已派、发提醒，不再重派。 */
  function settleExpiredBoardAcks() {
    if (awaitingBoardAck.size === 0) {
      return { recorded: false };
    }
    const now = Date.now();
    let recorded = false;
    for (const [taskId, ack] of [...awaitingBoardAck]) {
      if (now < ack.deadline) {
        continue;
      }
      awaitingBoardAck.delete(taskId);
      if (!tryMarkRun(ack.entryId, ack.at)) {
        continue;
      }
      emitNotice(
        'schedule_error',
        `调度条目「${ack.entryId}」派活后任务中心没回状态，已按计划时刻记账，不再重派`,
      );
      recorded = true;
    }
    return { recorded };
  }

  /** 任务清单回帧时结账：含该任务就按计划时刻记 lastRun；没回的超时后也按计划时刻记账，不重派。 */
  function settleBoardAcks(tasks) {
    if (awaitingBoardAck.size === 0) {
      return { recorded: false };
    }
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
        awaitingBoardAck.delete(taskId);
        if (tryMarkRun(ack.entryId, ack.at)) {
          recorded = true;
        }
      }
    }
    return { recorded: settleExpiredBoardAcks().recorded || recorded };
  }

  /**
   * 派一条活。返回 'delivered'（已交给派活）、'rejected'（成员忙或额度不足）、
   * 'skipped'（另一路已派出、还在等确认）、'failed'（派活不可用或出错）。
   */
  async function dispatchScheduledEntry(entry, at, trigger = 'scheduled') {
    const service = dispatchService();
    if (service === null) {
      emitNotice('schedule_error', `调度条目「${entry.id}」没派成：派活插件没在跑，装好再派`);
      return 'failed';
    }
    const payload = buildScheduledDispatchPayload(entry, at);
    // 同一个 taskId 还在等确认：另一路（节拍或补跑）已经派过这一次，别再派一遍；
    // 确认后按计划时刻记 lastRun，另一路自然也算不出这一次。
    if (awaitingBoardAck.has(payload['taskId'])) {
      return 'skipped';
    }
    // 先登记再接派活：任务清单可能在派活调用内同步回帧，晚登记会漏掉这次确认。
    rememberBoardAck(payload['taskId'], entry.id, at);
    let result;
    try {
      result = await service['dispatchScheduled'](payload);
    } catch (error) {
      awaitingBoardAck.delete(payload['taskId']);
      emitNotice('schedule_error', `调度派活「${entry.id}」失败：${errorMessage(error)}`);
      return 'failed';
    }
    if (isRecord(result) && result['ok'] === false) {
      awaitingBoardAck.delete(payload['taskId']);
      const key = `${entry.id}|${at.toISOString()}`;
      if (deferredNotices.get(entry.id) !== key) {
        deferredNotices.set(entry.id, key);
        emitNotice(
          'schedule_running',
          result['reason'] === 'quota'
            ? `调度条目「${entry.id}」的成员额度有问题，等额度恢复或成员空闲再派`
            : `调度条目「${entry.id}」的上一次还没结束，等成员空闲再派`,
        );
      }
      return 'rejected';
    }
    deferredNotices.delete(entry.id);
    runHistory.start({
      scheduleId: entry.id,
      taskId: str(payload['taskId']),
      sessionId: str(payload['sessionId']),
      trigger,
      plannedAt: at.toISOString(),
    });
    return 'delivered';
  }

  /** 首次拿到任务清单状态再补跑；只跑一次，装载期不再直接跑。 */
  function startStartupCatchUp() {
    if (startupCatchUpStarted) {
      return;
    }
    startupCatchUpStarted = true;
    void runMissedOnStartup().catch((error) => {
      emitNotice('schedule_error', `启动补跑失败：${errorMessage(error)}`);
    });
  }

  async function runMissedOnStartup() {
    if (stopping || catchUpInProgress) return;
    catchUpInProgress = true;
    try {
      if (dispatchPaused()) {
        // 暂停期间的补跑请求也记下状态：恢复后由节拍补上这一次。
        lastDispatchPaused = true;
        return;
      }
      const service = storeService();
      if (service === null || typeof service.list !== 'function') {
        return;
      }
      const now = new Date();
      // 先只算错过：锚点等派活成了再挪，被拒的那次留原锚点、留待补表重派同一个 taskId。
      const missed = scheduleTable.missedCatchUps(now);
      /** @type {Set<string>} */
      const deferred = new Set();
      for (const missedRun of missed) {
        // 计划时刻决定 taskId 和记账时刻，不能用派活当时的 now。
        const outcome = await dispatchScheduledEntry(
          missedRun.entry,
          new Date(missedRun.missedAt),
          'catch-up',
        );
        if (outcome === 'rejected' || outcome === 'failed') {
          deferred.add(missedRun.entry.id);
          pendingMissed.set(missedRun.entry.id, missedRun.missedAt);
        } else {
          pendingMissed.delete(missedRun.entry.id);
        }
      }
      scheduleTable.advanceAnchors(now, deferred);
      await saveSchedules(service);
      // 补跑挪了锚点，下一次到点变了，重排一次。
      rescheduleScheduleTick();
    } finally {
      catchUpInProgress = false;
    }
  }

  async function runScheduledDispatch() {
    // 派活整体由暂停转恢复：暂停期间节拍不派，这一拍先按补跑规矩补上错过的。
    const paused = dispatchPaused();
    const resumed = lastDispatchPaused === true && !paused;
    lastDispatchPaused = paused;
    if (stopping || catchUpInProgress) return;
    const service = storeService();
    if (service === null || typeof service.list !== 'function') {
      return;
    }
    // 没等来确认的也结账：按计划时刻记成已派，后面就不会再算 due。
    let changed = settleExpiredBoardAcks().recorded;
    if (resumed) {
      // runMissedOnStartup 自己有 catchUpInProgress 锁和派活暂停检查，自己存档、重排。
      await runMissedOnStartup();
    }
    if (!dispatchPaused()) {
      const now = new Date();
      // 补跑被拒的错过还留着：成员空了就重派同一个 taskId，派成了才挪锚点。
      for (const [entryId, missedAt] of [...pendingMissed]) {
        const entry = scheduleTable.list().find((item) => item.id === entryId);
        if (entry === undefined) {
          pendingMissed.delete(entryId);
          continue;
        }
        const outcome = await dispatchScheduledEntry(entry, new Date(missedAt), 'catch-up');
        if (outcome === 'rejected' || outcome === 'failed') {
          continue;
        }
        pendingMissed.delete(entryId);
        try {
          scheduleTable.advanceAnchor(entryId, now);
          changed = true;
        } catch {
          // 条目在派活期间被删：待补表已经清掉，不再记账。
        }
      }
      // skip 档在 due() 里挪了锚点也要落盘，否则下次醒来又会算一次错过。
      const before = JSON.stringify(scheduleTable.toJSON());
      for (const entry of scheduleTable.due(now, tickAttemptedAt)) {
        // 已派出、还在等确认的条目直接跳过，不重复派同一件。
        if (hasPendingAck(entry.id)) {
          continue;
        }
        const plannedAt = Date.parse(str(entry['nextRun']));
        if (Number.isFinite(plannedAt)) {
          // 记下这次是节拍试派的，due() 据此区分「正常迟到重试」和「睡过错过」。
          tickAttemptedAt.set(entry.id, plannedAt);
        }
        await dispatchScheduledEntry(entry, Number.isFinite(plannedAt) ? new Date(plannedAt) : now);
        changed = true;
      }
      if (JSON.stringify(scheduleTable.toJSON()) !== before) {
        changed = true;
      }
    }
    if (changed) {
      await saveSchedules(service);
    }
  }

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
    // 有未确认的派活就等到它的超时时刻再醒，不用每 30 秒空转；超时会按计划时刻记账。
    for (const ack of awaitingBoardAck.values()) {
      earliest = earliest === null ? ack.deadline : Math.min(earliest, ack.deadline);
    }
    if (earliest === null) return SCHEDULE_TICK_MAX_MS;
    const delta = earliest - now;
    if (delta <= 0) return SCHEDULE_TICK_RETRY_MS;
    return Math.min(delta, SCHEDULE_TICK_MAX_MS);
  }

  function armScheduleTick(delay) {
    if (stopping) return;
    scheduleTickHandle?.dispose();
    if (setTimeoutFn === null) {
      scheduleTickHandle = null;
      return;
    }
    scheduleTickHandle = setTimeoutFn(() => {
      scheduleTickHandle = null;
      if (stopping) return;
      // 跑完再算下一次：链不能断，派活出错也要接着排。
      void runScheduledDispatch()
        .catch((error) => {
          emitNotice('schedule_error', `定时任务出错：${errorMessage(error)}`);
        })
        .then(() => armScheduleTick(nextScheduleTickDelay()));
    }, delay);
  }

  /** 条目新建、暂停、恢复、删除和补跑之后都重排一次，免得新条目要等满 60 秒。 */
  function rescheduleScheduleTick() {
    armScheduleTick(nextScheduleTickDelay());
  }

  /**
   * 当场跑一次（「立即跑一次」和暂停后「继续」）：按点下去的时刻派一件，下一次照时间表排。
   * 返回没跑成的原因；跑成了回空串。成员忙、额度不够、派活整体暂停都不排队，原因直接回给界面。
   */
  async function runOnce(entry, trigger, at) {
    if (dispatchPaused()) {
      return '派活整体暂停着，这次没跑：先恢复派活再点';
    }
    // 同一条上一回还没等到任务中心确认：先别再派，免得同一件活起两条会话。
    if (hasPendingAck(entry.id)) {
      return '上一次刚派出去、还没确认收到，这次没跑：过一会儿再点';
    }
    const outcome = await dispatchScheduledEntry(entry, at, trigger);
    if (outcome === 'rejected') {
      return '派给的成员正忙或额度不够，这次没跑：等成员空了再点';
    }
    if (outcome === 'failed' || outcome === 'skipped') {
      return '这次没派出去，原因见提醒';
    }
    rescheduleScheduleTick();
    return '';
  }

  async function handleScheduleCommand(record) {
    const op = str(record['op']);
    const requestId = str(record['requestId']);
    /** 这次命令没成的原因；办成了留 null，回执不带失败字段。 */
    let failure = null;
    const fail = (error) => {
      failure = { error };
    };
    try {
      if (op === 'schedule-catch-up') {
        if (!dispatchPaused()) {
          const now = Date.now();
          if (lastCatchUpAt === null || now - lastCatchUpAt >= CATCH_UP_THROTTLE_MS) {
            lastCatchUpAt = now;
            await runMissedOnStartup();
          }
        }
        emitState(requestId);
        return;
      }
      const service = storeService();
      if (service === null || typeof service.list !== 'function') {
        const message = '调度存档服务不可用，调度指令未执行';
        emitNotice('schedule_storage', message);
        fail(message);
        emitState(requestId, failure);
        return;
      }
      const needsWrite = op !== 'schedule-list' && op !== 'schedule-remove';
      if (needsWrite && writerOf(service) === null) {
        const message = '调度存档服务不能写入，调度指令未执行';
        emitNotice('schedule_storage', message);
        fail(message);
        emitState(requestId, failure);
        return;
      }
      if (op === 'schedule-remove' && typeof service.remove !== 'function') {
        const message = '调度存档服务不能删除，调度指令未执行';
        emitNotice('schedule_storage', message);
        fail(message);
        emitState(requestId, failure);
        return;
      }
      if (op === 'schedule-add') {
        const at = record['at'] === undefined ? new Date() : new Date(String(record['at']));
        const result = await writeMutatedSchedule(service, (table) =>
          table.add(scheduleInput(record), at),
        );
        if (result.ok) {
          scheduleTable.add({ ...scheduleInput(record), id: result.record.id }, at);
          rescheduleScheduleTick();
        } else {
          fail(result.error);
        }
      } else if (op === 'schedule-pause') {
        const id = str(record['id']);
        const result = await writeMutatedSchedule(service, (table) => table.pause(id));
        if (result.ok) {
          scheduleTable.pause(id);
          rescheduleScheduleTick();
        } else {
          fail(result.error);
        }
      } else if (op === 'schedule-set-catchup') {
        const id = str(record['id']);
        const catchUp = record['catchUp'];
        const result = await writeMutatedSchedule(service, (table) =>
          table.setCatchUp(id, catchUp),
        );
        if (result.ok) {
          scheduleTable.setCatchUp(id, catchUp);
          rescheduleScheduleTick();
        } else {
          fail(result.error);
        }
      } else if (op === 'schedule-resume') {
        const at = record['at'] === undefined ? new Date() : new Date(String(record['at']));
        const id = str(record['id']);
        const result = await writeMutatedSchedule(service, (table) => table.resume(id, at));
        if (result.ok) {
          scheduleTable.resume(id, at);
          rescheduleScheduleTick();
          // 点「继续」当场跑一次，再按时间表排下一次；runNow:false 只恢复不跑。
          // 继续本身已经办成：这次没跑成只发提醒，不把「继续」判成失败。
          if (record['runNow'] !== false) {
            const entry = scheduleTable.list().find((item) => item.id === id);
            const problem = entry === undefined ? '' : await runOnce(entry, 'resume', at);
            if (problem !== '') {
              emitNotice('schedule_running', `「${scheduleLabel(entry)}」已继续，${problem}`);
            }
          }
        } else {
          fail(result.error);
        }
      } else if (op === 'schedule-run-now') {
        const id = str(record['id']);
        const entry = scheduleTable.list().find((item) => item.id === id);
        if (entry === undefined) {
          const message = `任务安排没能完成：找不到调度条目（${id}）`;
          emitNotice('schedule_error', message);
          fail(message);
        } else {
          const at = record['at'] === undefined ? new Date() : new Date(String(record['at']));
          const problem = await runOnce(entry, 'manual', at);
          if (problem !== '') {
            fail(`「${scheduleLabel(entry)}」${problem}`);
          }
        }
      } else if (op === 'schedule-update') {
        const id = str(record['id']);
        const at = record['at'] === undefined ? new Date() : new Date(String(record['at']));
        const patch = {};
        for (const field of UPDATE_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(record, field)) {
            patch[field] = record[field];
          }
        }
        const result = await writeMutatedSchedule(service, (table) => table.update(id, patch, at));
        if (result.ok) {
          scheduleTable.update(id, patch, at);
          rescheduleScheduleTick();
        } else {
          fail(result.error);
        }
      } else if (op === 'schedule-remove') {
        const id = str(record['id']);
        let removed = false;
        try {
          removed = await service.remove(id);
        } catch (error) {
          const message = `调度存档删除失败，调度指令未执行：${errorMessage(error)}`;
          emitNotice('schedule_storage', message);
          fail(message);
        }
        if (failure === null && removed === false) {
          const message = `任务安排没能完成：找不到调度条目（${id}）`;
          emitNotice('schedule_error', message);
          fail(message);
        }
        if (failure === null) {
          try {
            scheduleTable.remove(id);
          } catch (error) {
            const message = `任务安排没能完成：${errorMessage(error)}`;
            emitNotice('schedule_error', message);
            fail(message);
          }
          // 条目已删：等确认的登记和等空闲的提醒一起清掉，确认帧回来不会再记账或卡住别的条目。
          for (const [taskId, ack] of [...awaitingBoardAck]) {
            if (ack.entryId === id) {
              awaitingBoardAck.delete(taskId);
            }
          }
          deferredNotices.delete(id);
          tickAttemptedAt.delete(id);
          pendingMissed.delete(id);
          runHistory.drop(id);
          rescheduleScheduleTick();
        }
      } else if (op !== 'schedule-list') {
        return;
      } else {
        // 壳在握手后才接插件事件；启动补跑早于握手，任务清单那帧状态到不了壳侧。
        // 列表查询时让任务清单重发一帧，保证补跑出来的任务在界面与调试快照里都看得到。
        emitTaskBoard('state', {});
      }
    } catch (error) {
      const message = `任务安排没能完成（操作：${op}，原因：${errorMessage(error)}）`;
      emitNotice('schedule_error', message);
      fail(message);
    }
    emitState(requestId, failure);
  }

  const startupService = storeService();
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
      emitNotice('schedule_storage', `调度存档读取失败，已按空表启动：${errorMessage(error)}`);
    }
  }
  scheduleTable = createScheduleTable({ initial: storedSchedules });
  if (startupService !== null && typeof startupService.listRuns === 'function') {
    try {
      runHistory.load(await startupService.listRuns());
    } catch (error) {
      emitNotice(
        'schedule_storage',
        `定时任务的历次运行记录读不出来，这次从空的记起：${errorMessage(error)}`,
      );
    }
  }
  // 装载时就记住派活暂停状态：暂停中错过的、恢复后第一拍要补。
  lastDispatchPaused = dispatchPaused();
  for (const skipped of scheduleTable.skipped) {
    emitNotice('schedule_skipped', `调度存档条目「${skipped.id}」已跳过：${skipped.reason}`);
  }

  ctx.effect(() => {
    const stopCommand = ctx.on(SCHEDULE_COMMAND_EVENT, (payload) => {
      void handleScheduleCommand(isRecord(payload) ? payload : {}).catch((error) => {
        emitNotice('schedule_error', `任务安排没能完成（原因：${errorMessage(error)}）`);
        emitState();
      });
    });
    const stopBoard = ctx.on(TASK_BOARD_STATE_EVENT, (payload) => {
      // 任务清单第一次回状态说明它已经订阅好了，这时才补跑，补跑事件不会再丢。
      startStartupCatchUp();
      const record = isRecord(payload) ? payload : {};
      // ACK 必须来自任务清单自身：别处的状态快照里也有 tasks，拿它当回帧会把没进清单的当成已接收。
      if (str(record['pluginId']) !== 'task-board') {
        return;
      }
      const board = isRecord(record['state']) ? record['state'] : {};
      const tasks = Array.isArray(board['tasks']) ? board['tasks'] : [];
      const recorded = settleBoardAcks(tasks).recorded;
      if (recorded) {
        void saveSchedules(storeService());
      }
      // 记了 lastRun 或运行记录有变：主动播一帧，界面上的「上次运行」「下次运行」跟着变。
      if (runHistory.applyBoardTasks(tasks) || recorded) {
        emitState();
      }
    });
    // 成员交回：记这次的结果正文（去掉交回格式），界面按次打开。
    const stopAttention = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      if (runHistory.applyAttention(payload)) {
        emitState();
      }
    });
    return () => {
      stopping = true;
      scheduleTickHandle?.dispose();
      startupCatchUpFallback?.dispose();
      stopCommand?.();
      stopBoard?.();
      stopAttention?.();
      pendingMissed.clear();
    };
  }, 'schedule:events');

  // 补跑不在这里跑：此时任务清单插件还没订阅，补跑派出去的活会被丢掉。
  // 改为等任务清单回第一帧状态再跑，见 startStartupCatchUp；等不到就 15 秒后兜底。
  startupCatchUpFallback =
    setTimeoutFn === null ? null : setTimeoutFn(() => startStartupCatchUp(), BOARD_ACK_TIMEOUT_MS);
  // 装载完先排第一拍；节拍走基座登记的定时器，卸载时收回，泄漏检查也数得到。
  rescheduleScheduleTick();
  emitState();
  return undefined;
}
