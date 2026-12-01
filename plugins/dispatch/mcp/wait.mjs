/* global process, setTimeout */
/** 等 dispatch_task 派出去的那件交回：按间隔查任务中心，交回就退出；脚本退出码就是通知。 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectPipeBridge } from './server.mjs';

const DEFAULT_TIMEOUT_MIN = 90;
const DEFAULT_EVERY_SEC = 20;
const DONE_STATUSES = new Set(['accepted', 'completed', 'done', 'submitted']);
const FAILED_STATUSES = new Set(['cancelled', 'failed', 'lost']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

/** 命令行参数：<taskId> 加可选的超时、间隔（分钟、秒）。 */
export function parseArgs(argv) {
  let taskId = '';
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
    } else if (!arg.startsWith('--') && taskId === '') {
      taskId = arg;
      i += 1;
    } else {
      throw new Error(`不认识的参数：${arg}`);
    }
  }
  if (taskId === '') throw new Error('缺 taskId');
  return { taskId, timeoutMs: timeoutMin * 60_000, everyMs: everySec * 1000 };
}

/**
 * 派出去的活记在任务中心（dispatch/state 只记派活回执，没有交回正文）。
 * query_task 走的是任务清单的旧队列 tasks，这里直接读同一份 state 的 center.tasks。
 */
export function taskFromReply(reply, taskId) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  const center = isRecord(board?.state?.center) ? board.state.center : null;
  const centerTasks = Array.isArray(center?.tasks) ? center.tasks : [];
  const task = centerTasks.find((item) => isRecord(item) && item.id === taskId) ?? null;
  if (task !== null) return { task, failure: null, center };
  const legacyTasks = Array.isArray(board?.state?.tasks) ? board.state.tasks : [];
  const old = legacyTasks.find((item) => isRecord(item) && item.id === taskId) ?? null;
  if (old !== null) return { task: old, failure: null, center };
  const dispatch = states['dispatch/state'];
  const failures = Array.isArray(dispatch?.state?.dispatchFailures)
    ? dispatch.state.dispatchFailures
    : [];
  const failure = failures.find((item) => isRecord(item) && item.taskId === taskId) ?? null;
  return { task: null, failure, center };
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

/**
 * 按间隔查一件派活的最终结果。sendCommand 可注入，便于用假管道或假回执测；
 * 风没开、管道断了都只当还没交回，接着按间隔重试，绝不报错退出。
 */
export async function waitForTask({
  taskId,
  timeoutMs,
  everyMs,
  sendCommand,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  now = () => Date.now(),
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    try {
      const reply = await sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state', taskId },
      });
      const { task, failure, center } = taskFromReply(reply, taskId);
      if (task === null && failure !== null) {
        return { code: 1, output: resultText(taskId, null, failure, center, false) };
      }
      if (task !== null) {
        const status = String(task.status ?? '');
        if (DONE_STATUSES.has(status)) {
          return { code: 0, output: resultText(taskId, task, null, center, true) };
        }
        if (FAILED_STATUSES.has(status)) {
          return { code: 1, output: resultText(taskId, task, null, center, false) };
        }
      }
    } catch {
      // 风没开、还没起来或管道中途断了：不报错，下一拍重连再查。
    }
    if (now() >= deadline) return { code: 2, output: '还没交回\n' };
    await sleep(everyMs);
  }
}

/** 命令行入口；返回的就是进程退出码：0 交回，1 失败，2 超时或参数错。 */
export async function run(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n用法：node plugins/dispatch/mcp/wait.mjs <taskId> [--timeout-min 90] [--every-sec 20]\n`,
    );
    return 2;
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
