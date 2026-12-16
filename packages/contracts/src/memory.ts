/** M11 记忆三层与勾选加载：命令、块、容量、改动日志、拼句与成员启动参数契约。 */
import type { RepeatedConclusion, RepeatedConclusionSource } from './repeated-conclusions.js';
import { isUserMcpEntry, type UserMcpEntry } from './user-mcp.js';

export const MEMORY_COMMAND_EVENT = 'memory/command';
export const MEMORY_STATE_EVENT = 'memory/state';
export const MEMORY_RULES_READER_SERVICE = 'memory:rules';
/**
 * 记忆插件给派活用的服务：firstMessage({ groupId, memberId, taskText }) 给新对话第一条拼好的整段
 * （勾了「新对话带上规则」就带规则，再带群记忆、成员私有记忆）；什么都没带上给 null，调用方照发原话。
 * 派活会话带 sessionId，带了只取通用记忆里「所有会话」和「边界」两节；不带 sessionId 的群聊、主助手对话照旧整份。
 */
export const MEMORY_COMPOSE_SERVICE = 'memory:compose';
/** 记忆文件夹（「我的」）最外层那份核心记忆：各家 AI 每次开工前读它，「加载记忆规则」也带它。 */
export const CORE_MEMORY_FILE_NAME = '通用记忆.md';
/** 记忆文件夹里放技能的那一格：一个技能一个文件夹，里面一份 SKILL.md。 */
export const MEMORY_SKILLS_DIR_NAME = '技能';
export const MEMORY_SKILL_FILE_NAME = 'SKILL.md';
/** 放细则的那一格：记忆页「规则」除了最外层的几份，还列这里各层的 .md。 */
export const MEMORY_RULES_DIR_NAME = '记忆';
/**
 * 核心记忆在记忆文件夹里的两个位置，新的在前：先找「记忆/通用记忆.md」，再找最外层的「通用记忆.md」。
 * 核心记忆已经挪进「记忆」的照新位置读；没挪过的老用户的还留在最外层，两个都认。
 */
export const CORE_MEMORY_PATHS = [
  `${MEMORY_RULES_DIR_NAME}/${CORE_MEMORY_FILE_NAME}`,
  CORE_MEMORY_FILE_NAME,
] as const;
/** 放项目资料的那一格：有它时记忆页「项目资料」列它下面各层的文件。 */
export const MEMORY_PROJECTS_DIR_NAME = '项目';
/** 放踩坑和跨项目结论的那一格：记忆页单列「经验」，和用户文件夹里的叫法一样。 */
export const MEMORY_EXPERIENCE_DIR_NAME = '经验';
/** 放用户自己接入的 MCP 服务器的那一格：一个服务器一份 .json，写法和风设置里「外部工具」的条目一样。 */
export const MEMORY_MCP_DIR_NAME = 'MCP';
/** 第一次打开时「我的」是空的、规则路径也还没设过：界面问用户怎么接上记忆。 */
export interface MemoryHomeState {
  readonly needsChoice: boolean;
  /** 风数据里「我的」的位置：选「先用空白的」就建在这里。 */
  readonly dir: string;
}

/** existing：选一个自己已有的记忆文件夹；blank：在「我的」建一份空白的。 */
export type MemoryHomeChoice = 'existing' | 'blank';

export interface MemoryHomeChoiceResult {
  readonly ok: boolean;
  /** 接上的是哪个文件夹。 */
  readonly dir?: string;
  /** 用户在选文件夹的窗口里点了取消。 */
  readonly canceled?: boolean;
  /** 没成时的一句原因。 */
  readonly reason?: string;
}

/** 设置里没开「接入 Magpie 记忆」时，要 Magpie 建议回的出错代码：界面据此提示去开，不当成没做成。 */
export const MEMORY_MAGPIE_OFF_CODE = 'memory-magpie-off';

/** 自动记录要求的频率档位：设置项和记忆插件共用这一份，顺序即设置页下拉的顺序。 */
export const MEMORY_AUTO_RECORD_INTERVALS = ['off', '15m', '30m', '1h', '3h', '1d'] as const;
export type MemoryAutoRecordInterval = (typeof MEMORY_AUTO_RECORD_INTERVALS)[number];

/** 自动记录的状态：「检查」那一行照它拼字；note 是一句大白话，写上次结果或缺什么。 */
export interface MemoryAutoRecordStatus {
  readonly interval: MemoryAutoRecordInterval;
  readonly running: boolean;
  /** 上次成功（退出码 0）的时刻，毫秒；没成功过为 null。 */
  readonly lastOkAt: number | null;
  readonly added: number;
  readonly reopened: number;
  readonly note: string;
}

export type MemoryScope = 'group' | 'member';
export type MemorySettingKey = 'memory.shareAcrossGroups' | 'memory.loadRules' | 'memory.rulesPath';

export interface MemoryBlock {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly groupId: string;
  readonly memberId: string;
  readonly label: string;
  readonly content: string;
  readonly version: number;
  readonly limitBytes: number;
  readonly limitLines: number;
  readonly updatedAt: number;
}

