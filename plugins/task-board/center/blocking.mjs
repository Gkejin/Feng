/** 排队卡在哪、依赖做完没有、验收后接哪件：这些判定和解锁的判据都在这，从 center.mjs 拆出来的。 */

import { HOLDING, INTERRUPTED_PREFIX, STATUS, STATUS_LABELS } from './constants.mjs';
import { normalizeScopePath, scopesOverlap } from './scope.mjs';
import { childrenOf, leafIn, str } from './core.mjs';
import { NEEDS_USER_PREFIX, NEEDS_USER_TYPE } from '../center.mjs';

/** 改动算并完了：并回去了，或者明说了不再自动并（交给人手工处理）。 */
function mergeSettled(task) {
  const status = task.merge == null ? 'merged' : task.merge.status;
  return status === 'merged' || status === 'abandoned';
}

/**
 * 这件算不算彻底做完：通过了，改动也并回去了（没有工作副本的不用并）；上级要下级都做完。
 * 排在它后面的要等到这一步，免得从还没并进改动的旧代码上接着做。
 * viewIndex 是 viewCenter 一次建好的索引：下级查表、结论按件记下，同一次视图里一件只算一次；
 * 别处单件调用不传，照旧现扫全表。
 */
export function settled(center, task, viewIndex = null) {
  if (task === undefined || task.status !== STATUS.accepted) return false;
  if (!mergeSettled(task)) return false;
  const memo = viewIndex?.settled;
  if (memo !== undefined && memo.has(task.id)) return memo.get(task.id);
  // 先占位记 false：坏数据里上下级成环时不会无限递归（环上的件本来也算不上做完）。
  memo?.set(task.id, false);
  const children =
    viewIndex === null ? childrenOf(center, task.id) : (viewIndex.children.get(task.id) ?? []);
  const result = children.every(
    (child) => child.status === STATUS.cancelled || settled(center, child, viewIndex),
  );
  memo?.set(task.id, result);
  return result;
}

/**
 * 排队件被什么挡着：作废了的依赖、没做完的依赖、占着同一批文件的那件活。
 * 跟成员无关，blockedDetail 和 blockedReasonOf 共用：带了视图索引就按件记下，同一次视图里一件只算一次，
 * 占写范围的那件只在进行中、待验收的活跃件里找，不再整表扫。
 */
function blockersOf(center, task, viewIndex) {
  const memo = viewIndex?.blocking;
  const cached = memo?.get(task.id);
  if (cached !== undefined) return cached;
  const voided = task.dependsOn.filter((id) => center.tasks.get(id)?.status === STATUS.cancelled);
  const waiting = task.dependsOn.filter((id) => !settled(center, center.tasks.get(id), viewIndex));
  const holding =
    viewIndex === null
      ? [...center.tasks.values()].filter((other) => HOLDING.has(other.status))
      : viewIndex.holdingTasks;
  const clash = holding.find((other) => other.id !== task.id && scopesOverlap(task, other));
  const facts = { voided, waiting, clash };
  memo?.set(task.id, facts);
  return facts;
}

/**
 * 只查依赖有没有做完：给 startBySelf 和 accept(selfHeld) 用。
 * 不套 blockedReason——暂停、进行中、有下级、写范围被占都挡不住主会话自己做的活，
 * 但前面的依赖确实没做完（或作废了）就是没做完，自接也得等。
 */
export function unmetDependencies(center, task) {
  return task.dependsOn.filter((id) => !settled(center, center.tasks.get(id), null));
}

/**
 * 排队为什么还没开始，按种类给：kind 和 blockedReason 的拦截顺序一致，
 * refs 是卡住它的那几件（依赖没做完的、作废的依赖、占着文件的那件）。
 * 不看有没有人点名派（dispatchRequested）：那是派活程序挑件时的事，界面按件上的记号另说「等主助手或你派」。
 * viewIndex 是 viewCenter 一次建好的上级索引；别处单件调用不传，照旧现扫全表。
 */
export function blockedDetail(center, task, memberId = '', viewIndex = null) {
  if (task.proposal) return { kind: 'proposal', refs: [] };
  if (task.status !== STATUS.open) return { kind: '', refs: [] };
  if (task.interrupted != null) return { kind: 'interrupted', refs: [] };
  if (task.container || !leafIn(center, task, viewIndex)) {
    return { kind: 'container', refs: [] };
  }
  if (task.pinnedMember !== '' && memberId !== '' && task.pinnedMember !== memberId) {
    return { kind: 'pinned', refs: [] };
  }
  const { voided, waiting, clash } = blockersOf(center, task, viewIndex);
  if (voided.length > 0) return { kind: 'voidedDependency', refs: refsOf(center, voided) };
  if (waiting.length > 0) return { kind: 'dependency', refs: refsOf(center, waiting) };
  if (clash !== undefined) return { kind: 'scope', refs: [{ id: clash.id, title: clash.title }] };
  return { kind: '', refs: [] };
}

