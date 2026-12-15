/**
 * 项目页的数据整理：把后端回执里的清单、文件夹信息和体检结果读成界面认得的样子，
 * 再做分类筛选、搜索和几句显示文案。全是纯函数，单测直接引，不碰宿主。
 */

export type Visibility = 'open-source' | 'private';
export type Filter = 'all' | Visibility;
export type FolderStatus = 'ok' | 'missing' | 'not-folder' | 'unreadable';

export interface GateSummary {
  readonly at: number;
  readonly ok: boolean;
  readonly total: number;
  readonly scanned: number;
  readonly truncated: boolean;
  /** 文件太多或目录太深，没走完整个文件夹：这时不算通过。 */
  readonly incomplete: boolean;
}

export interface ProjectView {
  readonly id: string;
  readonly name: string;
  readonly rootPath: string;
  readonly visibility: Visibility;
  readonly memoryProject: string | null;
  readonly gateEnabled: boolean;
  readonly readonlyGuard: boolean;
  readonly note: string | null;
  readonly lastGate: GateSummary | null;
  readonly status: FolderStatus;
  readonly updatedAt: number;
}

export interface FolderInfo {
  readonly path: string;
  readonly status: FolderStatus;
  readonly suggestedName: string;
  readonly isGit: boolean;
  readonly hasReadme: boolean;
  readonly hasAgents: boolean;
  readonly memoryProject: string | null;
  readonly registeredId: string | null;
}

export interface GateIssue {
  readonly kind: string;
  readonly file: string;
  readonly line: number | null;
  readonly message: string;
}

export interface GateResult {
  readonly passed: boolean;
  readonly scanned: number;
  readonly files: number;
  readonly total: number;
  readonly truncated: boolean;
  /** 文件太多或目录太深，没走完整个文件夹：这时不算通过。 */
  readonly incomplete: boolean;
  readonly issues: readonly GateIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalStr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

const STATUSES: readonly FolderStatus[] = ['ok', 'missing', 'not-folder', 'unreadable'];

function statusOf(value: unknown): FolderStatus {
  return STATUSES.includes(value as FolderStatus) ? (value as FolderStatus) : 'unreadable';
}

function visibilityOf(value: unknown): Visibility | null {
  return value === 'open-source' || value === 'private' ? value : null;
}

export function gateSummaryOf(value: unknown): GateSummary | null {
  if (!isRecord(value) || typeof value['at'] !== 'number') return null;
  return {
    at: value['at'],
    ok: value['ok'] === true,
    total: count(value['total']),
    scanned: count(value['scanned']),
    truncated: value['truncated'] === true,
    incomplete: value['incomplete'] === true,
  };
}

export function projectOf(value: unknown): ProjectView | null {
  if (!isRecord(value)) return null;
  const id = str(value['id']);
  const name = str(value['name']);
  const rootPath = str(value['rootPath']);
  const visibility = visibilityOf(value['visibility']);
  if (id === '' || name === '' || rootPath === '' || visibility === null) return null;
  return {
    id,
    name,
    rootPath,
    visibility,
    memoryProject: optionalStr(value['memoryProject']),
    gateEnabled: value['gateEnabled'] === true,
    readonlyGuard: value['readonlyGuard'] === true,
    note: optionalStr(value['note']),
    lastGate: gateSummaryOf(value['lastGate']),
    status: statusOf(value['status']),
    updatedAt: count(value['updatedAt']),
  };
}

/** 清单按名字排（中文按拼音习惯排不了就按字符），同名按路径。 */
export function projectsOf(value: unknown): ProjectView[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(projectOf)
    .filter((item): item is ProjectView => item !== null)
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, 'zh-Hans-CN') ||
        left.rootPath.localeCompare(right.rootPath),
    );
}

export function folderInfoOf(value: unknown): FolderInfo | null {
  if (!isRecord(value)) return null;
  const path = str(value['path']);
  if (path === '') return null;
  return {
    path,
    status: statusOf(value['status']),
    suggestedName: str(value['suggestedName']),
    isGit: value['isGit'] === true,
    hasReadme: value['hasReadme'] === true,
    hasAgents: value['hasAgents'] === true,
    memoryProject: optionalStr(value['memoryProject']),
    registeredId: optionalStr(value['registeredId']),
  };
}