export interface MemoryChange {
  readonly id: string;
  readonly blockId: string;
  readonly version: number;
  readonly beforeText: string;
  readonly afterText: string;
  readonly actor: string;
  readonly createdAt: number;
}

export interface MemoryCapacity {
  readonly blockId: string;
  readonly usedBytes: number;
  readonly usedLines: number;
  readonly limitBytes: number;
  readonly limitLines: number;
  readonly warn: boolean;
}

export interface MemoryWriteInput {
  readonly scope: MemoryScope;
  readonly groupId: string;
  readonly memberId: string;
  readonly label: string;
  readonly content: string;
  readonly expectedVersion: number;
  readonly actor?: string;
  readonly limitBytes?: number;
  readonly limitLines?: number;
}

export interface MemoryWriteResult {
  readonly ok: boolean;
  readonly block?: MemoryBlock;
  readonly code?: string;
  readonly error?: string;
  readonly current?: MemoryBlock | null;
  readonly exceededBytes?: number;
  readonly exceededLines?: number;
}

export interface MemoryUndoResult {
  readonly ok: boolean;
  readonly block?: MemoryBlock;
  readonly change?: MemoryChange;
  readonly code?: string;
  readonly error?: string;
  readonly current?: MemoryBlock | null;
}

/**
 * 项目资料：记忆文件夹里有「项目」时列它下面各层的普通文件，没有时只列最外层一层；不展开别的子文件夹。
 * 路径只用于展示，不提供写入口。
 */
export interface MemoryProjectFile {
  /** 从记忆文件夹算起的相对位置，用 / 分隔，比如「项目/风/方案.md」；界面按它分组。 */
  readonly name: string;
  readonly path: string;
  readonly readOnly: true;
}

export interface MemoryRuleFile {
  /** 从记忆文件夹算起的相对位置，用 / 分隔，比如「记忆/写代码.md」；技能是技能文件夹名。 */
  readonly name: string;
  readonly path: string;
  readonly description: string;
}

export interface MemoryDocument {
  readonly name: string;
  readonly path: string;
  readonly content: string;
  /** 内容哈希；保存时原样带回，服务端先比对再原子写回。 */
  readonly version: string;
}

export interface MemorySearchResult {
  readonly name: string;
  readonly path: string;
  readonly line: number;
  readonly lineText: string;
}

export interface MemoryHealthLocation {
  readonly file: string;
  readonly line: number;
}

export interface MemoryHealthIssue {
  readonly code: string;
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly blockId?: string;
  /** 规则正文问题的首个位置；便签问题继续只带 blockId。 */
  readonly location?: MemoryHealthLocation;
  /** 重复句默认列前三处，最多五处；完整数量写在 message 里。 */
  readonly locations?: readonly MemoryHealthLocation[];
}

export interface MemoryHealthReport {
  readonly issues: readonly MemoryHealthIssue[];
  readonly checkedAt: number;
  readonly summary: {
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
  };
}

/** 记忆同步客户端只在这一处登记；目录名相对用户目录或 memory.clientHome。 */
export const MEMORY_SYNC_CLIENTS = [
  {
    id: 'claude',
    label: 'Claude Code',
    directory: '.claude',
    memoryFile: 'CLAUDE.md',
    ruleFile: 'Claude-Code.md',
    builtIn: false,
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    directory: '.codex',
    memoryFile: 'AGENTS.md',
    ruleFile: 'Codex.md',
    builtIn: false,
  },
  {
    id: 'antigravity',
    label: 'Antigravity（桌面端和命令行）',
    directory: '.gemini/config',
    memoryFile: 'GEMINI.md',
    ruleFile: 'Antigravity.md',
    builtIn: false,
  },
  {
    id: 'feng',
    label: '风',
    directory: '',
    memoryFile: '',
    ruleFile: '',
    builtIn: true,
  },
] as const;
export type MemoryClientId = (typeof MEMORY_SYNC_CLIENTS)[number]['id'];

export interface MemoryClientStatus {
  readonly id: MemoryClientId;
  readonly label: string;
  readonly installed: boolean;
  readonly selected: boolean;
  readonly path: string;
  readonly error?: string;
  readonly hint?: string;
}

export interface MemorySyncResult {
  readonly enabled: boolean;
  readonly status: 'disabled' | 'synced' | 'error';
  readonly path: string;
  readonly error?: string;
  readonly hint?: string;
  readonly clients?: readonly MemoryClientStatus[];
  readonly steps?: readonly MemoryLocalSyncStep[];
}

export const MEMORY_LOCAL_STEP_IDS = ['file', 'client-memory', 'client-skills'] as const;
export type MemoryLocalSyncStepId = (typeof MEMORY_LOCAL_STEP_IDS)[number];
export const MEMORY_LOCAL_STEP_LABELS: Readonly<Record<MemoryLocalSyncStepId, string>> =
  Object.freeze({
    file: '写同步文件',
    'client-memory': '客户端记忆文件',
    'client-skills': '客户端技能',
  });

export interface MemoryLocalSyncStep {
  readonly id: MemoryLocalSyncStepId;
  readonly label: string;
  readonly status: 'ok' | 'skipped' | 'failed';
  readonly message: string;
  readonly hint?: string;
}

