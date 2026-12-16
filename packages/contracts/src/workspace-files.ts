/**
 * 右栏「文件」「审阅」看会话工作区（走查第 31 条）：界面经外壳发 projects/command 的四条命令，
 * 「项目」插件后端只读地列目录、读文件、跑 git 看改动，回执走 projects/files（按 requestId 认领）。
 * 回执不走 projects/state：基座把每个插件最近一条 /state 都攒着随 MCP 回包带出去，文件内容不该进那里。
 * 命令名、上限、错误说法只在这里定，后端、外壳白名单和界面都引这一份。
 * 契约包也给界面和沙箱 preload 用，这里只写纯字符串运算，不引 Node 内置模块。
 */

/** 回执事件：后端只往这里发，界面按 requestId 认领。 */
export const PROJECTS_FILES_EVENT = 'projects/files';

/** 四条命令：列一层目录、读一个文件、列改动、看一个文件的差异。 */
export const WORKSPACE_FILES_OP = Object.freeze({
  list: 'projects.files.list',
  read: 'projects.files.read',
  changes: 'projects.files.changes',
  diff: 'projects.files.diff',
} as const);

export type WorkspaceFilesOp = (typeof WORKSPACE_FILES_OP)[keyof typeof WORKSPACE_FILES_OP];

export const WORKSPACE_FILES_OPS: readonly WorkspaceFilesOp[] = Object.freeze(
  Object.values(WORKSPACE_FILES_OP),
);

export function isWorkspaceFilesOp(value: unknown): value is WorkspaceFilesOp {
  return typeof value === 'string' && (WORKSPACE_FILES_OPS as readonly string[]).includes(value);
}

/** 一层目录最多回多少项；再多回「还有 N 项」。 */
export const WORKSPACE_LIST_LIMIT = 500;
/** 一层目录最多认多少项的类型：大到这个数的目录，排序只在这些里排，其余只计数。 */
export const WORKSPACE_LIST_SCAN_LIMIT = 5000;
/** 文本预览最多给多少字节；超了截断并说明只显示前多少。 */
export const WORKSPACE_TEXT_PREVIEW_BYTES = 256 * 1024;
/** 读文件的上限：插件的只读文件口子不能只读开头，比这还大的文本不预览。 */
export const WORKSPACE_READ_CEILING_BYTES = 16 * 1024 * 1024;
/** 图片按数据地址回，最大这么多；再大只回类型和大小。 */
export const WORKSPACE_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;
/** 一个文件的差异最多回多少字节。 */
export const WORKSPACE_DIFF_LIMIT_BYTES = 512 * 1024;
/** 一次最多列多少个改动的文件。 */
export const WORKSPACE_CHANGES_LIMIT = 500;

/** 不进树的名字：版本库自己的目录。 */
export const WORKSPACE_HIDDEN_NAMES: readonly string[] = Object.freeze(['.git']);

/** 一般很大、多半不用看的目录：树里灰着、默认收着，点开才一层层读。 */
export const WORKSPACE_HEAVY_DIRS: readonly string[] = Object.freeze([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pnpm-store',
  '.next',
  '.turbo',
  '.cache',
  'dist',
  'build',
  'target',
  'coverage',
]);

export type WorkspaceEntryKind = 'dir' | 'file' | 'link';

export interface WorkspaceEntry {
  readonly name: string;
  /** 相对工作区根的路径，用 / 分隔。 */
  readonly path: string;
  readonly kind: WorkspaceEntryKind;
  /** 文件的字节数；目录和链接没有。 */
  readonly size?: number;
  /** 被 .gitignore 忽略。 */
  readonly ignored: boolean;
  /** 依赖、构建这类大目录。 */
  readonly heavy: boolean;
}

/** 审阅的两种 git 范围；「上一轮」由界面从时间线和工作副本记录里算，不走后端。 */
export type WorkspaceReviewScope = 'uncommitted' | 'branch';
export const WORKSPACE_REVIEW_SCOPES: readonly WorkspaceReviewScope[] = Object.freeze([
  'uncommitted',
  'branch',
]);

export type WorkspaceChangeStatus =
  'added' | 'modified' | 'deleted' | 'untracked' | 'conflicted' | 'typechange';

export const WORKSPACE_CHANGE_STATUS_TEXT: Readonly<Record<WorkspaceChangeStatus, string>> =
  Object.freeze({
    added: '新加',
    modified: '改过',
    deleted: '删了',
    untracked: '新文件',
    conflicted: '有冲突',
    typechange: '换了类型',
  });

export interface WorkspaceChange {
  readonly path: string;
  readonly status: WorkspaceChangeStatus;
  /** 加了几行、删了几行；二进制或算不出来是 null。 */
  readonly added: number | null;
  readonly removed: number | null;
  readonly binary: boolean;
}

export type WorkspaceFilesErrorCode =
  | 'no-session'
  | 'no-workspace'
  | 'bad-path'
  | 'outside'
  | 'missing'
  | 'not-dir'
  | 'not-file'
  | 'unreadable'
  | 'not-git'
  | 'bad-branch'
  | 'git-failed';

