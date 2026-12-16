/**
 * M7 审批队列纯逻辑：五样审批卡、批准/拒绝/改一步、计划先行、只读自动放行、打扰节流。
 * 状态全部可注入，不执行真实命令、不打开窗口、不读用户目录。
 */
import { computeCommandHash, verifyBinding } from './binding.mjs';

export const APPROVAL_CARD_FIELDS = Object.freeze([
  'command',
  'paths',
  'workCopy',
  'reversible',
  'why',
  'ifNot',
  'alternative',
]);

export const APPROVAL_ACTIONS = Object.freeze(['approve', 'reject', 'edit', 'executePlan']);
export const APPROVAL_KEYS = Object.freeze({
  approve: ['Alt+A'],
  reject: ['Alt+R'],
  edit: ['E'],
  batch: ['Shift+A'],
  safe: ['Enter'],
});

export const HARD_DELETE_CATEGORIES = Object.freeze(['delete', 'push', 'config']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function arrayOfStrings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

let seq = 0;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export function createApprovalState(sessionId = 'idle') {
  return {
    sessionId,
    queue: [],
    plans: [],
    notices: [],
    decisions: [],
    typing: false,
    readingDiff: false,
    lastView: { sessionId, cards: [] },
  };
}

/** 五样缺一不可：任一必填字段缺失就抛 AppError 风格的错误，不允许出半成品卡。 */
export function validateCard(input) {
  const record = isRecord(input) ? input : {};
  const missing = APPROVAL_CARD_FIELDS.filter((field) => {
    const value = record[field];
    if (field === 'paths' || field === 'reversible') {
      return field === 'paths' ? !Array.isArray(value) : typeof value !== 'boolean';
    }
    return typeof value !== 'string' || value.trim() === '';
  });
  if (missing.length > 0) {
    const error = new Error(`审批卡缺字段：${missing.join('、')}`);
    error.code = 'APPROVAL_CARD_INCOMPLETE';
    throw error;
  }
  return record;
}

export function buildCard(input) {
  const record = validateCard(input);
  const workCopy = str(record['workCopy']);
  const command = str(record['command']);
  const paths = arrayOfStrings(record['paths']);
  const category = str(record['category'], 'member');
  const sessionSkipAvailable = !HARD_DELETE_CATEGORIES.includes(category);
  const now = Date.now();
  return {
    id: str(record['id'], nextId('approval')),
    taskId: str(record['taskId'], 'task-unknown'),
    approvalId: str(record['approvalId'], str(record['id'], nextId('ap'))),
    source: ['member', 'guard', 'plan'].includes(str(record['source'], 'member'))
      ? str(record['source'], 'member')
      : 'member',
    type: ['approval', 'guard', 'plan', 'disclosure', 'marvis_confirm'].includes(
      str(record['type'], 'approval'),
    )
      ? str(record['type'], 'approval')
      : 'approval',
    category,
    status: 'pending',
    command,
    paths,
    mergedItems: [{ command, paths: [...paths] }],
    workCopy,
    reversible: record['reversible'] === true,
    why: str(record['why']),
    ifNot: str(record['ifNot']),
    alternative: str(record['alternative']),
    sessionSkipAvailable,
    commandHash: str(record['commandHash'], computeCommandHash({ command, paths, workCopy })),
    createdAt: now,
    updatedAt: now,
    ...memberRequestFields(record),
    ...(record['readOnly'] === true ? { readOnly: true } : {}),
    ...(record['readOnlyExited'] === true ? { readOnlyExited: true } : {}),
    // 成员问问题时要填的几栏：驱动从成员给的表单拆好，原样给界面画。
    ...(Array.isArray(record['questionFields']) && record['questionFields'].length > 0
      ? { questionFields: record['questionFields'].filter(isRecord).map((field) => ({ ...field })) }
      : {}),
    // 问答卡到点静默跳过的时刻（驱动按设置算好）；界面照它写还剩多少秒。
    ...(typeof record['skipAt'] === 'number' && Number.isFinite(record['skipAt'])
      ? { skipAt: record['skipAt'] }
      : {}),
  };
}

/** 成员经 ACP 权限请求提出的卡多带几项来源信息，原样透传给界面；不参与哈希。 */
const MEMBER_REQUEST_FIELDS = Object.freeze([
  'memberId',
  'conversationId',
  'toolCallId',
  'title',
  'toolKind',
  'readOnly',
  // 按会话权限档要问的理由（G2）：理由编号、当时的档位、给人看的一句。
  'scopeReason',
  'permissionTier',
  'scopeNote',
]);

function memberRequestFields(record) {
  const fields = {};
  for (const key of MEMBER_REQUEST_FIELDS) {
    const value = str(record[key]);
    if (value !== '') {
      fields[key] = value;
    }
  }
  return fields;
}

/** 成员权限请求一张卡对应一次等待：批了就回给成员，不能再改判。 */
/**
 * 同类动作合并：同一任务、同一来源、同一类别且都待批时只保留一张卡。
 * merge: false 的卡不合并：成员每次权限请求都在等一个答复，合并就会让后一个请求永远等不到，
 * 也会让人看不到第二条命令就批了它。
 */
export function enqueueCard(state, input) {
  const card = buildCard(input);
  // 同一编号再入队（成员轮询到同一张卡又发一次）：保持幂等。
  // 还在待批就原样返回、标 duplicate，服务端据此不重复记审计、不重复提醒；
  // 已撤回或已失效的同号卡说明这张卡又冒出来了，重新打开成待批；已批、已拒的不再改。
  const givenId = isRecord(input) ? str(input['approvalId']) : '';
  const same = givenId === '' ? undefined : findCard(state, givenId);
  if (same !== undefined) {
    if (same.status === 'withdrawn' || same.status === 'expired') {
      same.status = 'pending';
      same.updatedAt = card.updatedAt;
      delete same.reason;
      return { card: same, merged: false, reopened: true };
    }
    return { card: same, merged: false, duplicate: true };
  }
  if (isRecord(input) && input['merge'] === false) {
    state.queue.push(card);
    return { card, merged: false };
  }
  const existing = state.queue.find(
    (item) =>
      item.status === 'pending' &&
      item.taskId === card.taskId &&
      item.source === card.source &&
      item.category === card.category,
  );
  if (existing !== undefined) {
    existing.merged = (existing.merged ?? 1) + 1;
    existing.mergedItems = [
      ...(existing.mergedItems ?? [{ command: existing.command, paths: [...existing.paths] }]),
      { command: card.command, paths: [...card.paths] },
    ];
    existing.paths = [...new Set([...existing.paths, ...card.paths])];
    existing.commandHash = computeCommandHash({
      command: existing.command,
      paths: existing.paths,
      workCopy: existing.workCopy,
    });
    existing.updatedAt = card.updatedAt;
    return { card: existing, merged: true };
  }
  state.queue.push(card);
  return { card, merged: false };
}

/** 只读且可撤销、范围清楚的动作先做后告知，不占队列。 */
export function isAutoApprovable(input) {
  const record = isRecord(input) ? input : {};
  return (
    record['readOnly'] === true && record['reversible'] === true && record['clearScope'] === true
  );
}

/** 卡上写谁定的：用户点的记「你」，管家代批记「管家」，只读自动放行记「自动放行」；撤回、失效不写。 */
export const DECIDED_BY_USER = '你';
export const DECIDED_BY_BUTLER = '管家';
export const DECIDED_BY_AUTO = '自动放行';

/** 界面传上来的批准人原样记下（「你」「管家」这类）；没传就按用户点的算。 */
function decidedByOf(approver) {
  const value = str(approver);
  return value === '' ? DECIDED_BY_USER : value;
}

export function autoApprove(state, input) {
  const card = buildCard({ ...input, source: str(input?.['source'], 'member') });
  card.status = 'auto';
  card.decidedBy = DECIDED_BY_AUTO;
  card.updatedAt = Date.now();
  state.queue.push(card);
  state.decisions.push({ approvalId: card.approvalId, allowed: true, reason: '只读自动放行' });
  return card;
}

function findCard(state, approvalId) {
  return state.queue.find((card) => card.approvalId === approvalId || card.id === approvalId);
}

export function approveCard(state, approvalId, reason = '', approver = '') {
  const card = findCard(state, approvalId);
  if (card === undefined || card.status !== 'pending') {
    return null;
  }
  card.status = 'approved';
  card.decidedBy = decidedByOf(approver);
  card.updatedAt = Date.now();
  if (reason !== '') {
    card.reason = reason;
  }
  state.decisions.push({
    approvalId: card.approvalId,
    allowed: true,
    ...(reason === '' ? {} : { reason }),
  });
  return card;
}

export function rejectCard(state, approvalId, reason = '', approver = '') {
  const card = findCard(state, approvalId);
  if (card === undefined || card.status !== 'pending') {
    return null;
  }
  card.status = 'rejected';
  card.decidedBy = decidedByOf(approver);
  card.updatedAt = Date.now();
  card.reason = reason;
  state.decisions.push({
    approvalId: card.approvalId,
    allowed: false,
    reason,
    // 改过再拒：决策里也留一份改后的命令和路径，给驱动回话、给审计追溯。
    ...(card['edit'] === undefined ? {} : { command: card.command, paths: [...card.paths] }),
  });
  return card;
}

/** 待批的卡没人等了：改成 status 留作记录，移出等你批准的队列，不再能批。已经定了的不动。 */
function closePending(state, approvalId, status, reason) {
  const card = findCard(state, approvalId);
  if (card === undefined || card.status !== 'pending') {
    return null;
  }
  card.status = status;
  card.updatedAt = Date.now();
  card.reason = reason;
  // 撤回、失效不是谁批的：原来带的批准人一并去掉。
  delete card.decidedBy;
  return card;
}

/** 成员不再等这张卡（本轮结束、停止或会话关闭）：记「已撤回」。 */
export function withdrawCard(state, approvalId, reason = '') {
  return closePending(state, approvalId, 'withdrawn', reason);
}

/** 退出全部只读：待批签条原样留着，只补一句状态说明，不批准、不清空。 */
export function markReadOnlyExited(state) {
  let count = 0;
  for (const card of state.queue) {
    if (card.status !== 'pending' || card.readOnly !== true) continue;
    card.readOnlyExited = true;
    card.updatedAt = Date.now();
    count += 1;
  }
  return count;
}

/** 提这张卡的成员进程退出了：记「已失效」。审批不设超时，只有这种时候卡会自己失效。 */
export function expireCard(state, approvalId, reason = '') {
  return closePending(state, approvalId, 'expired', reason);
}

/** 第三个动作：固定选项改路径/改参数/缩小文件，不给空输入框。待批、已批准未执行、自动放行的卡能改，改完回到待批重新批准；已执行、已拒绝、已失效、已撤回的卡不能再改。 */
export const EDIT_OPTIONS = Object.freeze(['改路径', '改参数', '缩小到指定文件']);

const EDITABLE_STATUSES = new Set(['pending', 'approved', 'auto']);

export function editCard(state, approvalId, patch) {
  const card = findCard(state, approvalId);
  if (card === undefined || !EDITABLE_STATUSES.has(card.status)) {
    return null;
  }
  const option = str(patch?.['option']);
  const nextCommand = str(patch?.['command'], card.command);
  const nextPaths = Array.isArray(patch?.['paths']) ? arrayOfStrings(patch['paths']) : card.paths;
  card.command = nextCommand;
  card.paths = nextPaths;
  card.commandHash = computeCommandHash({
    command: nextCommand,
    paths: nextPaths,
    workCopy: card.workCopy,
  });
  card.status = 'pending';
  card.updatedAt = Date.now();
  card.edit = { option: EDIT_OPTIONS.includes(option) ? option : EDIT_OPTIONS[0] };
  return card;
}

/**
 * 执行前重算哈希：不一致就把卡打回待批，并把原因记在 decisions 里，
 * 让审计能用同一个 approval_id 串起「原批准」和「实际请求」两条。
 */
export function checkBeforeExecute(state, approvalId, request) {
  const card = findCard(state, approvalId);
  if (card === undefined) {
    return { allowed: false, reason: '找不到审批对象', card: null };
  }
  // 只认第一次：没批、已拒、已撤回、已执行的卡都不再放行，也不再记决策。
  if (card.status !== 'approved' && card.status !== 'auto') {
    return null;
  }
  const expected = card.commandHash;
  const actual = computeCommandHash(request);
  const plausible = verifyBinding(request, expected);
  if (!plausible) {
    card.status = 'pending';
    card.updatedAt = Date.now();
    card.mismatch = { expected, actual };
    state.decisions.push({
      approvalId: card.approvalId,
      allowed: false,
      reason: '批准对象与实际执行对象不一致，已打回待批',
    });
    return { allowed: false, reason: '哈希不一致', card, expected, actual };
  }
  const command = str(request?.['command'], card.command);
  const paths = Array.isArray(request?.['paths']) ? arrayOfStrings(request['paths']) : card.paths;
  card.command = command;
  card.paths = paths;
  card.status = 'executed';
  card.updatedAt = Date.now();
  state.decisions.push({ approvalId: card.approvalId, allowed: true, reason: '哈希一致' });
  return { allowed: true, reason: '哈希一致', card, expected, actual };
}

/** 还能定的计划：给了编号按编号找，找不到取最近一份；风重启后失效的不算，批了也没人接。 */
function openPlan(state, planId) {
  const open = state.plans.filter((item) => item.expired !== true);
  return open.find((item) => item.id === planId) ?? open.at(-1);
}

/** 计划模式：计划卡先批准，批准前任何写操作都只记 held，不发执行决策。 */
export function enqueuePlan(state, input) {
  const record = isRecord(input) ? input : {};
  const plan = {
    id: str(record['id'], nextId('plan')),
    taskId: str(record['taskId'], 'task-unknown'),
    goal: str(record['goal'], '先把这一步要做的事说清楚'),
    memberId: str(record['memberId'], 'fake-member'),
    steps: arrayOfStrings(record['steps']),
    approved: false,
    revised: false,
    at: Date.now(),
  };
  state.plans.push(plan);
  return plan;
}

export function holdPlanWrite(state, planId, write) {
  const plan = openPlan(state, planId);
  if (plan === undefined) {
    return { held: false, plan: null };
  }
  if (plan.approved) {
    return { held: false, plan };
  }
  plan.held = [...(plan.held ?? []), write];
  return { held: true, plan };
}

export function approvePlan(state, planId) {
  const plan = openPlan(state, planId);
  if (plan === undefined) {
    return null;
  }
  plan.approved = true;
  plan.approvedAt = Date.now();
  state.decisions.push({ approvalId: plan.id, allowed: true, reason: '按此执行' });
  return plan;
}

/** 「接着改」：计划不放行写操作，把理由作为决定回给成员，让他重新规划。 */
export function revisePlan(state, planId, reason = '') {
  const plan = openPlan(state, planId);
  if (plan === undefined || plan.approved) {
    return null;
  }
  plan.revised = true;
  plan.updatedAt = Date.now();
  plan.reason = reason;
  state.decisions.push({ approvalId: plan.id, allowed: false, reason });
  return plan;
}

/** 「不做了」：计划整个不要，记 revised 不再算待批，另记 dropped 好让群服务不叫成员重拆。 */
export function dropPlan(state, planId, reason = '') {
  const plan = revisePlan(state, planId, reason);
  if (plan === null) return null;
  plan.dropped = true;
  return plan;
}

/** 打扰节流：人正在输入或读 diff 时把通知延后到停顿。 */
export function setInterrupt(state, kind, value) {
  if (kind === 'typing') {
    state.typing = value === true;
  } else if (kind === 'diff') {
    state.readingDiff = value === true;
  }
  return { typing: state.typing, readingDiff: state.readingDiff };
}

export function notify(state, input) {
  const record = isRecord(input) ? input : {};
  const delayed = state.typing || state.readingDiff;
  const notice = {
    id: nextId('notice'),
    taskId: str(record['taskId'], 'task-unknown'),
    category: str(record['category'], 'member'),
    delayed,
    message: str(record['message'], '审批待处理'),
    at: Date.now(),
  };
  state.notices.push(notice);
  return notice;
}

export function viewState(state, sessionId = state.sessionId ?? 'idle') {
  state.lastView = {
    sessionId,
    cards: state.queue.map((card) => ({ ...card, paths: [...card.paths] })),
  };
  return {
    sessionId,
    queue: state.queue.map((card) => ({ ...card, paths: [...card.paths] })),
    plans: state.plans.map((plan) => ({
      ...plan,
      steps: [...plan.steps],
      held: [...(plan.held ?? [])],
    })),
    notices: state.notices.map((notice) => ({ ...notice })),
    decisions: state.decisions.map((decision) => ({ ...decision })),
    typing: state.typing,
    readingDiff: state.readingDiff,
    keys: APPROVAL_KEYS,
  };
}
