import type { MemberHealthReportView, MemberHealthRowView } from '@feng/contracts';

export interface RegistryMember {
  readonly id: string;
  readonly name: string;
  readonly seal: string;
  readonly role: string;
  readonly tier: '主力层' | '辅助蜂群';
  readonly duty: string;
  readonly color: string;
}

/** 顺序是规格定下的，不随体检结果或配置顺序改变。 */
export const REGISTRY_MEMBERS: readonly RegistryMember[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    seal: '主',
    role: '',
    tier: '主力层',
    duty: '管审美、创意、前端代码、方案规划和任务调度',
    color: 'var(--c-member-1)',
  },
  {
    id: 'codex',
    name: 'Codex',
    seal: 'C',
    role: '',
    tier: '主力层',
    duty: '管安全、审计和后端',
    color: 'var(--c-member-2)',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    seal: 'A',
    role: '',
    tier: '主力层',
    duty: '管文案，也做创意、方案规划和调研',
    color: 'var(--c-member-3)',
  },
  {
    id: 'feng',
    name: '风',
    seal: '风',
    role: '管家',
    tier: '辅助蜂群',
    duty: '打下手：调研、上网查资料、跑项目命令和测试',
    color: 'var(--c-member-4)',
  },
  {
    id: 'marvis',
    name: 'Marvis',
    seal: 'M',
    role: '',
    tier: '辅助蜂群',
    duty: '打下手：电脑系统环境、真实浏览器里的网页操作、看图',
    color: 'var(--c-member-5)',
  },
];

export function healthRowOf(
  report: MemberHealthReportView | null,
  member: RegistryMember,
): MemberHealthRowView | null {
  return report?.rows.find((row) => row.id === member.id) ?? null;
}

export function installedState(row: MemberHealthRowView | null): boolean | null {
  if (row === null) return null;
  const installed = row.checks.find((check) => check.name === 'installed');
  if (installed === undefined) return null;
  return installed.status === '正常';
}

export function memberDescription(member: RegistryMember, row: MemberHealthRowView | null): string {
  // 条款里 Antigravity 被群聊调度即禁止：不管体检没出还是没装，都永久这一句。
  if (member.id === 'antigravity') {
    return '这一期还没接进来，暂时派不了活';
  }
  if (row === null) {
    return '正在查能不能干活…';
  }
  if (installedState(row) === false) return '这台电脑上还没装，装完就能一起派活';
  const login = row.checks.find((check) => check.name === 'login');
  if (login?.status === '有问题') return member.duty + '；没登录时派不了活';
  return member.duty + '；现在能干活';
}

/** 写入失败只给用户后果话；原始错误由调用方 console.error 留日志。 */
export function dispatchSaveFailureMessage(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason);
  const upper = text.toUpperCase();
  if (upper.includes('ENOENT') || text.includes('文件不在')) {
    return '派活配置文件不见了，开关回到了原来的样子。';
  }
  if (upper.includes('EACCES') || upper.includes('EPERM') || text.includes('权限')) {
    return '没有权限写派活配置文件，开关回到了原来的样子。';
  }
  if (
    upper.includes('EEXIST') ||
    upper.includes('EBUSY') ||
    text.includes('正被别的程序占着') ||
    text.includes('正被别处写')
  ) {
    return '派活配置文件正被别的程序占着，开关回到了原来的样子。';
  }
  return '派活配置没写进去，开关回到了原来的样子。';
}

export function needsLogin(row: MemberHealthRowView | null): boolean {
  return row?.checks.some((check) => check.name === 'login' && check.status === '有问题') ?? false;
}
