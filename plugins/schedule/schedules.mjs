/** M19 D6 第二步：纯逻辑的调度表。只在内存里算运行时间，不接插件、不自行读真实时钟。 */

import { missedRuns, nextRuns } from './schedule.mjs';

// 节拍按下一次到点算，不再 30 秒轮询：挂起一支递归 setTimeout，
// 间隔取「离最近一条到点还有多少毫秒」和 60 秒里小的那个；没有条目、全部暂停时 60 秒。
export const SCHEDULE_TICK_MAX_MS = 60_000;
// 已经到点却没派成的（成员忙）会一直停在 overdue，
// 按 0 毫秒重排会原地打转，这种情况回落到 30 秒节拍重试；有未确认的派活则等到超时时刻再醒。
export const SCHEDULE_TICK_RETRY_MS = 30_000;

const SESSION_MODES = new Set(['new', 'resume']);
/** 改任务时能改的字段；id、建的时刻、上次真跑过的时刻、暂停状态不经「改」动。 */
const EDITABLE_FIELDS = [
  'name',
  'text',
  'cron',
  'timezone',
  'memberId',
  'catchUp',
  'resultSessionId',
  'worktree',
  'sessionMode',
  'sessionId',
];
const CATCH_UP_POLICIES = new Set(['skip', 'latest']);

function normalizeDate(value, label) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError(`${label} 必须是有效的 Date 对象`);
    }
    return new Date(value.getTime());
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new TypeError(`${label} 必须是有效的 ISO 时间字符串`);
    }
    return parsed;
  }
  throw new TypeError(`${label} 必须是 Date 对象或 ISO 时间字符串`);
}

