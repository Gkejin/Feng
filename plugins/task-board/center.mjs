/**
 * 任务中心的状态机：纯函数，不碰文件、不起进程。插件层负责存盘、发事件、接派活和工作副本。
 * 调度拆活、辅助蜂群一次领一件、交了验收过才算完；
 * 只有调度能改任务，辅助蜂群只能领、续、交、报遇到问题；同一批文件同时只有一件在做。
 */

import { STATUS, STATUS_LABELS } from './center/constants.mjs';
import { clone, isRecord, str } from './center/core.mjs';
import { submit as submitAction } from './center/submit.mjs';

export {
  STATUS,
  STATUS_LABELS,
  STATUS_ALIASES,
  AWAIT_DISPATCH,
  INTERRUPTED_PREFIX,
  statusKeyOf,
  LEASE_MS,
  SELF_LEASE_MS,
  HUNG_AFTER_MS,
  HUNG_RELEASE_MS,
  REAL_ACTIVITY_LOST_MS,
  SESSION_IDLE_STUCK_MS,
  VIDEO_SESSION_IDLE_STUCK_MS,
  MAX_CLAIM_MS,
  DEFAULT_DOING_TIMEOUT_MS,
  EXIT_TAIL_LIMIT,
  MAX_REJECTS,
  MAX_SESSION_FAILURES,
  SCHEDULER_AWAY_MS,
  TITLE_MAX,
  REVIEW_NUDGE_MS,
  AUTO_ACCEPT_SAMPLE,
  WATCH_ALERT_REPEAT_MS,
  DEFAULT_WATCH_EXTEND_MS,
} from './center/constants.mjs';

export { normalizeScopePath, scopesOverlap, outOfScope } from './center/scope.mjs';
export { createCenter, snapshotOf } from './center/core.mjs';
export {
  publish,
  propose,
  approveProposal,
  edit,
  cancel,
  touchScheduler,
} from './center/publish.mjs';
export { blockedDetail, blockedReason, followUpOf } from './center/blocking.mjs';
export {
  claim,
  startBySelf,
  current,
  requeue,
  release,
  renew,
  heartbeat,
  watchAlert,
  attachWorktree,
} from './center/claim.mjs';
export { commitChecked, machineEligible } from './center/submit.mjs';
export {
  stuck,
  accept,
  reject,
  mergeDone,
  reassign,
  reopen,
  sessionFailed,
  processExited,
  recordUsage,
  watchDecision,
  settleFrom,
} from './center/settle.mjs';

export {
  sweep,
  nextWatchDeadline,
  watchActive,
  isFinishedTask,
  viewCenter,
  taskCard,
} from './center/sweep.mjs';

/** 在岗指挥多久没动静，别人就能接班：调度工具调用顺带刷新这个时间；5 分钟。 */
export const COMMANDER_IDLE_MS = 5 * 60_000;
/** 改动没并回去时自动再并的间隔：一次比一次等得久，免得一直撞同一个冲突把派活占死。 */
export const MERGE_RETRY_WAIT_MS = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** 自动再并的次数上限；用完就停在「已完成、改动没并回去」，等人工出口。 */
export const MAX_MERGE_ATTEMPTS = MERGE_RETRY_WAIT_MS.length;
/** 要本人出面的件：任务类型写「等本人」，老数据按标题前缀认；判据和右栏 center-view.ts 的 needsUser 同一套。 */
export const NEEDS_USER_TYPE = '等本人';
export const NEEDS_USER_PREFIX = /^等本人[：:]\s*/u;

export function fail(error, extra = {}) {
  return { ok: false, error, events: [], changed: [], ...extra };
}

export function done(task, events, changed = [task]) {
  return {
    ok: true,
    error: '',
    task: clone(task),
    events,
    changed: changed.map((item) => item.id),
  };
}

export function event(taskId, actor, kind, text, now) {
  return { taskId, actor: actorLabel(actor), kind, text, at: now };
}

function actorLabel(actor) {
  const role = str(actor?.role);
  const member = str(actor?.memberId);
  return member === '' ? role : `${member}（${roleLabel(role)}）`;
}

function roleLabel(role) {
  return role === 'scheduler'
    ? '调度'
    : role === 'executor'
      ? '执行'
      : role === 'dispatcher'
        ? '派活'
        : role === 'user'
          ? '用户'
          : '程序';
}

