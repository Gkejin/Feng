/**
 * 清理帮手对话的汇总和归拢（参考包「清理帮手对话」第 2 节）：按程序各一行写条数和大小，
 * 清完按程序说清能不能还原，留下的按原因数条数，不逐条列。只认派活时风、Antigravity、Marvis 开的对话。
 */

/** 汇总和「按条挑」里程序的先后，也是认得的三家。 */
const CLI_ORDER = ['风', 'antigravity', 'marvis'] as const;
type CliKey = (typeof CLI_ORDER)[number];

const CLI_LABEL: Readonly<Record<CliKey, string>> = {
  风: '风',
  antigravity: 'Antigravity',
  marvis: 'Marvis',
};

/** 脚本给的 cli 统一成小写、去空白：「Antigravity」「marvis」都认。 */
function keyOf(cli: string): string {
  return cli.trim().toLowerCase();
}

export function isExecutionCli(cli: string): boolean {
  return (CLI_ORDER as readonly string[]).includes(keyOf(cli));
}

/** 界面上的程序名；认不得的照原样。 */
export function cliLabel(cli: string): string {
  const key = keyOf(cli);
  return isExecutionCli(key) ? CLI_LABEL[key as CliKey] : cli;
}

/** 脚本列表里能清的那种：状态写着「可清理」；在跑、在用、读不到的都不算。 */
const CLEANABLE = '可清理';

interface SessionLike {
  readonly cli: string;
  readonly bytes: number;
  readonly status: string;
}

export interface SummaryRow {
  readonly cli: CliKey;
  readonly label: string;
  readonly count: number;
  readonly bytes: number;
  /** 这一家里状态是「可清理」的条数。 */
  readonly cleanable: number;
}

/** 按风、Antigravity、Marvis 的顺序各一行，只列有对话的。 */
export function summarize(sessions: readonly SessionLike[]): readonly SummaryRow[] {
  return CLI_ORDER.flatMap((cli) => {
    const mine = sessions.filter((row) => keyOf(row.cli) === cli);
    if (mine.length === 0) return [];
    return [
      {
        cli,
        label: CLI_LABEL[cli],
        count: mine.length,
        bytes: mine.reduce((sum, row) => sum + (Number.isFinite(row.bytes) ? row.bytes : 0), 0),
        cleanable: mine.filter((row) => row.status === CLEANABLE).length,
      },
    ];
  });
}

/** 「全部删除（N 条）」的 N：三家可清理的加起来。 */
export function cleanableCount(sessions: readonly SessionLike[]): number {
  return summarize(sessions).reduce((sum, row) => sum + row.cleanable, 0);
}

/** 汇总那行「全部删除」带的会话号：这一家状态是「可清理」的，Claude 和别家的一个不带。 */
export function cleanableIdsOf(
  sessions: readonly (SessionLike & { readonly id: string })[],
  cli: string,
): readonly string[] {
  const key = keyOf(cli);
  if (!isExecutionCli(key)) return [];
  return sessions
    .filter((row) => keyOf(row.cli) === key && row.status === CLEANABLE)
    .map((row) => row.id);
}

/** 大小：不到 1 MB 写 KB，100 MB 以上写整数，1024 MB 起写 GB。 */
function sizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  if (mb >= 100) return Math.round(mb) + ' MB';
  if (mb >= 1) return mb.toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

/** 汇总那行「1690 条 · 411 MB」；读不到大小（0）只写条数。 */
export function summaryText(row: { readonly count: number; readonly bytes: number }): string {
  const count = `${String(row.count)} 条`;
  return Number.isFinite(row.bytes) && row.bytes > 0 ? `${count} · ${sizeText(row.bytes)}` : count;
}

/** 清完那一行：风的进回收站能还原，另两家由它们自己删、不能还原；只写实际清到的。 */
export function cleanedText(deleted: readonly { readonly cli: string }[]): string {
  const keys = new Set(deleted.map((row) => keyOf(row.cli)));
  const parts: string[] = [];
  if (keys.has('风')) parts.push('风的进了回收站，能从那里还原');
  const own = (['antigravity', 'marvis'] as const).filter((key) => keys.has(key));
  if (own.length > 0) {
    const names = own.map((key) => CLI_LABEL[key]).join(' 和 ');
    parts.push(`${names} 的由${own.length > 1 ? '它们' : '它'}自己删，不能还原`);
  }
  const head = `清掉了 ${String(deleted.length)} 条`;
  return parts.length === 0 ? head : `${head}：${parts.join('；')}`;
}

export interface KeptGroup {
  readonly reason: string;
  readonly count: number;
}

/** 留下的按原因数条数：只算三家的，先出现的原因排前面；没写原因的归「没说原因」。 */
export function groupKept(
  kept: readonly { readonly cli: string; readonly reason: string }[],
): readonly KeptGroup[] {
  const counts = new Map<string, number>();
  for (const item of kept) {
    if (!isExecutionCli(item.cli)) continue;
    const reason = item.reason.trim() === '' ? '没说原因' : item.reason.trim();
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => ({ reason, count }));
}

/** 「留下 4 条：在跑 2 条、待派队列里还要接着用 1 条」；没有留下的回空串。 */
export function keptText(groups: readonly KeptGroup[]): string {
  if (groups.length === 0) return '';
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  const parts = groups.map((group) => `${group.reason} ${String(group.count)} 条`);
  return `留下 ${String(total)} 条：${parts.join('、')}`;
}
