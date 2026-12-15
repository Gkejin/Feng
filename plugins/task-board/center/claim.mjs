/** 认领、租约、心跳、放回和失联：谁领走这件、租多久、报平安、放回队里、失联后还能不能补交。 */

import {
  STATUS,
  STATUS_LABELS,
  LEASE_MS,
  SELF_LEASE_MS,
  WATCH_ALERT_REPEAT_MS,
} from './constants.mjs';
import { clone, contentFingerprint, isLeaf, isRecord, str, strings } from './core.mjs';
import { scopesOverlap } from './scope.mjs';
import { HOLDING, touchScheduler } from './publish.mjs';
import { blockedReasonOf, sortedOpen, unmetDependencies } from './blocking.mjs';
import {
  checkRole,
  claimedBy,
  closeSegment,
  done,
  event,
  fail,
  markRealActivity,
  clearWatchAlert,
} from '../center.mjs';

/**
 * 领一件：派活程序替成员领。同一个会话手上有活就不能再领。
 * 入参带 manual:true 的是点名派（用户或主助手按编号点名要它做）：不用件上先有「派出」记号。
 * 不带的（派活程序按空位挑件）只领有人点名派过（dispatchRequested）的件，任务中心不自动派。
 */
export function claim(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const memberId = str(record.memberId) || str(actor?.memberId);
  const sessionId = str(record.sessionId);
  if (memberId === '') return fail('领任务要说是谁');
  const manual = record.manual === true;
  // 同一件已经被这个人这个会话领下了（回执丢了重发、管道重放、命令重试）：照成功回并续上租约。
  // 回「手上还有别的活」会让调用方以为没领上，再把活放回队里，那件就永远挂在排队中、谁也看不到是谁领的。
  const again = str(record.taskId) === '' ? undefined : center.tasks.get(str(record.taskId));
  if (
    again !== undefined &&
    again.status === STATUS.claimed &&
    sessionId !== '' &&
    again.claim?.memberId === memberId &&
    again.claim?.sessionId === sessionId
  ) {
    again.claim.leaseUntil = now + LEASE_MS;
    markRealActivity(again.claim, now);
    again.updatedAt = now;
    return done(again, []);
  }
  const holding = [...center.tasks.values()].find(
    (task) =>
      task.status === STATUS.claimed &&
      task.claim?.memberId === memberId &&
      sessionId !== '' &&
      task.claim?.sessionId === sessionId,
  );
  if (holding !== undefined) return fail(`手上还有「${holding.title}」，先交了再领下一件`);
  const avoid = new Set(strings(record.avoidTaskIds));
  const wanted = str(record.taskId);
  const candidates =
    wanted === '' ? sortedOpen(center) : [center.tasks.get(wanted)].filter(Boolean);
  const task = candidates.find(
    (item) =>
      !avoid.has(item.id) &&
      blockedReasonOf(center, item, memberId, null, manual) === '' &&
      !item.failures.some((failure) => failure.memberId === memberId && failure.final === true),
  );
  if (task === undefined) {
    if (wanted !== '' && candidates[0] !== undefined) {
      return fail(
        `领不了：${blockedReasonOf(center, candidates[0], memberId, null, manual) || '这个成员在这件上失败过'}`,
      );
    }
    return fail('没有能领的', { empty: true });
  }
  task.status = STATUS.claimed;
  // 点名派按编号领下中断了的件：就是选了接着做，中断记号清掉、原副本接着用。
  resumeInterrupted(task);
  // 「接着做」只管这一次领：领下就用掉。派活在领之前已经按它决定留副本；这次会话再卡住、
  // 失联、被退回，副本照常标脏、下次换新的，不让下一位接着用这一位的半成品。
  task.resumeWorkspace = false;
  if (task.startedAt === null) task.startedAt = now;
  task.segmentStartedAt = now;
  // 每领一次代际号加一：旧会话迟到的交回、放回、报失败带着旧号，一律不算数。
  task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
  task.claim = {
    memberId,
    sessionId,
    claimEpoch: task.claimEpoch,
    version: task.version,
    // 领取时的内容指纹：交回时版本变了但内容和这一刻一样，照当前版本收下，不白退。
    fingerprint: contentFingerprint(task),
    claimedAt: now,
    leaseUntil: now + LEASE_MS,
    lastRealAt: now,
    model: str(record.model),
    worktreePath: str(record.worktreePath),
  };
  task.lastMemberId = memberId;
  task.lastSessionId = sessionId;
  task.updatedAt = now;
  return done(task, [event(task.id, actor, 'claimed', `${memberId} 领走`, now)]);
}