/**
 * 用户数据仓库远程同步按顺序走的六步（走查 104：仓库根在「数据」这一层，先提交再核对远程）；
 * 界面照这份顺序显示哪一步失败、怎么修。
 */
export const MEMORY_GIT_STEP_IDS = [
  'url',
  'workspace',
  'write',
  'commit',
  'fetch',
  'push',
] as const;
export type MemoryGitStepId = (typeof MEMORY_GIT_STEP_IDS)[number];

export const MEMORY_GIT_STEP_LABELS: Readonly<Record<MemoryGitStepId, string>> = Object.freeze({
  url: '仓库地址',
  workspace: '本地数据仓库',
  write: '收拢改动',
  commit: '提交',
  fetch: '核对远程',
  push: '推送',
});

export interface MemoryRemoteSyncStep {
  readonly id: MemoryGitStepId;
  readonly label: string;
  readonly status: 'ok' | 'skipped' | 'failed';
  readonly message: string;
  readonly hint?: string;
}

/** 远程同步结果：地址已确认不带凭据才回填；失败时 error 说明第几步，hint 说明怎么修。 */
export interface MemoryRemoteSyncResult {
  readonly status: 'disabled' | 'synced' | 'up-to-date' | 'error';
  readonly remote: string;
  readonly directory: string;
  readonly steps: readonly MemoryRemoteSyncStep[];
  readonly commit?: string;
  readonly error?: string;
  readonly hint?: string;
  readonly at: number;
}

export interface MemorySessionReview {
  readonly checkedAt: number;
  readonly sessionsScanned: number;
  readonly issues: readonly {
    readonly code: string;
    readonly severity: 'error' | 'warning' | 'info';
    readonly message: string;
    readonly sessionId?: string;
  }[];
  readonly suggestions: readonly RepeatedConclusion[];
}

export interface MemoryMagpieCandidate {
  readonly id: string;
  readonly text: string;
  readonly kind: string;
  readonly scope: string;
  readonly why: string;
  readonly updated: string;
}

export interface MemoryUndoItem {
  readonly blockId: string;
  readonly label: string;
  readonly version: number;
  readonly actor: string;
  readonly createdAt: number;
  readonly beforeText: string;
  readonly afterText: string;
  /** 撤回中心里这条是「删掉了便签」：撤销它把整条便签找回来。 */
  readonly deleted?: boolean;
  /** 文件条目才有：记忆页保存前留下的旧版，找回由用户自己点，不走工作副本审批。 */
  readonly kind?: 'note' | 'file';
  /** 文件条目：文件的绝对路径。 */
  readonly path?: string;
  /** 文件条目：那一版旧内容的编号。 */
  readonly versionId?: string;
  /** 文件条目：那版旧内容的开头片段。 */
  readonly excerpt?: string;
}

/** 记忆页保存的文件留下的一版旧内容；fileHistory 按新到旧列。 */
export interface MemoryFileVersion {
  readonly versionId: string;
  readonly path: string;
  readonly createdAt: number;
  readonly lines: number;
  readonly chars: number;
  readonly excerpt: string;
}

/** 记忆插件认的命令：类型、解析和壳的白名单都从这一份来，加命令只改这里。 */
export const MEMORY_COMMAND_OPS = [
  'write',
  'undo',
  'deleteNote',
  'capacity',
  'list',
  'read',
  'compose',
  'listFiles',
  'listRules',
  'listSkills',
  'listMcp',
  'readRule',
  'writeRule',
  'readProjectFile',
  'writeProjectFile',
  'fileHistory',
  'fileVersion',
  'restoreFileVersion',
  'searchProjectFiles',
  'health',
  'reviewSessions',
  'magpieCandidates',
  'undoHistory',
  'clients',
  'remoteSync',
  'ignoreRepeatedConclusion',
  'autoRecord',
] as const;

export type MemoryCommandOp = (typeof MEMORY_COMMAND_OPS)[number];

export interface MemoryCommandPayload extends Partial<MemoryWriteInput> {
  readonly op: MemoryCommandOp;
  readonly blockId?: string;
  readonly taskText?: string;
  readonly requestId?: string;
  readonly suggestionId?: string;
  readonly suggestionIds?: readonly string[];
  readonly path?: string;
  readonly query?: string;
  readonly documentVersion?: string;
  readonly versionId?: string;
}

/** compose 回包里的一张便签：编号给引用用，名字给总览显示。 */
export interface MemoryComposeNote {
  readonly id: string;
  readonly label: string;
}

/**
 * compose 的拆好清单：只说这次拼首条实际用了什么，给「下次新对话会带上」总览和只读预览用。
 * 界面照这份显示，不再照 plugins/memory/state.mjs composeFirstMessage 另拼一遍。
 */
