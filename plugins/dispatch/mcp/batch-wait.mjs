/* global process, setTimeout */
/**
 * 一批在做的活一起等：一个进程只开一条管道订阅，每件都走 wait.mjs 的 pollTask 判定，不另写一套。
 * 只在三种情况下返回：这一批在做的全交回；有未决决策门要本人拍板；有件失败到最终或没人可派、自动重派不了。
 * 派出、排队、单件交回、关自动派只记不退；除此以外只有 --timeout-min 这个上限会到点。
 * 进程被杀、风那条管道断了，先输出一行「等待中断：原因」再退。
 */
import { connectPipeBridge } from './server.mjs';
import { openPipePushStream, pollTask, statusText } from './wait.mjs';

/** 交回：待验收、已通过、已完成、交完。 */
const DONE_STATUSES = new Set(['submitted', 'accepted', 'completed', 'done']);
/** 最终没了的：作废、派活失败。 */
const FINAL_STATUSES = new Set(['cancelled', 'failed']);
/** 等重排、失联：任务中心不自动派，这两种没人点名就一直停着，算「没人可派、自动重派不了」。 */
const NEED_REDISPATCH_STATUSES = new Set(['replan', 'lost']);

/** 一拍的判定和单件那份一样：看到这些状态先回 pollTask，再由这一份决定要不要真退出。 */
export const BATCH_STOP_STATUSES = Object.freeze([
  'submitted',
  'accepted',
  'completed',
  'done',
  'stuck',
  'replan',
  'lost',
  'cancelled',
  'failed',
]);

/** 退出码：0 全交回，1 失败到最终或重派不了，2 到上限或等待中断，3 要本人拍板。 */
export const BATCH_EXIT = Object.freeze({
  allReturned: 0,
  failed: 1,
  timeout: 2,
  decision: 3,
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value) {
  return typeof value === 'string' ? value : '';
}

/** 这一批每件的记录：编号、最近一次看到的状态、提交号、改动落在哪个目录。 */
export function createBatchWatch(taskIds) {
  const items = new Map();
  for (const taskId of taskIds) {
    items.set(taskId, {
      taskId,
      status: '',
      title: '',
      commit: '',
      // 交回路径：这件的提交号和改动落在哪个目录，工作副本优先，其次仓库。
      path: '',
      returned: false,
      final: false,
      note: '',
      task: null,
    });
  }
  return { items, decisions: [], center: null };
}

/** 把一帧任务记进这件：状态、标题、提交号、交回路径。 */
function applyTask(item, task) {
  item.task = task;
  item.status = textOf(task.status);
  if (textOf(task.title) !== '') item.title = textOf(task.title);
  const submission = isRecord(task.submission) ? task.submission : {};
  if (textOf(submission.commit) !== '') item.commit = textOf(submission.commit);
  const workspace = isRecord(task.workspace) ? task.workspace : {};
  const path = textOf(workspace.path) !== '' ? textOf(workspace.path) : textOf(task.repoPath);
  if (path !== '') item.path = path;
}

/** 同一条回执里再读一遍：这一批每件到哪了、有没有未决决策门。 */
export function watchBatchReply(watch, reply) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  const state = isRecord(board?.state) ? board.state : {};
  const center = isRecord(state.center) ? state.center : null;
  if (center !== null) {
    watch.center = center;
    const tasks = Array.isArray(center.tasks) ? center.tasks : [];
    for (const task of tasks) {
      const item = isRecord(task) ? watch.items.get(textOf(task.id)) : undefined;
      if (item !== undefined) applyTask(item, task);
    }
  }
  // 决策门挂在任务中心的整份状态上：只有 taskId 在这一批里的未决门才算要我拍板。
  const decisions = Array.isArray(state.decisions) ? state.decisions : [];
  watch.decisions = decisions.filter(
    (decision) =>
      isRecord(decision) && decision.status === 'open' && watch.items.has(textOf(decision.taskId)),
  );
}

/**
 * 这一拍要不要把人叫醒：未决决策门（要本人拍板），或有件等着重排、失联、被停下放回（任务中心不自动派，没人点名就一直停着）。
 * 别的都不叫醒：派出、排队、进行中、待验收、卡住还没到最终，统统只记不退。
 */