/** 任务编号换成 { id, title }：缺了的那件标题给空串，右栏退回用编号。 */
function refsOf(center, ids) {
  return ids.map((id) => ({ id, title: center.tasks.get(id)?.title ?? '' }));
}

/**
 * 依赖都做完了、写范围没被占、点名点的是它，才轮得到它领。
 * 有没有人点名派过不在这里挡：领是派活程序（按空位挑件时先看 dispatchRequested）和点名派那几条路的事，
 * 派满风这类主会话拉起的会话按编号领，也不该被挡。
 * viewIndex 同 blockedDetail：viewCenter 传建好的索引，别处不传就现扫。
 */
export function blockedReason(center, task, memberId = '', viewIndex = null) {
  return blockedReasonOf(center, task, memberId, viewIndex, false);
}

/**
 * 中断了的件那一句：说清中断前做到哪，再说要人选什么。开头固定是 INTERRUPTED_PREFIX，
 * 界面、MCP 据此认出这是中断件。
 */
export function interruptedText(task) {
  const progress = str(task.interrupted?.progress);
  const where = progress === '' ? '中断前没报过进展' : `中断前做到：${progress}`;
  return `${INTERRUPTED_PREFIX}${where}；选接着做（原工作副本接着用）或丢掉`;
}

/** 要本人出面的件：只有本人处理，不派给成员。判据和右栏 center-view.ts 的 needsUser 一样。 */
function needsUser(task) {
  return task.taskType === NEEDS_USER_TYPE || NEEDS_USER_PREFIX.test(str(task.title));
}

/**
 * blockedReason 的本体：manual 是点名领（用户或主助手按编号点名要它做，见 claim 的 manual）。
 * 等本人的件只留在右栏「等你处理」：自动派件的选件、列候选、成员自己领都挡，点名领的照样能领。
 */
export function blockedReasonOf(center, task, memberId, viewIndex, manual) {
  if (task.proposal) return '成员提出的，等主助手同意后才能接手';
  if (task.status !== STATUS.open) return STATUS_LABELS[task.status];
  // 中断了（风或电脑中途关掉、会话没了）：等用户或主会话选接着做还是丢掉，派活程序不碰。
  // 点名派按编号领（manual）就是选了接着做，不挡。
  if (task.interrupted != null && !manual) return interruptedText(task);
  // 停下放回的件停在队里等人点「派出」：派活程序的选件和领件都跳过它。
  if (task.held) return '已停下，点「派出」再派';
  if (needsUser(task) && !manual) return '等本人处理';
  if (task.container || !leafIn(center, task, viewIndex)) return '有下级，领下级';
  if (task.needsSplit) return '等主助手补步骤';
  if (task.pinnedMember !== '' && memberId !== '' && task.pinnedMember !== memberId) {
    return `点名给 ${task.pinnedMember}`;
  }
  const { voided, waiting, clash } = blockersOf(center, task, viewIndex);
  if (voided.length > 0) {
    return `前面的 ${voided.join('、')} 取消了，等主助手改掉这条依赖或一起取消`;
  }
  if (waiting.length > 0) return `等前面的 ${waiting.join('、')} 通过并把改动并回去`;
  if (clash !== undefined) return `文件被「${clash.title}」占着`;
  return '';
}

export function sortedOpen(center) {
  return [...center.tasks.values()]
    .filter((task) => task.status === STATUS.open)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/**
 * 刚验收完的这件之后，哪件接着在同一个会话里做：排在它后面（依赖它）、轮得到这个成员、调度没要新会话。
 * 「接着」（continue）一律接；「看情况」（auto）要同一个仓库、都只读或写同一批文件，上下文缓存才用得上。
 */
export function followUpOf(center, taskId, memberId) {
  const finished = center.tasks.get(taskId);
  if (finished === undefined || finished.status !== STATUS.accepted) return null;
  const sameRepo = (task) =>
    normalizeScopePath(task.repoPath) === normalizeScopePath(finished.repoPath);
  // 换了仓库就不接：会话的工作目录还在上一个仓库里。
  const reusable = (task) =>
    sameRepo(task) &&
    (task.sessionPolicy === 'continue' ||
      (task.readOnly && finished.readOnly) ||
      scopesOverlap(task, finished));
  return (
    sortedOpen(center).find(
      (task) =>
        task.dependsOn.includes(taskId) &&
        // 任务中心不自动派：后面那件也得有人点名派过，才在同一会话里接着做。
        task.dispatchRequested === true &&
        task.sessionPolicy !== 'new' &&
        blockedReason(center, task, memberId) === '' &&
        !task.failures.some((failure) => failure.memberId === memberId && failure.final) &&
        reusable(task),
    ) ?? null
  );
}