/**
 * 主会话（Claude、Antigravity 这类直接和用户对话的）自己接下一件：标成「进行中」并写明是谁，
 * 别的成员就领不到它，也领不到写范围撞上的活；再调一次就是报一声进展、续上。
 * 所有 AI 执行任务均需经任务中心同步更新状态，防止多会话并发冲突或信息不同步。
 * 暂停只挡成员自动领，不挡主会话自己做。做完用 accept 带 note 打勾，做不下去用 reassign 放回队里。
 */
export function startBySelf(center, actor, input, now) {
  const denied = checkRole(center, actor, ['scheduler']);
  if (denied !== '') return fail(denied);
  touchScheduler(center, actor, now);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  const who = str(record.who) || str(actor?.memberId) || '主助手';
  const note = str(record.note);
  if (task.status === STATUS.claimed && task.claim?.bySelf === true) {
    if (task.claim.memberId !== who) return fail(`这件是 ${task.claim.memberId} 在做，不是 ${who}`);
    const sessionId = str(record.sessionId);
    // 补派另起了会话：按新一轮领取，版本对齐当前卡，旧会话的迟到交回由代际号挡住。
    if (sessionId !== '' && sessionId !== task.claim.sessionId) {
      task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
      task.claim = {
        ...task.claim,
        sessionId,
        claimEpoch: task.claimEpoch,
        version: task.version,
        fingerprint: contentFingerprint(task),
        claimedAt: now,
        leaseUntil: now + SELF_LEASE_MS,
        lastRealAt: now,
      };
      task.updatedAt = now;
      if (note !== '') task.progress = { text: note, at: now, by: who };
      const text = note === '' ? `${who} 用新会话接着做` : `${who} 用新会话接着做：${note}`;
      return done(task, [event(task.id, actor, 'claimed', text, now)]);
    }
    // 主会话的会话号经这里补上（派活只听得到会话号、拿不到 startBySelf 的返回时用）。
    if (sessionId !== '') task.claim.sessionId = sessionId;
    task.claim.leaseUntil = now + SELF_LEASE_MS;
    markRealActivity(task.claim, now);
    task.updatedAt = now;
    if (note !== '') task.progress = { text: note, at: now, by: who };
    const progress = note === '' ? [] : [event(task.id, actor, 'progress', `${who}：${note}`, now)];
    return done(task, progress);
  }
  if (![STATUS.open, STATUS.lost, STATUS.stuck, STATUS.replan].includes(task.status)) {
    const holder = task.claim === null ? '' : `（${task.claim.memberId}）`;
    return fail(`这件是「${STATUS_LABELS[task.status]}」${holder}，不能接`);
  }
  if (task.container || !isLeaf(center, task)) return fail('这件有下级，接下级那件');
  const unmet = unmetDependencies(center, task);
  if (unmet.length > 0) return fail(`等前面的 ${unmet.join('、')} 做完并把改动并回去才能接`);
  // 自己交了还没验收的件不拦自己开工：撞的是同一个做的人（交回记录的成员或最后的领取人）
  // 的待验收件，就照常开工，不让主助手撞上自己没验的件干等（t1616 被自己没验的 t1615 拦下）。
  // 进行中的件照旧算撞，别人的待验收件也照旧拦。
  const clash = [...center.tasks.values()].find(
    (other) =>
      other.id !== task.id &&
      HOLDING.has(other.status) &&
      scopesOverlap(task, other) &&
      !(
        other.status === STATUS.submitted &&
        (str(other.submission?.memberId) === who || str(other.lastMemberId) === who)
      ),
  );
  if (clash !== undefined) {
    const holder = clash.claim?.memberId ?? '等验收';
    return fail(`文件被「${clash.title}」（${holder}）占着，先等它或改写范围`);
  }
  task.status = STATUS.claimed;
  // 主会话自己接中断了的件：中断记号清掉，副本里的半成品由它接着看。
  if (task.interrupted != null) task.interrupted = null;
  if (task.startedAt === null) task.startedAt = now;
  task.segmentStartedAt = now;
  task.claimEpoch = (Number.isFinite(task.claimEpoch) ? task.claimEpoch : 0) + 1;
  task.claim = {
    memberId: who,
    sessionId: str(record.sessionId),
    bySelf: true,
    claimEpoch: task.claimEpoch,
    version: task.version,
    fingerprint: contentFingerprint(task),
    claimedAt: now,
    leaseUntil: now + SELF_LEASE_MS,
    lastRealAt: now,
    model: '',
    worktreePath: '',
  };
  task.lastMemberId = who;
  task.updatedAt = now;
  if (note !== '') task.progress = { text: note, at: now, by: who };
  const text = note === '' ? `${who} 自己接了` : `${who} 自己接了：${note}`;
  return done(task, [event(task.id, actor, 'claimed', text, now)]);
}