export interface MemoryComposeParts {
  readonly rules: {
    /** 「新对话带上通用记忆」开关开没开；关着时其余字段是空值。 */
    readonly loaded: boolean;
    /** 实际读到的那份文件的绝对路径；开关关着、读不到或老读法只给正文时为空串。 */
    readonly path: string;
    /** 这次带进首条的正文行数。 */
    readonly lines: number;
    /** 读不到、要转码或截断的原因；没有就空串。 */
    readonly problem: string;
  };
  readonly groupNotes: readonly MemoryComposeNote[];
  readonly memberNotes: readonly MemoryComposeNote[];
}

export interface MemoryStateEvent {
  readonly type: typeof MEMORY_STATE_EVENT;
  readonly pluginId: string;
  readonly state: {
    readonly op: string;
    readonly requestId?: string;
    readonly block?: MemoryBlock;
    readonly change?: MemoryChange;
    readonly blocks: readonly MemoryBlock[];
    readonly changes: readonly MemoryChange[];
    readonly capacity?: MemoryCapacity;
    readonly composition?: string;
    readonly composeParts?: MemoryComposeParts;
    /** 这次首条有没有带上规则、便签或原因；什么都没带时派活照发原话。 */
    readonly carried?: boolean;
    readonly code?: string;
    readonly error?: string;
    readonly current?: MemoryBlock | null;
    readonly exceededBytes?: number;
    readonly exceededLines?: number;
    readonly files?: readonly MemoryProjectFile[];
    readonly filesError?: string;
    readonly filesTruncated?: boolean;
    readonly rulesPath?: string;
    readonly projectRoot?: string;
    readonly rules?: readonly MemoryRuleFile[];
    /** 「我的」里「技能」文件夹下每个技能的 SKILL.md：名字是文件夹名，说明取开头写的那句。 */
    readonly skills?: readonly MemoryRuleFile[];
    /** 「我的」里「MCP」文件夹下每份服务器配置：写对的、关着的、写错的都列，写错的带原因。 */
    readonly mcp?: readonly UserMcpEntry[];
    readonly document?: MemoryDocument;
    readonly searchResults?: readonly MemorySearchResult[];
    readonly health?: MemoryHealthReport;
    readonly sync?: MemorySyncResult;
    readonly remoteSync?: MemoryRemoteSyncResult;
    readonly clients?: readonly MemoryClientStatus[];
    readonly review?: MemorySessionReview;
    readonly magpie?: readonly MemoryMagpieCandidate[];
    readonly undoHistory?: readonly MemoryUndoItem[];
    readonly ignoredConclusions?: readonly string[];
    /** 自动记录要求的状态：设置里频率、是否在跑、上次结果；「检查」展开时回这一项。 */
    readonly autoRecord?: MemoryAutoRecordStatus;
    /** fileHistory 列出的旧版；fileVersion / restoreFileVersion 回包里带整版正文。 */
    readonly fileVersions?: readonly MemoryFileVersion[];
    readonly versionText?: string;
    /** 旧版存档失败时照常保存，但回包里带一句原因。 */
    readonly historyError?: string;
  };
}

const FILE_COMMAND_OPS = new Set<MemoryCommandPayload['op']>([
  'readRule',
  'writeRule',
  'readProjectFile',
  'writeProjectFile',
  'fileHistory',
  'fileVersion',
  'restoreFileVersion',
]);

function isFileVersion(value: unknown): value is MemoryFileVersion {
  return (
    isRecord(value) &&
    typeof value['versionId'] === 'string' &&
    typeof value['path'] === 'string' &&
    typeof value['createdAt'] === 'number' &&
    typeof value['lines'] === 'number' &&
    typeof value['chars'] === 'number' &&
    typeof value['excerpt'] === 'string'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isMemoryCommandOp(value: unknown): value is MemoryCommandOp {
  return typeof value === 'string' && (MEMORY_COMMAND_OPS as readonly string[]).includes(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isScope(value: unknown): value is MemoryScope {
  return value === 'group' || value === 'member';
}

function isBlock(value: unknown): value is MemoryBlock {
  return (
    isRecord(value) &&
    isNonEmptyString(value['id']) &&
    isScope(value['scope']) &&
    typeof value['groupId'] === 'string' &&
    typeof value['memberId'] === 'string' &&
    typeof value['label'] === 'string' &&
    typeof value['content'] === 'string' &&
    typeof value['version'] === 'number' &&
    typeof value['limitBytes'] === 'number' &&
    typeof value['limitLines'] === 'number' &&
    typeof value['updatedAt'] === 'number'
  );
}

function isChange(value: unknown): value is MemoryChange {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['blockId'] === 'string' &&
    typeof value['version'] === 'number' &&
    typeof value['beforeText'] === 'string' &&
    typeof value['afterText'] === 'string' &&
    typeof value['actor'] === 'string' &&
    typeof value['createdAt'] === 'number'
  );
}

function isCapacity(value: unknown): value is MemoryCapacity {
  return (
    isRecord(value) &&
    typeof value['blockId'] === 'string' &&
    typeof value['usedBytes'] === 'number' &&
    typeof value['usedLines'] === 'number' &&
    typeof value['limitBytes'] === 'number' &&
    typeof value['limitLines'] === 'number' &&
    typeof value['warn'] === 'boolean'
  );
}

function isProjectFile(value: unknown): value is MemoryProjectFile {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    value['name'] !== '' &&
    typeof value['path'] === 'string' &&
    value['readOnly'] === true
  );
}

function isRuleFile(value: unknown): value is MemoryRuleFile {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['path'] === 'string' &&
    typeof value['description'] === 'string'
  );
}

function isDocument(value: unknown): value is MemoryDocument {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['path'] === 'string' &&
    typeof value['content'] === 'string' &&
    typeof value['version'] === 'string'
  );
}

