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

/**
 * 任务中心这些状态代表这件已经交回、作废或卡住：直接派活起的会话不必再占成员名额。
 * 「放回队里」不在这个集合里：中心放回以后状态是 open、领取记录清空，
 * 要连领取记录一起看才算得准（见 releaseFinishedDirectSessions）。
 */
const RELEASED_TASK_STATUSES = new Set([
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

/** 这件在任务中心是不是已经离手（交回、通过、作废、卡住）。放回队里另按状态加领取记录判。 */
export function isReleasedTaskStatus(status) {
  return RELEASED_TASK_STATUSES.has(str(status).toLowerCase());
}

/**
 * 直派会话（dispatch_task 起的 m9-<任务号>）在任务离手以后要让出成员名额。
 * 会话进程交回一轮以后还活着，在跑表里一直记着 running：名额满了以后派给同一成员的活
 * 只能排进待派队列，队里又没人取，任务中心就一直记着在跑（t2105 就是这样卡住的）。
 * 只动派活自己登记的直派会话，任务中心派的会话由派活按离手关掉，这里不碰。
 * 返回让出的会话，调用方据此关进程、补派排着的活。
 */
export function releaseFinishedDirectSessions(options = {}) {
  const record = isRecord(options) ? options : {};
  const runningSessions = Array.isArray(record['runningSessions']) ? record['runningSessions'] : [];
  const directSessions =
    record['directSessions'] instanceof Map ? record['directSessions'] : new Map();
  const taskStatusOf =
    typeof record['taskStatusOf'] === 'function' ? record['taskStatusOf'] : () => '';
  /** 任务中心记的领取会话号：换人、另起会话以后就不是这条了。 */
  const claimSessionOf =
    typeof record['claimSessionOf'] === 'function' ? record['claimSessionOf'] : () => '';
  const released = [];
  for (const [sessionId, entry] of [...directSessions]) {
    if (str(sessionId) === '' || !isRecord(entry)) continue;
    const taskId = str(entry['taskId']);
    if (taskId === '') continue;
    // 这件已经离手（交回待验收、通过、作废、卡住），或者领着它的已经不是这条会话：
    // 两种都算离手，会话让出成员名额。
    const status = str(taskStatusOf(taskId)).toLowerCase();
    const claimSessionId = str(claimSessionOf(taskId));
    // 放回队里（reassign、requeue、会话起不来退回）：中心状态回到排队中、领取记录清空，
    // 这条旧会话已经不在做这件，再占着名额的话成员满额时新活和重派都卡在队里（t2146）。
    const putBackToQueue = status === 'open' && claimSessionId === '';
    const leftTask =
      isReleasedTaskStatus(status) ||
      putBackToQueue ||
      (claimSessionId !== '' && claimSessionId !== sessionId);
    if (!leftTask) continue;
    const memberId = str(entry['memberId'], 'fake-member');
    const row = runningSessions.find(
      (item) => isRecord(item) && str(item['sessionId']) === sessionId,
    );
    if (row !== undefined) row.status = 'closed';
    directSessions.delete(sessionId);
    released.push({ sessionId, memberId, taskId });
  }
  return released;
}

/**
 * 这条会话起没起来：在跑表里记着它、又没收口，就算起来了；派活已经记了失败就带着原因回。
 * 失败记录只认这次派活之后写下的（sinceMs）：同一个任务编号重派过，上一次的失败记录还留在表里，
 * 只按任务编号找会一上来就命中旧记录，真没起来也不放回队里（12-11 t2116）。
 */
export function sessionStartAnswer(options = {}) {
  const record = isRecord(options) ? options : {};
  const sessionId = str(record['sessionId']);
  const taskId = str(record['taskId']);
  const sinceMs = Number(record['sinceMs']) > 0 ? Number(record['sinceMs']) : 0;
  const failures = Array.isArray(record['failures']) ? record['failures'] : [];
  const failure = failures.find((item) => {
    if (!isRecord(item) || str(item['taskId']) !== taskId) return false;
    const at = Number(item['at']);
    // 没记时刻的老记录认不出是不是这次派的：只有不设起点时才认它。
    return Number.isFinite(at) ? at >= sinceMs : sinceMs === 0;
  });
  if (failure !== undefined) {
    return { failed: true, reason: str(failure['reason'], '没起来，没拿到原因') };
  }
  const runningSessions = Array.isArray(record['runningSessions']) ? record['runningSessions'] : [];
  const row = runningSessions.find(
    (item) => isRecord(item) && str(item['sessionId']) === sessionId,
  );
  if (row !== undefined && !isClosedStatus(str(row['status']))) return { started: true };
  return {};
}

/**
 * 等会话真的起来：派出去了不算数，会话报到在跑（首条已经交出去）才算。
 * probe 每次回 { started: true } / { failed: true, reason } / 其它都当还没起来。
 * 到点还没起来回 ok:false 带原因，调用方据此把件放回队里，不再把任务挂在「在做」里干等看门狗。
 */
export async function waitSessionStartConfirm(options = {}) {
  const record = isRecord(options) ? options : {};
  const probe = typeof record['probe'] === 'function' ? record['probe'] : () => ({});
  const timeoutMs = Number(record['timeoutMs']) > 0 ? Number(record['timeoutMs']) : 60_000;
  // 这一轮之前已经等掉的时间：报错要写从派出去算起实际等了多久，不是这一轮等了多久。
  const elapsedMs = Number(record['elapsedMs']) > 0 ? Number(record['elapsedMs']) : 0;
  const pollMs = Number(record['pollMs']) > 0 ? Number(record['pollMs']) : 500;
  const sleep =
    typeof record['sleep'] === 'function'
      ? record['sleep']
      : (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  const now = typeof record['now'] === 'function' ? record['now'] : () => Date.now();
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  const maxPolls = Math.max(1, Math.ceil(timeoutMs / pollMs));
  for (let poll = 0; poll < maxPolls; poll += 1) {
    const answer = probe();
    const seen = isRecord(answer) ? answer : {};
    if (seen['failed'] === true) {
      return { ok: false, reason: str(seen['reason'], '没起来，没拿到原因') };
    }
    if (seen['started'] === true) return { ok: true };
    if (now() >= deadline) break;
    await sleep(pollMs);
  }
  const waitedMs = elapsedMs + Math.max(0, now() - startedAt);
  return {
    ok: false,
    reason: `派出去没起来：等了 ${Math.max(1, Math.round(waitedMs / 1000))} 秒还没收到会话在跑的回执`,
  };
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
