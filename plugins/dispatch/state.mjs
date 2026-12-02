/** M9 派活后端状态：两个全局开关、暂停事件、作业登记、审批化写操作与口吻配置。 */
import { configuredScriptPath } from './tone-check.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 插件数据目录里存会话登记的文件：后台重拉后照它认领还活着的成员会话。 */
export const SESSION_REGISTRY_FILE = '派活会话登记.json';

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

/** 登记里的一条：会话编号是键；pid 认不出记 0，重启时按「死了」处理。 */
export function normalizeSessionEntry(entry) {
  if (!isRecord(entry)) return null;
  const sessionId = str(entry['sessionId']);
  if (sessionId === '') return null;
  const pid = Number(entry['pid']);
  const startedAt = Number(entry['startedAt']);
  return {
    taskId: str(entry['taskId']),
    memberId: str(entry['memberId'], 'fake-member'),
    sessionId,
    pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
    startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : 0,
  };
}

export function upsertSessionRegistry(registry, entry) {
  const record = normalizeSessionEntry(entry);
  if (record === null) return null;
  const index = registry.findIndex((item) => item.sessionId === record.sessionId);
  if (index === -1) {
    registry.push(record);
  } else {
    registry[index] = record;
  }
  return record;
}

export function removeSessionRegistry(registry, sessionId) {
  const id = str(sessionId);
  if (id === '') return false;
  const index = registry.findIndex((item) => item.sessionId === id);
  if (index === -1) return false;
  registry.splice(index, 1);
  return true;
}

export function parseSessionRegistry(text) {
  let data;
  try {
    data = JSON.parse(typeof text === 'string' ? text : '');
  } catch {
    return [];
  }
  const rows = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data['sessions'])
      ? data['sessions']
      : [];
  const entries = [];
  for (const row of rows) {
    const record = normalizeSessionEntry(row);
    if (record !== null) entries.push(record);
  }
  return entries;
}

export function serializeSessionRegistry(registry) {
  const sessions = (Array.isArray(registry) ? registry : [])
    .map((entry) => normalizeSessionEntry(entry))
    .filter((entry) => entry !== null);
  return JSON.stringify({ version: 1, sessions });
}

function textOfExitContent(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => (isRecord(item) ? str(item['text'] ?? item['content']) : str(item)))
      .filter((item) => item !== '')
      .join('\n');
  }
  if (isRecord(value)) return str(value['text'] ?? value['content']);
  return '';
}

/** 会话退出时从状态事件里取退出原因和最后几行输出，给任务中心记「会话进程退出」。 */
export function sessionExitInfo(payload, fallbackReason = '') {
  const record = isRecord(payload) ? payload : {};
  const errorText =
    str(record['error']) || str(record['message']) || str(record['reason']) || str(fallbackReason);
  const rawCode = record['exitCode'] ?? record['exit_code'];
  const code = Number(rawCode ?? (typeof record['code'] === 'number' ? record['code'] : NaN));
  const reason =
    errorText !== ''
      ? errorText
      : Number.isFinite(code) && code !== 0
        ? '退出码 ' + code
        : '会话进程退出';
  const state = isRecord(record['state']) ? record['state'] : record;
  const conversation = Array.isArray(state['conversation']) ? state['conversation'] : [];
  const lines = [];
  for (const turn of conversation.slice(-5)) {
    const text = textOfExitContent(
      isRecord(turn) ? (turn['text'] ?? turn['content'] ?? turn['body']) : turn,
    );
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed !== '') lines.push(trimmed);
    }
  }
  return { reason, tail: lines.slice(-6).join('\n').slice(0, 600) };
}

/** 重启对账：pid 还活着的接回 runningSessions，死了的从登记里去掉，交回调用方照旧重排。 */
export function reclaimLiveSessions(state, registry, isPidAlive) {
  const alive = [];
  const dead = [];
  for (const entry of [...registry]) {
    let live = false;
    try {
      live = entry.pid > 0 && isPidAlive(entry.pid) === true;
    } catch {
      // 查 pid 出错就按死了处理。
    }
    if (live) {
      upsertRunningSession(state, {
        sessionId: entry.sessionId,
        memberId: entry.memberId,
        status: 'running',
      });
      alive.push(entry);
    } else {
      dead.push(entry);
    }
  }
  registry.length = 0;
  registry.push(...alive);
  return { alive, dead };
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
