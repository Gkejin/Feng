/** M9 派活后端状态：两个全局开关、暂停事件、作业登记、审批化写操作与口吻配置。 */
import { normalizeEffort } from '@feng/contracts';
import { configuredScriptPath } from './tone-check.mjs';
import {
  SESSION_PROBE_TIMEOUT_MS,
  SESSION_REGISTRY_FILE,
  closeSessionRegistry,
  normalizeSessionEntry,
  parseSessionRegistry,
  reconcileSessionRegistry,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionsToProbe,
  upsertSessionRegistry,
} from './session-registry.mjs';

export {
  SESSION_PROBE_TIMEOUT_MS,
  SESSION_REGISTRY_FILE,
  closeSessionRegistry,
  normalizeSessionEntry,
  parseSessionRegistry,
  reconcileSessionRegistry,
  removeSessionRegistry,
  serializeSessionRegistry,
  sessionsToProbe,
  upsertSessionRegistry,
};

/** 跳过表最多留这么多条（派活那边也按这个数截）：只看最近为什么没派，不攒成流水。 */
const SKIPPED_LIMIT = 50;

/** 插件数据目录里存成员冷却的文件：风重启后照它恢复，过恢复时刻的读回时丢掉。 */
export const MEMBER_COOLDOWNS_FILE = '派活成员冷却.json';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