function isSearchResult(value: unknown): value is MemorySearchResult {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['path'] === 'string' &&
    typeof value['line'] === 'number' &&
    typeof value['lineText'] === 'string'
  );
}

function isHealthLocation(value: unknown): value is MemoryHealthLocation {
  return (
    isRecord(value) &&
    typeof value['file'] === 'string' &&
    typeof value['line'] === 'number' &&
    Number.isInteger(value['line']) &&
    value['line'] >= 1
  );
}

function isHealthIssue(value: unknown): value is MemoryHealthIssue {
  return (
    isRecord(value) &&
    typeof value['code'] === 'string' &&
    (value['severity'] === 'error' ||
      value['severity'] === 'warning' ||
      value['severity'] === 'info') &&
    typeof value['message'] === 'string' &&
    (value['blockId'] === undefined || typeof value['blockId'] === 'string') &&
    (value['location'] === undefined || isHealthLocation(value['location'])) &&
    (value['locations'] === undefined ||
      (Array.isArray(value['locations']) && value['locations'].every(isHealthLocation)))
  );
}

function isHealthReport(value: unknown): value is MemoryHealthReport {
  return (
    isRecord(value) &&
    Array.isArray(value['issues']) &&
    value['issues'].every(isHealthIssue) &&
    typeof value['checkedAt'] === 'number' &&
    isRecord(value['summary']) &&
    typeof value['summary']['errors'] === 'number' &&
    typeof value['summary']['warnings'] === 'number' &&
    typeof value['summary']['info'] === 'number'
  );
}

function isClientStatus(value: unknown): value is MemoryClientStatus {
  return (
    isRecord(value) &&
    MEMORY_SYNC_CLIENTS.some((client) => client.id === value['id']) &&
    typeof value['label'] === 'string' &&
    typeof value['installed'] === 'boolean' &&
    typeof value['selected'] === 'boolean' &&
    typeof value['path'] === 'string' &&
    (value['error'] === undefined || typeof value['error'] === 'string') &&
    (value['hint'] === undefined || typeof value['hint'] === 'string')
  );
}

function isLocalStep(value: unknown): value is MemoryLocalSyncStep {
  return (
    isRecord(value) &&
    MEMORY_LOCAL_STEP_IDS.some((id) => id === value['id']) &&
    typeof value['label'] === 'string' &&
    (value['status'] === 'ok' || value['status'] === 'skipped' || value['status'] === 'failed') &&
    typeof value['message'] === 'string' &&
    (value['hint'] === undefined || typeof value['hint'] === 'string')
  );
}

function isSyncResult(value: unknown): value is MemorySyncResult {
  return (
    isRecord(value) &&
    typeof value['enabled'] === 'boolean' &&
    (value['status'] === 'disabled' ||
      value['status'] === 'synced' ||
      value['status'] === 'error') &&
    typeof value['path'] === 'string' &&
    (value['error'] === undefined || typeof value['error'] === 'string') &&
    (value['hint'] === undefined || typeof value['hint'] === 'string') &&
    (value['clients'] === undefined ||
      (Array.isArray(value['clients']) && value['clients'].every(isClientStatus))) &&
    (value['steps'] === undefined ||
      (Array.isArray(value['steps']) && value['steps'].every(isLocalStep)))
  );
}

function isRemoteStep(value: unknown): value is MemoryRemoteSyncStep {
  return (
    isRecord(value) &&
    MEMORY_GIT_STEP_IDS.some((id) => id === value['id']) &&
    typeof value['label'] === 'string' &&
    (value['status'] === 'ok' || value['status'] === 'skipped' || value['status'] === 'failed') &&
    typeof value['message'] === 'string' &&
    (value['hint'] === undefined || typeof value['hint'] === 'string')
  );
}

function isRemoteSyncResult(value: unknown): value is MemoryRemoteSyncResult {
  return (
    isRecord(value) &&
    (value['status'] === 'disabled' ||
      value['status'] === 'synced' ||
      value['status'] === 'up-to-date' ||
      value['status'] === 'error') &&
    typeof value['remote'] === 'string' &&
    typeof value['directory'] === 'string' &&
    Array.isArray(value['steps']) &&
    value['steps'].every(isRemoteStep) &&
    (value['commit'] === undefined || typeof value['commit'] === 'string') &&
    (value['error'] === undefined || typeof value['error'] === 'string') &&
    (value['hint'] === undefined || typeof value['hint'] === 'string') &&
    typeof value['at'] === 'number'
  );
}

function isRepeatedConclusionSource(value: unknown): value is RepeatedConclusionSource {
  return isRecord(value) && isNonEmptyString(value['sessionId']) && typeof value['at'] === 'number';
}