/**
 * 只有调度能改任务；派活程序替辅助蜂群领、续、交、报失败。角色由 MCP 按会话定：
 * 任务中心派出去的会话只拿辅助蜂群工具，调度身份是群里的主脑，谁当主脑在建群时选。
 */
export function checkRole(center, actor, allowed) {
  const role = str(actor?.role);
  if (!allowed.includes(role)) {
    return `${roleLabel(role)}不能做这件事，只有${allowed.map(roleLabel).join('、')}能做`;
  }
  return '';
}

/** 在岗记录的对外形状：空岗回 null，否则拷一份，免得调用方改到内部对象。 */
function commanderBrief(center) {
  return center.commander === null ? null : { ...center.commander };
}

/** 能不能接班：空岗、或原指挥超过 COMMANDER_IDLE_MS 没动静才行。 */
function commanderIdle(center, now) {
  return center.commander === null || now - center.commander.lastBeatAt >= COMMANDER_IDLE_MS;
}

/**
 * 登记当指挥：空岗、或原指挥 5 分钟没动静才接得住；force:true 可强行接管。
 * who 是在岗者的名字，空的按调用方身份顶上；接岗时 since 和最后一次动静都从现在算。
 */
export function commanderTake(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const rawWho = str(record['who']);
  const who = rawWho === '' ? str(actor?.memberId) || str(actor?.role) || '指挥' : rawWho;
  const current = center.commander;
  const force = record['force'] === true;
  if (current !== null && !commanderIdle(center, now) && !force) {
    const left = Math.max(0, COMMANDER_IDLE_MS - (now - current.lastBeatAt));
    return {
      ok: false,
      error: `现在由 ${current.who} 当指挥，${Math.ceil(left / 1000)} 秒没动静后才能接班；确要接管传 force:true`,
      events: [],
      changed: [],
    };
  }
  center.commander = { who, since: now, lastBeatAt: now };
  const text =
    force && current !== null ? `${who} 强行接班（原指挥 ${current.who}）` : `${who} 登记当指挥`;
  return {
    ok: true,
    error: '',
    events: [event('', actor, 'commander_take', text, now)],
    changed: [],
    commander: commanderBrief(center),
  };
}

/** 交出指挥岗：没人在岗是空操作；给了 who 就只认这个人交，免得别人替你放。 */
export function commanderRelease(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const who = str(record['who']);
  const current = center.commander;
  if (current === null) {
    return { ok: true, error: '', events: [], changed: [], note: '现在没人在岗' };
  }
  if (who !== '' && who !== current.who) {
    return {
      ok: false,
      error: `现在在岗的是 ${current.who}，不是 ${who}，放不了岗`,
      events: [],
      changed: [],
    };
  }
  center.commander = null;
  return {
    ok: true,
    error: '',
    events: [event('', actor, 'commander_release', `${current.who} 交出指挥岗`, now)],
    changed: [],
    note: `${current.who} 已交出指挥岗`,
  };
}

/**
 * 在岗者调调度工具时顺带刷新动静：who 对得上当前在岗的人才刷；
 * 没给 who 就刷当前在岗的。不当指挥的人调工具不替别人续命，5 分钟后照样能被接班。
 */
export function commanderBeat(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  const who = str(record['who']);
  const current = center.commander;
  if (current === null || (who !== '' && who !== current.who)) {
    return { ok: true, error: '', events: [], changed: [], beat: false };
  }
  current.lastBeatAt = now;
  return {
    ok: true,
    error: '',
    events: [],
    changed: [],
    beat: true,
    commander: commanderBrief(center),
  };
}

/** 并回失败过几次：老存档没这项按 0 算。 */
export function mergeAttemptsOf(task) {
  return Number.isFinite(task.merge?.attempts) ? task.merge.attempts : 0;
}

/**
 * 找到正在做的那件。辅助蜂群不写编号时按它的会话找：一个会话手上只有一件。
 * 辅助蜂群只能动自己这个会话领的那件。
 */
