/** M9 任务清单状态：任务、决策门、上下文分层、交接 recap 与按群用量，全部是纯函数。 */
import { formatUsageCost, localDayKey } from '../../packages/usage/src/index.mjs';

export const TASK_BOARD_HANDOFF_EVENT = 'task-board/handoff';

const CONFIDENCES = new Set(['certain', 'likely', 'unsure']);
/** 发给管道前能过契约 isLogView 的 kind 白名单，和 packages/contracts/src/m9.ts 对齐。 */
const LOG_VIEW_KINDS = new Set(['static_loaded', 'dynamic_loaded', 'handoff', 'decision', 'usage']);

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function numberAt(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
}

function stringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createTaskBoardState() {
  return {
    seq: 0,
    resolvedSeq: 0,
    tasks: [],
    decisions: [],
    logs: [],
    contextLoads: [],
    usageByGroup: [],
    staticSessions: new Set(),
    sessionIndex: new Map(),
    lastRecap: null,
  };
}

function nextId(state, prefix) {
  state.seq += 1;
  return `${prefix}-${state.seq}`;
}

function appendLog(state, entry) {
  const log = {
    id: nextId(state, 'log'),
    taskId: entry.taskId ?? '',
    sessionId: entry.sessionId ?? '',
    kind: entry.kind,
    text: entry.text,
    at: Date.now(),
  };
  state.logs.push(log);
  if (entry.kind === 'static_loaded' || entry.kind === 'dynamic_loaded') {
    state.contextLoads.push(log);
  }
  return log;
}

function findTask(state, taskId) {
  return state.tasks.find((task) => task.id === taskId) ?? null;
}

function viewTask(task) {
  const copy = clone(task);
  // 内存里保留 completed/failed 的语义，发给管道的快照换成契约认的终态。
  if (copy.status === 'completed') {
    copy.status = 'done';
  } else if (copy.status === 'failed') {
    copy.status = 'cancelled';
  }
  return copy;
}

function viewDecision(decision) {
  return clone(decision);
}

export function viewState(state) {
  return {
    tasks: state.tasks.map(viewTask),
    decisions: state.decisions.map(viewDecision),
    contextLoads: state.contextLoads.map(clone),
    logs: state.logs.filter((log) => LOG_VIEW_KINDS.has(log.kind)).map(clone),
    usageByGroup: state.usageByGroup.map(clone),
    lastRecap: state.lastRecap,
  };
}

export function queueTask(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const status = str(record['status']) === 'failed' ? 'failed' : 'queued';
  const failureReason = str(record['failureReason']);
  const task = {
    id: str(record['taskId'], nextId(state, 'task')),
    title: str(record['title'], '未命名任务'),
    groupId: str(record['groupId'], 'unknown'),
    groupName: str(record['groupName']),
    memberIds: stringArray(record['memberIds']),
    status,
    ...(status === 'failed' ? { failureReason } : {}),
    sessionIds: stringArray(record['sessionIds']),
    text: str(record['text']),
    decisionId: null,
    createdAt: num(record['createdAt'], Date.now()),
  };
  for (const sessionId of task.sessionIds) {
    state.sessionIndex.set(sessionId, { taskId: task.id, groupId: task.groupId });
  }
  state.tasks.push(task);
  appendLog(state, {
    taskId: task.id,
    kind: status === 'failed' ? 'failure' : 'decision',
    text:
      status === 'failed'
        ? `派活失败：${failureReason === '' ? '派活规则没有定下成员' : failureReason}`
        : '任务进入队列',
  });
  return task;
}