function isRepeatedConclusion(value: unknown): value is RepeatedConclusion {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['text'] === 'string' &&
    typeof value['count'] === 'number' &&
    typeof value['firstSeenAt'] === 'number' &&
    typeof value['lastSeenAt'] === 'number' &&
    typeof value['suggestedLabel'] === 'string' &&
    Array.isArray(value['sessions']) &&
    value['sessions'].every(isRepeatedConclusionSource)
  );
}

function isUndoItem(value: unknown): value is MemoryUndoItem {
  if (!isRecord(value)) return false;
  const kind = value['kind'];
  if (kind !== undefined && kind !== 'note' && kind !== 'file') return false;
  const createdAt = typeof value['createdAt'] === 'number';
  // 便签字段留给服务端一起带；文件条目按规格只带认路所需的路径、编号、时间和开头片段，缺便签字段不拒。
  const optionalFieldsOk =
    (value['blockId'] === undefined || typeof value['blockId'] === 'string') &&
    (value['label'] === undefined || typeof value['label'] === 'string') &&
    (value['version'] === undefined || typeof value['version'] === 'number') &&
    (value['actor'] === undefined || typeof value['actor'] === 'string') &&
    (value['beforeText'] === undefined || typeof value['beforeText'] === 'string') &&
    (value['afterText'] === undefined || typeof value['afterText'] === 'string') &&
    (value['deleted'] === undefined || typeof value['deleted'] === 'boolean') &&
    (value['path'] === undefined || typeof value['path'] === 'string') &&
    (value['versionId'] === undefined || typeof value['versionId'] === 'string') &&
    (value['excerpt'] === undefined || typeof value['excerpt'] === 'string');
  if (kind === 'file') {
    return (
      createdAt &&
      optionalFieldsOk &&
      typeof value['path'] === 'string' &&
      typeof value['versionId'] === 'string' &&
      typeof value['excerpt'] === 'string'
    );
  }
  return (
    createdAt &&
    optionalFieldsOk &&
    typeof value['blockId'] === 'string' &&
    typeof value['label'] === 'string' &&
    typeof value['version'] === 'number' &&
    typeof value['actor'] === 'string' &&
    typeof value['beforeText'] === 'string' &&
    typeof value['afterText'] === 'string'
  );
}

function isMagpieCandidate(value: unknown): value is MemoryMagpieCandidate {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['text'] === 'string' &&
    typeof value['kind'] === 'string' &&
    typeof value['scope'] === 'string' &&
    typeof value['why'] === 'string' &&
    typeof value['updated'] === 'string'
  );
}

function isSessionReview(value: unknown): value is MemorySessionReview {
  return (
    isRecord(value) &&
    typeof value['checkedAt'] === 'number' &&
    typeof value['sessionsScanned'] === 'number' &&
    Array.isArray(value['issues']) &&
    value['issues'].every(
      (issue) =>
        isRecord(issue) &&
        typeof issue['code'] === 'string' &&
        (issue['severity'] === 'error' ||
          issue['severity'] === 'warning' ||
          issue['severity'] === 'info') &&
        typeof issue['message'] === 'string' &&
        (issue['sessionId'] === undefined || typeof issue['sessionId'] === 'string'),
    ) &&
    Array.isArray(value['suggestions']) &&
    value['suggestions'].every(isRepeatedConclusion)
  );
}

function isMemoryComposeNote(value: unknown): value is MemoryComposeNote {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['label'] === 'string';
}

function isMemoryComposeParts(value: unknown): value is MemoryComposeParts {
  if (!isRecord(value) || !isRecord(value['rules'])) return false;
  const rules = value['rules'];
  if (
    typeof rules['loaded'] !== 'boolean' ||
    typeof rules['path'] !== 'string' ||
    typeof rules['lines'] !== 'number' ||
    typeof rules['problem'] !== 'string'
  ) {
    return false;
  }
  return ['groupNotes', 'memberNotes'].every(
    (key) => Array.isArray(value[key]) && value[key].every(isMemoryComposeNote),
  );
}

function isAutoRecordStatus(value: unknown): value is MemoryAutoRecordStatus {
  return (
    isRecord(value) &&
    (MEMORY_AUTO_RECORD_INTERVALS as readonly unknown[]).includes(value['interval']) &&
    typeof value['running'] === 'boolean' &&
    (value['lastOkAt'] === null || typeof value['lastOkAt'] === 'number') &&
    typeof value['added'] === 'number' &&
    typeof value['reopened'] === 'number' &&
    typeof value['note'] === 'string'
  );
}

