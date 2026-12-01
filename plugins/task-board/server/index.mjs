/** M9 任务清单插件：把派活产生的任务、决策门、上下文日志和按群用量化成事件；任务中心也在这里。 */
import { isAbsolute, resolve } from 'node:path';
import {
  acceptTask,
  buildRecap,
  createDecision,
  createTaskBoardState,
  finishTask,
  loadDynamicContext,
  loadStaticContext,
  queueTask,
  recordUsageForGroup,
  resolveDecision,
  TASK_BOARD_HANDOFF_EVENT,
  viewState,
} from '../state.mjs';
import { createCenterService } from '../center-service.mjs';
import { buildTaskReports, buildDailyDiary } from '../report.mjs';

const TASK_BOARD_COMMAND_EVENT = 'task-board/command';
const TASK_BOARD_STATE_EVENT = 'task-board/state';
const TASK_BOARD_LOG_EVENT = 'task-board/log';
const USAGE_UPDATED_EVENT = 'usage/updated';
const PLUGIN_ID = 'task-board';
const TASK_CENTER_STORE_SERVICE = 'task-center:store';
/** 多久查一次到点没续租的：查到就标失联、放开文件。 */
const SWEEP_EVERY_MS = 60_000;
/** 界面能做的只有暂停领活、接着领活；改任务只有调度能做（用户 2026-11-28 定的）。 */
const USER_ACTOR = Object.freeze({ role: 'user' });

