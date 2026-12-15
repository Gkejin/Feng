/**
 * 定时任务的历次运行记录：每派出一次记一条（按任务编号认），成员交回、任务中心回帧时更新状态。
 * 结果只留正文（scheduledResultBody 去掉交回格式），界面按次打开看。
 * 记录经调度存档服务的 listRuns / putRun / removeRuns 落盘；老宿主没有这三个口子时只记在内存里。
 */
import { SCHEDULE_RUN_HISTORY_LIMIT, scheduledResultBody } from '@feng/contracts';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 交回首行「状态：没做完：原因」里的原因；做完或认不出回空串。 */
function notDoneReasonOf(text) {
  for (const line of String(text ?? '').split('\n')) {
    const bare = line
      .trim()
      .replace(/^[>*_#\s-]+/, '')
      .replace(/\*\*/g, '');
    const match = /^状态\s*[：:]\s*没做完\s*[：:]?\s*(.*)$/.exec(bare);
    if (match !== null) {
      return match[1].trim() === '' ? '成员说没做完' : match[1].trim();
    }
  }
  return '';
}

/**
 * @param {{
 *   store: () => any,
 *   now?: () => number,
 *   limit?: number,
 *   onError?: (message: string) => void,
 * }} options
 */
export function createRunHistory(options) {
  const storeOf = options.store;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const limit =
    Number.isInteger(options.limit) && options.limit > 0
      ? options.limit
      : SCHEDULE_RUN_HISTORY_LIMIT;
  const onError = typeof options.onError === 'function' ? options.onError : () => undefined;
  /** 条目 id → 运行记录（按开始时刻从早到晚）。 */
  const bySchedule = new Map();
  /** 任务编号 → 运行记录，节拍、补跑、手动跑都按任务编号认一次。 */
  const byTask = new Map();
  /** 会话编号 → 任务编号：成员交回事件只带会话编号。 */
  const taskOfSession = new Map();

  function persist(run) {
    const service = storeOf();
    if (service === null || typeof service?.putRun !== 'function') return;
    try {
      service.putRun({ ...run });
    } catch (error) {
      onError(
        `定时任务「${run.scheduleId}」这次的运行记录没存上：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function index(run) {
    byTask.set(run.taskId, run);
    taskOfSession.set(run.sessionId, run.taskId);
    const list = bySchedule.get(run.scheduleId) ?? [];
    const at = list.findIndex((item) => item.id === run.id);
    if (at === -1) list.push(run);
    else list[at] = run;
    bySchedule.set(run.scheduleId, list);
  }

  /** 超出上限从最早的删起：内存和存档一起删。 */
  function trim(scheduleId) {
    const list = bySchedule.get(scheduleId) ?? [];
    if (list.length <= limit) return;
    const dropped = list.splice(0, list.length - limit);
    for (const run of dropped) {
      byTask.delete(run.taskId);
      taskOfSession.delete(run.sessionId);
    }
    const service = storeOf();
    if (service !== null && typeof service?.removeRuns === 'function') {
      try {
        service.removeRuns(
          scheduleId,
          dropped.map((run) => run.id),
        );
      } catch {
        // 删旧记录没成不影响新记录：下次超出时再删一次。
      }
    }
  }

  function update(run, patch) {
    const next = { ...run, ...patch };
    index(next);
    persist(next);
    return next;
  }

  return {
    /** 启动时把存档里的运行记录读进来；坏行存档那边已经跳过。 */
    load(records) {
      if (!Array.isArray(records)) return;
      for (const raw of records) {
        if (!isRecord(raw)) continue;
        const id = str(raw['id']);
        const scheduleId = str(raw['scheduleId']);
        const taskId = str(raw['taskId']);
        if (id === '' || scheduleId === '' || taskId === '') continue;
        index({ ...raw });
      }
      for (const scheduleId of [...bySchedule.keys()]) trim(scheduleId);
    },

    /** 派出去了：记一条在跑的。同一个任务编号已经记过就不重记。 */
    start({ scheduleId, taskId, sessionId, trigger, plannedAt }) {
      if (byTask.has(taskId)) return byTask.get(taskId);
      const run = {
        id: taskId,
        scheduleId,
        taskId,
        sessionId,
        trigger,
        plannedAt,
        startedAt: new Date(now()).toISOString(),
        status: 'running',
        finishedAt: null,
        result: null,
        error: null,
      };
      index(run);
      persist(run);
      trim(scheduleId);
      return run;
    },

    /**
     * 成员这一轮出结果了（member/attention）：做完记正文，中断或「没做完」记原因。
     * 等批准、等回答这类不收尾。已经由任务中心回帧收成做完、还没正文的，这里补上正文。
     * 返回有没有改动。
     */
    applyAttention(payload) {
      const record = isRecord(payload) ? payload : {};
      const taskId = taskOfSession.get(str(record['sessionId']));
      if (taskId === undefined) return false;
      const run = byTask.get(taskId);
      if (run === undefined) return false;
      const reason = str(record['reason']);
      const finishedAt = new Date(now()).toISOString();
      if (reason === 'completed') {
        const raw = str(record['lastReply']) || str(record['body']);
        const notDone = notDoneReasonOf(raw);
        if (run.status === 'running' || (run.status === 'done' && run.result === null)) {
          const body = scheduledResultBody(raw);
          update(
            run,
            notDone === ''
              ? {
                  status: 'done',
                  finishedAt: run.finishedAt ?? finishedAt,
                  result: body === '' ? null : body,
                  error: null,
                }
              : {
                  status: 'failed',
                  finishedAt: run.finishedAt ?? finishedAt,
                  result: body === '' ? null : body,
                  error: notDone,
                },
          );
          return true;
        }
        return false;
      }
      if (reason === 'aborted' && run.status === 'running') {
        const why = [str(record['title']), str(record['body'])].filter((item) => item !== '');
        update(run, {
          status: 'failed',
          finishedAt,
          error: why.length === 0 ? '成员会话中途断了' : why.join('：').slice(0, 500),
        });
        return true;
      }
      return false;
    },

    /**
     * 任务清单回帧：这次那件已经做完或被取消了，还没收尾的跟着收；回帧不带正文，正文等成员交回事件补。
     * 返回有没有改动。
     */
    applyBoardTasks(tasks) {
      let changed = false;
      for (const task of Array.isArray(tasks) ? tasks : []) {
        if (!isRecord(task)) continue;
        const run = byTask.get(str(task['id']));
        if (run === undefined || run.status !== 'running') continue;
        const status = str(task['status']);
        if (status === 'done') {
          update(run, { status: 'done', finishedAt: new Date(now()).toISOString() });
          changed = true;
        } else if (status === 'cancelled') {
          update(run, {
            status: 'failed',
            finishedAt: new Date(now()).toISOString(),
            error: '这次的活在任务中心被取消了',
          });
          changed = true;
        }
      }
      return changed;
    },

    /** 某条任务的运行记录，最新的在前。 */
    runsOf(scheduleId) {
      return [...(bySchedule.get(scheduleId) ?? [])].reverse().map((run) => ({ ...run }));
    },

    /** 删任务时一起丢掉（存档那边由 remove 连带删）。 */
    drop(scheduleId) {
      for (const run of bySchedule.get(scheduleId) ?? []) {
        byTask.delete(run.taskId);
        taskOfSession.delete(run.sessionId);
      }
      bySchedule.delete(scheduleId);
    },
  };
}
