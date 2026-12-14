/** 任务中心的构造与快照：从存档建中心、存盘用的整份快照，连带老存档兜底和视图基础辅助函数。 */

import { createHash } from 'node:crypto';

import { HOLDING, STATUS, LEASE_MS } from './constants.mjs';
import { makesCycle } from './graph.mjs';

export const SESSION_POLICIES = new Set(['auto', 'new', 'continue']);

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function strings(value) {
  return Array.isArray(value)
    ? value
        .filter((item) => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim())
    : [];
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 稳定的字符串化：对象的键按字典序排，数组保持原来的次序；同一份内容不管属性写入先后都得同一串。 */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    const parts = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * 领取时记下的内容指纹：标题、目标、补充、什么情况停下、步骤、怎么验、写范围、只读、仓库，键顺序固定、数组原样。
 * 补充和停下条件写进卡里会改成员的做法，所以一样算进指纹。
 * 交回时任务版本变了（改过又改回去）但指纹和领取时一样，就照当前版本收下，不让成员白做一次。
 */
export function contentFingerprint(task) {
  const content = {
    title: str(task?.title),
    goal: str(task?.goal),
    notes: str(task?.notes),
    stopWhen: str(task?.stopWhen),
    steps: Array.isArray(task?.steps) ? task.steps.map((item) => str(item)) : [],
    verify: str(task?.verify),
    writeScope: Array.isArray(task?.writeScope) ? task.writeScope.map((item) => str(item)) : [],
    readOnly: task?.readOnly === true,
    repoPath: str(task?.repoPath),
  };
  return createHash('sha256').update(stableStringify(content)).digest('hex');
}

/** 编号里的序号（t12 → 12）；不是这种写法的算 0。 */
export function seqOfId(id) {
  const match = /^t(\d+)$/u.exec(String(id));
  return match === null ? 0 : Number(match[1]);
}

/** 存档里的「做到哪」：老任务没有这个字段，读成 null。 */
export function normalizeProgress(value) {
  if (!isRecord(value) || typeof value.text !== 'string') return null;
  return { text: value.text, at: Number.isFinite(value.at) ? value.at : 0, by: str(value.by) };
}

/** 存档里的「成员递的方案」标记：老任务没有，读成 null；有就留 by／at。 */
export function normalizeProposal(value) {
  if (!isRecord(value)) return null;
  return { by: str(value.by), at: Number.isFinite(value.at) ? value.at : 0 };
}

/** 存档里的在岗记录：老存档没有、或字段不对就当空岗；since 丢了按 lastBeatAt 顶上。 */
export function normalizeCommander(value) {
  if (!isRecord(value) || typeof value.who !== 'string' || value.who.trim() === '') return null;
  const since = Number.isFinite(value.since) ? value.since : 0;
  return {
    who: value.who,
    since,
    lastBeatAt: Number.isFinite(value.lastBeatAt) ? value.lastBeatAt : since,
  };
}

/** 老存档缺字段兜底：可选/新增的字段补默认值，缺了不崩、还照常能看能派。 */
export function normalizeTask(task) {
  const loaded = { ...clone(task) };
  // 字符串字段老任务可能没有：卡片、范围、依赖这些按空读，不影响继续用。
  for (const field of [
    'parentId',
    'title',
    'goal',
    'repoPath',
    'verify',
    'stopWhen',
    'notes',
    'pinnedMember',
    'taskType',
    'versionNote',
    'stuckReason',
    'cancelReason',
    'lastMemberId',
    'lastSessionId',
    'sourceConversationId',
  ]) {
    if (typeof loaded[field] !== 'string') loaded[field] = '';
  }
  // 标失联时留下的原领取记录：老存档没有就当没留，验收时只按提交号认。
  loaded.lastClaim = isRecord(loaded.lastClaim)
    ? {
        memberId: str(loaded.lastClaim.memberId),
        sessionId: str(loaded.lastClaim.sessionId),
        bySelf: loaded.lastClaim.bySelf === true,
      }
    : null;
  loaded.writeScope = strings(loaded.writeScope);
  loaded.steps = strings(loaded.steps);
  loaded.dependsOn = strings(loaded.dependsOn);
  loaded.failures = Array.isArray(loaded.failures)
    ? loaded.failures.filter((item) => isRecord(item))
    : [];
  // doneBySelf：主会话自己做完直接打勾的（没经成员领和交），报表靠它单独统计，不拉低成员耗时。
  // held：右栏「停下」放回的件停在队里，等人点「接着派」；正常放回是 false。
  // dispatchRequested：有人点名派过（主会话或用户点「派出」），派活程序才领它；老存档没有按 false，只排队。
  for (const field of [
    'readOnly',
    'moreRounds',
    'container',
    'needsSplit',
    'doneBySelf',
    'held',
    'dispatchRequested',
  ]) {
    if (typeof loaded[field] !== 'boolean') loaded[field] = false;
  }
  // 中断记号：风或电脑中途关掉、会话没了放回时记下（何时、谁、做到哪、副本在哪）；老存档没有按 null。
  loaded.interrupted = isRecord(loaded.interrupted)
    ? {
        at: Number.isFinite(loaded.interrupted.at) ? loaded.interrupted.at : 0,
        memberId: str(loaded.interrupted.memberId),
        sessionId: str(loaded.interrupted.sessionId),
        progress: str(loaded.interrupted.progress),
        worktreePath: str(loaded.interrupted.worktreePath),
        reason: str(loaded.interrupted.reason),
      }
    : null;
  if (typeof loaded.resumeWorkspace !== 'boolean') loaded.resumeWorkspace = false;
  // 重活标记：老存档没有按 null（不表态，派活照文字认）；只认 true/false。
  loaded.heavy = typeof loaded.heavy === 'boolean' ? loaded.heavy : null;
  if (typeof loaded.sessionPolicy !== 'string' || !SESSION_POLICIES.has(loaded.sessionPolicy)) {
    loaded.sessionPolicy = 'auto';
  }
  for (const field of [
    'order',
    'createdAt',
    'updatedAt',
    'version',
    'attempt',
    'activeMs',
    'claimEpoch',
  ]) {
    if (!Number.isFinite(loaded[field])) loaded[field] = 0;
  }
  for (const field of ['startedAt', 'finishedAt', 'segmentStartedAt', 'reviewNudgedAt']) {
    if (loaded[field] !== null && typeof loaded[field] !== 'number') loaded[field] = null;
  }
  // 状态非法值原样保留、不改成 open：改成 open 会被当成能领的派出去重做。
  if (typeof loaded.status !== 'string') loaded.status = '';
  // 老存档没有 claim 字段：当场当成没领，别让取 leaseUntil / memberId 崩。
  // 老的领取记录没有代际号：当成第 task.claimEpoch 代（默认 0），带代际号的迟交回照样拦得住。
  if (loaded.claim == null) loaded.claim = null;
  else if (!Number.isFinite(loaded.claim.claimEpoch)) loaded.claim.claimEpoch = loaded.claimEpoch;
  // 老存档的领取记录没有内容指纹：补成空串，交回时认不出「改了又改回去」的，照旧按版本退回。
  if (isRecord(loaded.claim) && typeof loaded.claim.fingerprint !== 'string') {
    loaded.claim.fingerprint = '';
  }
  // 老存档的领取记录缺租约到期时刻（或存成 NaN）：补上，不然看门狗不挂定时器、sweep 又判
  // NaN > now 为假，这件一直占着写范围没人回收。有领取时刻按领取时刻加租期，没有按当下算。
  if (isRecord(loaded.claim) && !Number.isFinite(loaded.claim.leaseUntil)) {
    loaded.claim.leaseUntil = Number.isFinite(loaded.claim.claimedAt)
      ? loaded.claim.claimedAt + LEASE_MS
      : Date.now() + LEASE_MS;
  }
  loaded.progress = normalizeProgress(loaded.progress);
  const proposal = normalizeProposal(loaded.proposal);
  if (proposal === null) delete loaded.proposal;
  else loaded.proposal = proposal;
  for (const field of ['usage', 'merge', 'review', 'workspace', 'submission']) {
    if (!isRecord(loaded[field])) loaded[field] = null;
  }
  return loaded;
}

/**
 * 从存档建任务中心。reservedIds：存档里读不出来的那几件的编号，新任务不许再用，免得盖掉它们。
 * 序号取存的序号和已有编号里最大的那个，存的序号丢了也不会撞号。
 */
export function createCenter(snapshot = {}) {
  const tasks = new Map();
  for (const task of Array.isArray(snapshot.tasks) ? snapshot.tasks : []) {
    if (isRecord(task) && typeof task.id === 'string') {
      tasks.set(task.id, normalizeTask(task));
    }
  }
  const reserved = strings(snapshot.reservedIds);
  const problems = [];
  // 载入时查出来的毛病：状态取值非法、依赖成环。原样保留不改，由 center-service 记进
  // storeProblem 让界面隔离；绝不改成 open，改了就当成能领的误派出去重做。
  for (const task of tasks.values()) {
    const status = typeof task.status === 'string' ? task.status : '';
    if (!Object.values(STATUS).includes(status)) {
      problems.push(
        `任务 ${task.id} 的状态「${status === '' ? '空' : status}」不是任务中心认的，原样保留、不派发`,
      );
    }
    if (makesCycle({ tasks }, task.id, task.dependsOn)) {
      problems.push(`任务 ${task.id} 的依赖成了环，原样保留、不派发`);
    }
  }
  const highest = Math.max(0, ...[...tasks.keys(), ...reserved].map(seqOfId));
  return {
    seq: Math.max(Number.isFinite(snapshot.seq) ? snapshot.seq : 0, highest),
    reservedIds: new Set(reserved),
    tasks,
    schedulerSeenAt: Number.isFinite(snapshot.schedulerSeenAt) ? snapshot.schedulerSeenAt : 0,
    // 机器自动通过的抽样计数：每五件抽一件留给主会话，重启后接着算（存进 meta 那一行）。
    autoAcceptCount:
      Number.isFinite(snapshot.autoAcceptCount) && snapshot.autoAcceptCount > 0
        ? Math.trunc(snapshot.autoAcceptCount)
        : 0,
    // 载入发现的问题；center-service 并进 storeProblem 给界面看，任务本身原样留着。
    problems,
    // 在岗指挥的记录随存档走：重启、重读库后还认得是谁在当指挥。
    commander: normalizeCommander(snapshot.commander),
  };
}

/** 存盘用的整份快照：任务、序号、调度最后一次露面。 */
export function snapshotOf(center) {
  return {
    seq: center.seq,
    tasks: [...center.tasks.values()].map(clone),
    schedulerSeenAt: center.schedulerSeenAt,
    autoAcceptCount: Number.isFinite(center.autoAcceptCount) ? center.autoAcceptCount : 0,
    commander: center.commander === null ? null : { ...center.commander },
  };
}

export function childrenOf(center, id) {
  return [...center.tasks.values()].filter((task) => task.parentId === id);
}

export function isLeaf(center, task) {
  return !childrenOf(center, task.id).some((child) => child.status !== STATUS.cancelled);
}

/**
 * 视图要用的东西一遍建好：按上级分好的下级（先后和存档里一致）、各状态的件数、
 * 占着写范围的活跃件（进行中、待验收），外加两张按件记的备忘（做完没有、排队卡在哪）。
 * 每件都现扫全表的话，件数一多就是平方开销——10 秒一次的刷新会越跑越慢。
 * 备忘只在这一次视图里有效：索引每次视图现建，库一变就是新的一份，不会拿旧结论。
 */
export function indexForView(center) {
  const children = new Map();
  const counts = Object.fromEntries(Object.keys(STATUS).map((key) => [key, 0]));
  const holdingTasks = [];
  for (const task of center.tasks.values()) {
    const siblings = children.get(task.parentId);
    if (siblings === undefined) children.set(task.parentId, [task]);
    else siblings.push(task);
    // 认不出的状态原样保留但不数：界面只认这几个，别让计数里冒出别的字段。
    if (Object.hasOwn(counts, task.status)) counts[task.status] += 1;
    if (HOLDING.has(task.status)) holdingTasks.push(task);
  }
  return { children, counts, holdingTasks, settled: new Map(), blocking: new Map() };
}

/** 这件是不是叶子：带了视图索引就用索引，别处单件调用照旧现扫全表。 */
export function leafIn(center, task, viewIndex) {
  if (viewIndex === null) return isLeaf(center, task);
  const children = viewIndex.children.get(task.id);
  return children === undefined || !children.some((child) => child.status !== STATUS.cancelled);
}