/** 辅助蜂群再看一遍手上这件的任务卡：上下文压缩过、记不清要改哪里时用。不改任何东西。 */
export function current(center, actor, input) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  return { ok: true, error: '', task: clone(found.task), events: [], changed: [] };
}

/**
 * 派活把进行中的放回队里，不算谁失败：会话不在了（应用重启过、会话被关）、接着做没接上。
 * 退回次数照留，下一个领到的人从任务卡里看得到上次没过的原因。
 */
export function requeue(center, actor, input, now) {
  // 界面「接着派」和派活的放回是同一件事：清掉停住、照常排队；用户身份只认停住的件（见 release）。
  if (str(actor?.role) === 'user') return release(center, actor, input, now);
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  closeSegment(task, now);
  task.status = STATUS.open;
  task.lastMemberId = task.claim.memberId;
  task.lastSessionId = task.claim.sessionId;
  // 放回也算一次真动静：写在这一刻，领取记录随后清掉，不留给下一段领的人。
  markRealActivity(task.claim, now);
  task.claim = null;
  // 右栏「停下」放回的带 hold：记 held 停在队里，派活不领，等人点「派出」；别的放回照常排队。
  // 停下的连「派出」记号一起清掉：再开工要有人重新点名派。派活自己放回的（会话没了、起不来）照旧留着，空位一到接着派。
  task.held = record.hold === true;
  if (task.held) task.dispatchRequested = false;
  // 再放回就不再沿用上一次「接着做」的副本：照常由派活判要不要换新副本。
  task.resumeWorkspace = false;
  // 会话没了放回（风或电脑中途关掉、会话被关）：记成「中断了」，不自动重派，等用户或主会话选接着做还是丢掉。
  // 工作副本原样留着（task.workspace 不动），接着做时复用；记下中断前做到哪。
  if (record.interrupted === true) {
    task.interrupted = {
      at: now,
      memberId: str(task.lastMemberId),
      sessionId: str(task.lastSessionId),
      progress: str(task.progress?.text),
      worktreePath: str(task.workspace?.path),
      reason: str(record.reason),
    };
    task.dispatchRequested = false;
    task.resumeWorkspace = false;
  }
  task.updatedAt = now;
  const reason = str(record.reason) || '放回队里重派';
  return done(task, [event(task.id, actor, 'requeued', reason, now)]);
}

/**
 * 派出：用户在右栏点「派出」，排队的这件交给派活程序按空位派；停下的顺带清掉停住记号。
 * 只给界面用户：主会话点名派走 dispatch_task / task_reassign，派活程序自己不从这里放行。
 */
