/** 体检卡的前端状态机与视图模型：后端给什么就显示什么，级别、用时和进度都不在前端推算。 */
import { clock, elapsed } from '../../host/kit/format';
import { createStore, type StoreApi } from '../../host/kit/store';

import type {
  HealthCheckItem,
  HealthLevel,
  HealthProgressView,
  HealthReportView,
  HealthRowView,
  HealthStatusText,
  HealthUiState,
} from '../../host/contracts/health';

export const EMPTY_HEALTH_STATE: HealthUiState = {
  phase: 'idle',
  report: null,
  progress: null,
  error: '',
};

type Dict = Record<string, unknown>;

function recordOf(value: unknown): Dict | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Dict)
    : null;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function statusOf(value: unknown): HealthStatusText | null {
  return value === '正常' || value === '有问题' || value === '查不了' ? value : null;
}

function levelOfValue(value: unknown): HealthLevel {
  return value === 'required' || value === 'optional' ? value : 'suggested';
}

function checkOf(value: unknown): HealthCheckItem | null {
  const record = recordOf(value);
  if (record === null) return null;
  const name = record['name'];
  if (name !== 'installed' && name !== 'version' && name !== 'login' && name !== 'quota') {
    return null;
  }
  const status = statusOf(record['status']);
  if (status === null) return null;
  return {
    name,
    status,
    detail: textOf(record['detail']),
    fix: nullableText(record['fix']),
    executablePath: nullableText(record['executablePath']),
    version: nullableText(record['version']),
  };
}

function rowOf(value: unknown): HealthRowView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const id = textOf(record['id']);
  const status = statusOf(record['status']);
  if (id === '' || status === null) return null;
  const label = textOf(record['label']) || id;
  const checks = Array.isArray(record['checks'])
    ? record['checks'].map(checkOf).filter((check): check is HealthCheckItem => check !== null)
    : [];
  return {
    id,
    label,
    level: levelOfValue(record['level']),
    status,
    line: textOf(record['line']) || label + '：' + status,
    fix: nullableText(record['fix']),
    checks,
  };
}

function reportOf(value: unknown): HealthReportView | null {
  const record = recordOf(value);
  if (record === null || !Array.isArray(record['rows'])) return null;
  const checkedAt =
    typeof record['checkedAt'] === 'number' && Number.isFinite(record['checkedAt'])
      ? record['checkedAt']
      : 0;
  const durationMs =
    typeof record['durationMs'] === 'number' &&
    Number.isFinite(record['durationMs']) &&
    record['durationMs'] >= 0
      ? record['durationMs']
      : 0;
  const rows = record['rows'].map(rowOf).filter((row): row is HealthRowView => row !== null);
  const skipped = Array.isArray(record['skipped'])
    ? record['skipped']
        .map((entry) => {
          const item = recordOf(entry);
          return item === null ? null : { id: textOf(item['id']), label: textOf(item['label']) };
        })
        .filter((entry): entry is { id: string; label: string } => entry !== null)
    : [];
  return { checkedAt, durationMs, rows, skipped };
}

function progressOf(value: unknown): HealthProgressView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const done = record['done'];
  const total = record['total'];
  const row = rowOf(record['row']);
  if (
    typeof done !== 'number' ||
    !Number.isInteger(done) ||
    done < 0 ||
    typeof total !== 'number' ||
    !Number.isInteger(total) ||
    total <= 0 ||
    row === null
  ) {
    return null;
  }
  return { done, total, row };
}

export function createHealthStore(): StoreApi<HealthUiState> {
  return createStore<HealthUiState>(() => EMPTY_HEALTH_STATE);
}

export function beginCheck(state: HealthUiState): HealthUiState {
  return { ...state, phase: 'checking', report: null, progress: null, error: '' };
}

export function acceptProgress(state: HealthUiState, progress: unknown): HealthUiState {
  const parsed = progressOf(progress);
  return parsed === null ? state : { ...state, phase: 'checking', progress: parsed, error: '' };
}

export function acceptReport(state: HealthUiState, report: unknown): HealthUiState {
  // 壳在体检插件卸下时发空报告：旧结论作废，回到还没查，不算读不懂
  if (report === null) return { ...state, phase: 'idle', report: null, progress: null, error: '' };
  const parsed = reportOf(report);
  if (parsed === null) {
    return { ...state, phase: 'failed', report: null, progress: null, error: '体检报告读不懂' };
  }
  return { ...state, phase: 'ready', report: parsed, progress: null, error: '' };
}

export function failCheck(state: HealthUiState, reason: string): HealthUiState {
  return {
    ...state,
    phase: 'failed',
    report: null,
    progress: null,
    error: reason,
  };
}

