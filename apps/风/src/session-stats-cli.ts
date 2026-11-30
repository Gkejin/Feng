// 会话统计命令行入口：node apps/风/src/session-stats-cli.ts [会话目录或 .jsonl 文件 ...] [--json] [--tokens] [--errors] [--replay]
// 不给路径时默认统计 apps/风/sessions/ 下全部会话。只读，不删会话。
// --tokens：额度统计（输入、读缓存、命中率、写缓存、输出；工具结果字数；重复整篇读的文件）。
// --errors：报错归类（报错的工具结果按原因分几类、各几条、各留两条样本，标出哪几类工具层已经修过）。
// --replay：当时报错的工具调用拿现在的工具层回放，看每类还报不报；会改东西的换成桩不真跑，不发模型请求。
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  aggregate,
  formatJson,
  formatReport,
  statsForPaths,
  type SessionStats,
} from './session-stats.ts';
import {
  aggregateUsage,
  formatUsageJson,
  formatUsageReport,
  usageForPaths,
} from './session-usage.ts';
import { errorsForPaths, formatErrorReport } from './session-errors.ts';
import { formatReplayReport, replayPaths } from './session-replay.ts';

const defaultSessionsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'sessions');

export function main(argv: string[], out: (text: string) => void): void {
  const json = argv.includes('--json');
  const tokens = argv.includes('--tokens');
  const errors = argv.includes('--errors');
  const replay = argv.includes('--replay');
  const flags = new Set(['--json', '--tokens', '--errors', '--replay']);
  const inputs = argv.filter((a) => !flags.has(a));
  const paths = inputs.length ? inputs : [defaultSessionsDir];
  if (replay) {
    void replayPaths(paths, { cwd: process.cwd() }).then((report) => {
      out(json ? JSON.stringify(report, null, 2) : `${formatReplayReport(report)}\n`);
    });
    return;
  }
  if (errors) {
    const report = errorsForPaths(paths);
    out(json ? JSON.stringify(report, null, 2) : `${formatErrorReport(report)}\n`);
    return;
  }
  if (tokens) {
    const usages = usageForPaths(paths);
    const total = aggregateUsage(usages);
    out(json ? formatUsageJson(usages, total) : `${formatUsageReport(usages, total)}\n`);
    return;
  }
  const sessions: SessionStats[] = statsForPaths(paths);
  const total = aggregate(sessions);
  out(json ? formatJson(sessions, total) : `${formatReport(sessions, total)}\n`);
}

main(process.argv.slice(2), (text) => process.stdout.write(text));
