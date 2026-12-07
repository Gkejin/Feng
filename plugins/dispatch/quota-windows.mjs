/**
 * 成员额度窗口按账号落盘：一份 额度窗口.json 放在派活插件数据目录，
 * 成员编号 → 账号摘要（读不到账号就 unknown）→ 两档窗口和这个账号的显示名、换号疑点。
 * 写文件先落临时文件再改名，重启后照原样读回；原账号值不在这里出现，只有打码显示名。
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

/** 落盘文件名。 */
export const QUOTA_WINDOWS_FILE = '额度窗口.json';

/** 两档窗口的键。 */
export const QUOTA_WINDOWS = ['five_hour', 'weekly'];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' && value !== '' ? value : '';
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const SOURCES = new Set(['auto_error', 'auto_status', 'manual']);

/** 一条窗口：时刻、来源、看到时刻都写全；剩余比例拿不到记 null，耗尽时刻拿不到记 null。 */
function cleanWindow(value) {
  if (!isRecord(value)) return null;
  const resetAt = num(value['resetAt']);
  if (resetAt === null || resetAt <= 0) return null;
  const source = str(value['source']);
  if (!SOURCES.has(source)) return null;
  const observedAt = num(value['observedAt']) ?? 0;
  return {
    resetAt,
    source,
    observedAt,
    remainingPercent: num(value['remainingPercent']),
    exhaustedAt: num(value['exhaustedAt']),
  };
}

/** 整份文件读进来只留认得的结构；坏的那一行当没有，不连累别的成员和账号。 */
function normalize(data) {
  const result = {};
  if (!isRecord(data)) return result;
  for (const [memberId, accounts] of Object.entries(data)) {
    if (memberId === '' || !isRecord(accounts)) continue;
    const rows = {};
    for (const [account, raw] of Object.entries(accounts)) {
      if (account === '' || !isRecord(raw)) continue;
      const row = {
        display: str(raw['display']),
        suspectSwitched: raw['suspectSwitched'] === true,
      };
      for (const window of QUOTA_WINDOWS) {
        const entry = cleanWindow(raw[window]);
        if (entry !== null) row[window] = entry;
      }
      rows[account] = row;
    }
    result[memberId] = rows;
  }
  return result;
}

/** 读整份额度窗口；没有文件、读坏了都当空的。 */
export function loadQuotaWindows(dataDir) {
  if (typeof dataDir !== 'string' || dataDir === '') return {};
  try {
    return normalize(JSON.parse(readFileSync(join(dataDir, QUOTA_WINDOWS_FILE), 'utf8')));
  } catch {
    return {};
  }
}

/**
 * 写整份额度窗口：先写同目录的临时文件再改名，半截文件不会被下次启动读到。
 * 返回写没写成；写不进去只影响重启后记不记得，不影响这次派活。
 */
