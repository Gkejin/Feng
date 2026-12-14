/* global process, setTimeout */
/** 等 dispatch_task 派出去的那件交回：按间隔查任务中心，交回就退出；脚本退出码就是通知。
 *  判完成的逻辑（pollTask）MCP 的 task_wait 和命令行都走这一份，别各写一套。 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectPipeBridge } from './server.mjs';

const DEFAULT_TIMEOUT_MIN = 90;
const DEFAULT_EVERY_SEC = 20;
/** 盯输出：同一件同一类 10 秒内只打一行；断线重连等多久再试；连着几次查不动就重连。 */
const STREAM_DEDUP_MS = 10_000;
const STREAM_RECONNECT_MS = 5_000;
const STREAM_QUERY_FAILURES = 3;
const DONE_STATUSES = new Set(['accepted', 'completed', 'done', 'submitted']);
const FAILED_STATUSES = new Set(['cancelled', 'failed', 'lost']);
/** task_wait 等交回时看到这些状态就回来：待验收、已通过、卡住（含没做成等重新安排的）、失联、已取消。 */
export const WAIT_STOP_STATUSES = Object.freeze([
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

/** 状态的中文名：回来报的时候用，别让模型自己猜。 */
const STATUS_TEXT = Object.freeze({
  open: '排队中',
  claimed: '进行中',
  submitted: '待验收',
  accepted: '已通过',
  stuck: '卡住',
  replan: '卡住',
  lost: '失联',
  cancelled: '已取消',
  failed: '派活失败',
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function statusText(status) {
  const label = STATUS_TEXT[status];
  return label === undefined ? (status === '' ? '未知' : status) : label;
}

function clockText(at) {
  const date = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function positiveArg(argv, index, flag, fallback) {
  const arg = argv[index];
  if (arg === flag) {
    const raw = argv[index + 1];
    const value = Number(raw);
    if (raw === undefined || !Number.isFinite(value) || value <= 0) {
      throw new Error(`${flag} 要给正数`);
    }
    return { value, next: index + 2 };
  }
  if (arg.startsWith(`${flag}=`)) {
    const value = Number(arg.slice(flag.length + 1));
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${flag} 要给正数`);
    return { value, next: index + 1 };
  }
  return { value: fallback, next: index };
}

/**
 * 命令行参数：<taskId> 加可选的超时、间隔（分钟、秒）；--batch 后面跟一批编号一起等。
 * 单件和一批的超时、间隔同一套，缺一个都不许。
 */
export function parseArgs(argv) {
  let taskId = '';
  let batch;
  let stream = false;
  let timeoutMin = DEFAULT_TIMEOUT_MIN;
  let everySec = DEFAULT_EVERY_SEC;
  for (let i = 0; i < argv.length;) {
    const arg = argv[i];
    if (arg === '--timeout-min' || arg.startsWith('--timeout-min=')) {
      const parsed = positiveArg(argv, i, '--timeout-min', timeoutMin);
      timeoutMin = parsed.value;
      i = parsed.next;
    } else if (arg === '--every-sec' || arg.startsWith('--every-sec=')) {
      const parsed = positiveArg(argv, i, '--every-sec', everySec);
      everySec = parsed.value;
      i = parsed.next;
    } else if (arg === '--stream') {
      stream = true;
      i += 1;
    } else if (arg === '--batch') {
      batch = batch ?? [];
      i += 1;
    } else if (!arg.startsWith('--') && batch !== undefined) {
      // --batch 后面不是旗标的都当编号收，重复的只留一次。
      if (!batch.includes(arg)) batch.push(arg);
      i += 1;
    } else if (!arg.startsWith('--') && taskId === '') {
      taskId = arg;
      i += 1;
    } else {
      throw new Error(`不认识的参数：${arg}`);
    }
  }
  if (batch !== undefined && batch.length === 0) throw new Error('--batch 后面要给至少一个 taskId');
  if (batch !== undefined && taskId !== '') throw new Error('一件活和一批活别一起等');
  if (stream && batch !== undefined) throw new Error('--stream 和 --batch 别一起用');
  if (!stream && batch === undefined && taskId === '') throw new Error('缺 taskId');
  const shared = { timeoutMs: timeoutMin * 60_000, everyMs: everySec * 1000 };
  if (stream) return { stream: true, ...shared };
  return batch === undefined ? { taskId, ...shared } : { batch, ...shared };
}

/**
 * 派出去的活记在任务中心（dispatch/state 只记派活回执，没有交回正文）。
 * query_task 走的是任务中心的旧队列 tasks，这里直接读同一份 state 的 center.tasks。
 */
export function taskFromReply(reply, taskId) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  const center = isRecord(board?.state?.center) ? board.state.center : null;
  const centerTasks = Array.isArray(center?.tasks) ? center.tasks : [];
  const task = centerTasks.find((item) => isRecord(item) && item.id === taskId) ?? null;
  if (task !== null) return { task, failure: null, center, fromCenter: true };
  // 旧任务队列里同编号那件（dispatch_task 派的活两边都记）状态永远停在 queued：
  // 只当兜底，fromCenter 为 false 时调用方先按编号去任务中心取已结束的那份（见 pollTask）。
  const legacyTasks = Array.isArray(board?.state?.tasks) ? board.state.tasks : [];
  const old = legacyTasks.find((item) => isRecord(item) && item.id === taskId) ?? null;
  if (old !== null) return { task: old, failure: null, center, fromCenter: false };
  const dispatch = states['dispatch/state'];
  const failures = Array.isArray(dispatch?.state?.dispatchFailures)
    ? dispatch.state.dispatchFailures
    : [];
  const failure = failures.find((item) => isRecord(item) && item.taskId === taskId) ?? null;
  return { task: null, failure, center, fromCenter: false };
}

/** lookup 命令的请求编号自己排：每发一次取一件或一批已结束的件的全量字段。 */
let lookupSeq = 0;

/** 取已结束的件用的一条命令：广播里只有未结束的件，回执按 requestId 认。 */
export function lookupCommandOf(taskIds) {
  lookupSeq += 1;
  const requestId = `center-lookup-${process.pid}-${lookupSeq}`;
  return {
    requestId,
    command: {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: {
        op: 'center',
        action: 'lookup',
        input: Array.isArray(taskIds) ? { taskIds } : {},
        requestId,
      },
    },
  };
}

/** lookup 的回执里按请求编号认这次的结果；没认到回 null，不拿别人的回执当自己的。 */
export function lookedUpTasks(reply, requestId) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  const center = isRecord(board?.state?.center) ? board.state.center : null;
  const result = center?.lastResult;
  if (!isRecord(result) || result.requestId !== requestId) return null;
  return Array.isArray(result.tasks) ? result.tasks : null;
}

/** 在线载荷只带未结束的件、另带 finishedTotal；直写和离线回的本就是全量，不用再补取。 */
export function activeOnlyCenter(center) {
  return isRecord(center) && typeof center['finishedTotal'] === 'number';
}

/** 同一个判断，看整份回包。 */
export function activeOnlyPayload(reply) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  return activeOnlyCenter(isRecord(board?.state?.center) ? board.state.center : null);
}

/** 单独取一件的全量字段：查不到、连不上、回执丢了都回 null，绝不抛。 */
export async function lookUpTask(sendCommand, taskId) {
  const { requestId, command } = lookupCommandOf([taskId]);
  try {
    const tasks = lookedUpTasks(await sendCommand(command), requestId);
    if (!Array.isArray(tasks)) return null;
    return tasks.find((item) => isRecord(item) && item.id === taskId) ?? null;
  } catch {
    return null;
  }
}

/** 编号在派活那边有没有着落：还排着队、正在派、已经记过失败都不算编不出来。 */
function dispatchHas(taskId, reply) {
  if (taskId === '') return false;
  const states = isRecord(reply?.states) ? reply.states : {};
  const dispatch = states['dispatch/state'];
  const state = isRecord(dispatch?.state) ? dispatch.state : {};
  const inList = (list) =>
    (Array.isArray(list) ? list : []).some((item) => isRecord(item) && item.taskId === taskId);
  return (
    inList(state.dispatchFailures) ||
    inList(state.dispatchRecords) ||
    (Array.isArray(state.deferredTaskIds) && state.deferredTaskIds.includes(taskId))
  );
}

/**
 * 最近一次动静：进展（progress.at）、这件任务的最后一条事件、任务更新时间，取时间最晚那次。
 * 事件和进展都是查到什么报什么，不自己记轮次，所以离线/管道断了也不丢。
 */
export function lastActivityOf(task, center, taskId) {
  if (task === null) return null;
  const candidates = [];
  const progress = isRecord(task.progress) ? task.progress : null;
  if (progress !== null && typeof progress.at === 'number') {
    const who = typeof progress.by === 'string' && progress.by !== '' ? progress.by : '';
    const body = typeof progress.text === 'string' ? progress.text : '';
    candidates.push({
      at: progress.at,
      text: body === '' ? '有进展' : `进展：${who === '' ? '' : who + '：'}${body}`,
    });
  }
  const events = Array.isArray(center?.events) ? center.events : [];
  for (const event of events) {
    if (isRecord(event) && event.taskId === taskId && typeof event.at === 'number') {
      candidates.push({
        at: event.at,
        text:
          typeof event.text === 'string' && event.text !== ''
            ? event.text
            : (event.kind ?? '有动静'),
      });
    }
  }
  if (typeof task.updatedAt === 'number') {
    candidates.push({ at: task.updatedAt, text: '任务更新' });
  }
  let best = null;
  for (const candidate of candidates) {
    if (best === null || candidate.at > best.at) best = candidate;
  }
  return best;
}

/** 放回队里：做过的任务又回到排队中（open），才算交回来；刚发布还没人领的不算。 */
export function returnedToQueue(task, center, taskId) {
  if (task === null || task.status !== 'open') return false;
  if (typeof task.lastMemberId === 'string' && task.lastMemberId !== '') return true;
  const events = Array.isArray(center?.events) ? center.events : [];
  return events.some(
    (event) =>
      isRecord(event) &&
      event.taskId === taskId &&
      (event.kind === 'requeued' || event.kind === 'reassigned'),
  );
}

function snapshot(kind, taskId, last, status, waitedMs, extra = {}) {
  return {
    kind,
    taskId,
    status,
    waitedMs,
    task: last?.task ?? null,
    failure: last?.failure ?? null,
    center: last?.center ?? null,
    activity: last?.activity ?? null,
    ...extra,
  };
}

/** 任务中心只给了种类、没写原因时，照种类说句人话。 */
const FAILURE_KIND_LABELS = Object.freeze({
  cannot_start: '起不来',
  crashed: '会话崩了',
  paused: '会话被叫停',
  not_logged_in: '没登录',
  quota: '额度用完了',
});

/** 一条失败怎么读：谁、为什么、还要不要派给他。任务中心的失败和派活回执的失败都照这一份读。 */
function failureLineOf(failure) {
  const who =
    typeof failure?.memberId === 'string' && failure.memberId !== '' ? failure.memberId : '成员';
  const kind = typeof failure?.kind === 'string' ? failure.kind : '';
  const message = typeof failure?.message === 'string' ? failure.message : '';
  const reason =
    message !== ''
      ? message
      : FAILURE_KIND_LABELS[kind] !== undefined
        ? FAILURE_KIND_LABELS[kind]
        : kind !== ''
          ? kind
          : '没报原因';
  const tail = failure?.final === true ? '不再派给他' : '已换人重派';
  return `${who}：${reason}（${tail}）`;
}

/**
 * 按间隔查一件活，查到有结果就回来：交回/失败/久无动静/超时/编号编不出来。
 * 命令行和 MCP 的 task_wait 共用这一份；sendCommand 可注入（测试传假的），
 * 风没开、管道断了都只当还没交回，下一拍重连再查，绝不报错退出。
 * stopStatuses：看到这些状态就立刻回来（task_wait 用 WAIT_STOP_STATUSES，命令行只认交回/失败）。
 * pushes：订阅到的管道推送（{ next() }）；有推送就先醒，everyMs 那一拍只当兜底。
 * pushes 为 null、订阅不上或这条管道不支持推送时，行为和以前一样：照旧按 everyMs 查。
 * quietMs > 0 时，最近一次动静早于这么长时间就先回来报「可能卡住」；0 表示不查。
 * 排队中（open）的件带着 blocked 原因：从第一次看到这个原因起超过 quietMs 也先回来报「可能卡住」，
 * 文案里带原因；blocked 变了重新计时，不再被挡就清掉；quietMs 为 0 时不查。
 * missingIsError：编号在任务中心和派活那里都认不到时，直接回来报编号不存在。
 * shouldStop：给了就每拍问一次，说停就当场收手回 stopped——一批一起等的那种场景靠它撤掉还在等的件。
 * unreachableMs > 0 时，连续这么久一条回话都没拿到（风关着、管道不通、风卡住）就回 unreachable，
 * 带上最后一次的错，不再一声不吭等到超时；0 表示不查（命令行照旧一直等风开）。
 * onTick：每拍查完调一次 { waitedMs, status, reached, error }，task_wait 拿它定期回进度。
 */
export async function pollTask({
  taskId,
  timeoutMs,
  everyMs,
  quietMs = 0,
  stopStatuses = WAIT_STOP_STATUSES,
  missingIsError = false,
  shouldStop = null,
  unreachableMs = 0,
  onTick = null,
  sendCommand,
  pushes = null,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  now = () => Date.now(),
}) {
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let last = { task: null, failure: null, center: null, activity: null };
  // 排队件被挡：第一次看到这个 blocked 的时间，换了原因就从头算。
  let blockedSince = { value: '', at: 0 };
  // 这件活上次看到失败了几条：第一次看到只记基线，之后每多一条就当场回来带原因。
  let failuresSeen = null;
  // 最近一次拿到回话的时刻和最后一次的错：连续拿不到回话太久就带着错回来。
  let reachedAt = startedAt;
  let lastError = '';
  for (;;) {
    // 外面已经不用再等了（一批里别的件先有了结果）：当场收手，别再挂一拍。
    if (typeof shouldStop === 'function' && shouldStop()) {
      return snapshot(
        'stopped',
        taskId,
        last,
        last.task === null ? '' : String(last.task.status ?? ''),
        now() - startedAt,
      );
    }
    let reply = null;
    try {
      reply = await sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state', taskId },
      });
    } catch (error) {
      // 风没开、还没起来或管道中途断了：不报错，下一拍重连再查。
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (reply !== null) reachedAt = now();
    if (typeof onTick === 'function') {
      try {
        onTick({
          waitedMs: now() - startedAt,
          status: last.task === null ? '' : String(last.task.status ?? ''),
          reached: reply !== null,
          error: reply === null ? lastError : '',
        });
      } catch {
        // 回进度出错不影响等。
      }
    }
    if (reply === null && unreachableMs > 0 && now() - reachedAt >= unreachableMs) {
      return snapshot(
        'unreachable',
        taskId,
        last,
        last.task === null ? '' : String(last.task.status ?? ''),
        now() - startedAt,
        { error: lastError, unreachedMs: now() - reachedAt },
      );
    }
    if (reply !== null) {
      const found = taskFromReply(reply, taskId);
      // 已结束的件不在广播里：任务中心里没认到（查不到、或只在旧队列里认到个停在 queued 的）
      // 就按编号单独取一次，dispatch_task 派的活验收通过后才等得到它结束。
      if (!found.fromCenter && activeOnlyPayload(reply)) {
        const lookedUp = await lookUpTask(sendCommand, taskId);
        if (lookedUp !== null) found.task = lookedUp;
      }
      const { task, failure, center } = found;
      const activity = lastActivityOf(task, center, taskId);
      last = { task, failure, center, activity };
      if (task === null) {
        if (failure !== null) {
          return snapshot('failed', taskId, last, 'failed', now() - startedAt);
        }
        if (missingIsError && !dispatchHas(taskId, reply)) {
          return snapshot('missing', taskId, last, '', now() - startedAt);
        }
      } else {
        // 成员起不来、会话崩、换人：失败比开始等的时候多了，当场回来，带上新增的原因，
        // 不用等到这件真交回或租约到期。
        const failures = Array.isArray(task.failures) ? task.failures : [];
        if (failuresSeen === null) {
          failuresSeen = failures.length;
        } else if (failures.length > failuresSeen) {
          const added = failures.slice(failuresSeen);
          return snapshot(
            'member_failed',
            taskId,
            last,
            String(task.status ?? ''),
            now() - startedAt,
            {
              failures: added,
            },
          );
        }
        const status = String(task.status ?? '');
        if (stopStatuses.includes(status)) {
          return snapshot('settled', taskId, last, status, now() - startedAt);
        }
        if (status === 'open' && returnedToQueue(task, center, taskId)) {
          return snapshot('settled', taskId, last, 'open', now() - startedAt);
        }
        const blocked = String(task.blocked ?? '');
        if (status === 'open' && blocked !== '' && quietMs > 0) {
          if (blockedSince.value !== blocked) blockedSince = { value: blocked, at: now() };
          if (now() - blockedSince.at >= quietMs) {
            return snapshot('quiet', taskId, last, status, now() - startedAt);
          }
        } else if (blockedSince.value !== '') {
          blockedSince = { value: '', at: 0 };
        }
        if (quietMs > 0 && activity !== null && now() - activity.at >= quietMs) {
          return snapshot('quiet', taskId, last, status, now() - startedAt);
        }
      }
    }
    if (now() >= deadline)
      return snapshot(
        'timeout',
        taskId,
        last,
        last.task === null ? '' : String(last.task.status ?? ''),
        now() - startedAt,
      );
    // 等下一拍：订阅了推送就先被推送叫醒，没推送（或推送接不上）就等满 everyMs，兜底照旧。
    const tick = Promise.resolve().then(() => sleep(everyMs));
    if (pushes !== null && typeof pushes.next === 'function') {
      const pushed = Promise.resolve()
        .then(() => pushes.next())
        .catch(() => undefined);
      await Promise.race([tick, pushed]);
    } else {
      await tick;
    }
  }
}

/**
 * 等交回时订阅管道推送：连不上、这条管道不支持推送（老版本的风）都回 null，
 * pollTask 收到 null 就照旧按间隔查。
 */
export async function openPipePushStream({
  taskId = '',
  env = process.env,
  events,
  createConnection,
} = {}) {
  try {
    const contracts = await import('@feng/contracts');
    if (typeof contracts.openTaskMcpPushStream !== 'function') return null;
    if (typeof contracts.resolveTaskMcpPushTarget !== 'function') return null;
    const target = await contracts.resolveTaskMcpPushTarget(env);
    if (target === null) return null;
    return await contracts.openTaskMcpPushStream({
      ...target,
      taskId,
      ...(events === undefined ? {} : { events }),
      ...(createConnection === undefined ? {} : { createConnection }),
    });
  } catch {
    return null;
  }
}

/* ============================ --stream：后台盯输出 ============================ */

/** 盯输出看到这些状态就打一行；排队、进行中、待派不吵。 */
const STREAM_STATUS_KINDS = Object.freeze({
  submitted: '交回',
  accepted: '交回',
  completed: '交回',
  done: '交回',
  stuck: '卡住',
  replan: '卡住',
  lost: '失联',
  cancelled: '出错',
  failed: '出错',
});
/** 中心事件里要报的：换人、卡住、失联；进展、心跳、提交记录都不打。 */
const STREAM_EVENT_KINDS = Object.freeze({
  reassigned: '换人',
  requeued: '换人',
  stuck: '卡住',
  lost: '失联',
  watch_alert: '预警',
});

function streamText(value) {
  return typeof value === 'string' ? value : '';
}

/** 盯输出的时间戳到秒：后台看的是哪一时辰动的，分钟太粗。 */
function streamClockText(at) {
  const date = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 盯输出的记性：上次状态、看过哪些事件、10 秒内打过哪些、还没补的已结束件。 */
export function createStreamReporter() {
  return {
    tasks: new Map(),
    events: new Set(),
    printed: new Map(),
    vanished: [],
    lookups: new Map(),
    finished: new Set(),
    notices: [],
    failures: 0,
    started: false,
  };
}

/** 一行只写一件事；同一件同一类 10 秒内压掉，不重复刷屏。 */
export function streamLineAt(reporter, taskId, kind, text, at) {
  const id = streamText(taskId) || '-';
  const key = `${id}\0${kind}`;
  const last = reporter.printed.get(key);
  if (last !== undefined && at - last < STREAM_DEDUP_MS) return null;
  reporter.printed.set(key, at);
  return `${streamClockText(at)} ${id} ${kind}：${text}`;
}

/** 状态变了怎么报一句话：结果、卡住原因、失联原因、失败原因都照任务中心记的写。 */
function streamStatusLine(reporter, task, at) {
  const status = streamText(task?.status);
  const kind = STREAM_STATUS_KINDS[status];
  if (kind === undefined) return null;
  let text;
  if (kind === '交回') {
    text = `已交回：${streamText(task.review?.note) || streamText(task.submission?.summary) || '已完成'}`;
  } else if (kind === '卡住') {
    text = `${statusText(status)}：${streamText(task.stuckReason) || streamText(task.blocked) || '久无动静'}`;
  } else if (kind === '失联') {
    text = `失联：${streamText(task.failureReason) || '成员联系不上'}`;
  } else {
    text = `出错：${streamText(task.failureReason) || streamText(task.review?.note) || statusText(status)}`;
  }
  return streamLineAt(reporter, task.id, kind, text, at);
}

/** 失败表多了一条：最终不派的报出错，换人重派的报换人。 */
function streamFailureLine(reporter, taskId, failure, at) {
  const kind = failure?.final === true ? '出错' : '换人';
  return streamLineAt(reporter, taskId, kind, failureLineOf(failure), at);
}

function streamEventKey(event) {
  return [
    streamText(event?.taskId),
    streamText(event?.kind),
    typeof event?.at === 'number' ? String(event.at) : '',
    streamText(event?.text),
  ].join('\0');
}

/** 中心事件只报一次：同一帧在多拍里反复出现也不再打。 */
function streamEventLine(reporter, event, at) {
  const kind = STREAM_EVENT_KINDS[streamText(event?.kind)];
  const key = streamEventKey(event);
  const known = reporter.events.has(key);
  reporter.events.add(key);
  if (reporter.events.size > 200) reporter.events.delete(reporter.events.values().next().value);
  if (kind === undefined || known || streamText(event?.taskId) === '') return null;
  const text = streamText(event.text) || (kind === '换人' ? '换人接着做' : statusText(kind));
  return streamLineAt(reporter, event.taskId, kind, `${kind}：${text}`, at);
}

/** dispatch_notice 那一帧：种类是派活插件给的，正文是它写的那句话。 */
function streamNoticeLine(reporter, notice, at) {
  const kind = streamText(notice?.kind);
  const text = streamText(notice?.message);
  return streamLineAt(
    reporter,
    streamText(notice?.taskId) || '-',
    '派活通知',
    `${kind || '通知'}：${text || '派活插件报了件事'}`,
    at,
  );
}

/** 一拍回执里有哪些新动静：状态、新失败、中心事件、攒着的派活通知。 */
export function streamLinesOfReply(reporter, reply, at) {
  const lines = [];
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  const center = isRecord(board?.state?.center) ? board.state.center : null;
  if (!isRecord(center)) return lines;
  const events = Array.isArray(center.events) ? center.events : [];
  if (!reporter.started) {
    // 开盯之前就有的事件不当新动静，只记下来：重连时旧事件也不会再打一遍。
    reporter.started = true;
    for (const event of events) reporter.events.add(streamEventKey(event));
    reporter.notices.length = 0;
  }
  const tasks = Array.isArray(center.tasks) ? center.tasks : [];
  const activeIds = new Set();
  for (const task of tasks) {
    if (!isRecord(task) || streamText(task.id) === '') continue;
    const id = streamText(task.id);
    activeIds.add(id);
    const status = streamText(task.status);
    const failures = Array.isArray(task.failures) ? task.failures : [];
    const prev = reporter.tasks.get(id);
    if (prev === undefined) {
      reporter.tasks.set(id, { status, failures: failures.length });
      continue;
    }
    if (status !== prev.status && status !== '') {
      const line = streamStatusLine(reporter, task, at);
      if (line !== null) lines.push(line);
    }
    if (failures.length > prev.failures) {
      for (const failure of failures.slice(prev.failures)) {
        if (!isRecord(failure)) continue;
        const line = streamFailureLine(reporter, id, failure, at);
        if (line !== null) lines.push(line);
      }
    }
    prev.status = status;
    prev.failures = failures.length;
  }
  // 在线回执只带未结束的件：刚结束的按编号补查一次，交回和最终失败都不漏。
  for (const id of reporter.tasks.keys()) {
    if (!activeIds.has(id) && !reporter.finished.has(id) && !reporter.vanished.includes(id)) {
      reporter.vanished.push(id);
    }
  }
  if (reporter.started) {
    for (const event of events) {
      const line = streamEventLine(reporter, event, at);
      if (line !== null) lines.push(line);
    }
    for (const notice of reporter.notices.splice(0)) {
      const line = streamNoticeLine(reporter, notice, at);
      if (line !== null) lines.push(line);
    }
  }
  return lines;
}

/** 一拍：查整份任务中心、打新动静、把断线期间结束的件按状态补一行。 */
async function streamRound({ sendCommand, write, now, reporter }) {
  let reply = null;
  try {
    reply = await sendCommand({
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state' },
    });
  } catch {
    // 管道断了不当出错：断够几拍就重连，漏掉的下一拍按状态补。
  }
  if (!isRecord(reply)) {
    reporter.failures += 1;
    return reporter.failures >= STREAM_QUERY_FAILURES;
  }
  reporter.failures = 0;
  const at = now();
  for (const line of streamLinesOfReply(reporter, reply, at)) write(line);
  const vanished = reporter.vanished.splice(0);
  for (const id of vanished) {
    const task = await lookUpTask(sendCommand, id);
    if (task === null) {
      const tried = reporter.lookups.get(id) ?? 0;
      if (tried < 5) {
        reporter.lookups.set(id, tried + 1);
        reporter.vanished.push(id);
      }
      continue;
    }
    const line = streamStatusLine(reporter, { ...task, id }, now());
    if (line !== null) write(line);
    reporter.finished.add(id);
    reporter.tasks.delete(id);
  }
  return false;
}

/**
 * 一直盯任务中心：推送来了或每拍兜底查一次，有新动静就打一行，断线自动重连。
 * sendCommand / openStream / sleep / now / write 都能注入，测试不碰真管道。
 */
export async function watchStream({
  sendCommand,
  openStream,
  write,
  everyMs = DEFAULT_EVERY_SEC * 1000,
  reconnectMs = STREAM_RECONNECT_MS,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  now = () => Date.now(),
  shouldStop = () => false,
  reporter = createStreamReporter(),
}) {
  let stream = null;
  try {
    for (;;) {
      if (shouldStop()) return reporter;
      if (stream === null) {
        try {
          stream = await openStream(reporter);
        } catch {
          stream = null;
        }
        if (stream === null) {
          await sleep(reconnectMs);
          continue;
        }
      }
      let disconnected = await streamRound({ sendCommand, write, now, reporter });
      while (!disconnected && !shouldStop()) {
        // 推送叫醒优先；没推送（或这条管道不支持）就等满一拍，派满风停了也照样查。
        const woken = Promise.resolve()
          .then(() => stream.next())
          .then(
            () => 'push',
            () => 'closed',
          );
        const tick = Promise.resolve().then(() => sleep(everyMs));
        const reason = await Promise.race([woken, tick]);
        if (reason === 'closed' || stream.alive === false) {
          disconnected = true;
          break;
        }
        disconnected = await streamRound({ sendCommand, write, now, reporter });
      }
      try {
        stream.close?.();
      } catch {
        // 已经断了。
      }
      stream = null;
      if (shouldStop()) return reporter;
      await sleep(reconnectMs);
    }
  } finally {
    try {
      stream?.close?.();
    } catch {
      // 已经断了。
    }
  }
}

/** 认一帧推送：坏行、别的协议都当没收到。 */
function readPushFrame(contracts, line) {
  try {
    return contracts.readTaskMcpServerFrame(line);
  } catch {
    return null;
  }
}

/** 订阅所有件的推送，顺手从订阅帧里捞 dispatch_notice 的正文（openTaskMcpPushStream 的 next() 只叫醒、不带载荷）。 */
export async function openStreamWatch({ env = process.env, reporter } = {}) {
  try {
    const contracts = await import('@feng/contracts');
    if (typeof contracts.openTaskMcpPushStream !== 'function') return null;
    if (typeof contracts.resolveTaskMcpPushTarget !== 'function') return null;
    const target = await contracts.resolveTaskMcpPushTarget(env);
    if (target === null) return null;
    const net = await import('node:net');
    const noticeEvent = contracts.TASK_MCP_PUSH_DISPATCH_NOTICE ?? 'dispatch_notice';
    const watchEvent = contracts.TASK_MCP_PUSH_WATCH_ALERT ?? 'watch_alert';
    return await contracts.openTaskMcpPushStream({
      ...target,
      taskId: '',
      events: [contracts.TASK_MCP_PUSH_TASK_CHANGED ?? 'task_changed', noticeEvent, watchEvent],
      createConnection: (pipePath) => {
        const socket = net.createConnection(pipePath);
        if (reporter !== undefined) {
          let buffer = '';
          socket.on('data', (chunk) => {
            buffer += String(chunk);
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const frame = readPushFrame(contracts, line);
              if (frame === null || !contracts.isTaskMcpPushFrame(frame)) continue;
              if (frame.push === watchEvent) {
                const payload = isRecord(frame.payload) ? frame.payload : {};
                reporter.notices.push({
                  kind: 'watch_alert',
                  status: 'warning',
                  message: streamText(payload['detail'] || payload['message']) || '看门狗预警',
                  taskId: streamText(payload['taskId']),
                  at: typeof payload['at'] === 'number' ? payload['at'] : Date.now(),
                });
                continue;
              }
              if (frame.push !== noticeEvent) continue;
              const notice = contracts.parseTaskMcpDispatchNoticePayload(frame.payload);
              if (notice !== null) reporter.notices.push(notice);
            }
          });
        }
        return socket;
      },
    });
  } catch {
    return null;
  }
}

/** 命令行盯输出：一条管道查状态，一条订阅收推送， stdout 只写一行行动静。 */
async function runStreamCli({ everyMs = DEFAULT_EVERY_SEC * 1000, env = process.env } = {}) {
  let bridge = null;
  const sendCommand = async (command) => {
    bridge ??= await connectPipeBridge();
    try {
      return await bridge.sendCommand(command);
    } catch (error) {
      bridge.close();
      bridge = null;
      throw error;
    }
  };
  const reporter = createStreamReporter();
  try {
    await watchStream({
      sendCommand,
      openStream: () => openStreamWatch({ env, reporter }),
      everyMs,
      reporter,
      write: (line) => process.stdout.write(`${line}\n`),
    });
  } finally {
    bridge?.close();
  }
  return 0;
}

function resultText(taskId, task, failure, center, done) {
  if (task === null) {
    return `任务 ${taskId} 派活失败\n原因：${failure?.reason ?? '没报原因'}\n状态：failed\n`;
  }
  const title = typeof task.title === 'string' && task.title !== '' ? task.title : taskId;
  const lines = [`任务 ${taskId} ${done ? '已交回' : '失败'}`, `标题：${title}`];
  if (done) {
    lines.push(`结果：${task.review?.note ?? '已完成'}`);
  } else {
    const reason = task.failureReason ?? task.review?.note ?? task.review?.output ?? '没交回结果';
    lines.push(`原因：${reason}`);
  }
  lines.push(`状态：${String(task.status ?? '')}`);
  const events = Array.isArray(center?.events) ? center.events : [];
  for (const event of events.filter((item) => isRecord(item) && item.taskId === taskId).slice(-3)) {
    if (typeof event.text === 'string' && event.text !== '') lines.push(`记录：${event.text}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 排队件被谁挡着：空字符串表示没记原因。 */
function blockedOf(task) {
  return String(task?.blocked ?? '').trim();
}

/** pollTask 的结果排版成给模型看的一段话：交回正文、超时、久无动静、编号不存在都在这。 */
export function describeWait(result) {
  const { kind, taskId, task, failure, center, status, waitedMs } = result;
  if (kind === 'missing') {
    return `任务中心没有 ${taskId}：核对编号，或先用 task_list 看现在有哪些任务\n`;
  }
  if (kind === 'failed') return resultText(taskId, null, failure, center, false);
  if (kind === 'unreachable') {
    return (
      `等 ${taskId} 时连续 ${Math.max(1, Math.round((result.unreachedMs ?? waitedMs) / 60_000))} 分钟拿不到风的回话（风关着、任务中心管道不通或风卡住了），先回来报一声` +
      `${typeof result.error === 'string' && result.error !== '' ? `\n最后一次的错：${result.error}` : ''}` +
      '\n风恢复后再用 task_wait 接着等；这件在风那边的状态以 query_task 查到的为准\n'
    );
  }
  const title =
    task !== null && typeof task.title === 'string' && task.title !== '' ? task.title : taskId;
  const label = statusText(status);
  const activityLine =
    result.activity === null
      ? '最近动静：没有记录'
      : `最近动静：${clockText(result.activity.at)} ${result.activity.text}`;
  // 成员那边出了事（起不来、会话崩、换人），失败条数比开始等的时候多了：把新记的几条摊开说。
  if (kind === 'member_failed') {
    const added = Array.isArray(result.failures) ? result.failures : [];
    return (
      [
        `任务 ${taskId} 派活出错，不用再等`,
        `标题：${title}`,
        `新记的失败：${added.length} 条`,
        ...added.map((item) => `- ${failureLineOf(item)}`),
        `状态：${status}（${label}）`,
        activityLine,
      ].join('\n') + '\n'
    );
  }
  if (kind === 'settled') {
    const returned = ['accepted', 'completed', 'done', 'submitted'].includes(status);
    if (returned) {
      const body = task.review?.note ?? task.submission?.summary ?? task.review?.output ?? '已完成';
      const lines = [
        `任务 ${taskId} 已交回`,
        `标题：${title}`,
        `结果：${body}`,
        `状态：${status}（${label}）`,
      ];
      const events = Array.isArray(center?.events) ? center.events : [];
      for (const event of events
        .filter((item) => isRecord(item) && item.taskId === taskId)
        .slice(-3)) {
        if (typeof event.text === 'string' && event.text !== '') lines.push(`记录：${event.text}`);
      }
      return `${lines.join('\n')}\n`;
    }
    const reason =
      task.stuckReason ??
      task.cancelReason ??
      task.failureReason ??
      task.review?.note ??
      '没交回结果';
    return (
      [
        `任务 ${taskId} ${label}，不用再等`,
        `标题：${title}`,
        `原因：${reason}`,
        `状态：${status}（${label}）`,
        activityLine,
      ].join('\n') + '\n'
    );
  }
  const minutes = Math.round((waitedMs ?? 0) / 60_000);
  const blocked = blockedOf(task);
  // 被挡着的话，把原因写在状态那行后面，别让模型只看到「排队中」还得自己猜。
  const blockedLine = blocked === '' ? [] : [`挡着：${blocked}`];
  if (kind === 'quiet') {
    return (
      [
        `任务 ${taskId} 可能卡住：${minutes} 分钟没有动静`,
        `状态：${status}（${label}）`,
        ...blockedLine,
        `标题：${title}`,
        activityLine,
      ].join('\n') + '\n'
    );
  }
  return (
    [
      `等了 ${minutes} 分钟还没交回`,
      `状态：${status === '' ? '还没查到' : status + '（' + label + '）'}`,
      ...blockedLine,
      `标题：${title}`,
      activityLine,
    ].join('\n') + '\n'
  );
}

/**
 * 按间隔查一件派活的最终结果（命令行入口的判完成逻辑；task_wait 走 pollTask 更细的那份）。
 * sendCommand 可注入，便于用假管道或假回执测；
 * 风没开、管道断了都只当还没交回，接着按间隔重试，绝不报错退出。
 * quietMs 默认 10 分钟：排队件被挡这么久就先回来报「可能卡住」和挡着的原因；调用方传了的照用。
 */
export async function waitForTask({
  taskId,
  timeoutMs,
  everyMs,
  quietMs = 600_000,
  sendCommand,
  sleep,
  now,
}) {
  const result = await pollTask({
    taskId,
    timeoutMs,
    everyMs,
    quietMs,
    stopStatuses: [...DONE_STATUSES, ...FAILED_STATUSES],
    sendCommand,
    ...(sleep === undefined ? {} : { sleep }),
    ...(now === undefined ? {} : { now }),
  });
  if (result.kind === 'settled') {
    const done = DONE_STATUSES.has(result.status);
    return {
      code: done ? 0 : 1,
      output: resultText(taskId, result.task, null, result.center, done),
    };
  }
  if (result.kind === 'failed') {
    return { code: 1, output: resultText(taskId, null, result.failure, result.center, false) };
  }
  // 成员那边多记了一条失败：命令行这边也当场收手，退出码和真失败一样，带上新的原因。
  if (result.kind === 'member_failed') {
    return { code: 1, output: describeWait(result) };
  }
  // 可能卡住、超时都用同一份文案：带上状态和挡着的原因，命令行这边也别只说一句「还没交回」。
  if (result.kind === 'quiet' || result.kind === 'timeout') {
    return { code: 2, output: describeWait(result) };
  }
  return { code: 2, output: '还没交回\n' };
}

/**
 * 命令行入口；返回的就是进程退出码：0 交回，1 失败，2 超时或参数错。
 * 加 --batch 一批一起等，退出码见 batch-wait.mjs（0 全交回、1 失败到最终或重派不了、2 到上限、3 要拍板）。
 */
export async function run(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n用法：node plugins/dispatch/mcp/wait.mjs <taskId> [--timeout-min 90] [--every-sec 20]\n      node plugins/dispatch/mcp/wait.mjs --batch <taskId...> [--timeout-min 90] [--every-sec 20]\n      node plugins/dispatch/mcp/wait.mjs --stream [--every-sec 20]  后台盯着，来一件打一行\n`,
    );
    return 2;
  }
  // 后台盯输出：不设超时，推送或每拍兜底，一直跑到进程被叫停。
  if (args.stream === true) return await runStreamCli({ everyMs: args.everyMs });
  // 一批一起等走单独那份：一条管道、一条推送订阅，判定照样复用 pollTask。
  if (args.batch !== undefined) {
    const { runBatch } = await import('./batch-wait.mjs');
    return await runBatch({
      taskIds: args.batch,
      timeoutMs: args.timeoutMs,
      everyMs: args.everyMs,
    });
  }
  let bridge = null;
  const sendCommand = async (command) => {
    bridge ??= await connectPipeBridge();
    try {
      return await bridge.sendCommand(command);
    } catch (error) {
      bridge.close();
      bridge = null;
      throw error;
    }
  };
  try {
    const { code, output } = await waitForTask({ ...args, sendCommand });
    process.stdout.write(output);
    return code;
  } finally {
    bridge?.close();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  run()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