/** 决策门选项缺「改哪些文件 / 多久 / 能不能撤」任一项都不给出可提交状态。 */
export function validateDecision(payload) {
  const record = isRecord(payload) ? payload : {};
  const options = Array.isArray(record['options']) ? record['options'] : [];
  if (options.length === 0) {
    return { ok: false, error: '决策门至少要有一个选项', options: [] };
  }
  const normalized = [];
  for (const raw of options) {
    if (!isRecord(raw)) {
      return { ok: false, error: '决策门选项格式不对', options: [] };
    }
    if (!Array.isArray(raw['files'])) {
      return { ok: false, error: `选项 ${str(raw['id'], '?')} 缺「改哪些文件」`, options: [] };
    }
    if (!Number.isFinite(raw['estimateMinutes']) || raw['estimateMinutes'] < 0) {
      return { ok: false, error: `选项 ${str(raw['id'], '?')} 缺「大概多久」`, options: [] };
    }
    if (typeof raw['reversible'] !== 'boolean') {
      return { ok: false, error: `选项 ${str(raw['id'], '?')} 缺「能不能撤」`, options: [] };
    }
    if (!CONFIDENCES.has(raw['confidence'])) {
      return { ok: false, error: `选项 ${str(raw['id'], '?')} 缺把握档`, options: [] };
    }
    if (typeof raw['recommended'] !== 'boolean') {
      return { ok: false, error: `选项 ${str(raw['id'], '?')} 缺推荐标记`, options: [] };
    }
    normalized.push({
      id: str(raw['id'], `option-${normalized.length + 1}`),
      label: str(raw['label'], '未命名选项'),
      files: stringArray(raw['files']),
      estimateMinutes: raw['estimateMinutes'],
      reversible: raw['reversible'],
      confidence: raw['confidence'],
      recommended: raw['recommended'],
    });
  }
  const recommended = normalized.filter((option) => option.recommended);
  if (recommended.length !== 1) {
    return { ok: false, error: '决策门必须且只能标一个推荐项', options: [] };
  }
  return { ok: true, error: '', options: normalized };
}

export function createDecision(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const task = findTask(state, str(record['taskId']));
  if (task === null) {
    return { ok: false, error: `找不到任务 ${str(record['taskId'])}` };
  }
  const checked = validateDecision(record);
  if (!checked.ok) {
    return checked;
  }
  const decision = {
    id: str(record['decisionId'], nextId(state, 'gate')),
    taskId: task.id,
    question: str(record['question'], '请选择怎么处理'),
    status: 'open',
    options: checked.options,
    selectedOptionId: null,
    createdAt: num(record['createdAt'], Date.now()),
    submittable: true,
  };
  state.decisions.push(decision);
  task.decisionId = decision.id;
  task.status = 'blocked';
  appendLog(state, {
    taskId: task.id,
    kind: 'decision',
    text: `决策门 ${decision.id} 未决，任务保持阻塞`,
  });
  return { ok: true, decision };
}

export function resolveDecision(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const decision = state.decisions.find((item) => item.id === str(record['decisionId'])) ?? null;
  if (decision === null || decision.status !== 'open') {
    return null;
  }
  const option = decision.options.find((item) => item.id === str(record['optionId'])) ?? null;
  if (option === null) {
    return null;
  }
  decision.status = 'resolved';
  decision.selectedOptionId = option.id;
  decision.resolvedAt = Date.now();
  state.resolvedSeq += 1;
  decision.resolvedSeq = state.resolvedSeq;
  const task = findTask(state, decision.taskId);
  if (task !== null && task.status === 'blocked') {
    task.status = 'queued';
  }
  appendLog(state, {
    taskId: decision.taskId,
    kind: 'decision',
    text: `决策门选中 ${option.label}，任务解除阻塞`,
  });
  return decision;
}

/** 接手：任务从排队进入执行中，记下谁在做、做到第几步。 */
export function acceptTask(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const task = findTask(state, str(record['taskId']));
  if (task === null) {
    return null;
  }
  task.status = 'running';
  task.memberId = str(record['memberId'], 'fake-member');
  task.steps = stringArray(record['steps']);
  task.currentStep = num(record['currentStep'], 1);
  task.stepIndex = Math.max(0, task.currentStep - 1);
  task.totalSteps = task.steps.length > 0 ? task.steps.length : num(record['totalSteps'], 0);
  task.startedAt = num(record['startedAt'], Date.now());
  appendLog(state, {
    taskId: task.id,
    kind: 'running',
    text: `${task.memberId} 接手，第 ${task.currentStep} 步`,
  });
  return task;
}

/** 收工：任务从执行中进入已完成；带失败原因时落到「没做成」。 */
export function finishTask(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const task = findTask(state, str(record['taskId']));
  if (task === null) {
    return null;
  }
  const failureReason = str(record['failureReason']);
  const failed = record['ok'] === false || failureReason !== '';
  task.status = failed ? 'failed' : 'completed';
  if (failed) {
    task.failureReason = failureReason === '' ? '收工时没报原因' : failureReason;
  }
  task.memberId = str(record['memberId'], task.memberId ?? 'fake-member');
  task.finishedAt = num(record['finishedAt'], Date.now());
  task.durationMs = num(
    record['durationMs'],
    Math.max(0, task.finishedAt - (task.startedAt ?? task.finishedAt)),
  );
  appendLog(state, {
    taskId: task.id,
    kind: failed ? 'failure' : 'completed',
    text: failed ? `收工失败：${task.failureReason}` : '收工完成',
  });
  return task;
}

