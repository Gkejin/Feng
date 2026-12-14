/** 任务中心的收尾：验收、退回、并回改动、重派、重开、报卡住与会话失败。 */

import {
  STATUS,
  STATUS_LABELS,
  LEASE_MS,
  EXIT_TAIL_LIMIT,
  MAX_REJECTS,
  MAX_SESSION_FAILURES,
  DEFAULT_WATCH_EXTEND_MS,
} from './constants.mjs';
import { childrenOf, isLeaf, isRecord, str } from './core.mjs';
import { FINAL, touchScheduler } from './publish.mjs';
import { commitsIn } from './submit.mjs';
import { settled, unmetDependencies } from './blocking.mjs';
import { resumeInterrupted } from './claim.mjs';
import {
  checkRole,
  claimedBy,
  closeSegment,
  done,
  event,
  fail,
  lostClaimOf,
  markRealActivity,
  mergeAttemptsOf,
  MERGE_RETRY_WAIT_MS,
  MAX_MERGE_ATTEMPTS,
} from '../center.mjs';

/** 自做打勾的 note 要写提交号（7 位以上十六进制）或文件位置（带扩展名或 /）。 */
function hasCommitOrPath(note) {
  return (
    /[0-9a-fA-F]{7,}/u.test(note) || /(?:\/[\w./-]+|\b[\w.-]+\.[A-Za-z0-9]{1,8}\b)/u.test(note)
  );
}

export function stuck(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const reason = str(found.record.reason);
  if (reason === '') return fail('报卡住要写卡在哪');
  const { task } = found;
  closeSegment(task, now);
  task.status = STATUS.stuck;
  task.stuckReason = reason;
  task.claim = null;
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'stuck', `卡住：${reason}`, now)]);
}

/** 上级任务的下级都通过了，上级跟着通过；标了「还有下一轮」的停住，也不再往上冒。 */
export function settleFrom(center, parent, actor, now) {
  const changed = [];
  const events = [];
  let current = parent;
  while (current !== undefined && !FINAL.has(current.status)) {
    if (current.moreRounds === true) break;
    const children = childrenOf(center, current.id).filter(
      (child) => child.status !== STATUS.cancelled,
    );
    // 下级不光要通过，改动还得并回去才算结：不然上级先收了，排在它后面的活会从
    // 还没并进改动的旧代码上接着做（M8）。
    if (children.length === 0 || children.some((child) => !settled(center, child))) break;
    current.status = STATUS.accepted;
    closeSegment(current, now);
    current.finishedAt = now;
    current.updatedAt = now;
    changed.push(current);
    events.push(event(current.id, actor, 'accepted', '下级都通过了，跟着通过', now));
    current = current.parentId === '' ? undefined : center.tasks.get(current.parentId);
  }
  return { changed, events };
}

function settleParents(center, task, actor, now) {
  if (task.parentId === '') return { changed: [], events: [] };
  return settleFrom(center, center.tasks.get(task.parentId), actor, now);
}