/** 出错时给人看的话：后端只回编号和这里的话，不回英文异常和本机路径。 */
export const WORKSPACE_FILES_ERROR_TEXT: Readonly<Record<WorkspaceFilesErrorCode, string>> =
  Object.freeze({
    'no-session': '找不到这段对话',
    'no-workspace': '这段对话没有选工作区',
    'bad-path': '路径不对：只能看工作区里面的文件',
    outside: '这个位置在工作区外面（链接指到了别处），不给看',
    missing: '找不到这个文件或文件夹，可能被移走或删了',
    'not-dir': '这是一个文件，不是文件夹',
    'not-file': '这不是普通文件',
    unreadable: '读不了，可能没有权限或被别的程序占着',
    'not-git': '这个工作区不是 git 仓库',
    'bad-branch': '没有这个分支',
    'git-failed': 'git 没跑成，稍后再试',
  });

export type WorkspacePreview =
  | {
      readonly kind: 'text';
      readonly text: string;
      /** 只给了前 limit 字节。 */
      readonly truncated: boolean;
      readonly limit: number;
    }
  | { readonly kind: 'image'; readonly mime: string; readonly dataUrl: string }
  | { readonly kind: 'binary'; readonly mime: string }
  | { readonly kind: 'too-large'; readonly limit: number };

export interface WorkspaceListResult {
  readonly root: number;
  readonly path: string;
  readonly entries: readonly WorkspaceEntry[];
  /** 这一层一共几项（隐藏的不算）。 */
  readonly total: number;
  /** 没回的还有几项。 */
  readonly more: number;
}

export interface WorkspaceReadResult {
  readonly root: number;
  readonly path: string;
  readonly size: number;
  readonly preview: WorkspacePreview;
}

export interface WorkspaceChangesResult {
  readonly root: number;
  readonly scope: WorkspaceReviewScope;
  /** 工作区在不在 git 仓库里；不在时下面都是空的。 */
  readonly git: boolean;
  /** 当前分支；分离头指针时是空串。 */
  readonly branch: string;
  readonly branches: readonly string[];
  /** 相对哪个分支比（branch 范围才有）。 */
  readonly base: string;
  readonly changes: readonly WorkspaceChange[];
  readonly more: number;
}

export interface WorkspaceDiffResult {
  readonly root: number;
  readonly scope: WorkspaceReviewScope;
  readonly path: string;
  readonly base: string;
  /** 统一格式（unified）的差异原文，从第一个 @@ 起。 */
  readonly diff: string;
  readonly truncated: boolean;
  readonly binary: boolean;
}

export type WorkspaceFilesReply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: WorkspaceFilesErrorCode | ''; readonly error: string };

/** 认不出的回执、超时时界面说的话。 */
export const WORKSPACE_FILES_UNKNOWN_TEXT = '没读出来，再试一次；一直这样就重启风';

/**
 * 工作区里的相对路径：统一成 /，去掉首尾分隔符和「.」段。
 * 绝对路径、盘符、带 .. 的、带控制字符或 Windows 不认的字符一律回 null（不折叠 ..，直接拒）。
 * 空串表示工作区根。
 */
export function workspaceRelativePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > 4096) return null;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return null;
  }
  const unified = value.replaceAll('\\', '/');
  if (unified.startsWith('/') || /^[A-Za-z]:/u.test(unified)) return null;
  const parts: string[] = [];
  for (const part of unified.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' || /[<>:"|?*]/u.test(part)) return null;
    parts.push(part);
  }
  return parts.join('/');
}

/** 工作区根接上相对路径，得到本机完整位置：盘符或 \\ 开头的按 Windows 写法用反斜杠。 */
export function joinWorkspacePath(root: string, relative: string): string {
  const windows = /^[A-Za-z]:/u.test(root) || root.startsWith('\\\\');
  const separator = windows ? '\\' : '/';
  const base = (windows ? root.replaceAll('/', separator) : root).replace(/[\\/]+$/u, '');
  if (relative === '') return base === '' ? separator : base;
  return `${base}${separator}${relative.split('/').join(separator)}`;
}

/** 文件名的扩展名（小写，不带点）；没有回空串。 */
export function workspaceExtension(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

const IMAGE_MIME: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  avif: 'image/avif',
});

/** 按扩展名认的图片类型；不是图片回空串。 */
export function workspaceImageMime(name: string): string {
  return IMAGE_MIME[workspaceExtension(name)] ?? '';
}

// ---- 界面收回执：按外部数据收，逐字段兜底 ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function lines(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

const ERROR_CODES = Object.keys(WORKSPACE_FILES_ERROR_TEXT) as WorkspaceFilesErrorCode[];