export function gateResultOf(value: unknown): GateResult | null {
  if (!isRecord(value) || typeof value['passed'] !== 'boolean') return null;
  const issues = Array.isArray(value['issues'])
    ? value['issues'].flatMap((item): GateIssue[] => {
        if (!isRecord(item) || str(item['file']) === '') return [];
        const line =
          typeof item['line'] === 'number' && item['line'] > 0 ? Math.floor(item['line']) : null;
        return [
          { kind: str(item['kind']), file: str(item['file']), line, message: str(item['message']) },
        ];
      })
    : [];
  return {
    passed: value['passed'],
    scanned: count(value['scanned']),
    files: count(value['files']),
    total: count(value['total']),
    truncated: value['truncated'] === true,
    incomplete: value['incomplete'] === true,
    issues,
  };
}

/** 按分类和关键字筛：关键字不分大小写，查名字、一句话说明和路径。 */
export function filterProjects(
  projects: readonly ProjectView[],
  filter: Filter,
  query: string,
): ProjectView[] {
  const needle = query.trim().toLowerCase();
  return projects.filter((item) => {
    if (filter !== 'all' && item.visibility !== filter) return false;
    if (needle === '') return true;
    return [item.name, item.note ?? '', item.rootPath].some((field) =>
      field.toLowerCase().includes(needle),
    );
  });
}

export function countsOf(projects: readonly ProjectView[]): Record<Filter, number> {
  let openSource = 0;
  for (const item of projects) if (item.visibility === 'open-source') openSource += 1;
  return { all: projects.length, 'open-source': openSource, private: projects.length - openSource };
}

export const FILTERS: readonly { readonly id: Filter; readonly label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'open-source', label: '开源' },
  { id: 'private', label: '私人' },
];

export function visibilityLabel(visibility: Visibility): string {
  return visibility === 'open-source' ? '开源' : '私人';
}

/** 文件夹不能用时项目卡上那句；能用回空串。 */
export function statusText(status: FolderStatus): string {
  switch (status) {
    case 'ok':
      return '';
    case 'missing':
      return '路径找不到';
    case 'not-folder':
      return '这个位置现在是文件，不是文件夹';
    default:
      return '文件夹读不了，可能没有权限';
  }
}

/** 项目卡上「上次体检」那一句；时间文字由调用方给（用宿主的日期格式）。 */
export function gateLine(summary: GateSummary | null, when: string): string {
  if (summary === null) return '还没做过公开体检';
  const prefix = when === '' ? '上次体检' : `上次体检（${when}）`;
  if (summary.ok) return `${prefix}：通过，查了 ${summary.scanned} 个文件`;
  if (summary.incomplete && summary.total === 0)
    return `${prefix}：没查完（文件太多或目录太深），不算通过`;
  return `${prefix}：${summary.total} 条问题` + (summary.incomplete ? '，而且没查完' : '');
}

/** 门禁怎么查的一句话：开源默认查全套，私人默认只查密钥。 */
export function gateModeText(visibility: Visibility, gateEnabled: boolean): string {
  if (!gateEnabled) return '并回前只查密钥和令牌';
  return visibility === 'open-source'
    ? '并回前查密钥、本机用户目录、私人词、聊天原话和用户数据'
    : '并回前查全套防泄露（已手动打开）';
}

/** 一条问题落在哪：文件和行号。 */
export function issueLocation(issue: GateIssue): string {
  return issue.line === null ? issue.file : `${issue.file} 第 ${issue.line} 行`;
}

/** 体检结果的标题句。 */
export function gateHeadline(result: GateResult): string {
  if (result.passed) return `通过：查了 ${result.scanned} 个文件，没发现要处理的问题`;
  // 没走完整个文件夹：没查到的地方可能正有问题，不能当通过（复审 R15）。
  if (result.incomplete && result.total === 0)
    return `没查完：文件太多或目录太深，只查了 ${result.scanned} 个文件，不算通过`;
  const shown = result.issues.length;
  return result.total > shown
    ? `有 ${result.total} 条问题，下面列出前 ${shown} 条`
    : `有 ${result.total} 条问题，逐条改完再公开`;
}

/** 登记前文件夹的情况，拼成几句短话。 */
export function folderFacts(info: FolderInfo): string[] {
  const facts = [info.isGit ? '是版本库' : '不是版本库'];
  facts.push(info.hasReadme ? '有 README.md' : '没有 README.md');
  facts.push(info.hasAgents ? '有 AGENTS.md' : '没有 AGENTS.md');
  if (info.memoryProject !== null) facts.push(`记忆仓库里有同名资料「${info.memoryProject}」`);
  return facts;
}
