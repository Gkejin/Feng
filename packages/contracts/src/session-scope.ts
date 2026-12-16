/**
 * 会话的权限档和工作区（走查 19、20、28、79 的后端部分）。
 *
 * - 权限档三档：仅可查看、工作区内修改、完全权限。每个会话可以单独定档，没定就跟设置里的默认档；
 *   默认档存在设置「安全」组的 `security.defaultPermissionTier`。
 * - 工作区：会话绑定一个或几个本机文件夹，成员只在里面读写；碰到工作区外的路径要你放行。
 *   没绑工作区的普通对话不被文件夹锁住，只按档位判。
 * - 判定是纯函数，驱动收到成员的权限请求时调用；不碰文件系统，不解析符号链接（那层由外壳的路径白名单管）。
 *
 * 字段依据 docs/调研/工作区与权限/结论与推荐.md：工作区外读写都要问；不管哪一档，
 * 碰 .git、.ssh、.env 和删文件都要出卡。
 */

/** 三档：只看、工作区内改、完全放开。顺序就是界面上从严到松的顺序。 */
export const PERMISSION_TIERS = ['read-only', 'workspace-write', 'full'] as const;
export type PermissionTier = (typeof PERMISSION_TIERS)[number];

/** 界面上的名字，一处定义；输入框旁的档位选择和设置页下拉都用它。 */
export const PERMISSION_TIER_LABELS: Readonly<Record<PermissionTier, string>> = Object.freeze({
  'read-only': '仅可查看',
  'workspace-write': '工作区内修改',
  full: '完全权限',
});

/** 悬停说明：每档一句，写清成员能做什么。 */
export const PERMISSION_TIER_DESCRIPTIONS: Readonly<Record<PermissionTier, string>> = Object.freeze(
  {
    'read-only': '成员只读文件、搜索和查资料；改文件、跑命令一件件给你批',
    'workspace-write': '工作区里的文件直接改；工作区外的读写、跑命令和删文件先问你',
    full: '成员什么都不问直接做；碰 .git、.ssh、.env 和删文件仍先问你',
  },
);

/** 设置里的全局默认档。 */
export const DEFAULT_PERMISSION_TIER_SETTING_KEY = 'security.defaultPermissionTier';
/**
 * 默认「工作区内修改」：没绑工作区的会话照旧每件都问（和升级前一样），
 * 绑了工作区才放行工作区里的改动。
 */
export const DEFAULT_PERMISSION_TIER: PermissionTier = 'workspace-write';

/** 一个会话最多绑几个工作区文件夹。 */
export const MAX_SESSION_WORKSPACES = 8;

export function isPermissionTier(value: unknown): value is PermissionTier {
  return typeof value === 'string' && (PERMISSION_TIERS as readonly string[]).includes(value);
}

/** 认不出的档（含空串、旧数据没有这一项）按 fallback；fallback 也认不出时用默认档。 */
export function normalizePermissionTier(value: unknown, fallback?: unknown): PermissionTier {
  if (isPermissionTier(value)) return value;
  if (isPermissionTier(fallback)) return fallback;
  return DEFAULT_PERMISSION_TIER;
}

/**
 * 会话实际用哪一档：会话自己定过就用它，否则跟设置里的默认档。
 * 返回 source 好让界面写「这次对话」还是「默认」。
 */
export function resolveSessionTier(
  sessionTier: unknown,
  defaultTier: unknown,
): { readonly tier: PermissionTier; readonly source: 'session' | 'default' } {
  if (isPermissionTier(sessionTier)) return { tier: sessionTier, source: 'session' };
  return { tier: normalizePermissionTier(defaultTier), source: 'default' };
}

/** Windows 盘符路径或 UNC 路径；也认 POSIX 绝对路径（单测和以后别的平台）。 */
function isAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(path) || /^\\\\[^\\]/u.test(path) || path.startsWith('/');
}