export function parseMemoryStateEvent(value: unknown): MemoryStateEvent | null {
  if (
    !isRecord(value) ||
    value['type'] !== MEMORY_STATE_EVENT ||
    !isNonEmptyString(value['pluginId'])
  ) {
    return null;
  }
  const state = value['state'];
  if (
    !isRecord(state) ||
    typeof state['op'] !== 'string' ||
    !Array.isArray(state['blocks']) ||
    !Array.isArray(state['changes'])
  ) {
    return null;
  }
  if (!state['blocks'].every(isBlock) || !state['changes'].every(isChange)) {
    return null;
  }
  if (
    state['files'] !== undefined &&
    (!Array.isArray(state['files']) || !state['files'].every(isProjectFile))
  ) {
    return null;
  }
  if (state['filesTruncated'] !== undefined && typeof state['filesTruncated'] !== 'boolean') {
    return null;
  }
  const optionalStrings = [
    'code',
    'error',
    'composition',
    'rulesPath',
    'projectRoot',
    'filesError',
    'requestId',
  ] as const;
  for (const key of optionalStrings) {
    if (state[key] !== undefined && typeof state[key] !== 'string') {
      return null;
    }
  }
  for (const key of ['rules', 'skills'] as const) {
    if (
      state[key] !== undefined &&
      (!Array.isArray(state[key]) || !(state[key] as unknown[]).every(isRuleFile))
    ) {
      return null;
    }
  }
  if (
    state['mcp'] !== undefined &&
    (!Array.isArray(state['mcp']) || !(state['mcp'] as unknown[]).every(isUserMcpEntry))
  ) {
    return null;
  }
  if (state['document'] !== undefined && !isDocument(state['document'])) {
    return null;
  }
  if (
    state['searchResults'] !== undefined &&
    (!Array.isArray(state['searchResults']) || !state['searchResults'].every(isSearchResult))
  ) {
    return null;
  }
  if (state['block'] !== undefined && !isBlock(state['block'])) {
    return null;
  }
  if (state['capacity'] !== undefined && !isCapacity(state['capacity'])) {
    return null;
  }
  if (state['current'] !== undefined && state['current'] !== null && !isBlock(state['current'])) {
    return null;
  }
  for (const key of ['exceededBytes', 'exceededLines'] as const) {
    if (state[key] !== undefined && typeof state[key] !== 'number') {
      return null;
    }
  }
  if (state['change'] !== undefined && !isChange(state['change'])) {
    return null;
  }
  if (state['health'] !== undefined && !isHealthReport(state['health'])) {
    return null;
  }
  if (state['sync'] !== undefined && !isSyncResult(state['sync'])) {
    return null;
  }
  if (state['remoteSync'] !== undefined && !isRemoteSyncResult(state['remoteSync'])) {
    return null;
  }
  if (
    state['clients'] !== undefined &&
    (!Array.isArray(state['clients']) || !state['clients'].every(isClientStatus))
  ) {
    return null;
  }
  if (state['review'] !== undefined && !isSessionReview(state['review'])) {
    return null;
  }
  if (
    state['magpie'] !== undefined &&
    (!Array.isArray(state['magpie']) || !state['magpie'].every(isMagpieCandidate))
  ) {
    return null;
  }
  if (
    state['undoHistory'] !== undefined &&
    (!Array.isArray(state['undoHistory']) || !state['undoHistory'].every(isUndoItem))
  ) {
    return null;
  }
  if (
    state['fileVersions'] !== undefined &&
    (!Array.isArray(state['fileVersions']) || !state['fileVersions'].every(isFileVersion))
  ) {
    return null;
  }
  if (
    state['ignoredConclusions'] !== undefined &&
    (!Array.isArray(state['ignoredConclusions']) ||
      !state['ignoredConclusions'].every((id) => typeof id === 'string'))
  ) {
    return null;
  }
  return {
    type: MEMORY_STATE_EVENT,
    pluginId: value['pluginId'],
    state: {
      op: state['op'],
      ...(typeof state['requestId'] === 'string' ? { requestId: state['requestId'] } : {}),
      blocks: state['blocks'],
      changes: state['changes'],
      ...(isBlock(state['block']) ? { block: state['block'] } : {}),
      ...(isCapacity(state['capacity']) ? { capacity: state['capacity'] } : {}),
      ...(typeof state['composition'] === 'string' ? { composition: state['composition'] } : {}),
      // 清单形状不对只丢这两项，别把整包当格式不对丢掉，免得便签和规则都不刷新。
      ...(isMemoryComposeParts(state['composeParts'])
        ? { composeParts: state['composeParts'] }
        : {}),
      ...(typeof state['carried'] === 'boolean' ? { carried: state['carried'] } : {}),
      ...(typeof state['code'] === 'string' ? { code: state['code'] } : {}),
      ...(typeof state['error'] === 'string' ? { error: state['error'] } : {}),
      ...(state['current'] === null
        ? { current: null }
        : isBlock(state['current'])
          ? { current: state['current'] }
          : {}),
      ...(isChange(state['change']) ? { change: state['change'] } : {}),
      ...(typeof state['exceededBytes'] === 'number'
        ? { exceededBytes: state['exceededBytes'] }
        : {}),
      ...(typeof state['exceededLines'] === 'number'
        ? { exceededLines: state['exceededLines'] }
        : {}),
      ...(Array.isArray(state['files']) ? { files: state['files'] } : {}),
      ...(typeof state['filesError'] === 'string' ? { filesError: state['filesError'] } : {}),
      ...(typeof state['filesTruncated'] === 'boolean'
        ? { filesTruncated: state['filesTruncated'] }
        : {}),
      ...(typeof state['rulesPath'] === 'string' ? { rulesPath: state['rulesPath'] } : {}),
      ...(typeof state['projectRoot'] === 'string' ? { projectRoot: state['projectRoot'] } : {}),
      ...(Array.isArray(state['rules']) ? { rules: state['rules'] } : {}),
      ...(Array.isArray(state['skills']) ? { skills: state['skills'] } : {}),
      ...(Array.isArray(state['mcp']) ? { mcp: state['mcp'] as readonly UserMcpEntry[] } : {}),
      ...(isDocument(state['document']) ? { document: state['document'] } : {}),
      ...(Array.isArray(state['searchResults']) ? { searchResults: state['searchResults'] } : {}),
      ...(isHealthReport(state['health']) ? { health: state['health'] } : {}),
      ...(isSyncResult(state['sync']) ? { sync: state['sync'] } : {}),
      ...(isRemoteSyncResult(state['remoteSync']) ? { remoteSync: state['remoteSync'] } : {}),
      ...(Array.isArray(state['clients']) ? { clients: state['clients'] } : {}),
      ...(isSessionReview(state['review']) ? { review: state['review'] } : {}),
      ...(Array.isArray(state['magpie']) ? { magpie: state['magpie'] } : {}),
      ...(Array.isArray(state['undoHistory']) ? { undoHistory: state['undoHistory'] } : {}),
      ...(Array.isArray(state['fileVersions']) ? { fileVersions: state['fileVersions'] } : {}),
      ...(typeof state['versionText'] === 'string' ? { versionText: state['versionText'] } : {}),
      ...(typeof state['historyError'] === 'string' ? { historyError: state['historyError'] } : {}),
      ...(Array.isArray(state['ignoredConclusions'])
        ? { ignoredConclusions: state['ignoredConclusions'] }
        : {}),
      // 形状不对只丢这一项，别把整包当格式不对丢掉。
      ...(isAutoRecordStatus(state['autoRecord']) ? { autoRecord: state['autoRecord'] } : {}),
    },
  };
}