/** 用量归群只认派活时登记的 sessionId；conversationId 只是兼容备用键。 */
export function usageSessionId(record) {
  return str(record['sessionId']) || str(record['conversationId']);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function storeOf(ctx) {
  const store = ctx?.[TASK_CENTER_STORE_SERVICE];
  return isRecord(store) && typeof store.load === 'function' ? store : null;
}

/** 外面（MCP、调度）发来的动作带着角色和名字；界面发来的一律当用户。 */
function actorOf(record) {
  const actor = isRecord(record['actor']) ? record['actor'] : {};
  const role = str(actor['role']);
  if (role === 'executor') {
    return { role, memberId: str(actor['memberId']), sessionId: str(actor['sessionId']) };
  }
  return ['scheduler', 'dispatcher', 'member'].includes(role)
    ? { role, memberId: str(actor['memberId']) }
    : USER_ACTOR;
}

export default async function apply(ctx, resources) {
  const state = createTaskBoardState();
  let lastDiarySignature = '';
  let lastDiaryError = '';
  let diaryQueue = Promise.resolve();
  function queueDiary() {
    const run = diaryQueue.then(() => writeDiaryIfEnabled());
    diaryQueue = run.catch(() => undefined);
    return run;
  }
  /** 最近一次任务中心动作的结果：MCP 拿请求编号来认是不是自己那次。 */
  let lastResult = null;
  const center = createCenterService({
    store: storeOf(ctx),
    onChange: () => {
      emitState();
      void queueDiary();
    },
  });

  async function writeDiaryIfEnabled() {
    try {
      const settings = ctx['settings:service'];
      const view = typeof settings?.all === 'function' ? settings.all() : null;
      const values = isRecord(view?.values) ? view.values : {};
      if (values['taskCenter.autoDiary'] !== true) return;
      const directory = str(values['taskCenter.diaryDirectory']);
      if (!isAbsolute(directory)) throw new Error('日记文件夹必须是这台电脑上的完整位置');
      const root = resolve(directory);
      const diary = buildDailyDiary(center.view());
      const signature = `${diary.filename}\n${diary.text}`;
      if (signature === lastDiarySignature) return;
      const fs = ctx.fs({ allow: [root] });
      await fs.mkdir(root, { recursive: true });
      const realRoot = await fs.realpath(root);
      if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
        throw new Error('日记文件夹不能选快捷方式，请选实际文件夹');
      }
      const target = resolve(root, diary.filename);
      if ((await fs.exists(target)) && (await fs.readText(target)) === diary.text) {
        lastDiarySignature = signature;
        lastDiaryError = '';
        return;
      }
      await fs.writeTextAtomic(target, diary.text);
      lastDiarySignature = signature;
      lastDiaryError = '';
    } catch (error) {
      const message = `今日日记没写成：${error instanceof Error ? error.message : String(error)}`;
      if (message === lastDiaryError) return;
      lastDiaryError = message;
      ctx.emit('dispatch/notice', {
        type: 'dispatch/notice',
        pluginId: PLUGIN_ID,
        kind: 'warning',
        message,
        at: Date.now(),
      });
    }
  }

  resources?.timer?.setInterval?.(() => void queueDiary(), 60 * 60 * 1000);
  resources?.timer?.setTimeout?.(() => void queueDiary(), 5_000);

  const stopProvide =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('center', center)
      : null;

  function emitState() {
    ctx.emit(TASK_BOARD_STATE_EVENT, {
      type: TASK_BOARD_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: {
        ...viewState(state),
        center: { ...center.view(), lastResult },
        reports: buildTaskReports(center.view()),
      },
    });
  }

  function emitLog(log) {
    if (log === undefined) {
      return;
    }
    ctx.emit(TASK_BOARD_LOG_EVENT, { type: TASK_BOARD_LOG_EVENT, pluginId: PLUGIN_ID, log });
  }

  /** 任务中心的动作：结果连同请求编号放进状态里，发命令的一方按编号认。 */
  function centerCommand(record) {
    const action = str(record['action']);
    const actor = actorOf(record);
    const input = isRecord(record['input']) ? record['input'] : {};
    let result;
    if (action === 'pause' || action === 'resume') {
      result = center.setPaused(actor, action === 'pause');
    } else if (action === 'state') {
      result = { ok: true, error: '', events: [], changed: [] };
    } else {
      result = center.act(action, actor, input);
    }
    lastResult = {
      requestId: str(record['requestId']),
      action,
      ok: result.ok,
      error: result.error,
      ...(result.returned === true ? { returned: true } : {}),
      ...(result.empty === true ? { empty: true } : {}),
      ...(result.task === undefined ? {} : { task: result.task }),
      ...(result.task === undefined ? {} : { card: center.card(result.task.id) }),
    };
  }

  ctx.effect(() => {
    const stopCommand = ctx.on(TASK_BOARD_COMMAND_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);

      if (op === 'state') {
        // 只读快照。
      } else if (op === 'center') {
        centerCommand(record);
      } else if (op === 'queue') {
        queueTask(state, record);
      } else if (op === 'decision') {
        createDecision(state, record);
      } else if (op === 'resolve') {
        resolveDecision(state, record);
      } else if (op === 'accept') {
        acceptTask(state, record);
      } else if (op === 'finish') {
        finishTask(state, record);
      } else if (op === 'staticContext') {
        emitLog(loadStaticContext(state, record).log);
      } else if (op === 'dynamicContext') {
        emitLog(loadDynamicContext(state, record));
      } else if (op === 'handoff') {
        const result = buildRecap(state, record);
        if (result !== null) {
          ctx.emit(TASK_BOARD_HANDOFF_EVENT, {
            taskId: result.taskId,
            memberId: result.memberId,
            recap: result.recap,
            taskTitle: result.taskTitle,
            previousMemberId: result.previousMemberId,
            previousSessionId: result.previousSessionId,
          });
        }
      } else if (op === 'usage') {
        recordUsageForGroup(state, record);
      } else {
        return;
      }
      emitState();
    });

    const stopUsage = ctx.on(USAGE_UPDATED_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      center.recordUsage({ role: 'dispatcher' }, record);
      recordUsageForGroup(state, {
        sessionId: usageSessionId(record),
        groupId: str(record['groupId']),
        day: str(record['day']),
        memberId: str(record['memberId'], 'fake-member'),
        used: num(record['used']),
        size: num(record['size']),
        cost: record['cost'],
        currency: str(record['currency']),
        estimated: record['estimated'] === true,
        tokenReported:
          typeof record['tokenReported'] === 'boolean'
            ? record['tokenReported']
            : record['used'] !== undefined && record['size'] !== undefined,
        costReported:
          typeof record['costReported'] === 'boolean'
            ? record['costReported']
            : typeof record['cost'] === 'number' || isRecord(record['cost']),
      });
      emitState();
    });

    return () => {
      stopCommand?.();
      stopUsage?.();
      stopProvide?.dispose?.();
    };
  }, 'task-board:events');

  // 到点没续租的标失联；定时器由基座记账，插件卸载时一起收。
  resources?.timer?.setInterval?.(() => {
    center.sweep();
  }, SWEEP_EVERY_MS);

  emitState();
  return undefined;
}