export function createDispatchState(options = {}) {
  return {
    seq: 0,
    stall: null,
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
    skipped: [],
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
    /** 成员额度用完的冷却：编号 → { reason, until }，到点自动放行，界面和回执都读得到。 */
    memberCooldowns: {},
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
    stall: state.stall === null || state.stall === undefined ? null : { ...state.stall },
    pauseStartedAt: state.pauseStartedAt,
    pauseStoppedRounds: state.pauseStoppedRounds,
    pauseBlockedPrompts: state.pauseBlockedPrompts,
    runningSessions: state.runningSessions.map((item) => ({ ...item })),
    queuedTasks: [...state.queuedTasks],
    operations: state.operations.map((item) => ({ ...item })),
    dispatchRecords: state.dispatchRecords.map((item) => ({ ...item })),
    dispatchFailures: state.dispatchFailures.map((item) => ({ ...item })),
    skipped: (Array.isArray(state.skipped) ? state.skipped : [])
      .slice(0, SKIPPED_LIMIT)
      .map((item) => ({ ...item })),
    decisionRejections: [...state.decisionRejections],
    deferredTaskIds: [...state.deferredDispatches.keys()],
    quotaStamp: state.memberQuota?.stamp ?? null,
    memberCooldowns: Object.fromEntries(
      Object.entries(isRecord(state.memberCooldowns) ? state.memberCooldowns : {}).map(
        ([id, item]) => [id, isRecord(item) ? { ...item } : {}],
      ),
    ),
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
export function setMemberCooldown(state, memberId, reason, until, now = Date.now()) {
  const id = str(memberId);
  if (id === '') return null;
  const text = str(reason);
  const end = typeof until === 'number' && Number.isFinite(until) && until > now ? until : null;
  if (!isRecord(state.memberCooldowns)) state.memberCooldowns = {};
  const entry = {
    reason: text,
    ...(end === null ? {} : { until: end }),
    at: now,
  };
  state.memberCooldowns[id] = entry;
  return entry;
}

/** 成员是不是还在额度冷却里：带 until 的到点自动过期，没 until 的写「额度恢复前」，得由外部清掉。 */
export function memberCooldownOf(state, memberId, now = Date.now()) {
  const entry = isRecord(state.memberCooldowns) ? state.memberCooldowns[str(memberId)] : null;
  if (!isRecord(entry)) return null;
  const until = typeof entry['until'] === 'number' ? entry['until'] : null;
  if (until !== null && now >= until) {
    delete state.memberCooldowns[str(memberId)];
    return null;
  }
  return {
    reason: str(entry['reason']),
    ...(until === null ? {} : { until }),
  };
}

/** 当前挂着冷却的成员编号：过期条目顺手清掉；派活挑人时按它逐个问 memberCooldownOf。 */
export function memberCooldownIds(state, now = Date.now()) {
  const rows = isRecord(state.memberCooldowns) ? state.memberCooldowns : {};
  const ids = [];
  for (const id of Object.keys(rows)) {
    if (memberCooldownOf(state, id, now) !== null) ids.push(id);
  }
  return ids;
}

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
  const state = isRecord(record['state']) ? record['state'] : record;
  const errorText =
    str(record['error']) ||
    str(record['message']) ||
    str(record['reason']) ||
    // 成员在 acp/state 里写明的收口原因：没有进程可查的会话（Marvis）靠它记失联说明。
    str(state['reason']) ||
    str(fallbackReason);
  const rawCode = record['exitCode'] ?? record['exit_code'];
  const code = Number(rawCode ?? (typeof record['code'] === 'number' ? record['code'] : NaN));
  const reason =
    errorText !== ''
      ? errorText
      : Number.isFinite(code) && code !== 0
        ? '退出码 ' + code
        : '会话进程退出';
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

/**
 * 重启对账：pid 还活着的接回 runningSessions，认不出 pid 的留着等成员插件回答，
 * 死了的从登记里去掉，交回调用方照旧重排。
 */
export function reclaimLiveSessions(state, registry, isPidAlive) {
  const alive = [];
  const dead = [];
  /** 没有 pid 的会话（Marvis 那类）：先不判死，等问过成员再说。 */
  const pending = [];
  for (const entry of [...registry]) {
    // 已经收口的登记不认领，免得重启后又算一次在跑。
    if (entry.status === 'closed' || entry.status === 'idle') {
      alive.push(entry);
      continue;
    }
    if (!(entry.pid > 0)) {
      // pid 认不出来不代表会话没了：交给调用方问成员插件，等不到回话再收口。
      pending.push(entry);
      continue;
    }
    let live = false;
    try {
      live = isPidAlive(entry.pid) === true;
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
      // 登记条目会删掉，在跑表里这条也要落 closed，别留在跑计数里。
      upsertRunningSession(state, {
        sessionId: entry.sessionId,
        memberId: entry.memberId,
        status: 'closed',
      });
    }
  }
  registry.length = 0;
  registry.push(...alive, ...pending);
  return { alive, pending, dead };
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

/** 冷却写盘：过恢复时刻的当场丢掉，不在盘上攒过期条目。 */
export function serializeMemberCooldowns(state, now = Date.now()) {
  const rows = isRecord(state?.memberCooldowns) ? state.memberCooldowns : {};
  const kept = {};
  for (const [id, item] of Object.entries(rows)) {
    if (id === '' || !isRecord(item)) continue;
    const until =
      typeof item['until'] === 'number' && Number.isFinite(item['until']) ? item['until'] : null;
    if (until !== null && now >= until) continue;
    kept[id] = { ...item };
  }
  return JSON.stringify({ version: 1, cooldowns: kept });
}

/** 读回冷却：过恢复时刻的丢掉；只认带原因的条目，坏数据不整盘拖垮。 */
export function parseMemberCooldowns(text, now = Date.now()) {
  let data;
  try {
    data = JSON.parse(typeof text === 'string' ? text : '');
  } catch {
    return {};
  }
  const rows = isRecord(data) ? (isRecord(data['cooldowns']) ? data['cooldowns'] : {}) : {};
  const result = {};
  for (const [id, item] of Object.entries(rows)) {
    if (id === '' || !isRecord(item) || str(item['reason']) === '') continue;
    const until =
      typeof item['until'] === 'number' && Number.isFinite(item['until']) ? item['until'] : null;
    if (until !== null && now >= until) continue;
    result[id] = {
      reason: str(item['reason']),
      ...(until === null ? {} : { until }),
      at: typeof item['at'] === 'number' && Number.isFinite(item['at']) ? item['at'] : now,
    };
  }
  return result;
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
    effort: normalizeEffort(record['effort']),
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