/** 统一分隔符、去掉 . 和 ..、去掉结尾的斜杠；Windows 路径按不分大小写比较。 */
export function normalizeScopePath(path: string): string {
  const raw = path.trim().replace(/\\/gu, '/');
  if (raw === '') return '';
  const windows = /^[A-Za-z]:\//u.test(raw) || raw.startsWith('//');
  const prefixMatch = /^([A-Za-z]:\/|\/\/|\/)/u.exec(raw);
  const prefix = prefixMatch?.[1] ?? '';
  const parts: string[] = [];
  for (const part of raw.slice(prefix.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const joined = `${prefix}${parts.join('/')}`;
  return windows ? joined.toLowerCase() : joined;
}

/**
 * 收工作区清单：只要绝对路径，去空、去重（按规整后的路径），最多 MAX_SESSION_WORKSPACES 个；
 * 返回原样写法（界面显示用户选的那个写法），规整只用来比较。
 */
export function normalizeWorkspaces(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed === '' || !isAbsolutePath(trimmed)) continue;
    const key = normalizeScopePath(trimmed);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_SESSION_WORKSPACES) break;
  }
  return result;
}

/** 相对路径按 cwd 接上；cwd 也没有就原样（按工作区外处理）。 */
function absoluteOf(path: string, cwd: string): string {
  const trimmed = path.trim();
  if (isAbsolutePath(trimmed)) return trimmed;
  if (cwd !== '' && isAbsolutePath(cwd)) return `${cwd.replace(/[\\/]+$/u, '')}/${trimmed}`;
  return trimmed;
}