export function accept(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  // 派活程序双写记的几笔（input 带 fromDispatch）不代表主脑在场。
  if (record.fromDispatch !== true) touchScheduler(center, actor, now);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status === STATUS.accepted && task.merge?.status === 'blocked') {
    // 改动没并回去的，冲突解决后再验收一次就再并一次；试了几次记在 merge 上，
    // 自动再并有上限，人说了「解决完了，再并」就一直认（Z7）。
    const attempts = mergeAttemptsOf(task);
    task.merge = { status: 'pending', error: '', at: now, attempts };
    task.updatedAt = now;
    return done(task, [
      event(task.id, actor, 'merge_retry', `再并一次改动（第 ${attempts + 1} 次）`, now),
    ]);
  }
  if (task.status === STATUS.accepted) {
    return fail(
      task.merge?.status === 'pending' ? '这件正在把改动并回去，等结果' : '这件已经验收通过了',
    );
  }
  // 分组要等下级都结了才能验收：下级还在做就打勾，会把没做完的活一起算完（防止父任务误收）。
  if (task.container === true || !isLeaf(center, task)) {
    const children = childrenOf(center, task.id).filter(
      (child) => child.status !== STATUS.cancelled,
    );
    const unfinished = children.filter((child) => child.status !== STATUS.accepted);
    if (unfinished.length > 0) {
      return fail(
        `还有 ${unfinished.length} 件下级没做完：${unfinished.map((child) => child.id).join('、')}`,
      );
    }
    // 下级通过了但改动还没并回去也算没结：不然上级先收了，排在它后面的活会从
    // 还没并进改动的旧代码上接着做（M8），跟 settleFrom 的判法一样。
    const notMerged = children.filter((child) => !settled(center, child));
    if (notMerged.length > 0) {
      return fail(
        `等下级 ${notMerged.map((child) => child.id).join('、')} 把改动并回去才能验收上级`,
      );
    }
  }
  // 主会话自己做完、没经过成员领和交的（包括只用来记事的上级任务），写明在哪做的就能直接打勾；
  // 不然任务中心一直挂着「排队中」，界面状态和实际进度对不上。
  const selfHeld =
    task.status === STATUS.open || (task.status === STATUS.claimed && task.claim?.bySelf === true);
  const selfNote = str(record.note);
  // 失联件（自做件、或成员做完没正常交回的）不用先 task_start 抢回来：
  // note 里带 7 位以上提交号就直接验收，事件里写明是失联后按提交号收的。
  const lostCommit = task.status === STATUS.lost && commitsIn(selfNote).length > 0;
  const doneBySelf =
    (selfHeld && (task.container || record.fromDispatch === true || hasCommitOrPath(selfNote))) ||
    (lostCommit && task.lastClaim?.bySelf === true);
  const acceptText = lostCommit
    ? `验收通过：失联后按提交号验收：${selfNote}`
    : selfNote === ''
      ? '验收通过'
      : `验收通过：${selfNote}`;
  if (task.status !== STATUS.submitted && !doneBySelf && !lostCommit)
    return fail(
      selfHeld
        ? '自做打勾要在 note 写提交号或文件位置，例：提交 6b6c197 / plugins/x.mjs'
        : task.status === STATUS.lost
          ? '这件是「失联」，还没交，不能验收：note 要带 7 位以上十六进制提交号'
          : `这件是「${STATUS_LABELS[task.status]}」，还没交，不能验收`,
    );
  // 主会话自己打勾也得等依赖满足，不能绕过依赖。
  if (selfHeld || lostCommit) {
    const unmet = unmetDependencies(center, task);
    if (unmet.length > 0) return fail(`等前面的 ${unmet.join('、')} 做完并把改动并回去才能验收`);
  }
  // 交回的是哪一版做的：需求改过（版本推进了）就不能拿旧版的改动当这件做完了。
  if (task.status === STATUS.submitted) {
    const submittedVersion = Number(task.submission?.version);
    if (!Number.isFinite(submittedVersion)) {
      return fail('这件待验收但没有交回记录（不知道是第几版做的、改了什么）：放回队里重新交');
    }
    if (submittedVersion !== task.version) {
      const note = task.versionNote === '' ? '' : `（${task.versionNote}）`;
      return fail(
        `交回的是第 ${submittedVersion} 版做的，这件现在是第 ${task.version} 版${note}：退回照新版补做再交`,
      );
    }
  }
  // 记下这件是主会话自做的：报表单独统计，不拉低成员平均耗时。
  task.doneBySelf = doneBySelf;
  task.status = STATUS.accepted;
  closeSegment(task, now);
  task.finishedAt = now;
  task.review = {
    at: now,
    verdict: 'accepted',
    note: str(record.note),
    // 验收命令的实际输出（机器自动通过时带上），人工验收时为空。
    output: str(record.output),
  };
  markRealActivity(task.claim, now);
  task.claim = null;
  task.lastClaim = null;
  // 在工作副本里改了代码的，通过后由派活并回原来的分支；并完之前排在后面的不开工。
  task.merge =
    !task.readOnly && str(task.workspace?.path) !== ''
      ? { status: 'pending', error: '', at: now }
      : null;
  task.updatedAt = now;
  const parents = settleParents(center, task, actor, now);
  return done(
    task,
    [event(task.id, actor, 'accepted', acceptText, now), ...parents.events],
    [task, ...parents.changed],
  );
}