export function release(center, actor, input, now) {
  const denied = checkRole(center, actor, ['user']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.status !== STATUS.open) return fail(`这件是「${STATUS_LABELS[task.status]}」，不用派出`);
  const resumed = resumeInterrupted(task);
  if (!resumed && task.held !== true && task.dispatchRequested === true) {
    return fail('这件已经派出了，在等空位');
  }
  task.held = false;
  task.dispatchRequested = true;
  markRealActivity(task.claim, now);
  task.updatedAt = now;
  const text = resumed
    ? '接着做：中断前的工作副本接着用，交给派活程序按空位派'
    : '派出：交给派活程序按空位派';
  return done(task, [event(task.id, actor, 'released', text, now)]);
}

/**
 * 中断了的件选「接着做」：清掉中断记号，记下派活时复用原工作副本（resumeWorkspace），
 * 不当成重派删掉重建。返回这件原来是不是中断了的。
 */
export function resumeInterrupted(task) {
  if (task.interrupted == null) return false;
  task.interrupted = null;
  task.resumeWorkspace = str(task.workspace?.path) !== '';
  return true;
}

export function renew(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  // 派活替主会话续租时按自做件的 4 小时算：按成员租期续会把它缩到 30 分钟，半小时后就被标失联。
  found.task.claim.leaseUntil = now + (found.task.claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS);
  // 报进展是真动静：看门狗的 5 分钟从这里重新算。
  markRealActivity(found.task.claim, now);
  clearWatchAlert(found.task, now);
  const note = str(found.record.note);
  const who = found.task.claim.memberId;
  const changed = note !== '' && found.task.progress?.text !== note;
  if (changed) {
    found.task.progress = { text: note, at: now, by: who };
    found.task.updatedAt = now;
  }
  const events = changed ? [event(found.task.id, actor, 'progress', `${who}：${note}`, now)] : [];
  return done(found.task, events);
}

/**
 * 报平安：会话里的计时器每 30 秒叫一次，顺手续租；doing / doingSince / doingTimeoutMs 把「活着但没进展」
 * 和「卡死」分开，pid 给派活核进程还在不在。之前标的疑似卡死在这里清掉，下一段还能再标。
 * 只刷心跳和租期，不刷真动静（lastRealAt）：一直报平安也救不了没有真进展的件；
 * 只有会话明说 activity（工具跑完这种真干过活的时刻）才刷，doing 报空就把长命令的窗口当场收掉。
 */
export function heartbeat(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const { task, record } = found;
  const claim = task.claim;
  // 主脑替主会话自己接的活报平安；成员领的活只有派活能替它续。
  if (str(actor?.role) === 'scheduler' && claim.bySelf !== true) {
    return fail('成员领的活由派活报平安，主助手只给自己接的活报');
  }
  claim.heartbeatAt = now;
  // 主会话自己接的活按自己的租期续：不能按成员的 30 分钟缩，不然它一轮没做完就被判无响应。
  claim.leaseUntil = now + (claim.bySelf === true ? SELF_LEASE_MS : LEASE_MS);
  const pid = record.pid;
  if (typeof pid === 'number' || typeof pid === 'string') claim.pid = pid;
  // 真干过活的时刻由会话自己报（工具跑完）：报平安只说明进程还在，不算进展。
  if (record.activity === true) markRealActivity(claim, now);
  // 模型请求、思考、输出事件是判「有没有动静」的唯一依据：派活收到就报上来，记在这一刻。
  if (record.sessionActivity === true || record.sessionTracked === true) {
    claim.sessionTracked = true;
    markRealActivity(claim, now);
    claim.sessionActivityAt = now;
  }
  if (record.activity === true || record.sessionActivity === true) clearWatchAlert(task, now);
  const ack = Number(record.ackCommandSeq);
  if (Number.isFinite(ack) && claim.watchCommand !== undefined && ack >= claim.watchCommand.seq) {
    delete claim.watchCommand;
  }
  const doing = str(record.doing);
  if (doing !== '') {
    const since = Number.isFinite(record.doingSince)
      ? record.doingSince
      : doing === claim.doing && Number.isFinite(claim.doingSince)
        ? claim.doingSince
        : now;
    claim.doing = doing;
    claim.doingSince = since;
    // 时限只跟着声明它的那一步走：换了一步又没带时限就回到默认，别让上一条命令的窗口挂到下一步上；
    // 同一步继续报平安时不动它，别把开着的窗口缩短了。
    if (Number.isFinite(record.doingTimeoutMs) && record.doingTimeoutMs > 0) {
      claim.doingTimeoutMs = record.doingTimeoutMs;
    } else if (doing !== claim.doing) {
      delete claim.doingTimeoutMs;
    }
  } else if (record.doing !== undefined) {
    // 报空就是那一步做完了（工具跑完）：长命令的窗口当场收掉，回到按真动静判。
    delete claim.doing;
    delete claim.doingSince;
    delete claim.doingTimeoutMs;
  }
  if (claim.hung === true || claim.hungNotified === true) {
    claim.hung = false;
    claim.hungNotified = false;
  }
  const result = done(task, []);
  return {
    ...result,
    watchCommand: claim.watchCommand === undefined ? null : { ...claim.watchCommand },
  };
}

