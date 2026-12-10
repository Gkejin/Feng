/** M12 派活会话登记：条目按会话编号收口，结束/超时/出错/作废都落 closed，不再算在跑。 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

/** 插件数据目录里存会话登记的文件：后台重拉后照它认领还活着的成员会话。 */
export const SESSION_REGISTRY_FILE = '派活会话登记.json';

/** 任务中心这些状态代表已经交回或作废：会话再挂着也不算在跑。 */
const FINISHED_TASK_STATUSES = new Set([
  'accepted',
  'completed',
  'done',
  'submitted',
  'cancelled',
  'canceled',
  'void',
  'voided',
  'replan',
  'lost',
  'stuck',
]);

function isClosedStatus(status) {
  return status === 'closed' || status === 'idle';
}

/** 问成员插件「这个会话还在吗」，等这么久没回话就按失联收口（Marvis 那类没有 pid 的会话）。 */
export const SESSION_PROBE_TIMEOUT_MS = 20_000;

/** 登记里的一条：会话编号是键；pid 认不出记 0，重启时问成员插件判活，不直接判死。 */
export function normalizeSessionEntry(entry) {
  if (!isRecord(entry)) return null;
  const sessionId = str(entry['sessionId']);
  if (sessionId === '') return null;
  const pid = Number(entry['pid']);
  const startedAt = Number(entry['startedAt']);
  const status = str(entry['status']);
  return {
    taskId: str(entry['taskId']),
    memberId: str(entry['memberId'], 'fake-member'),
    sessionId,
    pid: Number.isInteger(pid) && pid > 0 ? pid : 0,
    startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : 0,
    ...(isClosedStatus(status) ? { status } : {}),
  };
}

export function upsertSessionRegistry(registry, entry) {
  const record = normalizeSessionEntry(entry);
  if (record === null) return null;
  const index = registry.findIndex((item) => item.sessionId === record.sessionId);
  if (index === -1) {
    registry.push(record);
  } else {
    const previous = registry[index];
    registry[index] = {
      ...previous,
      ...record,
      // 已经收口的会话不许被后来的 running 帧复活。
      ...(isClosedStatus(str(previous?.['status'])) ? { status: previous['status'] } : {}),
    };
  }
  return record;
}

/** 会话结束/超时/出错/作废：登记留一条 closed，别从盘上消失，重启也不能再认领。 */
export function closeSessionRegistry(registry, sessionId) {
  const id = str(sessionId);
  if (id === '') return false;
  const index = registry.findIndex((item) => item.sessionId === id);
  if (index === -1) return false;
  registry[index] = { ...registry[index], status: 'closed' };
  return true;
}

export function removeSessionRegistry(registry, sessionId) {
  const id = str(sessionId);
  if (id === '') return false;
  const entry = registry.find((item) => item.sessionId === id);
  // Marvis 没有自己的进程 pid 可认领（pid 记 0），删掉条目下次启动对账就认不出来；
  // 收成 closed 留一条，在跑数和名额都不再算它。
  if (entry !== undefined && str(entry['memberId']) === 'marvis') {
    return closeSessionRegistry(registry, id);
  }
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
  const indexBySessionId = new Map();
  for (const row of rows) {
    const record = normalizeSessionEntry(row);
    if (record === null) continue;
    const index = indexBySessionId.get(record.sessionId);
    if (index === undefined) {
      indexBySessionId.set(record.sessionId, entries.length);
      entries.push(record);
    } else {
      // 同一会话号在文件里出现多条：只留最后一条的内容，免得对账把同一会话处理两遍。
      entries[index] = record;
    }
  }
  return entries;
}

export function serializeSessionRegistry(registry) {
  const sessions = (Array.isArray(registry) ? registry : [])
    .map((entry) => normalizeSessionEntry(entry))
    .filter((entry) => entry !== null);
  return JSON.stringify({ version: 1, sessions });
}