/** 验收不过：退回原人原会话改，附没过的检查输出；退回满两次就等调度换人或拆细。 */
export function reject(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.submitted)
    return fail(`这件是「${STATUS_LABELS[task.status]}」，还没交，不能退回`);
  // 待验收却没领取记录：退不回原人，先放回队里重新派。
  if (task.claim == null) return fail('这件待验收但没有领取记录，退不回原人，先放回队里重新派');
  const reason = str(record.reason);
  if (reason === '') return fail('退回要写哪里没过');
  task.attempt += 1;
  task.review = { at: now, verdict: 'rejected', note: reason, output: str(record.output) };
  task.updatedAt = now;
  if (task.attempt >= MAX_REJECTS) {
    task.status = STATUS.replan;
    task.claim = null;
    return done(task, [
      event(
        task.id,
        actor,
        'replan',
        `第 ${task.attempt} 次没过：${reason}。等调度换人或拆细`,
        now,
      ),
    ]);
  }
  task.status = STATUS.claimed;
  task.segmentStartedAt = now;
  task.claim.leaseUntil = now + LEASE_MS;
  return done(task, [
    event(task.id, actor, 'rejected', `第 ${task.attempt} 次没过，退回原人改：${reason}`, now),
  ]);
}

/**
 * 并回去的结果，由派活记：并成了排在后面的才开工；没并成留在已完成里、标「改动没并回去」，
 * 冲突在工作副本里解决后，主脑再验收一次就再并一次。
 */
export function mergeDone(center, actor, input, now) {
  const record = isRecord(input) ? input : {};
  // 并回去撞死在冲突上时的人手出口：派活记结果，主脑也能标「已手工并回」「放弃自动合并」（Z7）。
  const manual = record.manual === true;
  const abandon = record.abandon === true;
  const denied = checkRole(
    center,
    actor,
    manual || abandon ? ['dispatcher', 'scheduler'] : ['dispatcher'],
  );
  if (denied !== '') return fail(denied);
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.accepted || task.merge == null) {
    return fail('这件没有在等并回去');
  }
  const attempts = mergeAttemptsOf(task);
  // 放弃自动合并：改动交给人手工处理，排在后面的照放行——不然一直卡着等一件永远并不回来的。
  if (abandon) {
    task.merge = {
      status: 'abandoned',
      error: str(record.error) || task.merge.error,
      at: now,
      attempts,
    };
    task.updatedAt = now;
    const parents = settleParents(center, task, actor, now);
    return done(
      task,
      [
        event(task.id, actor, 'merge_abandoned', '放弃自动并回，改动由人手工处理', now),
        ...parents.events,
      ],
      [task, ...parents.changed],
    );
  }
  // 人工标「已手工并回」不挑状态：已经卡在 blocked 的那件也能这样收口；派活报结果只认 pending。
  if (record.ok !== true && task.merge.status !== 'pending') return fail('这件没有在等并回去');
  if (record.ok === true) {
    task.merge = { status: 'merged', error: '', at: now, attempts, manual };
    task.updatedAt = now;
    // 下级并回去了，上级这时候才收得住（M8）。
    const parents = settleParents(center, task, actor, now);
    return done(
      task,
      [
        event(
          task.id,
          actor,
          'merged',
          manual ? '人工标记改动已并回原来的分支' : '改动已并回原来的分支',
          now,
        ),
        ...parents.events,
      ],
      [task, ...parents.changed],
    );
  }
  // 没并成：记下第几次、什么时候自动再并；次数用完就停在已完成里，等人工出口。
  const failed = attempts + 1;
  const wait = MERGE_RETRY_WAIT_MS[Math.min(failed, MERGE_RETRY_WAIT_MS.length) - 1];
  task.merge = {
    status: 'blocked',
    error: str(record.error),
    at: now,
    attempts: failed,
    nextRetryAt: now + wait,
  };
  task.updatedAt = now;
  const next =
    failed >= MAX_MERGE_ATTEMPTS
      ? `自动再并的次数用完了（${failed} 次）：到工作副本里解决后让主助手再验收一次，或叫人手工并回、标放弃自动合并`
      : `${Math.round(wait / 1000)} 秒后自动再并一次；也可以到工作副本里解决后让主助手再验收一次`;
  return done(task, [
    event(
      task.id,
      actor,
      'merge_blocked',
      `改动没并回去：${str(record.error) || '没说原因'}。${next}`,
      now,
    ),
  ]);
}