function createClock(options) {
  const source = options.now;
  if (source === undefined) {
    return () => new Date();
  }
  if (source instanceof Date) {
    const fixed = normalizeDate(source, 'now');
    return () => new Date(fixed.getTime());
  }
  if (typeof source === 'function') {
    return () => normalizeDate(source(), 'now() 的返回值');
  }
  throw new TypeError('now 必须是 Date 或返回 Date 的函数');
}

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${label} 必须是非空字符串`);
  }
}

function buildEntry(raw, id, createdAt) {
  if (raw === null || typeof raw !== 'object') {
    throw new TypeError('调度条目必须是对象');
  }
  requireNonEmptyString(id, 'id');
  requireNonEmptyString(raw.cron, 'cron');
  requireNonEmptyString(raw.timezone, 'timezone');
  requireNonEmptyString(raw.text, 'text');
  requireNonEmptyString(raw.memberId, 'memberId');
  if (!SESSION_MODES.has(raw.sessionMode)) {
    throw new TypeError(`sessionMode 只认 'new' 和 'resume'，收到的是 ${String(raw.sessionMode)}`);
  }
  if (raw.sessionMode === 'resume') {
    requireNonEmptyString(raw.sessionId, "sessionMode 为 'resume' 时的 sessionId");
  }
  if (raw.sessionId !== undefined && raw.sessionId !== null) {
    requireNonEmptyString(raw.sessionId, 'sessionId');
  }
  if (raw.resultSessionId !== undefined && raw.resultSessionId !== null) {
    requireNonEmptyString(raw.resultSessionId, 'resultSessionId');
  }
  if (raw.worktree !== undefined && raw.worktree !== null) {
    requireNonEmptyString(raw.worktree, 'worktree');
  }
  // 名字可空：空串、全空白都按没起名，列表退回用「做什么」那句当标题。
  if (raw.name !== undefined && raw.name !== null && typeof raw.name !== 'string') {
    throw new TypeError('name 必须是字符串');
  }
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : null;
  const catchUp = raw.catchUp === undefined ? 'skip' : raw.catchUp;
  if (!CATCH_UP_POLICIES.has(catchUp)) {
    throw new TypeError(`catchUp 只认 'skip' 和 'latest'，收到的是 ${String(catchUp)}`);
  }
  const paused = raw.paused === undefined ? false : raw.paused;
  if (typeof paused !== 'boolean') {
    throw new TypeError('paused 必须是布尔值');
  }
  const lastRun =
    raw.lastRun === undefined || raw.lastRun === null
      ? null
      : normalizeDate(raw.lastRun, 'lastRun').toISOString();
  const resumedAt =
    raw.resumedAt === undefined || raw.resumedAt === null
      ? null
      : normalizeDate(raw.resumedAt, 'resumedAt').toISOString();
  const anchorAt =
    raw.anchorAt === undefined || raw.anchorAt === null
      ? null
      : normalizeDate(raw.anchorAt, 'anchorAt').toISOString();

  return {
    id,
    name,
    cron: raw.cron,
    timezone: raw.timezone,
    text: raw.text,
    memberId: raw.memberId,
    sessionMode: raw.sessionMode,
    sessionId: raw.sessionId === undefined || raw.sessionId === null ? null : raw.sessionId,
    resultSessionId:
      raw.resultSessionId === undefined || raw.resultSessionId === null
        ? null
        : raw.resultSessionId,
    worktree: raw.worktree === undefined || raw.worktree === null ? null : raw.worktree,
    catchUp,
    paused,
    lastRun,
    createdAt: normalizeDate(createdAt, 'createdAt').toISOString(),
    resumedAt,
    anchorAt,
  };
}

/** 下一次运行时间与补跑都从四个锚点里最晚的一个往后算。 */
function anchorOf(entry) {
  const candidates = [entry.lastRun, entry.resumedAt, entry.createdAt, entry.anchorAt]
    .filter((value) => value !== null && value !== undefined)
    .map((value) => normalizeDate(value, '调度锚点时间').getTime());
  if (candidates.length === 0) {
    throw new TypeError('调度条目缺少有效锚点时间');
  }
  return new Date(Math.max(...candidates));
}

function validateEntry(entry) {
  // 直接透传 nextRuns 的中文错误；初始化时由调用方逐条接住并记入 skipped。
  nextRuns(entry.cron, { timezone: entry.timezone, from: anchorOf(entry), count: 1 });
}

function nextRunOf(entry) {
  if (entry.paused) {
    return null;
  }
  return (
    nextRuns(entry.cron, { timezone: entry.timezone, from: anchorOf(entry), count: 1 })[0] ?? null
  );
}

function viewOf(entry) {
  return { ...entry, nextRun: nextRunOf(entry) };
}

function skippedIdOf(raw) {
  if (raw === null || typeof raw !== 'object') {
    return '(无 id)';
  }
  if (raw.id === undefined || raw.id === null || raw.id === '') {
    return '(无 id)';
  }
  return String(raw.id);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 建一张内存调度表。
 *
 * @param {{ now?: Date | (() => Date), initial?: readonly unknown[] }} options
 *        now 只用于生成 createdAt；initial 为 toJSON() 的存档，不合法条目逐条跳过。
 */
export function createScheduleTable(options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('createScheduleTable 的选项必须是对象');
  }
  const clock = createClock(options);
  /** @type {Map<string, any>} */
  const entries = new Map();
  /** @type {{ id: string, reason: string }[]} */
  const skipped = [];
  let idCounter = 1;

  function requireEntry(id) {
    requireNonEmptyString(id, 'id');
    const entry = entries.get(id);
    if (entry === undefined) {
      throw new Error(`找不到调度条目：${String(id)}`);
    }
    return entry;
  }

  function generateId() {
    let candidate = `schedule-${idCounter}`;
    while (entries.has(candidate)) {
      idCounter += 1;
      candidate = `schedule-${idCounter}`;
    }
    idCounter += 1;
    return candidate;
  }

  /** 算未暂停条目里 latest 该补的最近一次错过；只算，不动锚点。 */
  function missedCatchUps(current) {
    /** @type {{ entry: any, missedAt: string }[]} */
    const result = [];
    for (const entry of entries.values()) {
      if (entry.paused || entry.catchUp !== 'latest') {
        continue;
      }
      const missed = missedRuns(entry.cron, {
        timezone: entry.timezone,
        lastRun: anchorOf(entry),
        now: current,
        policy: entry.catchUp,
      });
      if (missed.length > 0) {
        result.push({ entry: viewOf(entry), missedAt: missed[0] });
      }
    }
    return result;
  }

  /** 把未暂停条目的锚点挪到 current；keepIds 里的不动（被拒的那次留着等重派）。 */
  function advanceAnchorsTo(current, keepIds) {
    const keep = keepIds === undefined || keepIds === null ? new Set() : new Set(keepIds);
    /** @type {any[]} */
    const result = [];
    for (const entry of entries.values()) {
      if (entry.paused || keep.has(entry.id)) {
        continue;
      }
      entry.anchorAt = current.toISOString();
      result.push(viewOf(entry));
    }
    return result;
  }

  if (options.initial !== undefined) {
    if (!Array.isArray(options.initial)) {
      throw new TypeError('initial 必须是数组');
    }
    for (const raw of options.initial) {
      try {
        const entry = buildEntry(raw, raw?.id, raw?.createdAt);
        validateEntry(entry);
        if (entries.has(entry.id)) {
          throw new Error(`调度条目 id 重复：${entry.id}`);
        }
        entries.set(entry.id, entry);
      } catch (error) {
        skipped.push({ id: skippedIdOf(raw), reason: errorMessage(error) });
      }
    }
  }

  return {
    skipped,

    add(raw, at) {
      const createdAt = normalizeDate(at === undefined ? clock() : at, 'at').toISOString();
      const id = raw === null || typeof raw !== 'object' ? undefined : raw.id;
      const entry = buildEntry(
        raw === null || typeof raw !== 'object'
          ? raw
          : { ...raw, paused: false, lastRun: null, resumedAt: null, anchorAt: null },
        id === undefined || id === null ? generateId() : id,
        createdAt,
      );
      if (entries.has(entry.id)) {
        throw new Error(`调度条目 id 重复：${entry.id}`);
      }
      validateEntry(entry);
      entries.set(entry.id, entry);
      return viewOf(entry);
    },

    pause(id) {
      const entry = requireEntry(id);
      entry.paused = true;
      return viewOf(entry);
    },

    resume(id, at) {
      const entry = requireEntry(id);
      entry.paused = false;
      entry.resumedAt = normalizeDate(at === undefined ? clock() : at, 'at').toISOString();
      return viewOf(entry);
    },

    /** 改一条的错过补跑档位；只认 latest、skip，其他档位当场拒。 */
    setCatchUp(id, catchUp) {
      if (!CATCH_UP_POLICIES.has(catchUp)) {
        throw new TypeError(`catchUp 只认 'skip' 和 'latest'，收到的是 ${String(catchUp)}`);
      }
      const entry = requireEntry(id);
      entry.catchUp = catchUp;
      return viewOf(entry);
    },

    /**
     * 改一条已有的任务：内容、时间、派给谁、补做选项都能改，id 和历次运行记录不变，不删了重建。
     * 改了时间（cron 或时区）就把锚点挪到 at：下一次从现在往后按新时间算，不把新时间表里
     * 「以前本该跑」的那些当成错过补一遍。不合法的改动整条拒绝，原条目一个字段都不动。
     */
    update(id, patch, at) {
      const entry = requireEntry(id);
      if (patch === null || typeof patch !== 'object') {
        throw new TypeError('要改的内容必须是对象');
      }
      const changes = {};
      for (const field of EDITABLE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(patch, field) && patch[field] !== undefined) {
          changes[field] = patch[field];
        }
      }
      if (Object.keys(changes).length === 0) {
        throw new TypeError('没有要改的内容');
      }
      const when = normalizeDate(at === undefined ? clock() : at, 'at').toISOString();
      const timeChanged =
        (changes.cron !== undefined && changes.cron !== entry.cron) ||
        (changes.timezone !== undefined && changes.timezone !== entry.timezone);
      const merged = buildEntry(
        {
          ...entry,
          ...changes,
          anchorAt: timeChanged ? when : entry.anchorAt,
        },
        entry.id,
        entry.createdAt,
      );
      validateEntry(merged);
      entries.set(entry.id, merged);
      return viewOf(merged);
    },

    remove(id) {
      return entries.delete(requireEntry(id).id);
    },

    list() {
      return [...entries.values()].map(viewOf);
    },

    due(now, attemptedAt) {
      const current = normalizeDate(now, 'now');
      const limit = current.getTime();
      /** @type {any[]} */
      const result = [];
      for (const entry of entries.values()) {
        if (entry.paused) {
          continue;
        }
        const nextRun = nextRunOf(entry);
        if (nextRun === null || Date.parse(nextRun) > limit) {
          continue;
        }
        const anchor = anchorOf(entry);
        // 错过按条目的补跑方式算：latest 只补最近一次，skip 全丢。
        const missed = missedRuns(entry.cron, {
          timezone: entry.timezone,
          lastRun: anchor,
          now: current,
          policy: entry.catchUp,
        });
        // 只差一次到点是正常的迟到重试，照常派；两次以上已过去说明睡过或关机，
        // 补跑留给 schedule-catch-up 一处做，节拍不派，避免同一次错过被两路各派一次。
        const pending = nextRuns(entry.cron, {
          timezone: entry.timezone,
          from: anchor,
          count: 2,
        });
        if (pending.length > 1 && Date.parse(pending[1]) < limit) {
          if (entry.catchUp === 'skip' && missed.length === 0) {
            // skip：错过的都不补，锚点挪到当下，下一次从现在之后算。
            entry.anchorAt = current.toISOString();
          }
          // latest：锚点不动，让 catch-up 按 missed[0] 补最近一次。
          continue;
        }
        // skip 档只差一次到点，但迟到超过一个节拍窗口（最长节拍加一次重试），这一拍又没试派过：
        // 说明是电脑睡着或风没开时错过的，skip 就是不补——锚点挪到当下，不进 due，
        // 免得节拍把这一次当迟到派出去、补跑再按错过派一次。
        // 节拍试派过的（成员忙、没回确认）照旧留在 due 里重试；latest 走上面的补跑。
        if (
          entry.catchUp === 'skip' &&
          limit - Date.parse(nextRun) > SCHEDULE_TICK_MAX_MS + SCHEDULE_TICK_RETRY_MS &&
          (attemptedAt === undefined || attemptedAt.get(entry.id) !== Date.parse(nextRun))
        ) {
          entry.anchorAt = current.toISOString();
          continue;
        }
        result.push({ ...entry, nextRun });
      }
      return result;
    },

    /** 算未暂停条目里 latest 该补的最近一次错过；只算不改锚点。 */
    missedCatchUps(now) {
      return missedCatchUps(normalizeDate(now, 'now'));
    },

    /** 把一条的补跑锚点挪到 at：只在这条派成之后调，被拒的留着原锚点重派同一个 taskId。 */
    advanceAnchor(id, at) {
      const entry = requireEntry(id);
      entry.anchorAt = normalizeDate(at, 'at').toISOString();
      return viewOf(entry);
    },

    /** 把未暂停条目的锚点统一挪到 now；keepIds 里的不动（被拒的错过留着等重派）。 */
    advanceAnchors(now, keepIds) {
      return advanceAnchorsTo(normalizeDate(now, 'now'), keepIds);
    },

    missedOnStartup(now) {
      const current = normalizeDate(now, 'now');
      const missed = missedCatchUps(current);
      // lastRun 只记真跑过的时刻；开机跳过只挪下一次计算用的锚点。
      advanceAnchorsTo(current, null);
      return missed.map((item) => {
        const entry = entries.get(item.entry.id) ?? item.entry;
        return { entry: viewOf(entry), missedAt: item.missedAt };
      });
    },

    markRun(id, at) {
      const entry = requireEntry(id);
      entry.lastRun = normalizeDate(at, 'at').toISOString();
      return viewOf(entry);
    },

    toJSON() {
      return [...entries.values()].map((entry) => ({ ...entry }));
    },
  };
}