export function batchAttentionOf(watch) {
  const decision = watch.decisions[0];
  if (decision !== undefined) {
    return {
      kind: 'decision',
      taskId: textOf(decision.taskId),
      decisionId: textOf(decision.id),
      question: textOf(decision.question),
    };
  }
  for (const item of watch.items.values()) {
    if (NEED_REDISPATCH_STATUSES.has(item.status)) {
      return {
        kind: 'no_redispatch',
        taskId: item.taskId,
        reason: statusText(item.status) + '的件不会自己重派，等你点名换人或放回',
      };
    }
    if (item.status === 'open' && isRecord(item.task) && isRecord(item.task.interrupted)) {
      return {
        kind: 'no_redispatch',
        taskId: item.taskId,
        reason:
          '这件中断了（风或电脑中途关掉过），等你选接着做（task_reassign）还是丢掉（task_cancel）',
      };
    }
    if (item.status === 'open' && isRecord(item.task) && item.task.held === true) {
      return {
        kind: 'no_redispatch',
        taskId: item.taskId,
        reason: '这件被停下放回排队，等你点名派或取消',
      };
    }
  }
  return null;
}

/** 一件怎么称呼：交回、失败到最终、等拍板、还是照状态说。 */
function labelOf(item, watch) {
  if (item.returned) return '已交回';
  if (item.final) return '失败到最终';
  if (watch.decisions.some((decision) => textOf(decision.taskId) === item.taskId)) return '等拍板';
  if (item.status === '') return '还没查到';
  return statusText(item.status);
}

function minutesOf(ms) {
  return Math.max(0, Math.round(ms / 60_000));
}

function statusLineOf(item) {
  if (item.status === '') return '状态：还没查到';
  return '状态：' + item.status + '（' + statusText(item.status) + '）';
}

/** 这一批的清单：每件的状态、提交号、交回路径，加上为什么叫醒。 */
export function describeBatch(watch, verdict, waitedMs) {
  const items = [...watch.items.values()];
  const returned = items.filter((item) => item.returned).length;
  const kind = verdict?.kind ?? 'timeout';
  let head;
  if (kind === 'all_returned') {
    head = '这一批 ' + items.length + ' 件都交回了';
  } else if (kind === 'decision') {
    const asked = verdict.question === '' ? '' : '（' + verdict.question + '）';
    head = '有未决决策门要你拍板：任务 ' + verdict.taskId + asked;
  } else if (kind === 'no_redispatch') {
    head = '重派不了，等你安排：任务 ' + verdict.taskId + '（' + verdict.reason + '）';
  } else if (kind === 'failed') {
    head = '有件失败到最终，不用再等：任务 ' + verdict.taskId;
  } else {
    head =
      '等了 ' +
      minutesOf(waitedMs) +
      ' 分钟，这一批还没全交回（已交回 ' +
      returned +
      '/' +
      items.length +
      ' 件）';
  }
  const lines = [head];
  lines.push('');
  for (const item of items) {
    lines.push(item.taskId + '：' + labelOf(item, watch));
    lines.push(statusLineOf(item));
    lines.push('提交号：' + (item.commit === '' ? '还没交' : item.commit));
    lines.push('交回路径：' + (item.path === '' ? '-' : item.path));
    if (item.note !== '') lines.push('说明：' + item.note);
    lines.push('');
  }
  return lines.join('\n');
}

/** pollTask 回来的这件记进清单：状态、提交号、交回路径、最终失败的原因。 */
function applyResultOf(item, result) {
  if (result !== null && result !== undefined && isRecord(result.task))
    applyTask(item, result.task);
  if (result !== null && result !== undefined && textOf(result.status) !== '') {
    item.status = textOf(result.status);
  }
  if (result !== null && result !== undefined && result.kind === 'settled') {
    if (!FINAL_STATUSES.has(item.status)) return;
    const task = isRecord(result.task) ? result.task : {};
    const review = isRecord(task.review) ? task.review : {};
    const reason =
      textOf(task.stuckReason) ||
      textOf(task.cancelReason) ||
      textOf(task.failureReason) ||
      textOf(review.note) ||
      '没交回结果';
    item.note = reason;
  }
}

/**
 * 一批一起等。sendCommand / pushes 由调用方给：一条管道、一条推送订阅共用给每件的 pollTask。
 * 回来的就是命令行要的 { code, output }：全交回 0，要拍板 3，失败到最终或重派不了 1，到上限 2。
 */