/** 遇到问题、待重新安排、无响应的放回队里；调度可以点名换给谁，界面用户只放回队里。换人从头算退回次数，点名的人在这件上的失败记录清掉。 */
export function reassign(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const isUser = str(actor?.role) === 'user';
  // 作废的重开：老入口留着当别名，转给 reopen；界面用户不从这里重开，走 reopen。
  if (task.status === STATUS.cancelled) {
    if (isUser) return fail('界面重开请用「重新打开」');
    return reopen(center, actor, input, now);
  }
  if (isUser) {
    // 界面右栏只把卡住的放回排队；进行中、待验收的不放，也不许点名换人。
    if (![STATUS.stuck, STATUS.replan, STATUS.lost].includes(task.status)) {
      return fail('进行中和待验收的件不能在这里放回排队');
    }
  }
  // 主会话自己接了又做不下去的，也从这里放回队里。
  const selfClaimed = !isUser && task.status === STATUS.claimed && task.claim?.bySelf === true;
  // 看门狗只报警不改状态：进行中的件被挂了预警，上级据此把活放回队里重新安排，不用等系统先改失联。
  const watchdogAlerted =
    !isUser && task.status === STATUS.claimed && task.claim?.watchAlert != null;
  const movable = [STATUS.stuck, STATUS.replan, STATUS.lost, STATUS.open].includes(task.status);
  if (!selfClaimed && !watchdogAlerted && !movable) {
    return fail(`这件是「${STATUS_LABELS[task.status]}」，不能换人`);
  }
  // 界面用户忽略点名，只放回队里；调度的 point 照旧。
  const memberId = isUser ? '' : str(record.memberId);
  // 看门狗预警后放回去原人接着做：没点名就钉回原成员，别人先领写范围撞上的那件，不抢他正在做的活。
  const originalMember = str(task.claim?.memberId);
  if (selfClaimed || watchdogAlerted) closeSegment(task, now);
  task.status = STATUS.open;
  task.claim = null;
  // 放回队里（换人或不换）就不再是停下等人接着派：停住记号清掉。
  task.held = false;
  // 换人、放回排队都是点名要它接着做：记上「派出」，派活程序有空位就派。
  task.dispatchRequested = true;
  // 中断了的件换人或放回就是选了接着做：原工作副本接着用。
  resumeInterrupted(task);
  task.pinnedMember = memberId !== '' ? memberId : watchdogAlerted ? originalMember : '';
  if (memberId !== '' && memberId !== task.lastMemberId) task.attempt = 0;
  // 主脑点名给谁，就是认为他现在能做了（比如重新登录过）：他在这件上的失败不再拦着。
  if (memberId !== '') task.failures = task.failures.filter((item) => item.memberId !== memberId);
  task.updatedAt = now;
  const why = isUser ? '在界面放回排队' : memberId === '' ? '放回队里' : `换给 ${memberId}`;
  return done(task, [event(task.id, actor, 'reassigned', why, now)]);
}

