import type { MemberHealthReportView, MemberHealthRowView } from '@feng/contracts';

export interface RegistryMember {
  readonly id: string;
  readonly name: string;
  readonly seal: string;
  readonly role: string;
  readonly tier: '主力层' | '辅助蜂群';
  readonly duty: string;
  readonly color: string;
  /**
   * 讲装没装、登没登录时用的全称：成员实际是命令行版，只写「Codex」会被当成桌面版。
   * name 拿去和派活配置认人，不改；只有这几处说明用全称。没写就用 name。
   */
  readonly cliName?: string;
  /** 命令行的命令名，讲安装时带上，如「Antigravity 命令行（agy）」。 */
  readonly command?: string;
}

/** 讲登没登录时的名字：「去登录 Codex 命令行」。 */
export function loginName(member: { readonly name: string; readonly cliName?: string }): string {
  return member.cliName ?? member.name;
}

/** 讲装没装时的全称，带命令名：「Codex 命令行（codex）」；Claude Code 这类本来就是命令行名的照写。 */
export function installName(member: Pick<RegistryMember, 'name' | 'cliName' | 'command'>): string {
  const name = member.cliName ?? member.name;
  return member.command === undefined ? name : `${name}（${member.command}）`;
}

/** 分组在界面上的叫法：内部值沿用旧名（存在派活配置里），给人看的用大白话（挑刺 2026-12-01 第 4 条）。 */
export const TIER_TITLE: Readonly<Record<RegistryMember['tier'], string>> = {
  主力层: '主力成员',
  辅助蜂群: '帮手',
};

/** 顺序是规格定下的，不随体检结果或配置顺序改变。 */
export const REGISTRY_MEMBERS: readonly RegistryMember[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    seal: 'CC',
    role: '',
    tier: '主力层',
    duty: '擅长做设计、写界面、出方案和拆解任务',
    color: 'var(--c-member-1)',
  },
  {
    id: 'codex',
    name: 'Codex',
    cliName: 'Codex 命令行',
    command: 'codex',
    seal: 'C',
    role: '',
    tier: '主力层',
    duty: '擅长查安全问题、审代码、写后台程序',
    color: 'var(--c-member-2)',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    cliName: 'Antigravity 命令行',
    command: 'agy',
    seal: 'A',
    role: '',
    tier: '主力层',
    duty: '擅长写文案、出创意和方案，也查视频、论文这类难找的资料',
    color: 'var(--c-member-3)',
  },
  {
    id: 'feng',
    name: '风',
    seal: '风',
    role: '',
    tier: '辅助蜂群',
    duty: '帮忙查资料、跑项目命令和测试',
    color: 'var(--c-member-4)',
  },
  {
    id: 'marvis',
    name: 'Marvis',
    seal: 'M',
    role: '',
    tier: '辅助蜂群',
    duty: '帮忙装卸软件、查电脑环境，在浏览器里操作网页、看图',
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

/**
 * 成员现在什么状态（走查 27：成员卡、记忆同步、可选成员列表说法统一）：
 * 正在查、体检没查到、没装、没登录、已装好（登录在这里查不了）、能干活，六种只用这一套说法。
 */
export type MemberStatus =
  'checking' | 'unchecked' | 'missing' | 'loggedOut' | 'installed' | 'ready';

export function memberStatus(
  row: MemberHealthRowView | null,
  report: MemberHealthReportView | null = null,
): MemberStatus {
  if (row === null) return report === null ? 'checking' : 'unchecked';
  if (installedState(row) === false) return 'missing';
  const login = row.checks.find((check) => check.name === 'login');
  if (login?.status === '有问题') return 'loggedOut';
  if (login?.status === '查不了' && !NO_LOGIN.test(login.detail)) return 'installed';
  return 'ready';
}

/** 讲没装的那句，成员卡、记忆同步都用它：「这台电脑上没装 Codex 命令行（codex）」。 */
export function missingText(member: Pick<RegistryMember, 'name' | 'cliName' | 'command'>): string {
  return `这台电脑上没装 ${installName(member)}`;
}

/**
 * 成员卡下面那句说明：能干活的写它擅长什么接状态，没装的只说没装。
 * report 是整份体检结果：体检已经做完、却没有这位成员那一行时，不再一直写「正在查」。
 */
export function memberDescription(
  member: RegistryMember,
  row: MemberHealthRowView | null,
  report: MemberHealthReportView | null = null,
): string {
  const status = memberStatus(row, report);
  if (status === 'checking') return '正在查能不能干活…';
  if (status === 'unchecked') return '这次体检没查到它，看不出能不能干活；重新打开风会再体检一次';
  if (status === 'missing') return `${missingText(member)}，装好后才能干活`;
  if (status === 'loggedOut') return member.duty + '；没登录，登录后才能干活';
  if (status === 'installed') {
    const login = row?.checks.find((check) => check.name === 'login');
    const hint = loginHint(login?.detail ?? '');
    return member.duty + '；已装好' + (hint === '' ? '' : '，' + hint);
  }
  return member.duty + '；能干活';
}

/** 体检登录项写明本来就不用登录（风自己、只查装没装的帮手），照旧算能干活。 */
const NO_LOGIN = /没有单独的登录|登录不查/;

/** 体检登录项的说明里，告诉人登录在哪看的那句；只是程序自述「查不了」的不照搬。 */
function loginHint(detail: string): string {
  const text = detail.trim().replace(/^没法查[：:]\s*/u, '');
  if (text === '' || text.includes('素材') || /查不了[。.]?$/u.test(text)) return '';
  return text.replace(/[。.]$/u, '');
}

/**
 * 「去登录」按钮显不显示：确实查出没登录才给（Claude Code、Codex 都一样）；
 * 登录状态这里查不了时不给，免得开关开着、又叫人去登录，两句打架（走查 27）。
 */
export function showLoginButton(member: RegistryMember, row: MemberHealthRowView | null): boolean {
  if (member.id !== 'codex' && member.id !== 'claude') return false;
  return memberStatus(row) === 'loggedOut';
}

/**
 * 写入失败只给用户后果话；原始错误由调用方 console.error 留日志。
 * 在岗开关、同时最多干几件、定时休息都走这里，所以说「设置」不说「开关」。
 */
export function dispatchSaveFailureMessage(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason);
  const upper = text.toUpperCase();
  if (upper.includes('ENOENT') || text.includes('文件不在')) {
    return '成员配置文件不见了，这次改动没存上，设置已恢复原样。';
  }
  if (upper.includes('EACCES') || upper.includes('EPERM') || text.includes('权限')) {
    return '没有权限写成员配置文件，这次改动没存上，设置已恢复原样。';
  }
  if (
    upper.includes('EEXIST') ||
    upper.includes('EBUSY') ||
    text.includes('正被别的程序占着') ||
    text.includes('正被别处写')
  ) {
    return '成员配置文件正被别的程序占着，这次改动没存上，设置已恢复原样；稍等一会儿再改一次。';
  }
  return '成员配置没写进去，这次改动没存上，设置已恢复原样；稍后再改一次。';
}

/** 「在岗」开关显示开还是关：没写就算在岗，和外壳、派活的读法一致；写了 false 才是关。 */
export function dutyOn(duty: Readonly<Record<string, boolean>> | null, memberId: string): boolean {
  return duty?.[memberId] !== false;
}

export function needsLogin(row: MemberHealthRowView | null): boolean {
  return row?.checks.some((check) => check.name === 'login' && check.status === '有问题') ?? false;
}