function entryOf(value: unknown): WorkspaceEntry | null {
  if (!isRecord(value)) return null;
  const name = str(value['name']);
  const path = workspaceRelativePath(value['path']);
  const kind = value['kind'];
  if (name === '' || path === null || path === '') return null;
  if (kind !== 'dir' && kind !== 'file' && kind !== 'link') return null;
  const size = lines(value['size']);
  return {
    name,
    path,
    kind,
    ...(size === null ? {} : { size }),
    ignored: value['ignored'] === true,
    heavy: value['heavy'] === true,
  };
}

const CHANGE_STATUSES = Object.keys(WORKSPACE_CHANGE_STATUS_TEXT) as WorkspaceChangeStatus[];

function changeOf(value: unknown): WorkspaceChange | null {
  if (!isRecord(value)) return null;
  const path = workspaceRelativePath(value['path']);
  const status = value['status'];
  if (path === null || path === '') return null;
  if (!CHANGE_STATUSES.includes(status as WorkspaceChangeStatus)) return null;
  return {
    path,
    status: status as WorkspaceChangeStatus,
    added: lines(value['added']),
    removed: lines(value['removed']),
    binary: value['binary'] === true,
  };
}

function previewOf(value: unknown): WorkspacePreview {
  if (!isRecord(value)) return { kind: 'binary', mime: '' };
  const kind = value['kind'];
  if (kind === 'text') {
    return {
      kind: 'text',
      text: str(value['text']),
      truncated: value['truncated'] === true,
      limit: count(value['limit']) || WORKSPACE_TEXT_PREVIEW_BYTES,
    };
  }
  if (kind === 'image') {
    const dataUrl = str(value['dataUrl']);
    // 只认图片的数据地址：别的地址（网址、脚本）一律不画。
    if (/^data:image\/[a-z0-9.+-]+;base64,/u.test(dataUrl)) {
      return { kind: 'image', mime: str(value['mime']), dataUrl };
    }
    return { kind: 'binary', mime: str(value['mime']) };
  }
  if (kind === 'too-large') {
    return { kind: 'too-large', limit: count(value['limit']) || WORKSPACE_READ_CEILING_BYTES };
  }
  return { kind: 'binary', mime: str(value['mime']) };
}

function filled<T>(items: readonly (T | null)[]): T[] {
  return items.filter((item): item is T => item !== null);
}

function stateOf(event: unknown): Record<string, unknown> | null {
  if (!isRecord(event)) return null;
  if (event['type'] !== undefined && event['type'] !== PROJECTS_FILES_EVENT) return null;
  return isRecord(event['state']) ? event['state'] : event;
}

/**
 * 从 projects/files 事件认出某个 requestId 的回执；不是这一条回 null。
 * 回执里坏掉的条目只丢那一条，不让整块面板画不出来。
 */
export function parseWorkspaceFilesReply(
  event: unknown,
  requestId: string,
): WorkspaceFilesReply<Record<string, unknown>> | null {
  const state = stateOf(event);
  if (state === null || requestId === '' || state['requestId'] !== requestId) return null;
  if (state['ok'] === true) return { ok: true, value: state };
  const code = ERROR_CODES.includes(state['code'] as WorkspaceFilesErrorCode)
    ? (state['code'] as WorkspaceFilesErrorCode)
    : '';
  const error = str(state['error']);
  return {
    ok: false,
    code,
    error:
      error !== ''
        ? error
        : code !== ''
          ? WORKSPACE_FILES_ERROR_TEXT[code]
          : WORKSPACE_FILES_UNKNOWN_TEXT,
  };
}

export function workspaceListOf(value: Record<string, unknown>): WorkspaceListResult {
  const entries = filled(Array.isArray(value['entries']) ? value['entries'].map(entryOf) : []);
  return {
    root: count(value['root']),
    path: workspaceRelativePath(value['path']) ?? '',
    entries,
    total: Math.max(count(value['total']), entries.length),
    more: count(value['more']),
  };
}

export function workspaceReadOf(value: Record<string, unknown>): WorkspaceReadResult {
  return {
    root: count(value['root']),
    path: workspaceRelativePath(value['path']) ?? '',
    size: count(value['size']),
    preview: previewOf(value['preview']),
  };
}

function scopeOf(value: unknown): WorkspaceReviewScope {
  return value === 'branch' ? 'branch' : 'uncommitted';
}

export function workspaceChangesOf(value: Record<string, unknown>): WorkspaceChangesResult {
  return {
    root: count(value['root']),
    scope: scopeOf(value['scope']),
    git: value['git'] === true,
    branch: str(value['branch']),
    branches: Array.isArray(value['branches'])
      ? value['branches'].filter((item): item is string => typeof item === 'string' && item !== '')
      : [],
    base: str(value['base']),
    changes: filled(Array.isArray(value['changes']) ? value['changes'].map(changeOf) : []),
    more: count(value['more']),
  };
}

export function workspaceDiffOf(value: Record<string, unknown>): WorkspaceDiffResult {
  return {
    root: count(value['root']),
    scope: scopeOf(value['scope']),
    path: workspaceRelativePath(value['path']) ?? '',
    base: str(value['base']),
    diff: str(value['diff']),
    truncated: value['truncated'] === true,
    binary: value['binary'] === true,
  };
}
