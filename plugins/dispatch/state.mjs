/** M9 派活后端状态：两个全局开关、暂停事件、作业登记、审批化写操作与口吻配置。 */
import { configuredScriptPath } from './tone-check.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

export function createDispatchState(options = {}) {
  return {
    seq: 0,
    paused: false,
    readOnly: false,
    readOnlyPending: false,
    readOnlyStoppedMembers: [],
    pauseStartedAt: null,
    pauseStoppedRounds: 0,
    pauseBlockedPrompts: 0,
    runningSessions: [],
    queuedTasks: [],
    operations: [],
    dispatchRecords: [],
    dispatchFailures: [],
    decisionRejections: [],
    mcpServerName: str(options.mcpServerName, 'feng'),
    mcpServers: [],
    toneCheck: {
      scriptPath: str(options.scriptPath, configuredScriptPath(options)),
      lastProblem: '',
    },
    pendingDispatches: new Map(),
    pendingHandoffs: new Map(),
    deferredDispatches: new Map(),
    dualPlans: new Map(),
    /** 外壳交来的成员名额（上限、休息、在岗）；还没交来是 null，照默认上限派。 */
    memberQuota: null,
  };
}

function nextId(state, prefix) {
  state.seq += 1;
  return `${prefix}-${state.seq}`;
}

export function viewState(state) {
  return {
    paused: state.paused,
    readOnly: state.readOnly,
    readOnlyPending: state.readOnlyPending,
    readOnlyStoppedMembers: [...state.readOnlyStoppedMembers],
    pauseStartedAt: state.pauseStartedAt,
    pauseStoppedRounds: state.pauseStoppedRounds,
    pauseBlockedPrompts: state.pauseBlockedPrompts,
    runningSessions: state.runningSessions.map((item) => ({ ...item })),
    queuedTasks: [...state.queuedTasks],
    operations: state.operations.map((item) => ({ ...item })),
    dispatchRecords: state.dispatchRecords.map((item) => ({ ...item })),
    dispatchFailures: state.dispatchFailures.map((item) => ({ ...item })),
    decisionRejections: [...state.decisionRejections],
    deferredTaskIds: [...state.deferredDispatches.keys()],
    quotaStamp: state.memberQuota?.stamp ?? null,
    toneCheck: { ...state.toneCheck },
    mcpServerName: state.mcpServerName,
    mcpServers: state.mcpServers.map((item) => ({
      name: item.name,
      command: item.command,
      args: [...item.args],
      envKeys: Object.keys(item.env ?? {}),
    })),
  };
}

export function setToneScript(state, scriptPath) {
  state.toneCheck.scriptPath = str(scriptPath);
  state.toneCheck.lastProblem = '';
  return state.toneCheck.scriptPath;
}

export function setRunningSessions(state, sessions) {
  state.runningSessions = sessions.map((item) => ({
    sessionId: str(item?.sessionId),
    memberId: str(item?.memberId, 'fake-member'),
    ...(item?.status === 'closed' ? { status: 'closed' } : {}),
  }));
}

/** acp/state 是单会话事件；按 sessionId 合并，不能把同家其他会话冲掉。 */
export function upsertRunningSession(state, session) {
  const record = {
    sessionId: str(session?.sessionId),
    memberId: str(session?.memberId, 'fake-member'),
    ...(session?.status === 'closed' || session?.status === 'idle'
      ? { status: session.status }
      : {}),
  };
  const index = state.runningSessions.findIndex((item) => item.sessionId === record.sessionId);
  if (index === -1) {
    state.runningSessions.push(record);
  } else {
    state.runningSessions[index] = record;
  }
  return record;
}

export function setQueuedTasks(state, tasks) {
  state.queuedTasks = tasks
    .filter((task) => task.status === 'queued' || task.status === 'blocked')
    .map((task) => task.id);
}

export function beginPause(state, now = Date.now()) {
  if (state.paused) {
    return { alreadyPaused: true, durationMs: 0, message: '' };
  }
  state.paused = true;
  state.pauseStartedAt = now;
  state.pauseStoppedRounds = 0;
  state.pauseBlockedPrompts = 0;
  return { alreadyPaused: false, durationMs: 0, message: '' };
}