export async function waitForBatch({
  taskIds,
  timeoutMs,
  everyMs,
  sendCommand,
  pushes = null,
  interrupts = null,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  now = () => Date.now(),
}) {
  const watch = createBatchWatch(taskIds);
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let stopped = false;
  let wakeStop = () => undefined;
  let wakeAttention = () => undefined;
  const stopSignal = new Promise((done) => {
    wakeStop = done;
  });
  const attention = new Promise((done) => {
    wakeAttention = done;
  });
  const stopWith = (verdict) => {
    if (verdict === null || verdict === undefined || stopped) return;
    stopped = true;
    wakeStop();
    wakeAttention(verdict);
  };
  // 每件 pollTask 的 sendCommand 都过这一层：同一条回执顺手看整批到哪了、要不要叫醒。
  const watched = async (command) => {
    const reply = await sendCommand(command);
    watchBatchReply(watch, reply);
    stopWith(batchAttentionOf(watch));
    return reply;
  };
  /** 歇一拍：叫停了当场醒，不留挂着的定时器。 */
  const nap = (ms) => Promise.race([sleep(ms), stopSignal]);
  const runOne = async (item) => {
    for (;;) {
      if (stopped) return;
      const remaining = deadline - now();
      if (remaining <= 0) {
        if (item.note === '') item.note = '到上限还没交回';
        return;
      }
      const result = await pollTask({
        taskId: item.taskId,
        timeoutMs: remaining,
        everyMs,
        quietMs: 0,
        stopStatuses: BATCH_STOP_STATUSES,
        sendCommand: watched,
        pushes,
        sleep: nap,
        now,
        shouldStop: () => stopped,
      });
      applyResultOf(item, result);
      if (result.kind === 'stopped') return;
      if (result.kind === 'timeout') {
        if (item.note === '') item.note = '到上限还没交回';
        return;
      }
      if (result.kind === 'failed') {
        item.final = true;
        item.note = '派不出去：' + (textOf(result.failure?.reason) || '没报原因');
        return;
      }
      if (result.kind === 'settled') {
        if (DONE_STATUSES.has(item.status)) {
          item.returned = true;
          return;
        }
        if (FINAL_STATUSES.has(item.status)) {
          item.final = true;
          return;
        }
        // 卡住、等重排、失联：只记不退，歇一拍再看，别拿同一个状态当场再问一遍。
        await nap(everyMs);
        continue;
      }
      await nap(everyMs);
    }
  };
  const workers = [...watch.items.values()].map((item) => runOne(item).catch(() => undefined));
  const allDone = Promise.all(workers).then(() => null);
  const raced = [allDone, attention];
  if (interrupts !== null && interrupts !== undefined) raced.push(interrupts);
  const winner = await Promise.race(raced);
  stopWith({ kind: 'done' });
  if (winner !== null && winner !== undefined && winner.kind === 'interrupted') {
    return {
      code: BATCH_EXIT.timeout,
      output: '等待中断：' + (textOf(winner.reason) || '没报原因') + '\n',
      verdict: { kind: 'interrupted' },
    };
  }
  const items = [...watch.items.values()];
  let verdict = winner ?? null;
  if (verdict === null) {
    if (items.every((item) => item.returned)) {
      verdict = { kind: 'all_returned' };
    } else {
      const failed = items.find((item) => item.final);
      verdict =
        failed === undefined ? { kind: 'timeout' } : { kind: 'failed', taskId: failed.taskId };
    }
  }
  let code = BATCH_EXIT.failed;
  if (verdict.kind === 'all_returned') code = BATCH_EXIT.allReturned;
  else if (verdict.kind === 'decision') code = BATCH_EXIT.decision;
  else if (verdict.kind === 'timeout') code = BATCH_EXIT.timeout;
  return { code, output: describeBatch(watch, verdict, now() - startedAt), verdict };
}

/** 命令行这一批：一条管道、一条推送订阅，进程被杀或管道断了先说明白再退。 */
export async function runBatch({ taskIds, timeoutMs, everyMs }) {
  let closing = false;
  let wakeInterrupt = () => undefined;
  const interrupted = new Promise((done) => {
    wakeInterrupt = done;
  });
  const interruptWith = (reason) => {
    if (closing) return;
    wakeInterrupt({ kind: 'interrupted', reason });
  };
  const handlers = {
    SIGINT: () => interruptWith('进程被杀（SIGINT）'),
    SIGTERM: () => interruptWith('进程被杀（SIGTERM）'),
    SIGHUP: () => interruptWith('进程被杀（SIGHUP）'),
  };
  for (const [signal, handler] of Object.entries(handlers)) process.on?.(signal, handler);
  let bridge = null;
  const sendCommand = async (command) => {
    if (bridge === null) {
      bridge = await connectPipeBridge(undefined, () => interruptWith('管道断了：风那条管道断了'));
    }
    try {
      return await bridge.sendCommand(command);
    } catch (error) {
      bridge.close();
      bridge = null;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('管道断了')) interruptWith('管道断了：风那条管道断了');
      throw error;
    }
  };
  // 一条管道只订阅一次：这一批共用同一条推送流。
  const pushes = await openPipePushStream({ env: process.env });
  try {
    const { code, output } = await waitForBatch({
      taskIds,
      timeoutMs,
      everyMs,
      sendCommand,
      pushes,
      interrupts: interrupted,
    });
    await new Promise((done) => process.stdout.write(output, () => done()));
    return code;
  } finally {
    closing = true;
    for (const [signal, handler] of Object.entries(handlers)) process.off?.(signal, handler);
    bridge?.close();
  }
}
