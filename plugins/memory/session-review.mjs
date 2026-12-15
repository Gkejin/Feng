import { findRepeatedConclusions } from '@feng/contracts';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string')
    .map((part) => part['text'])
    .join('\n');
}

function safeSuggestion(text) {
  return text
    .replace(/[A-Za-z]:\\[^\s`"'<>]+/g, '[本机路径]')
    .replace(/https?:\/\/\S+/g, '[链接]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[邮箱]');
}

/**
 * 这句话里有没有自己报的「状态：没做完」：代码块里、「」引号里的是引文（复述交回格式、引别人的交回），
 * 不算这次会话没做完。和派活插件 delivery.mjs、apps/风 的状态行判断同一个口径。
 */
export function reportsUnfinished(answer) {
  let inFence = false;
  let inQuote = false;
  for (const line of String(answer ?? '').split(/\r?\n/u)) {
    if (/^\s*(?:\u0060{3}|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    let bare = '';
    for (const char of line) {
      if (char === '「' && !inQuote) inQuote = true;
      else if (char === '」' && inQuote) inQuote = false;
      else if (!inQuote) bare += char;
    }
    if (/状态\s*[:：]\s*没做完/u.test(bare)) return true;
  }
  return false;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function boundedInteger(value, fallback, min, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

/** 离下一次到这个钟点（整点）还有多久；今天这个钟点已经过了就排到明天。 */
export function msUntilHour(hour, now = Date.now()) {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now;
}

/** 复查的参数：回看几天、几个会话说过算反复；设置里没写或写坏了按默认 7 天、3 个会话。 */
export function reviewOptionsFrom(settingsValues) {
  const values =
    typeof settingsValues === 'object' && settingsValues !== null ? settingsValues : {};
  return {
    lookbackDays: boundedInteger(values['memory.reviewLookbackDays'], 7, 1, 30),
    repeatMinCount: boundedInteger(values['memory.repeatMinCount'], 3, 2, 10),
  };
}

/** 一次复查最多读几份会话。 */
export const REVIEW_FILE_LIMIT = 100;

/**
 * 挑这次要读的会话文件：只要回看范围里改动过的，最新的排前面，最多 limit 份。
 * entries：[{ name, modifiedAt }]，modifiedAt 是文件最后改动的时刻（毫秒）。
 */
export function pickRecentSessionFiles(entries, now, lookbackDays, limit = REVIEW_FILE_LIMIT) {
  const cutoff = now - lookbackDays * DAY_MS;
  return entries
    .filter((entry) => typeof entry?.modifiedAt === 'number' && entry.modifiedAt >= cutoff)
    .sort(
      (left, right) => right.modifiedAt - left.modifiedAt || left.name.localeCompare(right.name),
    )
    .slice(0, limit)
    .map((entry) => entry.name);
}

export function reviewSessions(sessions, now = Date.now(), options = {}) {
  const { lookbackDays, repeatMinCount } = reviewOptionsFrom({
    'memory.reviewLookbackDays': options.lookbackDays,
    'memory.repeatMinCount': options.repeatMinCount,
  });
  const issues = [];
  const conclusions = [];
  let scanned = 0;
  for (const session of sessions) {
    const id = typeof session?.id === 'string' ? session.id : '';
    const text = typeof session?.text === 'string' ? session.text : '';
    if (text === '') continue;
    scanned += 1;
    let toolCalls = 0;
    let toolErrors = 0;
    let unfinished = false;
    let invalidLines = 0;
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        invalidLines += 1;
        continue;
      }
      if (!isRecord(row)) continue;
      const at = typeof row['timestamp'] === 'number' ? row['timestamp'] : now;
      if (row['role'] === 'assistant' && Array.isArray(row['content'])) {
        for (const part of row['content']) {
          if (isRecord(part) && part['type'] === 'toolCall') toolCalls += 1;
        }
        const answer = textOf(row['content']).trim();
        if (answer !== '') {
          conclusions.push({ text: safeSuggestion(answer), at, sessionId: id });
          if (reportsUnfinished(answer)) unfinished = true;
        }
      }
      if (row['role'] === 'toolResult') {
        if (row['isError'] === true) {
          toolErrors += 1;
        } else if (
          /\b(?:EACCES|EPERM|ENOSPC|ENOENT|ETIMEDOUT|ECONNRESET)\b|权限不足|磁盘空间不足|命令不存在/.test(
            textOf(row['content']),
          )
        ) {
          toolErrors += 1;
        }
      }
    }
    if (invalidLines > 0) {
      issues.push({
        code: 'session-invalid-lines',
        severity: 'warning',
        message: `有 ${invalidLines} 行会话记录读不懂，已跳过`,
        sessionId: id,
      });
    }
    if (toolCalls > 80) {
      issues.push({
        code: 'session-too-many-tools',
        severity: 'warning',
        message: `这次会话调用了 ${toolCalls} 次工具，已超过 80 次提醒线`,
        sessionId: id,
      });
    }
    if (toolErrors > 0) {
      issues.push({
        code: 'session-tool-errors',
        severity: 'warning',
        message: `这次会话有 ${toolErrors} 次工具失败，建议复盘卡点`,
        sessionId: id,
      });
    }
    if (unfinished) {
      issues.push({
        code: 'session-unfinished',
        severity: 'info',
        message: '这次会话最终报告写着没做完',
        sessionId: id,
      });
    }
  }
  return {
    checkedAt: now,
    sessionsScanned: scanned,
    issues,
    lookbackDays,
    repeatMinCount,
    suggestions: findRepeatedConclusions(conclusions, {
      minCount: repeatMinCount,
      windowMs: lookbackDays * DAY_MS,
    }),
  };
}
