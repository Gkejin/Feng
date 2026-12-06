/**
 * 知识库搜索调用日志的按天汇总：读插件数据目录「知识日志/调用.jsonl」，
 * 按天列调用次数、空结果占比、最常搜不到的问题，用来按周看命中率。
 * 用法：node scripts/knowledge-stats.mjs [日志文件] [最近天数，默认 7]
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** 解析一行日志；空行和坏行交回 null，由调用方跳过。 */
export function parseKnowledgeLogLine(line) {
  const trimmed = line.trim();
  if (trimmed === '') return null;
  try {
    const value = JSON.parse(trimmed);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    return value;
  } catch {
    return null;
  }
}

/** 读整份日志，坏行跳过。 */
export function readKnowledgeLog(path) {
  const text = readFileSync(path, 'utf8');
  const entries = [];
  for (const line of text.split(/\r?\n/u)) {
    const entry = parseKnowledgeLogLine(line);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

/** 按天汇总：调用次数、空结果占比、最常搜不到的问题（空结果里按问题计数，取前三）。 */
export function summarizeKnowledgeLog(entries) {
  const byDay = new Map();
  for (const entry of entries) {
    const day = String(entry['time'] ?? '').slice(0, 10);
    if (day === '') continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(entry);
  }
  return [...byDay.entries()]
    .sort((left, right) => (left[0] < right[0] ? -1 : 1))
    .map(([day, rows]) => {
      const total = rows.length;
      const empty = rows.filter((row) => Number(row['hits']) === 0).length;
      const misses = new Map();
      for (const row of rows) {
        if (Number(row['hits']) !== 0) continue;
        const question = String(row['question'] ?? '');
        misses.set(question, (misses.get(question) ?? 0) + 1);
      }
      const topMisses = [...misses.entries()]
        .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
        .slice(0, 3)
        .map(([question, count]) => ({ question, count }));
      return {
        day,
        calls: total,
        empty,
        emptyRatio: total === 0 ? 0 : empty / total,
        topMisses,
      };
    });
}

/** 把一天的汇总排成人话。 */
export function formatDayStat(stat) {
  const lines = [
    `${stat.day}：调用 ${stat.calls} 次，空结果 ${stat.empty} 次（${(stat.emptyRatio * 100).toFixed(1)}%）`,
  ];
  if (stat.topMisses.length > 0) {
    const misses = stat.topMisses.map((item) => `${item.question}（${item.count} 次）`).join('、');
    lines.push(`  最常搜不到：${misses}`);
  }
  return lines.join('\n');
}

function main() {
  const [logFile, daysArg] = process.argv.slice(2);
  if (logFile === undefined || logFile === '') {
    console.error('用法：node scripts/knowledge-stats.mjs [日志文件] [最近天数，默认 7]');
    process.exitCode = 1;
    return;
  }
  const days = Number.parseInt(daysArg ?? '', 10);
  const span = Number.isInteger(days) && days > 0 ? days : 7;
  let entries;
  try {
    entries = readKnowledgeLog(logFile);
  } catch (error) {
    console.error(
      `读不了日志 ${logFile}：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
    return;
  }
  const stats = summarizeKnowledgeLog(entries).slice(-span);
  console.log(`知识库搜索日志：${logFile}（最近 ${span} 天）`);
  if (stats.length === 0) {
    console.log('还没有记录。');
    return;
  }
  for (const stat of stats) console.log(formatDayStat(stat));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