/**
 * 补上工作副本的位置：领的时候还没建好，建好后由派活程序填。验收后领取记录清掉，位置还留在 workspace 里，
 * 合并时靠它找到副本；接着上一件做的没有自己的副本，baseCommit 记这一件从哪个提交开始，收改动只算这之后的。
 */
export function attachWorktree(center, actor, input, now) {
  const denied = checkRole(center, actor, ['dispatcher']);
  if (denied !== '') return fail(denied);
  const found = claimedBy(center, actor, input);
  if (found.error) return fail(found.error);
  const path = str(found.record.worktreePath);
  found.task.claim.worktreePath = path;
  // targetBranch：派活时仓库在的分支，并回去只并到这个分支，中途有人切了分支就不并。
  found.task.workspace = {
    path,
    baseCommit: str(found.record.baseCommit),
    targetBranch: str(found.record.targetBranch),
  };
  found.task.updatedAt = now;
  return done(found.task, []);
}

/** 外部看门狗（验收超时这类）只写结构化预警并发 watch_alert 事件：不改状态、不清领取记录、不放开写范围，也不强杀进程。 */
export function watchAlert(center, actor, input, now) {
  const denied = checkRole(center, actor, ['executor', 'dispatcher', 'scheduler']);
  if (denied !== '') return fail(denied);
  const record = isRecord(input) ? input : {};
  const task = center.tasks.get(str(record.taskId));
  if (task === undefined) return fail(`找不到任务 ${str(record.taskId)}`);
  if (task.claim == null) return fail('这件没有领取记录，报不了看门狗预警');
  const kind = str(record.kind) || 'watch';
  const reason = str(record.reason) || kind;
  const detail = str(record.detail) || '看门狗预警，请上级定夺';
  const previous = task.claim.watchAlert;
  const same = str(previous?.kind) === kind && str(previous?.reason) === reason;
  // 同类同因还在静默期：已经报过了，不重复写盘、不追加事件，直接回 ok。
  // 派活那边每一拍都会走到这里，重复写会让事件越积越多、界面视图越拷越重。
  if (same && Number.isFinite(previous?.snoozeUntil) && previous.snoozeUntil > now) {
    return { ok: true, error: '', task: clone(task), events: [], changed: [] };
  }
  const since = Number.isFinite(record.since) ? record.since : now;
  task.claim.watchAlert = {
    kind,
    reason,
    detail,
    since,
    notifiedAt: now,
    repeatCount: same ? (Number(previous?.repeatCount) || 1) + 1 : 1,
    snoozeUntil: now + WATCH_ALERT_REPEAT_MS,
    ...(Number.isFinite(record.elapsedMs) ? { elapsedMs: record.elapsedMs } : {}),
    ...(typeof record.tailOutput === 'string' ? { tailOutput: record.tailOutput } : {}),
    ...(typeof record.command === 'string' || Array.isArray(record.command)
      ? { command: record.command }
      : {}),
  };
  task.updatedAt = now;
  const alertEvent = event(task.id, actor, 'watch_alert', detail, now);
  return done(task, [{ ...alertEvent, requiresSupervisor: true, autoKilled: false }]);
}