/**
 * 重新打开：界面右栏把取消的件放回排队中，残留一次清干净（Z9）。
 * reassign 处理取消件的老路留着当别名，也转到这里。
 */
export function reopen(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'user']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.cancelled) return fail('只有取消的件能重新打开');
  // 上级已经通过或作废的不许重开，免得出现「上级结了、下级还在做」的分裂。
  const parent = task.parentId === '' ? null : (center.tasks.get(task.parentId) ?? null);
  if (parent !== null && FINAL.has(parent.status)) {
    return fail(`上级任务 ${task.parentId} 已经${STATUS_LABELS[parent.status]}，不能重开`);
  }
  task.status = STATUS.open;
  task.claim = null;
  // 重新打开只回到排队：要开工得有人再点名派。
  task.dispatchRequested = false;
  task.interrupted = null;
  task.resumeWorkspace = false;
  task.submission = null;
  task.review = null;
  task.workspace = null;
  task.merge = null;
  task.progress = null;
  task.failures = [];
  task.cancelReason = '';
  task.stuckReason = '';
  task.doneBySelf = false;
  task.reviewNudgedAt = null;
  task.finishedAt = null;
  task.startedAt = null;
  task.segmentStartedAt = null;
  // 界面用户只放回队里，不点名；调度的点名照旧。
  const reopenedTo = str(actor?.role) === 'user' ? '' : str(record.memberId);
  task.pinnedMember = reopenedTo;
  task.updatedAt = now;
  const why =
    str(actor?.role) === 'user'
      ? '在界面重新打开'
      : reopenedTo === ''
        ? '重开，放回队里'
        : `重开，点名给 ${reopenedTo}`;
  return done(task, [event(task.id, actor, 'reopened', why, now)]);
}

/**
 * 会话出了毛病（起不来、没登录、额度用完、中途崩）：放开这件、记下谁在哪个模型上失败，
 * 派活下回换人换模型；失败满三次等调度重排。没登录、额度用完这两种同一个人再派也没用，记成不再派给他。
 */
export function sessionFailed(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  closeSegment(task, now);
  const kind = str(record.kind) || 'crashed';
  const failure = {
    at: now,
    memberId: task.claim.memberId,
    model: task.claim.model ?? '',
    kind,
    message: str(record.message),
    final: kind === 'not_logged_in' || kind === 'quota',
  };
  task.failures = [...task.failures, failure];
  task.claim = null;
  task.updatedAt = now;
  if (task.failures.length >= MAX_SESSION_FAILURES) {
    task.status = STATUS.replan;
    return done(task, [
      event(
        task.id,
        actor,
        'replan',
        `会话失败满 ${task.failures.length} 次（${failure.message || kind}），等调度重排`,
        now,
      ),
    ]);
  }
  task.status = STATUS.open;
  return done(task, [
    event(
      task.id,
      actor,
      'session_failed',
      `${failure.memberId} 的会话失败（${failure.message || kind}），换人换模型再派`,
      now,
    ),
  ]);
}

/**
 * 会话进程退出：起进程的派活程序（或调度）知道了就当场记。还在做的标失联、放开文件；
 * 已经交了的不动。会话记录最后几行截到 600 字，跟着事件一起留档。
 */
export function processExited(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.claimed) return { ok: true, error: '', events: [], changed: [] };
  if (str(actor?.role) === 'scheduler') touchScheduler(center, actor, now);
  closeSegment(task, now);
  task.status = STATUS.lost;
  task.lastMemberId = task.claim?.memberId ?? '';
  task.lastSessionId = task.claim?.sessionId ?? '';
  task.lastClaim = lostClaimOf(task.claim);
  task.claim = null;
  task.updatedAt = now;
  const reason = str(record.reason) || '会话进程退出';
  const tail = Array.from(str(record.tail)).slice(0, EXIT_TAIL_LIMIT).join('');
  const text = `会话进程退出：${reason}` + (tail === '' ? '' : `\n会话记录最后几行：\n${tail}`);
  return done(task, [event(task.id, actor, 'process_exited', text, now)]);
}