export function claimedBy(center, actor, input) {
  const record = isRecord(input) ? input : {};
  const executor = str(actor?.role) === 'executor';
  const sessionId = str(actor?.sessionId);
  const task =
    str(record.taskId) === '' && executor && sessionId !== ''
      ? [...center.tasks.values()].find(
          (item) => item.status === STATUS.claimed && item.claim?.sessionId === sessionId,
        )
      : center.tasks.get(str(record.taskId));
  if (task === undefined) {
    return {
      error:
        str(record.taskId) === '' ? '你手上没有在做的任务' : `找不到任务 ${str(record.taskId)}`,
    };
  }
  if (task.status !== STATUS.claimed) {
    return { error: `这件现在是「${STATUS_LABELS[task.status]}」，不在做`, task };
  }
  // 进行中却没领的记录（老存档/坏数据）：没人能续租，回结构化错误，等 sweep 统一回收。
  if (task.claim == null) {
    return { error: '这件标着进行中但没有领取记录，放回队里或等回收', task };
  }
  const memberId = str(actor?.memberId);
  if (executor && memberId !== task.claim?.memberId) {
    return { error: `这件是 ${task.claim?.memberId} 领的，不是 ${memberId || '你'}` };
  }
  if (executor && sessionId !== '' && task.claim?.sessionId !== sessionId) {
    return { error: '这件是别的会话在做，不是你这个会话' };
  }
  // 带着代际号来的：号对不上就是旧会话迟到的交回，挡住，别让它覆写新会话刚领下的活。
  const epoch = Number(record.claimEpoch);
  const current = Number.isFinite(task.claim?.claimEpoch) ? task.claim.claimEpoch : 0;
  if (Number.isFinite(epoch) && epoch !== current) {
    return {
      error: `这件已经换人做了（代际号 ${epoch}，现在是第 ${current} 代），迟到的交回不算数`,
      task,
    };
  }
  return { task, record };
}

export function closeSegment(task, now) {
  if (typeof task.segmentStartedAt === 'number') {
    task.activeMs = (task.activeMs ?? 0) + Math.max(0, now - task.segmentStartedAt);
    task.segmentStartedAt = null;
  }
}

/** 标失联时留下原领取人和是否自做：claim 清掉后验收还认得出是谁做的。 */
export function lostClaimOf(claim) {
  if (claim == null) return null;
  return {
    memberId: str(claim.memberId),
    sessionId: str(claim.sessionId),
    bySelf: claim.bySelf === true,
  };
}

/**
 * 记一次真动静。验收、放回、接着派这几个动作写完就把领取记录清掉了，写不上也留不下：
 * 那件已经不在做，下次领的人从自己领的那一刻重新算。
 */
export function markRealActivity(claim, now) {
  if (claim != null) claim.lastRealAt = now;
}

/** 正常有新进展或交回时清掉旧预警；没消费的 watchCommand 留着，等心跳带 ackCommandSeq 来清。 */
export function clearWatchAlert(task, now) {
  if (task?.claim?.watchAlert === undefined) return false;
  delete task.claim.watchAlert;
  task.updatedAt = now;
  return true;
}

/** 交回也是真进展：预警留在 claim 上没意义，交回前先清；旧指令不动。 */
export function submit(center, actor, input, now) {
  const result = submitAction(center, actor, input, now);
  if (result.ok === true) {
    const task = center.tasks.get(result.task?.id ?? '');
    if (clearWatchAlert(task, now)) result.task = clone(task);
  }
  return result;
}

/**
 * 管道操作：登记改码件的工作副本位置，幂等。副本本身由派活在插件层建好后带进来。
 * 只读件、没仓库、没写范围的件不建副本，也不改任务；派活程序起的（dispatcher）和命令行自领的（scheduler）件都能调。
 * 已经登记过就返回原路径，不重复建、不覆盖上一任留下的位置。
 */
export function prepareWorkspace(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  // 只读、没仓库、没写范围：不建副本，也不登记。
  if (task.readOnly || task.repoPath === '' || task.writeScope.length === 0) {
    return { ...done(task, []), built: false, reason: '只读件或没写范围，不建工作副本' };
  }
  // 幂等：登记过就直接回原路径。
  const path = str(task.workspace?.path);
  if (path !== '') {
    return { ...done(task, []), built: true, path, existing: true };
  }
  const next = str(record.worktreePath);
  if (next === '') return { ...done(task, []), built: false, needBuild: true };
  if (task.claim != null) task.claim.worktreePath = next;
  // targetBranch：派活时仓库在的分支，并回去只并到这个分支，中途有人切了分支就不并。
  task.workspace = {
    path: next,
    baseCommit: str(record.baseCommit),
    targetBranch: str(record.targetBranch),
  };
  task.updatedAt = now;
  return { ...done(task, []), built: true, path: next, existing: false };
}
