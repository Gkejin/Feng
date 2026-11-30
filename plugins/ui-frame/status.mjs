/**
 * M17-D7 总体状态：把成员的 attention 与上下线消息折成四种总体状态之一。
 * 只在快照（状态 + 各档成员）真的变了时才发 ui-frame/overall-status；底部状态栏照它画。
 */
export const OVERALL_STATUS_EVENT = 'ui-frame/overall-status';

export const OVERALL_STATUS = Object.freeze({
  NEEDS_INPUT: '需输入',
  BLOCKED: '阻塞',
  RUNNING: '运行中',
  READY: '就绪',
});

const NEEDS_INPUT_REASONS = new Set([
  'waiting_approval',
  'waiting_answer',
  'waiting_reply',
  'needs_input',
  '需输入',
]);
const BLOCKED_REASONS = new Set(['error', 'blocked', 'aborted', 'failed', '报错', '阻塞']);
const RUNNING_REASONS = new Set(['running', 'working', 'active', '运行中']);
const CLEAR_REASONS = new Set(['completed', 'idle', 'done', 'closed', 'ready', '就绪']);

const STATUS_ORDER = [
  OVERALL_STATUS.NEEDS_INPUT,
  OVERALL_STATUS.BLOCKED,
  OVERALL_STATUS.RUNNING,
  OVERALL_STATUS.READY,
];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function memberIdOf(payload) {
  const record = isRecord(payload) ? payload : {};
  return str(record['memberId']);
}

function reasonOf(payload) {
  const record = isRecord(payload) ? payload : {};
  return str(record['reason']).toLocaleLowerCase();
}

function sameSnapshot(left, right) {
  if (left === right) {
    return true;
  }
  if (left === null || right === null) {
    return false;
  }
  if (left.status !== right.status) {
    return false;
  }
  return STATUS_ORDER.every(
    (status) =>
      left.members[status].length === right.members[status].length &&
      left.members[status].every((id, index) => id === right.members[status][index]),
  );
}

/** 建一个总体状态计算器；调用 dispose() 把这里装的所有监听摘干净。 */
export function createOverallStatus(ctx) {
  /** @type {Map<string, {online: boolean, needsInput: boolean, blocked: boolean, running: boolean}>} */
  const members = new Map();
  /** @type {Array<() => void>} */
  const stops = [];
  /** @type {ReturnType<typeof computeSnapshot> | null} */
  let last = null;

  function flagsFor(memberId) {
    const existing = members.get(memberId);
    if (existing !== undefined) {
      return existing;
    }
    const fresh = { online: true, needsInput: false, blocked: false, running: false };
    members.set(memberId, fresh);
    return fresh;
  }

  function computeSnapshot() {
    const groups = {
      [OVERALL_STATUS.NEEDS_INPUT]: [],
      [OVERALL_STATUS.BLOCKED]: [],
      [OVERALL_STATUS.RUNNING]: [],
      [OVERALL_STATUS.READY]: [],
    };
    const ids = [...members.keys()].sort((left, right) => left.localeCompare(right, 'zh'));
    for (const id of ids) {
      const flags = members.get(id);
      if (flags === undefined || !flags.online) {
        continue;
      }
      if (flags.needsInput) {
        groups[OVERALL_STATUS.NEEDS_INPUT].push(id);
      } else if (flags.blocked) {
        groups[OVERALL_STATUS.BLOCKED].push(id);
      } else if (flags.running) {
        groups[OVERALL_STATUS.RUNNING].push(id);
      } else {
        groups[OVERALL_STATUS.READY].push(id);
      }
    }
    const status = STATUS_ORDER.find((item) => groups[item].length > 0) ?? OVERALL_STATUS.READY;
    return { status, members: groups, memberIds: [...groups[status]] };
  }

  function refresh() {
    const snapshot = computeSnapshot();
    if (sameSnapshot(last, snapshot)) {
      return last;
    }
    last = snapshot;
    ctx.emit(OVERALL_STATUS_EVENT, {
      type: OVERALL_STATUS_EVENT,
      pluginId: 'ui-frame',
      ...snapshot,
    });
    return snapshot;
  }

  function listen(event, handler) {
    const stop = ctx.on(event, handler);
    stops.push(typeof stop === 'function' ? stop : () => stop?.dispose?.());
  }

  listen('member/attention', (payload) => {
    const id = memberIdOf(payload);
    if (id === '') {
      return;
    }
    const reason = reasonOf(payload);
    const flags = flagsFor(id);
    flags.online = true;
    if (NEEDS_INPUT_REASONS.has(reason)) {
      flags.needsInput = true;
    } else if (BLOCKED_REASONS.has(reason)) {
      flags.blocked = true;
    } else if (RUNNING_REASONS.has(reason)) {
      flags.running = true;
    } else if (CLEAR_REASONS.has(reason)) {
      flags.needsInput = false;
      flags.blocked = false;
      flags.running = false;
    }
    refresh();
  });

  // 运行中/不活动：active=true 视为成员在干活，false 只收掉运行中标记，不算下线。
  listen('member/activity', (payload) => {
    const id = memberIdOf(payload);
    if (id === '') {
      return;
    }
    const record = isRecord(payload) ? payload : {};
    const flags = flagsFor(id);
    if (record['active'] === true) {
      flags.online = true;
      flags.running = true;
    } else {
      flags.running = false;
    }
    refresh();
  });

  listen('member/online', (payload) => {
    const id = memberIdOf(payload);
    if (id === '') {
      return;
    }
    flagsFor(id).online = true;
    refresh();
  });

  listen('member/offline', (payload) => {
    const id = memberIdOf(payload);
    if (id === '') {
      return;
    }
    const flags = flagsFor(id);
    flags.online = false;
    flags.needsInput = false;
    flags.blocked = false;
    flags.running = false;
    refresh();
  });

  function getStatus() {
    return last ?? computeSnapshot();
  }

  function dispose() {
    for (const stop of stops.splice(0)) {
      stop();
    }
    // 保留最后一份快照：卸载只是不再听，已算出的状态仍是最后一次已知状态。
  }

  return {
    getStatus,
    dispose,
    listenerCount: () => stops.length,
    event: OVERALL_STATUS_EVENT,
    states: OVERALL_STATUS,
  };
}