/** 登记里还没收口、又认不出 pid 的会话：这些只能靠成员插件说还活着。 */
export function sessionsToProbe(registry) {
  return (Array.isArray(registry) ? registry : []).filter(
    (entry) =>
      isRecord(entry) && !isClosedStatus(str(entry['status'])) && Number(entry['pid']) <= 0,
  );
}

/**
 * 读登记 / 启动时对账：成员插件说会话不在了（sessionAlive 回 false），
 * 或任务中心说这件已验收、已作废（taskStatusOf 回终态），登记和 runningSessions 一起收 closed。
 * 只收口，不删条目：界面和名额看状态，不看有没有这一行。
 */
/** 任务中心这些状态代表已交回、作废：登记对账和在跑表的孤儿行都照它收口。 */
export function isFinishedTaskStatus(status) {
  return FINISHED_TASK_STATUSES.has(str(status).toLowerCase());
}

/**
 * 会话编号按 `m9-<任务号>` 起（index.mjs 的 startAndPrompt），这里反推回任务号去问任务中心。
 * 认不出任务号的不动：宁可多算一条在跑，也不误关一条正干着的会话。
 */
export function taskIdOfSession(sessionId) {
  const id = str(sessionId);
  return id.startsWith('m9-') ? id.slice('m9-'.length) : '';
}

/**
 * 在跑表里的孤儿行：不在登记里（这一行是本程序在跑表自己记的，成员那边没有它的档案）、
 * 还没收口、对应任务在任务中心已经收口（taskFinished 回 true，查不到这件也算），一并置 closed，
 * 不再一直占着名额。返回被关的会话编号。
 * taskFinished 由调用方注入：任务中心怎么查、哪些状态算结束由它定，这里不另开接口。
 */
export function closeOrphanRunningSessions(options = {}) {
  const record = isRecord(options) ? options : {};
  const runningSessions = Array.isArray(record['runningSessions']) ? record['runningSessions'] : [];
  const registry = Array.isArray(record['registry']) ? record['registry'] : [];
  const taskFinished =
    typeof record['taskFinished'] === 'function' ? record['taskFinished'] : () => false;
  const registered = new Set();
  for (const entry of registry) {
    if (isRecord(entry)) registered.add(str(entry['sessionId']));
  }
  const closed = [];
  for (const row of runningSessions) {
    if (!isRecord(row)) continue;
    const sessionId = str(row['sessionId']);
    // 登记里有的交给 reconcileSessionRegistry 判：那边还认 pid 和成员回帧。
    if (sessionId === '' || registered.has(sessionId)) continue;
    if (isClosedStatus(str(row['status']))) continue;
    const taskId = taskIdOfSession(sessionId);
    if (taskId === '') continue;
    if (taskFinished(taskId) !== true) continue;
    row.status = 'closed';
    closed.push(sessionId);
  }
  return closed;
}

export function reconcileSessionRegistry(options = {}) {
  const record = isRecord(options) ? options : {};
  const registry = Array.isArray(record['registry']) ? record['registry'] : [];
  const state = isRecord(record['state']) ? record['state'] : null;
  const sessionAlive =
    typeof record['sessionAlive'] === 'function' ? record['sessionAlive'] : () => true;
  const taskStatusOf =
    typeof record['taskStatusOf'] === 'function' ? record['taskStatusOf'] : () => '';
  const closed = [];
  for (const entry of registry) {
    if (!isRecord(entry) || isClosedStatus(str(entry['status']))) continue;
    const alive = sessionAlive(entry.sessionId, entry.memberId) !== false;
    const taskStatus = str(taskStatusOf(entry.taskId)).toLowerCase();
    if (alive && !FINISHED_TASK_STATUSES.has(taskStatus)) continue;
    entry.status = 'closed';
    if (state !== null && Array.isArray(state.runningSessions)) {
      const row = state.runningSessions.find((item) => item.sessionId === entry.sessionId);
      if (row !== undefined) {
        row.status = 'closed';
      } else {
        state.runningSessions.push({
          sessionId: entry.sessionId,
          memberId: entry.memberId,
          status: 'closed',
        });
      }
    }
    closed.push(entry.sessionId);
  }
  return closed;
}