/** 命令只认已声明的字段；多出来的字段不往存储层送。 */
export function parseMemoryCommandPayload(value: unknown): MemoryCommandPayload | null {
  if (!isRecord(value)) {
    return null;
  }
  const op = value['op'];
  if (!isMemoryCommandOp(op)) {
    return null;
  }
  const optionalStrings = [
    'blockId',
    'taskText',
    'requestId',
    'groupId',
    'memberId',
    'label',
    'content',
    'actor',
    'suggestionId',
    'path',
    'query',
    'documentVersion',
    'versionId',
  ] as const;
  for (const key of optionalStrings) {
    if (value[key] !== undefined && typeof value[key] !== 'string') {
      return null;
    }
  }
  const optionalNumbers = ['expectedVersion', 'limitBytes', 'limitLines'] as const;
  for (const key of optionalNumbers) {
    if (value[key] !== undefined && typeof value[key] !== 'number') {
      return null;
    }
  }
  if (
    value['suggestionIds'] !== undefined &&
    (!Array.isArray(value['suggestionIds']) ||
      !value['suggestionIds'].every((id) => typeof id === 'string'))
  ) {
    return null;
  }
  return {
    op,
    ...(isScope(value['scope']) ? { scope: value['scope'] } : {}),
    ...(typeof value['blockId'] === 'string' ? { blockId: value['blockId'] } : {}),
    ...(typeof value['taskText'] === 'string' ? { taskText: value['taskText'] } : {}),
    ...(typeof value['requestId'] === 'string' ? { requestId: value['requestId'] } : {}),
    ...(typeof value['groupId'] === 'string' ? { groupId: value['groupId'] } : {}),
    ...(typeof value['memberId'] === 'string' ? { memberId: value['memberId'] } : {}),
    ...(typeof value['label'] === 'string' ? { label: value['label'] } : {}),
    ...(typeof value['content'] === 'string' ? { content: value['content'] } : {}),
    ...(typeof value['actor'] === 'string' ? { actor: value['actor'] } : {}),
    ...(typeof value['expectedVersion'] === 'number'
      ? { expectedVersion: value['expectedVersion'] }
      : {}),
    ...(typeof value['limitBytes'] === 'number' ? { limitBytes: value['limitBytes'] } : {}),
    ...(typeof value['limitLines'] === 'number' ? { limitLines: value['limitLines'] } : {}),
    ...(typeof value['suggestionId'] === 'string' ? { suggestionId: value['suggestionId'] } : {}),
    ...(typeof value['path'] === 'string' && FILE_COMMAND_OPS.has(op)
      ? { path: value['path'] }
      : {}),
    ...(typeof value['query'] === 'string' && op === 'searchProjectFiles'
      ? { query: value['query'] }
      : {}),
    ...(typeof value['documentVersion'] === 'string'
      ? { documentVersion: value['documentVersion'] }
      : {}),
    ...(typeof value['versionId'] === 'string' ? { versionId: value['versionId'] } : {}),
    ...(Array.isArray(value['suggestionIds']) ? { suggestionIds: value['suggestionIds'] } : {}),
  };
}
