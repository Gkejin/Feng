/** M13 定时派活地基：用 croner 把 cron 表达式展开成后续若干个运行时刻（ISO 8601）。 */

import { Cron } from 'croner';

/** 时区写这个值表示按本机时区算（和契约 SCHEDULE_LOCAL_TIMEZONE 同值）。 */
export const LOCAL_TIMEZONE = 'local';

/** 本机现在的时区名；取不到按 UTC，不让一条任务因为取不到时区就算不出时间。 */
export function machineTimezone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone !== '' ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

/** 'local' 换成本机现在的时区，其余原样返回；每次算时间现取，换了时区跟着换。 */
export function resolveTimezone(timezone) {
  return timezone === LOCAL_TIMEZONE ? machineTimezone() : timezone;
}

/**
 * 把 croner 抛出的英文错误翻成中文，指明出错的字段和原始原因。
 * croner 5/6/7 段都接受；按自动识别补齐后的字段顺序定位。
 */
function describePatternError(pattern, error) {
  const raw = error instanceof Error ? error.message : String(error);
  const field = raw.match(/configuration entry (\w+)/)?.[1];
  const shortField = raw.match(/for (\w+):/)?.[1];
  const nameMap = {
    second: '秒',
    minute: '分',
    hour: '时',
    day: '日',
    nearestWeekdays: '日',
    month: '月',
    dayOfWeek: '星期',
    year: '年',
  };
  const label =
    field !== undefined
      ? nameMap[field]
      : shortField !== undefined
        ? nameMap[shortField]
        : undefined;
  const detail = raw.replace(/^CronPattern:\s*/, '');
  return label === undefined
    ? `cron 表达式「${String(pattern)}」不合法：${detail}`
    : `cron 表达式「${String(pattern)}」的${label}字段不合法：${detail}`;
}

/**
 * 算从 from（含该时刻）往后 count 次命中的时间，返回 UTC 的 ISO 8601 字符串数组。
 * timezone 为 IANA 时区（如 Asia/Shanghai），表达式按该时区的墙上时间解释。
 */
export function nextRuns(pattern, { timezone, from, count } = {}) {
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    throw new TypeError('cron 表达式必须是非空字符串');
  }
  if (typeof timezone !== 'string' || timezone.trim() === '') {
    throw new TypeError('timezone 必须是非空的 IANA 时区字符串，例如 Asia/Shanghai');
  }
  timezone = resolveTimezone(timezone);
  // croner 拿到不认识的时区要到算时刻才报英文错；这里先用 Intl 试一次，报中文、指明怎么填。
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch (error) {
    throw new RangeError(
      `时区「${timezone}」不认识，填 IANA 时区名（比如 Asia/Shanghai）或 local（按本机时区）`,
      { cause: error },
    );
  }
  if (!(from instanceof Date) || Number.isNaN(from.getTime())) {
    throw new TypeError('from 必须是有效的 Date 对象');
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new TypeError('count 必须是大于等于 1 的整数');
  }

  let job;
  try {
    job = new Cron(pattern, { timezone });
  } catch (error) {
    throw new Error(describePatternError(pattern, error), { cause: error });
  }
  try {
    return job.nextRuns(count, from).map((date) => date.toISOString());
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    throw new Error(`计算「${pattern}」的运行时间失败：${raw}`, { cause: error });
  } finally {
    job.stop();
  }
}

/**
 * 算 lastRun 之后、now 之前（不含 now）本该跑但没跑的时间点。
 * policy 为 'skip' 时全部丢弃；为 'latest' 时只补其中最晚的一次。
 * 返回 UTC 的 ISO 8601 字符串数组；没有错过返回空数组。
 */
export function missedRuns(pattern, { timezone, lastRun, now, policy } = {}) {
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    throw new TypeError('cron 表达式必须是非空字符串');
  }
  if (typeof timezone !== 'string' || timezone.trim() === '') {
    throw new TypeError('timezone 必须是非空的 IANA 时区字符串，例如 Asia/Shanghai');
  }
  if (!(lastRun instanceof Date) || Number.isNaN(lastRun.getTime())) {
    throw new TypeError('lastRun 必须是有效的 Date 对象');
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError('now 必须是有效的 Date 对象');
  }
  timezone = resolveTimezone(timezone);
  if (policy !== 'skip' && policy !== 'latest') {
    throw new TypeError(
      `policy 只认 'skip'（不补错过的执行）和 'latest'（只补最近一次错过的执行）两个值，收到的是 ${String(policy)}`,
    );
  }

  // skip 策略丢弃全部错过，无需解析表达式；lastRun 不早于 now 时也没有区间可算。
  if (policy === 'skip' || lastRun.getTime() >= now.getTime()) {
    return [];
  }

  let job;
  try {
    job = new Cron(pattern, { timezone });
  } catch (error) {
    throw new Error(describePatternError(pattern, error), { cause: error });
  }
  try {
    // previousRuns(1, now) 取 now 之前最近一次（now 本身不算），若它晚于 lastRun 即唯一要补的那次。
    const [latest] = job.previousRuns(1, now);
    return latest !== undefined && latest.getTime() > lastRun.getTime()
      ? [latest.toISOString()]
      : [];
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    throw new Error(`计算「${pattern}」错过的运行时间失败：${raw}`, { cause: error });
  } finally {
    job.stop();
  }
}