function pauseDurationText(durationMs) {
  if (durationMs < 60_000) {
    return '不到 1 分钟';
  }
  // 数字两侧留半角空格：模板里的「停了」紧贴本函数返回值，这里补前导空格。
  return ` ${Math.max(1, Math.floor(durationMs / 60_000))} 分钟`;
}

export function endPause(state, now = Date.now(), options = {}) {
  if (!state.paused) {
    return { durationMs: 0, message: '没有正在进行的暂停', details: [] };
  }
  const startedAt = state.pauseStartedAt ?? now;
  const durationMs = Math.max(0, now - startedAt);
  const stoppedMembers = Array.isArray(options.stoppedMembers)
    ? [
        ...new Set(
          options.stoppedMembers.filter((member) => typeof member === 'string' && member !== ''),
        ),
      ]
    : [];
  const details = Array.isArray(options.details)
    ? options.details.filter((item) => typeof item === 'string' && item !== '')
    : [];
  // 数是 0 的那半句不写：先落时长，再按有数的分句补，计数为 0 的半句整句省去。
  let message = `已全部恢复，停了${pauseDurationText(durationMs)}`;
  if (stoppedMembers.length > 0) {
    message += `。期间停下了 ${stoppedMembers.length} 个在干活的成员`;
  }
  if (state.queuedTasks.length > 0) {
    message += `${stoppedMembers.length > 0 ? '，' : '。'}排队的 ${state.queuedTasks.length} 件没动`;
  }
  message += '。';
  state.paused = false;
  state.pauseStartedAt = null;
  return { durationMs, message, details };
}

export function setReadOnly(state, value) {
  state.readOnly = value === true;
  state.readOnlyPending = false;
  return state.readOnly;
}

export function recordOperation(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const operation = {
    id: nextId(state, 'op'),
    kind: record['kind'] === 'write' ? 'write' : 'read',
    command: str(record['command']),
    allowed: record['allowed'] === true,
    approvalId: str(record['approvalId']),
    at: Date.now(),
  };
  state.operations.push(operation);
  return operation;
}

/** 派活记录：留下这次派给谁、用哪个模型、为什么这么派，供界面以后显示理由。 */
export function recordDispatchPlan(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const reasons = Array.isArray(record['reasons'])
    ? record['reasons'].filter((item) => typeof item === 'string' && item !== '')
    : [];
  const entry = {
    id: nextId(state, 'dispatch'),
    taskId: str(record['taskId']),
    memberId: str(record['memberId']),
    model: str(record['model']),
    effort: str(record['effort']),
    ruleId: str(record['ruleId']),
    queued: record['queued'] === true,
    reasons,
    reason: reasons.join('；'),
    at: Date.now(),
  };
  state.dispatchRecords.push(entry);
  return entry;
}

export function recordDispatchFailure(state, payload) {
  const record = isRecord(payload) ? payload : {};
  const reasons = Array.isArray(record['reasons'])
    ? record['reasons'].filter((item) => typeof item === 'string' && item !== '')
    : [];
  const entry = {
    id: nextId(state, 'dispatch-failure'),
    taskId: str(record['taskId']),
    memberId: str(record['memberId']),
    ruleId: str(record['ruleId']),
    status: 'failed',
    queued: false,
    reasons,
    reason: reasons.join('；'),
    at: Date.now(),
  };
  state.dispatchFailures.push(entry);
  return entry;
}

export function recordDecisionRejection(state, message) {
  const text = str(message, '决策门格式不对');
  state.decisionRejections.push(text);
  return text;
}

export function setMcpServers(state, servers) {
  state.mcpServers = Array.isArray(servers)
    ? servers.map((server) => ({
        name: str(server?.name, 'feng'),
        command: str(server?.command),
        args: Array.isArray(server?.args)
          ? server.args.filter((item) => typeof item === 'string')
          : [],
        env: isRecord(server?.env) ? { ...server.env } : {},
      }))
    : [];
  return state.mcpServers;
}
