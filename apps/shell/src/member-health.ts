import type {
  MemberHealthCheckView,
  MemberHealthReportView,
  MemberHealthRowView,
} from '@feng/contracts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function checkView(value: unknown): MemberHealthCheckView | null {
  if (!isRecord(value)) return null;
  const status = text(value['status']);
  if (status !== '正常' && status !== '有问题' && status !== '查不了') return null;
  return {
    name: text(value['name']),
    status,
    detail: text(value['detail']),
    fix: nullableText(value['fix']),
    executablePath: nullableText(value['executablePath']),
    version: nullableText(value['version']),
  };
}

function rowView(value: unknown): MemberHealthRowView | null {
  if (!isRecord(value)) return null;
  const status = text(value['status']);
  if (status !== '正常' && status !== '有问题' && status !== '查不了') return null;
  const checks = Array.isArray(value['checks'])
    ? value['checks']
        .map(checkView)
        .filter((check): check is MemberHealthCheckView => check !== null)
    : [];
  return {
    id: text(value['id']),
    label: text(value['label']),
    status,
    line: text(value['line']),
    fix: nullableText(value['fix']),
    checks,
  };
}

/** 同一时刻只跑一次体检；首启流程与启动补跑共用同一份在跑 Promise。 */
export function createHealthCheckRunner<Result>(
  run: () => Promise<Result>,
  onStart?: () => void,
): () => Promise<Result> {
  let inFlight: Promise<Result> | null = null;
  return () => {
    if (inFlight !== null) return inFlight;
    onStart?.();
    const started = run();
    inFlight = started.finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

/** 体检插件一卸载，旧结论就不再可信；热重载、崩溃退出、基座关闭都要清。 */
export function shouldClearHealthOnUnload(reason: string): boolean {
  void reason;
  return true;
}

/** 体检报告只从已校验的插件事件进内存缓存；坏字段不替成员猜结论。 */
export function parseMemberHealthReport(value: unknown): MemberHealthReportView | null {
  if (!isRecord(value) || !Array.isArray(value['rows'])) return null;
  const rows = value['rows'].map(rowView).filter((row): row is MemberHealthRowView => row !== null);
  const checkedAt = value['checkedAt'];
  if (typeof checkedAt !== 'number' || !Number.isFinite(checkedAt)) return null;
  return { checkedAt, rows };
}