/** 成员上报的用量按会话记到任务上；没上报的字段保持未上报，不当成 0。 */
export function recordUsage(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const sessionId = str(record.sessionId);
  const taskId = str(record.taskId);
  // 会话号空的不能拿去匹配：老存档大量 lastSessionId 是空串，会把这笔用量记到第一件上。
  if (sessionId === '' && taskId === '') {
    return fail('记用量要带任务编号或会话，不然不知道记到哪件上');
  }
  const task =
    taskId !== ''
      ? center.tasks.get(taskId)
      : [...center.tasks.values()].find(
          (item) =>
            sessionId !== '' &&
            (item.claim?.sessionId === sessionId || item.lastSessionId === sessionId),
        );
  if (task === undefined) {
    return fail(taskId !== '' ? `找不到任务 ${taskId}` : `找不到会话 ${sessionId} 对应的任务`);
  }
  const usage = isRecord(task.usage) ? task.usage : {};
  const tokenReported = record.tokenReported === true;
  const costReported = record.costReported === true;
  const used = Number(record.used);
  const size = Number(record.size);
  const cost = Number(record.cost);
  task.usage = {
    input: (usage.input ?? 0) + (tokenReported && Number.isFinite(used) ? used : 0),
    contextSize: Math.max(
      usage.contextSize ?? 0,
      tokenReported && Number.isFinite(size) ? size : 0,
    ),
    cost: (usage.cost ?? 0) + (costReported && Number.isFinite(cost) ? cost : 0),
    currency: str(record.currency) || str(usage.currency),
    tokenReported: usage.tokenReported === true || tokenReported,
    costReported: usage.costReported === true || costReported,
    estimated: usage.estimated === true || record.estimated === true,
  };
  task.updatedAt = now;
  return done(task, []);
}

/** 看门狗处置：调度和派活经 MCP 下，界面用户点预警卡上的「继续等/停命令/停会话」也照办。 */
export function watchDecision(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler', 'dispatcher', 'user']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.claim == null) return fail('这件没有领取记录，下不了看门狗指令');
  const decision = str(record.decision);
  if (!['continue', 'stop_command', 'stop_session', 'retry_request'].includes(decision)) {
    return fail('看门狗处置只能是继续、停命令、停会话或只重问这一次');
  }
  const guidance = str(record.guidance);
  if (decision === 'continue') {
    const given = Number(record.extendMs);
    const extendMs = Number.isFinite(given) && given > 0 ? given : DEFAULT_WATCH_EXTEND_MS;
    const alert = task.claim.watchAlert ?? {
      kind: 'watch',
      reason: 'watch',
      detail: str(record.reason) || '继续做',
      since: now,
      notifiedAt: now,
      repeatCount: 0,
      snoozeUntil: now + extendMs,
    };
    alert.notifiedAt = now;
    alert.snoozeUntil = now + extendMs;
    task.claim.watchAlert = alert;
  } else {
    const seq = (Number(task.claim.watchCommand?.seq) || 0) + 1;
    task.claim.watchCommand = {
      seq,
      action: decision,
      guidance,
      issuedAt: now,
      ...(decision === 'stop_session' ? { requeue: record.requeue === true } : {}),
    };
  }
  const isUser = str(actor?.role) === 'user';
  const action =
    decision === 'stop_command'
      ? '停命令'
      : decision === 'retry_request'
        ? '只重问这一次'
        : '停会话';
  const text =
    decision === 'continue'
      ? isUser
        ? '用户在界面让继续做，顺延重复提醒'
        : '看门狗预警后继续做，顺延重复提醒'
      : isUser
        ? `用户在界面下发${action}指令（第 ${task.claim.watchCommand.seq} 号）`
        : `下发${action}指令（第 ${task.claim.watchCommand.seq} 号）`;
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'watch_decision', text, now)]);
}
