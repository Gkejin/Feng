/**
 * 任务中心服务：把状态机接上存档和事件。每次动作后把改了的任务和事件写盘，再通知界面和派活。
 * 调用方（派活插件、MCP、界面）都只经这里读写任务；谁能做什么由状态机按角色判。
 */
import {
  accept,
  attachWorktree,
  cancel,
  claim,
  createCenter,
  current,
  edit,
  followUpOf,
  heartbeat,
  mergeDone,
  approveProposal,
  publish,
  propose,
  processExited,
  reassign,
  reject,
  renew,
  requeue,
  recordUsage,
  sessionFailed,
  setPaused,
  snapshotOf,
  startBySelf,
  stuck,
  submit,
  sweep,
  taskCard,
  viewCenter,
} from './center.mjs';

/** 界面上看最近多少条事件；存档里全都留着。 */
export const RECENT_EVENT_LIMIT = 200;

const ACTIONS = {
  publish,
  propose,
  approveProposal,
  edit,
  cancel,
  claim,
  startBySelf,
  renew,
  heartbeat,
  attachWorktree,
  submit,
  stuck,
  accept,
  reject,
  reassign,
  sessionFailed,
  processExited,
  requeue,
  recordUsage,
  mergeDone,
  current,
};

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metaOf(center) {
  const snapshot = snapshotOf(center);
  return {
    seq: snapshot.seq,
    paused: snapshot.paused,
    schedulerSeenAt: snapshot.schedulerSeenAt,
  };
}

/**
 * 定时重读用的指纹：去掉随当前时间飘的租约剩余/调度在否，只留库里真正的内容。
 * 库没变就别惊动界面。
 */
function viewSignature(view) {
  const tasks = view.tasks.map((task) => {
    const rest = { ...task };
    delete rest.leaseLeftMs;
    return rest;
  });
  return JSON.stringify({
    tasks,
    paused: view.paused,
    counts: view.counts,
    events: view.events,
    storeProblem: view.storeProblem,
  });
}

/**
 * store：任务中心存档（task-center:store），没有就只在内存里（单测和存档坏了时）。
 * onChange(view, result)：每次动作后调用，插件拿它发状态事件。
 */
export function createCenterService({
  store = null,
  now = Date.now,
  onChange = () => undefined,
} = {}) {
  let loaded = { meta: null, tasks: [], skipped: [] };
  let recent = [];
  /** 存档出的毛病，给界面看；整份读不出来时任务中心不接任何改动，免得空的盖掉存档里的。 */
  let storeProblem = '';
  let storeBroken = false;
  let center;
  /** 重读存档、重建内存里的中心：直写桥在后台写进库的任务要重读才看得见；读不出来时留住现有内存。 */
  function reload() {
    const before = center === undefined ? null : viewSignature(view());
    let nextLoaded = { meta: null, tasks: [], skipped: [] };
    let nextRecent = [];
    let nextBroken = false;
    let nextProblem = '';
    if (store !== null) {
      try {
        nextLoaded = store.load();
        nextRecent = store.recentEvents(RECENT_EVENT_LIMIT);
      } catch (error) {
        nextBroken = true;
        nextProblem = `任务中心存档读不出来（${error instanceof Error ? error.message : String(error)}），先不接任何改动，重启应用再试`;
      }
    }
    if (nextBroken && center !== undefined) {
      // 存档临时读不出来：不拿空表盖掉内存里已经有的任务。
      storeBroken = true;
      storeProblem = nextProblem;
      return false;
    }
    loaded = nextLoaded;
    recent = nextRecent;
    storeBroken = nextBroken;
    storeProblem = nextProblem;
    const skipped = Array.isArray(loaded.skipped) ? loaded.skipped : [];
    const problems = [];
    if (skipped.length > 0) {
      problems.push(`存档里有 ${skipped.length} 件读不出来（${skipped.join('、')}），原样留着没动`);
    }
    if (loaded.metaBroken === true) {
      // 暂停没暂停读不出来：先按暂停算，免得你按过暂停、重启后自己开工。
      problems.push(
        '存档里记暂停和序号的那一行读不出来，先按暂停算；看过没问题再打开「自动派给成员」',
      );
    }
    if (problems.length > 0) storeProblem = problems.join('；');
    center = createCenter({
      ...(isRecord(loaded.meta) ? loaded.meta : {}),
      ...(loaded.metaBroken === true ? { paused: true } : {}),
      tasks: loaded.tasks,
      reservedIds: skipped,
    });
    // 载入查出来的毛病（非法状态、依赖成环）和读不出来的并在一起报给界面，任务本身原样留着。
    if (Array.isArray(center.problems) && center.problems.length > 0) {
      problems.push(...center.problems);
    }
    if (problems.length > 0) storeProblem = problems.join('；');
    const after = viewSignature(view());
    return before === null || before !== after;
  }

  reload();

  function persist(result) {
    const changed = result.changed
      .map((id) => center.tasks.get(id))
      .filter((task) => task !== undefined);
    store?.save(changed, metaOf(center), result.events);
    recent = [...recent, ...result.events].slice(-RECENT_EVENT_LIMIT);
  }

  /** 有改动才写盘、才通知：没领到、到点没人失联这类空动作不惊动界面。 */
  function after(result) {
    if (result.changed.length > 0 || result.events.length > 0) {
      persist(result);
      onChange(view(), result);
    }
    return result;
  }

  function view() {
    return { ...viewCenter(center, now()), events: recent, storeProblem };
  }

  function act(name, actor, input) {
    const action = ACTIONS[name];
    if (action === undefined) {
      return { ok: false, error: `任务中心没有「${name}」这个动作`, events: [], changed: [] };
    }
    if (storeBroken && name !== 'current') {
      return { ok: false, error: storeProblem, events: [], changed: [] };
    }
    return after(action(center, actor, input, now()));
  }

  const service = {
    view,
    /** 重读库、重建内存中心：命令发现任务不在内存里时先调这个。 */
    reload,
    card(taskId) {
      const task = center.tasks.get(taskId);
      return task === undefined ? '' : taskCard(task);
    },
    act,
    /** 刚通过的这件之后接着在同一会话里做的那件的编号；没有就是空串，派活关掉会话。 */
    followUp(taskId, memberId) {
      return followUpOf(center, taskId, memberId)?.id ?? '';
    },
    setPaused(actor, paused) {
      if (storeBroken) return { ok: false, error: storeProblem, events: [], changed: [] };
      return after(setPaused(center, actor, paused, now()));
    },
    /** 只记一条事件、不改任务：派活记下并没并回去这类结果。 */
    note(actor, input) {
      const record = isRecord(input) ? input : {};
      const taskId = typeof record.taskId === 'string' ? record.taskId : '';
      if (!center.tasks.has(taskId)) {
        return { ok: false, error: `找不到任务 ${taskId}`, events: [], changed: [] };
      }
      if (storeBroken) return { ok: false, error: storeProblem, events: [], changed: [] };
      const role = actor?.role === 'dispatcher' ? '派活' : '程序';
      return after({
        ok: true,
        error: '',
        events: [
          {
            taskId,
            actor: role,
            kind: typeof record.kind === 'string' ? record.kind : 'note',
            text: typeof record.text === 'string' ? record.text : '',
            at: now(),
          },
        ],
        changed: [],
      });
    },
    sweep() {
      if (storeBroken) return { ok: false, error: storeProblem, events: [], changed: [] };
      return after(sweep(center, now()));
    },
  };
  for (const name of Object.keys(ACTIONS)) {
    service[name] = (actor, input) => act(name, actor, input);
  }
  return service;
}
