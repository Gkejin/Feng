/** M12 派活纯函数：并发计数、提示文案、双方案代价卡，全部不碰进程和存储。 */

export const CONCURRENCY_KEYS = Object.freeze({
  marvis: 'concurrency.marvis',
});

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function settingValues(settings) {
  if (isRecord(settings) && isRecord(settings.values)) {
    return settings.values;
  }
  if (typeof settings?.all === 'function') {
    const view = settings.all();
    if (isRecord(view) && isRecord(view.values)) {
      return view.values;
    }
  }
  return isRecord(settings) ? settings : {};
}

export function concurrencyLimit(settings, memberId, fallback = 2) {
  const key = CONCURRENCY_KEYS[memberId];
  if (key === undefined) {
    return fallback;
  }
  const value = settingValues(settings)[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

export function countRunningSessions(sessions, memberId) {
  if (!Array.isArray(sessions)) {
    return 0;
  }
  return sessions.filter(
    (session) =>
      isRecord(session) &&
      session['memberId'] === memberId &&
      session['status'] !== 'closed' &&
      session['status'] !== 'idle',
  ).length;
}

export function concurrencyMessage(label, limit) {
  return `${label}已经有 ${limit} 个会话在跑，等其中一个结束再派，或者到设置里调高上限。`;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 几点几分；不是今天的前面加上几月几号，免得看不出是哪天。 */
export function clockText(at, now = Date.now()) {
  const date = new Date(at);
  const today = new Date(now);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  return sameDay ? time : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}

/** 成员在休息时挡下的提示：休到几点、到点自动接着派。 */
export function restMessage(label, until, now = Date.now()) {
  return `${label}在休息，到 ${clockText(until, now)} 自动接着派；要改休息时段到设置里改。`;
}

/** 时间线里的休息提示，去改休息走深链。 */
export function restBlockedMessage(label, until, now = Date.now()) {
  return `${label}在休息，到 ${clockText(until, now)} 自动接着派，或者改休息时段`;
}

/** S34：时间线里的挡活提示，去改上限走深链。 */
export function concurrencyBlockedMessage(label, limit) {
  return `${label}已经有 ${limit} 个会话在跑，等一个跑完再派，或者调高上限`;
}

/** 把 M10 的 stat/files 投影成「改哪些文件，各增删几行」。 */
export function describeChanges(diff) {
  const counts = new Map();
  const stat = typeof diff?.stat === 'string' ? diff.stat : '';
  for (const line of stat.split(/\r?\n/)) {
    const match = line.match(/^(.+?)\s+\|\s+(\d+)\s*([+-]*)$/);
    if (match === null) {
      continue;
    }
    const path = match[1].trim();
    const bar = match[3];
    counts.set(path, {
      added: (bar.match(/\+/g) ?? []).length,
      removed: (bar.match(/-/g) ?? []).length,
    });
  }
  const files = Array.isArray(diff?.files)
    ? diff.files.filter((item) => typeof item === 'string')
    : [];
  return files.map((file) => {
    const count = counts.get(file) ?? { added: 0, removed: 0 };
    return `${file}（+${count.added}/-${count.removed}）`;
  });
}

/** M9 决策门要求三个代价字段，并要求恰好一个推荐项；双方案默认首项推荐。 */
export function buildDualPlanOptions({ memberIds = [], diffs = {}, labelOf = (id) => String(id) }) {
  return memberIds.map((memberId, index) => {
    const files = describeChanges(diffs[memberId]);
    return {
      id: String(memberId),
      label: `${labelOf(memberId)} 的方案`,
      files,
      estimateMinutes: Math.min(120, Math.max(5, files.length * 5)),
      reversible: true,
      confidence: 'likely',
      recommended: index === 0,
    };
  });
}