export function loadStaticContext(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const sessionId = str(record['sessionId'], 'idle');
  if (state.staticSessions.has(sessionId)) {
    return { loaded: false, sessionId };
  }
  state.staticSessions.add(sessionId);
  const log = appendLog(state, {
    taskId: str(record['taskId']),
    sessionId,
    kind: 'static_loaded',
    text: `静态层已装载：会话 ${sessionId}`,
  });
  return { loaded: true, sessionId, log };
}

export function loadDynamicContext(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const log = appendLog(state, {
    taskId: str(record['taskId']),
    sessionId: str(record['sessionId'], 'idle'),
    kind: 'dynamic_loaded',
    text: `动态层已取：${str(record['text'], '当前状态')}`,
  });
  return log;
}

export function buildRecap(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const task = findTask(state, str(record['taskId']));
  if (task === null) {
    return null;
  }
  const decision = state.decisions.find((item) => item.id === task.decisionId) ?? null;
  const summary = decision?.selectedOptionId ?? '尚无决策结论';
  const taskName = str(task.title) || '这件活';
  const groupName = str(record['groupName']) || str(task.groupName) || '这个群';
  const recap = [
    '前情提要：',
    `任务「${taskName}」在群 ${groupName}里。`,
    `已经做的：${state.logs.filter((log) => log.taskId === task.id).length} 条记录。`,
    `已定事项：${summary}。`,
  ].join('\n');
  state.lastRecap = recap;
  appendLog(state, { taskId: task.id, kind: 'handoff', text: '生成换成员前情提要' });
  // S28：接手提示还要写「上一位是谁、他那一轮记在哪」——这两件只有任务清单知道。
  // 还没真接手过的任务没有 memberId，就取派活时定的那个成员当上一位。
  const next = str(record['memberId']);
  const previousMemberId =
    str(task.memberId) || task.memberIds.find((id) => id !== next) || task.memberIds[0] || '';
  return {
    taskId: task.id,
    recap,
    memberId: next,
    taskTitle: task.title,
    previousMemberId,
    previousSessionId: task.sessionIds.at(-1) ?? '',
  };
}

export function recordUsageForGroup(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const sessionId = str(record['sessionId'], 'idle');
  const mapping = state.sessionIndex.get(sessionId);
  const groupId = mapping?.groupId ?? str(record['groupId'], 'unknown');
  const day = str(record['day'], localDayKey(numberAt(record['at'])));

  const memberId = str(record['memberId'], 'fake-member');
  const used = num(record['used']);
  const size = num(record['size']);
  const rawCost = record['cost'];
  const costObject = isRecord(rawCost) ? rawCost : null;
  const cost =
    typeof rawCost === 'number'
      ? rawCost
      : costObject?.['amount'] !== undefined
        ? num(costObject['amount'])
        : null;
  // 没报 token 不是 0：只报花费时 tokenReported=false，界面写「没报 token 数」。
  const tokenReported =
    typeof record['tokenReported'] === 'boolean'
      ? record['tokenReported']
      : record['used'] !== undefined && record['size'] !== undefined;
  const costReported =
    typeof record['costReported'] === 'boolean'
      ? record['costReported']
      : cost !== null && Number.isFinite(cost) && cost >= 0;
  const currency =
    typeof record['currency'] === 'string'
      ? record['currency']
      : costObject !== null
        ? str(costObject['currency'])
        : '';
  let row = state.usageByGroup.find(
    (item) =>
      item.groupId === groupId &&
      item.day === day &&
      item.memberId === memberId &&
      (item.currency ?? '') === currency,
  );
  if (row === undefined) {
    row = {
      groupId,
      day,
      memberId,
      used: 0,
      size: 0,
      cost: 0,
      tokenReported,
      costReported,
      currency,
      estimated: record['estimated'] === true,
    };
    state.usageByGroup.push(row);
  }
  if (tokenReported) {
    row.used += used;
    row.size = Math.max(row.size, size);
  }
  row.tokenReported = row.tokenReported || tokenReported;
  if (costReported) {
    row.cost += cost;
  }
  row.costReported = row.costReported || costReported;
  row.currency = currency;
  row.estimated = row.estimated || record['estimated'] === true;
  appendLog(state, {
    taskId: mapping?.taskId ?? '',
    sessionId,
    kind: 'usage',
    text: tokenReported
      ? `群 ${groupId} 用量 +${used}`
      : `群 ${groupId} ${costReported ? formatUsageCost(cost, currency) : '没报花费'}`,
  });
  return row;
}
