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