export function saveQuotaWindows(dataDir, data) {
  if (typeof dataDir !== 'string' || dataDir === '') return false;
  const file = join(dataDir, QUOTA_WINDOWS_FILE);
  const temp = join(dataDir, `.${QUOTA_WINDOWS_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, JSON.stringify(normalize(data), null, 2), 'utf8');
    renameSync(temp, file);
    return true;
  } catch {
    try {
      if (existsSync(temp)) {
        // 测试自己的临时目录由测试收尾删；这里只收拾这次自己留下的半截临时文件。
        unlinkSync(temp);
      }
    } catch {
      // 收拾不了就算了，下次启动不认这个文件。
    }
    return false;
  }
}

/**
 * 把一条观察并进整份数据，返回新对象（不改传进来的那份）。
 * event: { memberId, account, display, window, resetAt, source, usedPercent, remainingPercent, exhaustedAt, now }
 * account 没给或读不到就落 unknown；usedPercent 转成 remainingPercent = 100 - usedPercent。
 * 同一档每看到一次都刷新 observedAt；人工填的来源不被更早的自动重置时刻盖掉。
 */
export function mergeQuotaWindow(data, event) {
  const next = normalize(data);
  const record = isRecord(event) ? event : {};
  const memberId = str(record['memberId']);
  if (memberId === '') return next;
  const account = str(record['account']) || 'unknown';
  const window = str(record['window']);
  if (!QUOTA_WINDOWS.includes(window)) return next;
  const now = num(record['now']) ?? Date.now();

  const rows = isRecord(next[memberId]) ? next[memberId] : {};
  const old = isRecord(rows[account]) ? rows[account] : {};
  const row = {
    display: str(record['display']) || str(old['display']),
    suspectSwitched: old['suspectSwitched'] === true,
  };
  for (const key of QUOTA_WINDOWS) {
    const entry = cleanWindow(old[key]);
    if (entry !== null) row[key] = entry;
  }

  const resetAt = num(record['resetAt']);
  const source = str(record['source']);
  const previous = cleanWindow(row[window]);
  const nextResetAt = resetAt !== null && resetAt > 0 ? resetAt : null;
  const incoming = {
    resetAt: nextResetAt,
    source: SOURCES.has(source) ? source : 'auto_error',
    observedAt: now,
    remainingPercent:
      num(record['remainingPercent']) ??
      (num(record['usedPercent']) === null ? null : 100 - num(record['usedPercent'])),
    // 同一窗口的普通观察不带耗尽时刻，沿用已记的；换到别的新窗口才从头算。
    exhaustedAt:
      num(record['exhaustedAt']) ??
      (previous !== null && nextResetAt === previous.resetAt ? previous.exhaustedAt : null),
  };

  // 换号疑点只在 unknown 那一行判断：剩余忽然比上次多、或新重置时刻比还没到的旧时刻更早。
  if (account === 'unknown' && previous !== null) {
    const grew =
      incoming.remainingPercent !== null &&
      previous.remainingPercent !== null &&
      incoming.remainingPercent > previous.remainingPercent &&
      now < previous.resetAt;
    const earlier =
      incoming.resetAt !== null && incoming.resetAt < previous.resetAt && now < previous.resetAt;
    row.suspectSwitched = grew || earlier;
  } else {
    // 读到真实账号，或前后对得上（没到点的旧时刻之后又看到更晚/相等的重置）就没疑点。
    row.suspectSwitched = false;
  }

  // 人工填的那档，后来的自动值就算更早也不盖：只刷新看到时刻。
  if (
    previous !== null &&
    previous.source === 'manual' &&
    incoming.source !== 'manual' &&
    incoming.resetAt !== null &&
    incoming.resetAt <= previous.resetAt
  ) {
    row[window] = { ...previous, observedAt: now };
  } else if (incoming.resetAt !== null) {
    row[window] = incoming;
  }

  rows[account] = row;
  next[memberId] = rows;
  return next;
}

/** 与另一次观察合并时，把 exhaustedAt 记到那一档；没有窗口名就两档都记。 */
export function markQuotaExhausted(data, event) {
  const record = isRecord(event) ? event : {};
  const window = str(record['window']);
  const now = num(record['now']) ?? Date.now();
  const targets = QUOTA_WINDOWS.includes(window) ? [window] : QUOTA_WINDOWS;
  let next = data;
  for (const key of targets) {
    const found = findWindow(next, record['memberId'], record['account'], key);
    if (found === null) continue;
    next = mergeQuotaWindow(next, {
      ...record,
      window: key,
      resetAt: found.resetAt,
      source: found.source,
      now,
      exhaustedAt: now,
    });
  }
  return next;
}

/** 找某成员某账号某档的窗口；找不到给 null。 */
export function findWindow(data, memberId, account, window) {
  const rows = isRecord(data?.[memberId]) ? data[memberId] : null;
  const row = rows !== null && isRecord(rows[account]) ? rows[account] : null;
  return row !== null ? cleanWindow(row[window]) : null;
}

/**
 * 给状态接口看的视图：成员 → 账号 → display / suspectSwitched / 两档（含 exhausted）。
 * exhausted = 记了耗尽时刻，而且现在还没到重置时刻；到点自动清。
 */
export function quotaView(data, now = Date.now()) {
  const result = {};
  const source = normalize(data);
  for (const [memberId, accounts] of Object.entries(source)) {
    const row = {};
    for (const [account, entry] of Object.entries(accounts)) {
      const view = {
        display: entry.display,
        suspectSwitched: entry.suspectSwitched,
      };
      for (const window of QUOTA_WINDOWS) {
        const item = cleanWindow(entry[window]);
        if (item === null) continue;
        view[window] = {
          ...item,
          exhausted: item.exhaustedAt !== null && now < item.resetAt,
        };
      }
      row[account] = view;
    }
    result[memberId] = row;
  }
  return result;
}

/**
 * 当前账号在这份视图里记着的耗尽状态：认得出账号就只看它那行，认不出（unknown）看 unknown 那行。
 * 返回 { exhausted, resetAt }：任一一档 exhausted 为真就算用完；
 * resetAt 是用完的那几档里最早的重置时刻，没用完就没有。
 */
export function quotaExhaustedOf(view, memberId, account) {
  const rows = isRecord(view?.[memberId]) ? view[memberId] : null;
  if (rows === null) return { exhausted: false };
  const key = typeof account === 'string' && account !== '' ? account : 'unknown';
  const row = isRecord(rows[key]) ? rows[key] : null;
  if (row === null) return { exhausted: false };
  let earliest = null;
  for (const window of QUOTA_WINDOWS) {
    const item = row[window];
    if (!isRecord(item) || item['exhausted'] !== true) continue;
    const resetAt = num(item['resetAt']);
    if (resetAt === null) continue;
    if (earliest === null || resetAt < earliest) earliest = resetAt;
  }
  return earliest === null ? { exhausted: false } : { exhausted: true, resetAt: earliest };
}

/** 把一份数据交给派活插件：load/save/merge 都在同一个实例上，关闭前 save 一次。 */
export function createQuotaWindows(dataDir) {
  let data = loadQuotaWindows(dataDir);
  return {
    get data() {
      return data;
    },
    load() {
      data = loadQuotaWindows(dataDir);
      return data;
    },
    save() {
      return saveQuotaWindows(dataDir, data);
    },
    merge(event) {
      data = mergeQuotaWindow(data, event);
      return data;
    },
    markExhausted(event) {
      data = markQuotaExhausted(data, event);
      return data;
    },
    view(now = Date.now()) {
      return quotaView(data, now);
    },
  };
}