/** 路径在不在某个工作区里（等于工作区本身也算）；`..` 跳出去的不算。 */
export function isInsideWorkspaces(path: string, workspaces: readonly string[], cwd = ''): boolean {
  const target = normalizeScopePath(absoluteOf(path, cwd));
  if (target === '' || !isAbsolutePath(target)) return false;
  return workspaces.some((workspace) => {
    const root = normalizeScopePath(workspace);
    if (root === '') return false;
    return target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`);
  });
}

/** 不管哪一档都先问的路径片段：版本库、密钥、环境变量文件。 */
const ALWAYS_ASK_SEGMENTS = ['.git', '.ssh', '.gnupg'];
const ALWAYS_ASK_FILE = /^\.env(\..*)?$/u;

/** 这个路径属于「永远要问」：碰 .git、.ssh、.env 一类。 */
export function isAlwaysAskPath(path: string): boolean {
  const parts = path.replace(/\\/gu, '/').split('/').filter(Boolean);
  return parts.some(
    (part) => ALWAYS_ASK_SEGMENTS.includes(part.toLowerCase()) || ALWAYS_ASK_FILE.test(part),
  );
}

/** 只读类动作：读文件、搜索、想、查网页。和驱动只读门放行的四种一致。 */
export const READ_TOOL_KINDS: readonly string[] = Object.freeze([
  'read',
  'search',
  'think',
  'fetch',
]);
/** 改文件类动作：在工作区内且档位允许时可以直接放行。删除不在这里，永远先问。 */
export const WRITE_TOOL_KINDS: readonly string[] = Object.freeze(['edit', 'move']);

/** allow 放行；ask 出卡给你批；deny 不出卡直接拒（计划模式计划还没批时的写和执行）。 */
export type ScopeDecision = 'allow' | 'ask' | 'deny';

/** 为什么要问：驱动写进审批卡，界面照它说。 */
export type ScopeAskReason =
  | 'read-only'
  | 'outside-workspace'
  | 'always-ask'
  | 'delete'
  | 'command'
  | 'no-workspace'
  | 'unknown-kind'
  | 'plan-unapproved';

export interface ScopeVerdict {
  readonly decision: ScopeDecision;
  readonly reason?: ScopeAskReason;
  /** 工作区外的那几个路径（原样写法），卡上列出来。 */
  readonly outside?: readonly string[];
}

export interface ScopeRequest {
  readonly tier: PermissionTier;
  readonly workspaces: readonly string[];
  /** 成员报的工具种类（ACP 的 kind）：read、edit、delete、move、search、execute、think、fetch、other… */
  readonly kind: string;
  /** 这一步碰到的路径；可以是相对路径，按 cwd 接上。 */
  readonly paths: readonly string[];
  readonly cwd?: string;
  /**
   * 计划模式、计划卡还没批：按「仅可查看」判，读照常，改文件、跑命令和别的动作一律直接拒，不出卡。
   * 没有这一项（普通、目标模式，老会话）照常按档判。
   */
  readonly planLocked?: boolean;
}

/**
 * 成员要做一步需要批准的动作时，按会话的档和工作区判：放行还是出卡给你批。
 * 规则从严到松：
 * 1. 碰 .git/.ssh/.env 一律问；删文件一律问。
 * 2. 仅可查看：只放行读类动作，而且绑了工作区时只放行工作区里的读。
 * 3. 工作区内修改：绑了工作区时，读和改都要全部落在工作区里才放行；跑命令、别的动作都问。
 *    没绑工作区：每件都问，普通对话保持升级前的样子。
 * 4. 完全权限：放行；绑了工作区仍按工作区外要问（工作区是会话自己选的边界）。
 * 计划还没批（planLocked）排在最前：不是读类的动作直接拒；读类的再按「仅可查看」往下判。
 */
export function judgeScope(request: ScopeRequest): ScopeVerdict {
  const kind = request.kind === '' ? 'other' : request.kind;
  if (request.planLocked === true) {
    if (!READ_TOOL_KINDS.includes(kind)) return { decision: 'deny', reason: 'plan-unapproved' };
    return judgeScope({ ...request, tier: 'read-only', planLocked: false });
  }
  const cwd = request.cwd ?? '';
  const paths = request.paths.filter((path) => typeof path === 'string' && path.trim() !== '');
  const workspaces = normalizeWorkspaces(request.workspaces);
  if (paths.some((path) => isAlwaysAskPath(path))) {
    return { decision: 'ask', reason: 'always-ask' };
  }
  if (kind === 'delete') return { decision: 'ask', reason: 'delete' };
  const outside =
    workspaces.length === 0
      ? []
      : paths.filter((path) => !isInsideWorkspaces(path, workspaces, cwd));
  const isRead = READ_TOOL_KINDS.includes(kind);
  const isWrite = WRITE_TOOL_KINDS.includes(kind);
  if (request.tier === 'read-only') {
    if (!isRead) return { decision: 'ask', reason: 'read-only' };
    if (outside.length > 0) return { decision: 'ask', reason: 'outside-workspace', outside };
    return { decision: 'allow' };
  }
  if (request.tier === 'workspace-write') {
    if (workspaces.length === 0) return { decision: 'ask', reason: 'no-workspace' };
    if (outside.length > 0) return { decision: 'ask', reason: 'outside-workspace', outside };
    if (isRead) return { decision: 'allow' };
    // 改文件要说得出改哪里：一个路径都没报的改动不知道在不在工作区里，按问处理。
    if (isWrite) {
      return paths.length > 0
        ? { decision: 'allow' }
        : { decision: 'ask', reason: 'outside-workspace', outside: [] };
    }
    if (kind === 'execute') return { decision: 'ask', reason: 'command' };
    return { decision: 'ask', reason: 'unknown-kind' };
  }
  if (outside.length > 0) return { decision: 'ask', reason: 'outside-workspace', outside };
  return { decision: 'allow' };
}

/** 卡上给人看的一句：为什么这一步要你批。 */
export const SCOPE_ASK_TEXT: Readonly<Record<ScopeAskReason, string>> = Object.freeze({
  'read-only': '这个对话是「仅可查看」，改文件和跑命令一件件给你批',
  'outside-workspace': '要碰的文件在这个对话的工作区外面',
  'always-ask': '要碰版本库、密钥或环境变量文件，不管哪一档都先问你',
  delete: '要删文件，不管哪一档都先问你',
  command: '要跑命令，「工作区内修改」只放行工作区里的读写',
  'no-workspace': '这个对话还没选工作区，改动一件件给你批',
  'unknown-kind': '这一步不是读写文件，先问你',
  'plan-unapproved': '计划还没批，先不改文件、不跑命令；批了计划再动手',
});