export type HealthTone = 'ok' | 'warn' | 'bad' | 'unknown';

export function toneOf(row: HealthRowView): HealthTone {
  // 规格 L71 四态：正常勾；有问题且必需用叉；其余有问题用叹号；查不了用横线。
  if (row.status === '正常') return 'ok';
  if (row.status === '查不了') return 'unknown';
  // 可选成员只是没装：不是故障，用中性横线，不挂黄色叹号（挑刺第二轮第 16 条）
  if (onlyNotInstalled(row)) return 'unknown';
  return row.level === 'required' ? 'bad' : 'warn';
}

export function levelOf(row: HealthRowView): HealthLevel {
  return row.level;
}

function levelRank(level: HealthLevel): number {
  return level === 'required' ? 0 : level === 'suggested' ? 1 : 2;
}

function needsWork(row: HealthRowView): number {
  return row.status === '正常' ? 1 : 0;
}

export function sortRows(rows: readonly HealthRowView[]): readonly HealthRowView[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (left, right) =>
        levelRank(left.row.level) - levelRank(right.row.level) ||
        needsWork(left.row) - needsWork(right.row) ||
        left.index - right.index,
    )
    .map((entry) => entry.row);
}

/** 每行本身就是带主语的一句后果话（「Codex 装了，但还没登录…」），汇总直接引它。 */
function consequenceOf(row: HealthRowView): string {
  return row.line.trim().replace(/。$/u, '');
}

/** 这一行有问题只是因为没装：可选的成员没装不算要处理，到设置里当「可添加」看（挑刺 2026-12-01 第 8 条）。 */
export function onlyNotInstalled(row: HealthRowView): boolean {
  const failing = row.checks.filter((item) => item.status === '有问题');
  return (
    row.level !== 'required' &&
    failing.length > 0 &&
    failing.every((item) => item.name === 'installed')
  );
}

export function summaryLine(report: HealthReportView): string {
  const failed = report.rows.filter((row) => row.status === '有问题');
  const missing = failed.filter(onlyNotInstalled).length;
  const problems = failed.filter((row) => !onlyNotInstalled(row));
  if (problems.length === 0) {
    return missing === 0
      ? '都正常，可以干活'
      : '都正常，可以干活；还有 ' + String(missing) + ' 位成员没装，想用时再装';
  }
  const optional = problems.filter((row) => row.level !== 'required');
  // 最要紧那项：必需的坏了先说它，没有再说建议、可选里排最前的
  const source = sortRows(problems)[0];
  const consequence = source === undefined ? '有检查项需要处理' : consequenceOf(source);
  if (optional.length === 0) return problems.length + ' 项要处理：' + consequence;
  return problems.length + ' 项要处理，其中 ' + optional.length + ' 项不处理也能用：' + consequence;
}

/** 正在查时不能再点「重新检查」：再点会清掉已查到的进度、再发一遍体检。 */
export function canRecheck(state: HealthUiState): boolean {
  return state.phase !== 'checking';
}

export function headMeta(state: HealthUiState): string {
  if (state.phase === 'checking') {
    return state.progress === null
      ? '正在查…'
      : '正在查 ' + state.progress.done + '/' + state.progress.total;
  }
  if (state.phase === 'failed') return '没能做完体检';
  if (state.report === null) return '还没体检';
  return (
    state.report.rows.length +
    ' 项 · ' +
    clock(state.report.checkedAt) +
    ' 查完 · 用时 ' +
    elapsed(state.report.durationMs)
  );
}

/** 体检没做完那句：有原因写原因，没有写「没拿到原因」；原因自带的句号去掉，后面好接下一步。 */
export function failedText(error: string): string {
  const reason = error.trim().replace(/[。.]+$/u, '');
  return '没能做完体检：' + (reason === '' ? '没拿到原因' : reason);
}

/** 只给点了真能做成的事：能从这里拉起登录的只有 Claude Code 和 Codex，别家没登录只给重新检查。 */
export function nextAction(
  row: HealthRowView,
): { label: string; kind: 'login' | 'install' | 'path' | 'retry' } | null {
  const login = row.checks.find((check) => check.name === 'login');
  if (login?.status === '有问题') {
    return row.id === 'claude' || row.id === 'codex'
      ? { label: '去登录', kind: 'login' }
      : { label: '重新检查', kind: 'retry' };
  }
  const installed = row.checks.find((check) => check.name === 'installed');
  if (installed?.status === '有问题') {
    return row.id === 'data-dir'
      ? { label: '换个数据目录', kind: 'path' }
      : { label: '看怎么装', kind: 'install' };
  }
  if (row.fix !== null) return { label: '重新检查', kind: 'retry' };
  return null;
}
