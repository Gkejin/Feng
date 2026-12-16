export * from './acp.js';
export * from './session-env.js';
export { explainError, type ErrorActionKind, type ErrorGuidance } from './error-guidance.js';
export * from './model-services.js';
export * from './data-repo.js';
export {
  findRepeatedConclusions,
  type RepeatedConclusion,
  type RepeatedConclusionOptions,
} from './repeated-conclusions.js';
export type { BaseRuntimeAddress } from './base-runtime.js';
import {
  parseScheduleEvent,
  SCHEDULE_COMMAND_EVENT,
  SCHEDULE_NOTICE_EVENT,
  SCHEDULE_STATE_EVENT,
  type ScheduleNoticeEvent,
  type ScheduleStateEvent,
} from './schedule-plugin.js';

export {
  ACP_DRIVER_PLUGIN_ID,
  BASE_PLUGIN_EVENT_OWNERS,
  PLUGIN_COMMAND_ROUTES,
  PLUGIN_EVENT_OWNERS,
  PLUGIN_TARGET_FIELD,
  isBasePluginEvent,
  isPluginCommandForTarget,
  pluginCommandRoute,
  pluginEventOwner,
  withPluginSource,
} from './plugin-event-owners.js';

import type { AcpEvent, AcpPluginCommand } from './acp.js';
import { ACP_EVENT_NAMES, parseAcpCommand, parseAcpEvent } from './acp.js';
import type {
  ApprovalDecisionEvent,
  ApprovalNoticeEvent,
  ApprovalStateEvent,
  AuditEntryEvent,
  GuardHitEvent,
} from './approvals.js';
import {
  APPROVAL_COMMAND_EVENT,
  APPROVAL_DECISION_EVENT,
  APPROVAL_NOTICE_EVENT,
  APPROVAL_STATE_EVENT,
  AUDIT_ENTRY_EVENT,
  GUARD_COMMAND_EVENT,
  GUARD_HIT_EVENT,
  parseApprovalEvent,
  parseAuditEntryEvent,
  parseGuardHitEvent,
} from './approvals.js';
import type {
  AvatarUpdatedEvent as AvatarUpdatedEventT,
  GroupsPreviewEvent as GroupsPreviewEventT,
  GroupsSessionDeletedEvent as GroupsSessionDeletedEventT,
  GroupsStateEvent as GroupsStateEventT,
  GroupsTimelineEvent as GroupsTimelineEventT,
} from './groups.js';
import {
  AVATAR_UPDATED_EVENT,
  GROUPS_COMMAND_EVENT,
  GROUPS_PREVIEW_EVENT,
  GROUPS_RUNNING_STALE_ALERT_EVENT,
  GROUPS_SESSION_DELETED_EVENT,
  GROUPS_STATE_EVENT,
  GROUPS_TIMELINE_EVENT,
  parseAvatarUpdatedEvent,
  parseGroupsPreviewEvent,
  parseGroupsSessionDeletedEvent,
  parseGroupsTimelineEvent,
} from './groups.js';
export {
  GROUPS_COMMAND_EVENT,
  GROUPS_SESSION_DELETED_EVENT,
  GROUPS_STATE_EVENT,
  GROUPS_TIMELINE_EVENT,
  AVATAR_UPDATED_EVENT,
  GROUPS_PREVIEW_EVENT,
  GROUPS_RUNNING_STALE_ALERT_EVENT,
};
export {
  AVATAR_UPLOAD_CHANNEL,
  AVATAR_GET_CHANNEL,
  parseGroupsSessionDeletedEvent,
  parseGroupsTimelineEvent,
} from './groups.js';
export type {
  AvatarUpdatedEvent,
  AvatarUploadRequest,
  AvatarView,
  GroupsPreviewEvent,
  GroupsSessionDeletedEvent,
  GroupsStateEvent,
  GroupsTimelineEvent,
} from './groups.js';

import type {
  DispatchStateEvent,
  DispatchNoticeEvent,
  TaskBoardStateEvent,
  TaskBoardLogEvent,
} from './m9.js';
import {
  DISPATCH_COMMAND_EVENT,
  DISPATCH_NOTICE_EVENT,
  DISPATCH_SERVICE,
  DISPATCH_STATE_EVENT,
  TASK_BOARD_COMMAND_EVENT,
  TASK_BOARD_LOG_EVENT,
  TASK_BOARD_STATE_EVENT,
  parseDispatchEvent,
  parseTaskBoardEvent,
} from './m9.js';
export { DISPATCH_COMMAND_EVENT, DISPATCH_STATE_EVENT, DISPATCH_NOTICE_EVENT, DISPATCH_SERVICE };
export { TASK_BOARD_COMMAND_EVENT, TASK_BOARD_STATE_EVENT, TASK_BOARD_LOG_EVENT };
export {
  DISPATCH_NOTICE_KINDS,
  isSelfReleaseView,
  isSubmittableDecision,
  parseDecisionOption,
  parseDispatchEvent,
  SCHEDULE_COMMAND_OPS,
} from './m9.js';
export type {
  DispatchNoticeKind,
  DecisionConfidence,
  DecisionGateStatus,
  DecisionGateView,
  DecisionOptionView,
  DispatchEvent,
  DispatchNoticeEvent,
  DispatchOperationView,
  DispatchStateEvent,
  DispatchStateView,
  ScheduleCommandOp,
  ScheduleView,
  SelfReleaseView,
  TaskBoardEvent,
  TaskBoardLogEvent,
  TaskBoardLogView,
  TaskBoardStateEvent,
  TaskBoardStateView,
  TaskStatus,
  TaskView,
  UsageByGroupView,
} from './m9.js';

import type { PluginChangeKind } from './hmr.js';
import { pluginChangeKind } from './hmr.js';
import { SLOT_KINDS, type IframePanelDeclaration, type SlotKind } from './slots.js';
import {
  WORKTREES_COMMAND_EVENT,
  WORKTREES_PATH_EVENT,
  WORKTREES_STATE_EVENT,
  type WorktreesPathEvent,
  type WorktreesStateEvent,
  parseWorktreesPathEvent,
  parseWorktreesStateEvent,
} from './worktrees.js';

import { PROJECTS_FILES_EVENT } from './workspace-files.js';

import type { MemoryStateEvent as MemoryStateEventT } from './memory.js';
import { MEMORY_COMMAND_EVENT, MEMORY_STATE_EVENT, parseMemoryStateEvent } from './memory.js';

import type { DispatchRulesStateEvent as DispatchRulesStateEventT } from './dispatch-rules.js';
import {
  DISPATCH_RULES_COMMAND_EVENT,
  DISPATCH_RULES_STATE_EVENT,
  parseDispatchRulesStateEvent,
} from './dispatch-rules.js';

import type { MemberFengStateEvent as MemberFengStateEventT } from './member-feng.js';
import { MEMBER_MARVIS_COMMAND_EVENT } from './member-marvis.js';
import {
  HOST_REPLY_EVENT,
  HOST_REQUEST_EVENT,
  parseHostAskRequest,
  type HostAskRequest,
} from './host-bridge.js';
export {
  TASK_HANDOFF_DOCUMENT_NAMES,
  type CanvasImportArgs,
  type CanvasImportCanceled,
  type CanvasImportFile,
  type CanvasImportResult,
  type CanvasImportSkipped,
  type CanvasExportArgs,
  type CanvasExportCanceled,
  type CanvasExportFailed,
  type CanvasExportFile,
  type CanvasExportResult,
  type TaskDeliveryFileArgs,
  type TaskDeliveryFileResult,
  type TaskHandoffCanceled,
  type TaskHandoffDocumentName,
  type TaskHandoffFileRef,
  type TaskHandoffFolderArgs,
  type TaskHandoffFolderResult,
  type TaskHandoffSessionArgs,
  type TaskHandoffSessionResult,
  type TaskHandoffWriteArgs,
  type TaskHandoffWriteResult,
} from './host-bridge.js';
import {
  MEMBER_FENG_COMMAND_EVENT,
  MEMBER_FENG_STATE_EVENT,
  parseMemberFengStateEvent,
} from './member-feng.js';

import { HEALTH_COMMAND_EVENT } from './portable.js';

export const TOKEN_HEADER = 'x-assistant-token';

export {
  KNOWLEDGE_SEARCH_MAX,
  TASK_MCP_PROTOCOL,
  TASK_CENTER_JOURNAL_FILE,
  isTaskMcpCommand,
  isTaskMcpKnowledgeCommand,
  isTaskMcpGeminiCommand,
  GEMINI_PROMPT_MAX,
  taskMcpPipeName,
  type TaskMcpGeminiCommand,
  type TaskMcpKnowledgeCommand,
} from './mcp-bridge.js';
export { cleanReportText } from './report-text.js';
export {
  renderSessionMarkdown,
  sessionRunIsEmpty,
  type SessionMarkdownOptions,
} from './session-markdown.js';
export {
  questionAnswers,
  questionFieldsFrom,
  type QuestionField,
  type QuestionOption,
} from './question-fields.js';
export {
  EMPTY_PORTABLE_UPDATE_STATE,
  MAX_RELEASE_PACKAGE_BYTES,
  RELEASE_HISTORY_DIR,
  RELEASE_MANIFEST_NAME,
  comparePortableVersions,
  isNewerBuild,
  isPortableReleaseChoices,
  isPortableUpdateState,
  isSafeUpdatePath,
  parseBuildInfo,
  parseReleaseManifest,
} from './portable-update.js';
export type {
  BuildInfo,
  PortableReleaseChoice,
  PortableUpdateFile,
  PortableUpdatePhase,
  PortableUpdateState,
  ReleaseDelta,
  ReleaseManifest,
  ReleasePackage,
} from './portable-update.js';

export const SHUTDOWN_MESSAGE_TYPE = 'shutdown';

export interface ParentShutdownCommand {
  readonly type: typeof SHUTDOWN_MESSAGE_TYPE;
}

export function isShutdownMessage(value: unknown): value is ParentShutdownCommand {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === SHUTDOWN_MESSAGE_TYPE
  );
}

export type DaemonStatus = 'running' | 'restarting' | 'stopped';

/**
 * 启动档位：正常装全部插件、只装上次可用那一组、只装安全模式那一组。
 * 插件文件始终留在磁盘上，降档只是不装载（同 VS Code 的 --disable-extensions、Obsidian 的受限模式）。
 */
export type StartMode = 'normal' | 'last-good' | 'safe';

/** 降档顺序就是这里的顺序，最后一档不能再降。 */
export const START_MODES: readonly StartMode[] = ['normal', 'last-good', 'safe'];

/** 壳→基座的档位环境变量：只由窗口壳按自己的降档状态写，基座只读不猜。 */
export const START_MODE_ENV_KEY = 'FENG_START_MODE';

/** 启动参数：以指定档位启动（托盘三项、「回到正常启动」用）。 */
export const START_MODE_ARG_PREFIX = '--启动档=';

/** 基座启动失败时停在的阶段；顺序就是实际启动顺序。 */
export type StartupStage = '读设置' | '启动基座' | '装插件';

export const STARTUP_STAGES: readonly StartupStage[] = ['读设置', '启动基座', '装插件'];

/** 启动没到握手就失败时的可展示事实：哪一步、什么错、出错的文件和行。 */
export interface StartupFailure {
  readonly stage: StartupStage;
  readonly message: string;
  /** 项目自己的源码文件；没有堆栈位置时是空串。 */
  readonly file: string;
  /** 1 起的行号；没有堆栈位置时是 0。 */
  readonly line: number;
}

/** 基座把当前启动阶段写在这个数据目录文件里；握手成功后清掉。 */
export const STARTUP_STAGE_FILE_NAME = '启动阶段.json';

export function isStartupStage(value: unknown): value is StartupStage {
  return value === '读设置' || value === '启动基座' || value === '装插件';
}

/** 读坏了、写错阶段、行号不合法都按「没有失败」处理。 */
export function parseStartupFailure(value: unknown): StartupFailure | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { stage, message, file, line } = record;
  if (
    !isStartupStage(stage) ||
    typeof message !== 'string' ||
    typeof file !== 'string' ||
    typeof line !== 'number' ||
    !Number.isInteger(line) ||
    line < 0
  ) {
    return null;
  }
  return { stage, message, file, line };
}

/** 一次降档的事实：从哪档、到哪档、什么时候、连败几次。 */
export interface StartModeSwitch {
  readonly from: StartMode;
  readonly to: StartMode;
  /** epoch 毫秒。 */
  readonly at: number;
  readonly failures: number;
}

export function isStartMode(value: unknown): value is StartMode {
  return value === 'normal' || value === 'last-good' || value === 'safe';
}

/** 不传或不认识的取值一律按正常档，避免一个写错的变量把应用锁在安全模式里。 */
export function parseStartMode(value: string | undefined): StartMode {
  return isStartMode(value) ? value : 'normal';
}

/** 一次降档里被跳过装载的插件：编号给逻辑对账，中文名给界面显示。 */
export interface SkippedPlugin {
  readonly id: string;
  readonly title: string;
}

export interface Handshake {
  readonly version: string;
  readonly port: number;
  readonly token: string;
  /** 本次基座实际所在的档位；老基座不带这一项，壳按正常档看。 */
  readonly startMode?: StartMode;
  /** 因档位被跳过装载的插件；老基座不带这一项。 */
  readonly skippedPlugins?: readonly SkippedPlugin[];
  /** 降档原因一句话；正常档为空串。老基座不带这项时按空串处理。 */
  readonly startModeReason?: string;
  /** 上次可用配置的写入时间（ISO）；老基座不带这项时按空串处理。 */
  readonly lastGoodAt?: string;
  /** 这次开库从备份恢复过才带上；没恢复或老基座不带这项。 */
  readonly storeRecovery?: StoreRecovery | null;
}

/** 开库时从备份恢复的结果：哪份备份顶了上来、什么时候恢复的。 */
export interface StoreRecovery {
  readonly restoredFrom: string;
  readonly at: number;
}

export interface HostStatus {
  readonly pid: number;
  readonly version: string;
  readonly connected: boolean;
  readonly status: DaemonStatus;
  /** 当前所在档位，界面据此提示「已退回上次可用配置 / 安全模式」。 */
  readonly startMode: StartMode;
  /** 被档位跳过装载的插件，界面只展示不改装载。 */
  readonly skippedPlugins: readonly SkippedPlugin[];
  /** 降档原因一句话；正常档为空串。 */
  readonly startModeReason: string;
  /** 上次可用配置的写入时间（ISO）；非 last-good 或没有基线时为空串。 */
  readonly lastGoodAt: string;
  /** 本次运行最近一次降档的记录；没降过档为 null。 */
  readonly startModeSwitch: StartModeSwitch | null;
  /** 基座没握手就退出时从阶段文件读到的失败；没有或读坏时为 null。 */
  readonly startupFailure: StartupFailure | null;
  /** 基座这次开库从备份恢复过时带备份路径和时刻；没恢复或老基座不带这项时为 null。 */
  readonly storeRecovery: StoreRecovery | null;
}

export const HANDSHAKE_MESSAGE_TYPE = 'handshake';

export interface HandshakeMessage extends Handshake {
  readonly type: typeof HANDSHAKE_MESSAGE_TYPE;
}

/**
 * 跳过清单只认 { id, title } 两个非空字符串。
 * 老基座发的是纯编号数组，形状对不上就整份丢掉，不半信半疑地留一半。
 */
function parseSkippedPlugins(value: unknown): SkippedPlugin[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: SkippedPlugin[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      return undefined;
    }
    const entry = item as Record<string, unknown>;
    const id = entry['id'];
    const title = entry['title'];
    if (!isNonEmptyString(id) || !isNonEmptyString(title)) {
      return undefined;
    }
    items.push({ id, title });
  }
  return items;
}

/** 握手只走 utilityProcess 的 postMessage，不从 stdout 字符串解析（token 绝不进日志）。 */
export function parseHandshakeMessage(value: unknown): HandshakeMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { version, port, token } = record;
  if (
    record['type'] !== HANDSHAKE_MESSAGE_TYPE ||
    typeof version !== 'string' ||
    version === '' ||
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    typeof token !== 'string' ||
    token === ''
  ) {
    return null;
  }
  // 档位与跳过清单是老基座没有的字段：认不出来就不写进结果，别把 undefined 塞进对象。
  const startMode = isStartMode(record['startMode']) ? record['startMode'] : undefined;
  const skippedPlugins = parseSkippedPlugins(record['skippedPlugins']);
  const startModeReason =
    typeof record['startModeReason'] === 'string' ? record['startModeReason'] : undefined;
  const lastGoodAt = typeof record['lastGoodAt'] === 'string' ? record['lastGoodAt'] : undefined;
  const storeRecovery = parseStoreRecovery(record['storeRecovery']);
  return {
    type: HANDSHAKE_MESSAGE_TYPE,
    version,
    port,
    token,
    ...(startMode !== undefined ? { startMode } : {}),
    ...(skippedPlugins !== undefined ? { skippedPlugins } : {}),
    ...(startModeReason !== undefined ? { startModeReason } : {}),
    ...(lastGoodAt !== undefined ? { lastGoodAt } : {}),
    ...(storeRecovery !== undefined ? { storeRecovery } : {}),
  };
}

/** 恢复结果只认 { restoredFrom: 非空字符串, at: 有限数字 }；缺项或坏形状整份当作没带。 */
function parseStoreRecovery(value: unknown): StoreRecovery | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const restoredFrom = record['restoredFrom'];
  const at = record['at'];
  if (!isNonEmptyString(restoredFrom) || typeof at !== 'number' || !Number.isFinite(at)) {
    return undefined;
  }
  return { restoredFrom, at };
}

/**
 * 地址文件里的档位信息：壳重拉基座后照地址文件接管，这些字段不认出来，
 * 界面就只会看到正常档、空跳过清单，备份恢复横幅也不会出现。
 * 老地址文件没有这些字段，认不出来的一项当没带，不半信半疑地留一半。
 */
export interface RuntimeAddressExtras {
  readonly startMode?: StartMode;
  readonly skippedPlugins?: readonly SkippedPlugin[];
  readonly startModeReason?: string;
  readonly lastGoodAt?: string;
  readonly storeRecovery?: StoreRecovery | null;
}

export function parseRuntimeAddressExtras(record: Record<string, unknown>): RuntimeAddressExtras {
  const startMode = isStartMode(record['startMode']) ? record['startMode'] : undefined;
  const skippedPlugins = parseSkippedPlugins(record['skippedPlugins']);
  const startModeReason =
    typeof record['startModeReason'] === 'string' ? record['startModeReason'] : undefined;
  const lastGoodAt = typeof record['lastGoodAt'] === 'string' ? record['lastGoodAt'] : undefined;
  const storeRecovery = parseStoreRecovery(record['storeRecovery']);
  return {
    ...(startMode !== undefined ? { startMode } : {}),
    ...(skippedPlugins !== undefined ? { skippedPlugins } : {}),
    ...(startModeReason !== undefined ? { startModeReason } : {}),
    ...(lastGoodAt !== undefined ? { lastGoodAt } : {}),
    ...(storeRecovery !== undefined ? { storeRecovery } : {}),
  };
}

export interface SlotSource {
  list(): readonly IframePanelDeclaration[];
}

export const PLUGIN_LOADED_EVENT = 'plugin/loaded';
export const PLUGIN_UNLOADED_EVENT = 'plugin/unloaded';
export const PLUGIN_HMR_EVENT = 'plugin/hmr';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 示例插件经基座转发给壳的两类假事件；白名单之外一律不接受。 */
export const SAMPLE_NOTIFY_EVENT = 'sample/notify';
export const SAMPLE_MEMBER_ACTIVITY_EVENT = 'sample/member-activity';
export const HEALTH_REPORT_EVENT = 'health/report';
export const SAMPLE_PLUGIN_EVENTS = [SAMPLE_NOTIFY_EVENT, SAMPLE_MEMBER_ACTIVITY_EVENT] as const;
export type SamplePluginEventName = (typeof SAMPLE_PLUGIN_EVENTS)[number];

export const NOTIFY_TEST_EVENT = 'notify/test';
export const MEMBER_ACTIVITY_EVENT = 'member/activity';

/** M6 render-run 插件命令与状态快照事件：经 plugin:event 通道转发到插件。 */
export const RENDER_RUN_COMMAND_EVENT = 'render-run/command';
export const RENDER_RUN_STATE_EVENT = 'render-run/state';

/** 主助手命令与状态事件：明文不走这两个事件，只走一次性 HTTP + 内存服务。 */
export const BUTLER_COMMAND_EVENT = 'butler/command';
export const BUTLER_STATE_EVENT = 'butler/state';

/** 任务中心 MCP 的 Gemini 命令与回执状态：外壳经基座转给 gemini-bridge。 */
export const GEMINI_BRIDGE_COMMAND_EVENT = 'gemini-bridge/command';
export const GEMINI_BRIDGE_STATE_EVENT = 'gemini-bridge/state';

/** 画布命令与回执状态：外壳把界面的画布命令经基座转给 canvas 插件，回执按 requestId 认领。 */
export const CANVAS_COMMAND_EVENT = 'canvas/command';
export const CANVAS_STATE_EVENT = 'canvas/state';
/** 写小说：界面经外壳发命令，回执走 novel/state，写作中的流式片段走 novel/event。 */
export const NOVEL_COMMAND_EVENT = 'novel/command';
export const NOVEL_STATE_EVENT = 'novel/state';
export const NOVEL_STREAM_EVENT = 'novel/event';
/** 项目工作台：界面经外壳发命令，回执和清单变化都走 projects/state，回执按 requestId 认领。 */
export const PROJECTS_COMMAND_EVENT = 'projects/command';
export const PROJECTS_STATE_EVENT = 'projects/state';
/** 随手记：整页和速记小窗经外壳发命令，回执走 quick-memo/state，按 requestId 认领。 */
export const QUICK_MEMO_COMMAND_EVENT = 'quick-memo/command';
export const QUICK_MEMO_STATE_EVENT = 'quick-memo/state';
/** 我的资源：整页经外壳发命令，回执和清单变化都走 my-resources/state，回执按 requestId 认领。 */
export const MY_RESOURCES_COMMAND_EVENT = 'my-resources/command';
export const MY_RESOURCES_STATE_EVENT = 'my-resources/state';

/** 任务中心 MCP 的资料库命令与回执状态：外壳经基座转给 knowledge 插件。 */
export const KNOWLEDGE_COMMAND_EVENT = 'knowledge/command';
export const KNOWLEDGE_STATE_EVENT = 'knowledge/state';

/** 模型服务命令与回执状态：外壳把除 setKey 外的命令经基座转给 model-services 插件。 */
export const MODEL_SERVICES_COMMAND_EVENT = 'model-services/command';
export const MODEL_SERVICES_STATE_EVENT = 'model-services/state';

/** 界面框架：提示词模板库的结果、成员总体状态（需输入、阻塞、运行中、就绪）。 */
export const UI_FRAME_COMMAND_EVENT = 'ui-frame/command';
/** 界面经外壳发给 ui-frame 的命令：提示词模板的增删改查和用一次，再加要一份总体状态。 */
export const UI_FRAME_COMMAND_OPS = [
  'listTemplates',
  'createTemplate',
  'renameTemplate',
  'updateTemplate',
  'deleteTemplate',
  'searchTemplates',
  'useTemplate',
  'overallStatus',
] as const;
export type UiFrameCommandOp = (typeof UI_FRAME_COMMAND_OPS)[number];
export function isUiFrameCommandOp(value: unknown): value is UiFrameCommandOp {
  return typeof value === 'string' && (UI_FRAME_COMMAND_OPS as readonly string[]).includes(value);
}
export const UI_FRAME_TEMPLATES_EVENT = 'ui-frame/templates';
export const UI_FRAME_OVERALL_STATUS_EVENT = 'ui-frame/overall-status';

/** 形状由发出的插件定、基座只核类型和来源就原样转的几类事件。 */
export const PASS_THROUGH_EVENT_NAMES: readonly string[] = [
  BUTLER_STATE_EVENT,
  CANVAS_STATE_EVENT,
  NOVEL_STATE_EVENT,
  NOVEL_STREAM_EVENT,
  PROJECTS_STATE_EVENT,
  QUICK_MEMO_STATE_EVENT,
  MY_RESOURCES_STATE_EVENT,
  GEMINI_BRIDGE_STATE_EVENT,
  KNOWLEDGE_STATE_EVENT,
  MODEL_SERVICES_STATE_EVENT,
  UI_FRAME_TEMPLATES_EVENT,
  UI_FRAME_OVERALL_STATUS_EVENT,
  GROUPS_RUNNING_STALE_ALERT_EVENT,
  PROJECTS_FILES_EVENT,
];

export interface PassThroughEvent {
  readonly type:
    | typeof BUTLER_STATE_EVENT
    | typeof CANVAS_STATE_EVENT
    | typeof NOVEL_STATE_EVENT
    | typeof NOVEL_STREAM_EVENT
    | typeof PROJECTS_STATE_EVENT
    | typeof QUICK_MEMO_STATE_EVENT
    | typeof MY_RESOURCES_STATE_EVENT
    | typeof GEMINI_BRIDGE_STATE_EVENT
    | typeof KNOWLEDGE_STATE_EVENT
    | typeof MODEL_SERVICES_STATE_EVENT
    | typeof UI_FRAME_TEMPLATES_EVENT
    | typeof UI_FRAME_OVERALL_STATUS_EVENT
    | typeof GROUPS_RUNNING_STALE_ALERT_EVENT
    | typeof PROJECTS_FILES_EVENT;
  readonly pluginId: string;
  readonly [key: string]: unknown;
}

export interface RenderRunStateEvent {
  readonly type: typeof RENDER_RUN_STATE_EVENT;
  readonly pluginId: string;
  readonly state: Record<string, unknown>;
}

export const SESSION_CLEANUP_COMMAND_EVENT = 'session-cleanup/command';
export const SESSION_CLEANUP_STATE_EVENT = 'session-cleanup/state';

export type PluginEventCommandName =
  | SamplePluginEventName
  | typeof RENDER_RUN_COMMAND_EVENT
  | typeof BUTLER_COMMAND_EVENT
  | typeof GEMINI_BRIDGE_COMMAND_EVENT
  | typeof CANVAS_COMMAND_EVENT
  | typeof NOVEL_COMMAND_EVENT
  | typeof PROJECTS_COMMAND_EVENT
  | typeof QUICK_MEMO_COMMAND_EVENT
  | typeof MY_RESOURCES_COMMAND_EVENT
  | typeof KNOWLEDGE_COMMAND_EVENT
  | typeof MODEL_SERVICES_COMMAND_EVENT
  | typeof APPROVAL_COMMAND_EVENT
  | typeof GUARD_COMMAND_EVENT
  | typeof GROUPS_COMMAND_EVENT
  | typeof DISPATCH_COMMAND_EVENT
  | typeof TASK_BOARD_COMMAND_EVENT
  | typeof WORKTREES_COMMAND_EVENT
  | typeof MEMORY_COMMAND_EVENT
  | typeof DISPATCH_RULES_COMMAND_EVENT
  | typeof MEMBER_FENG_COMMAND_EVENT
  | typeof MEMBER_MARVIS_COMMAND_EVENT
  | typeof HOST_REPLY_EVENT
  | typeof HEALTH_COMMAND_EVENT
  | typeof SESSION_CLEANUP_COMMAND_EVENT
  | typeof UI_FRAME_COMMAND_EVENT
  | typeof SCHEDULE_COMMAND_EVENT;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

/** 可释放资源：内核登记后按注册逆序释放。 */
export interface Disposable {
  dispose(): void | Promise<void>;
}

/** 一个服务的声明：名字唯一，依赖其它服务名。 */
export interface ServiceDefinition {
  readonly name: string;
  readonly dependencies: readonly string[];
}

/** `plugins/<id>/package.json` 里 `fengApp` 字段的结构。 */
export interface PluginManifest {
  readonly id: string;
  readonly title: string;
  /** 设置页插件列表名字下面那句说明：开着能用到什么，30 字以内 */
  readonly summary?: string;
  /** 插件中心的分类：按它给插件分组；非空字符串才带上，没写或不是字符串当没有。 */
  readonly category?: string;
  /** 后端入口（相对插件文件夹）。只有界面的插件不写，解析时当空串。 */
  readonly server: string;
  readonly client: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  /** 可选依赖：服务没提供也照常启动；写进这里的服务由插件运行时现取，不进入 inject。没写当空。 */
  readonly optional?: readonly string[];
  readonly slots: readonly string[];
  readonly permissions: readonly string[];
  /** 界面插件可向宿主申请的派活命令 op；未声明的不暴露。 */
  readonly dispatchCommands?: readonly string[];
  /** 额外只读路径：裸依赖包名 / `%ENV%`/后缀 / 固定绝对路径，由基座展开后放行只读能力。 */
  readonly readonlyPaths?: readonly string[];
  /** 插件自己的界面面板：放进哪个插槽、页面是 client/ 下哪个文件。数据文件夹里的插件靠它露出界面。 */
  readonly panels?: readonly PluginPanelSpec[];
}

export interface PluginPanelSpec {
  readonly slot: SlotKind;
  readonly title: string;
  /** 相对插件文件夹的页面，必须在 client/ 下，比如 client/index.html。 */
  readonly page: string;
  /** 面板最高多少像素；不写用 320。 */
  readonly maxHeight?: number;
}

function parsePanelSpec(value: unknown): PluginPanelSpec | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { slot, title, page, maxHeight } = record;
  if (
    !SLOT_KINDS.includes(slot as SlotKind) ||
    !isNonEmptyString(title) ||
    !isNonEmptyString(page) ||
    !/^client\/[^\\:]+$/u.test(page) ||
    page.includes('..') ||
    (maxHeight !== undefined &&
      (typeof maxHeight !== 'number' || !Number.isFinite(maxHeight) || maxHeight <= 0))
  ) {
    return null;
  }
  return {
    slot: slot as SlotKind,
    title,
    page,
    ...(maxHeight === undefined ? {} : { maxHeight }),
  };
}

export interface PluginLoadedEvent {
  readonly type: typeof PLUGIN_LOADED_EVENT;
  readonly pluginId: string;
}

export interface PluginUnloadedEvent {
  readonly type: typeof PLUGIN_UNLOADED_EVENT;
  readonly pluginId: string;
  readonly reason: string;
}

export interface PluginHmrEvent {
  readonly type: typeof PLUGIN_HMR_EVENT;
  readonly pluginId: string;
  readonly file: string;
  readonly kind?: PluginChangeKind;
}

export interface NotifyTestEvent {
  readonly type: typeof NOTIFY_TEST_EVENT;
  readonly pluginId: string;
  readonly title: string;
  readonly body: string;
  readonly taskComplete: boolean;
}

export interface MemberActivityEvent {
  readonly type: typeof MEMBER_ACTIVITY_EVENT;
  readonly pluginId: string;
  readonly memberId: string;
  readonly active: boolean;
}

export interface SessionCleanupStateEvent {
  readonly type: typeof SESSION_CLEANUP_STATE_EVENT;
  readonly pluginId: string;
  readonly [key: string]: unknown;
}

export interface HealthReportEvent {
  readonly type: typeof HEALTH_REPORT_EVENT;
  readonly pluginId: string;
  readonly report: unknown;
  readonly [key: string]: unknown;
}

export type PluginEvent =
  | HostAskRequest
  | HealthReportEvent
  | SessionCleanupStateEvent
  | PassThroughEvent
  | PluginLoadedEvent
  | PluginUnloadedEvent
  | PluginHmrEvent
  | NotifyTestEvent
  | MemberActivityEvent
  | RenderRunStateEvent
  | GroupsStateEventT
  | GroupsTimelineEventT
  | GroupsPreviewEventT
  | GroupsSessionDeletedEventT
  | AvatarUpdatedEventT
  | AcpEvent
  | ApprovalStateEvent
  | ApprovalDecisionEvent
  | ApprovalNoticeEvent
  | GuardHitEvent
  | AuditEntryEvent
  | DispatchStateEvent
  | DispatchNoticeEvent
  | TaskBoardStateEvent
  | TaskBoardLogEvent
  | WorktreesStateEvent
  | WorktreesPathEvent
  | MemoryStateEventT
  | DispatchRulesStateEventT
  | MemberFengStateEventT
  | ScheduleStateEvent
  | ScheduleNoticeEvent;

/**
 * 插件清单：没界面的插件不写 client、只有界面的插件不写 server，解析时都当空串；
 * 下游按空串过滤掉界面入口、跳过起后端。
 */
export function parsePluginManifest(value: unknown): PluginManifest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as unknown as Record<string, unknown>;
  const {
    id,
    title,
    summary: rawSummary,
    category: rawCategory,
    server,
    client: rawClient,
    provides,
    requires,
    optional,
    slots,
    permissions,
    dispatchCommands,
    readonlyPaths,
    panels,
  } = record;
  // 没写、写空串都按没有算；写了别的类型仍不合格。
  const clientValue = rawClient === undefined || rawClient === '' ? '' : rawClient;
  const serverValue = server === undefined || server === '' ? '' : server;
  // 说明没写、写空串、只写空白都当没有；写了别的类型仍不合格。
  const summaryValue = typeof rawSummary === 'string' ? rawSummary.trim() : rawSummary;
  // 分类没写、写空串、只写空白或不是字符串都当没有，不因此判清单不合格。
  const categoryValue = typeof rawCategory === 'string' ? rawCategory.trim() : undefined;
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(title) ||
    (summaryValue !== undefined && typeof summaryValue !== 'string') ||
    (serverValue !== '' && !isNonEmptyString(serverValue)) ||
    (clientValue !== '' && !isNonEmptyString(clientValue)) ||
    !isStringArray(provides) ||
    !isStringArray(requires) ||
    (optional !== undefined && !isStringArray(optional)) ||
    !isStringArray(slots) ||
    !isStringArray(permissions) ||
    (dispatchCommands !== undefined && !isStringArray(dispatchCommands)) ||
    (readonlyPaths !== undefined && !isStringArray(readonlyPaths)) ||
    (panels !== undefined && !Array.isArray(panels))
  ) {
    return null;
  }
  const parsedPanels = Array.isArray(panels) ? panels.map(parsePanelSpec) : [];
  if (parsedPanels.some((panel) => panel === null)) {
    return null;
  }
  return {
    id,
    title,
    ...(typeof summaryValue === 'string' && summaryValue !== '' ? { summary: summaryValue } : {}),
    ...(categoryValue !== undefined && categoryValue !== '' ? { category: categoryValue } : {}),
    server: serverValue,
    client: clientValue,
    provides,
    requires,
    ...(optional === undefined ? {} : { optional }),
    slots,
    permissions,
    ...(dispatchCommands === undefined ? {} : { dispatchCommands }),
    ...(readonlyPaths === undefined ? {} : { readonlyPaths }),
    ...(Array.isArray(panels) ? { panels: parsedPanels as PluginPanelSpec[] } : {}),
  };
}

/** 插件清单里的面板换成插槽声明：编号「插件编号-序号」，排在内置面板后面。 */
export function panelDeclarationsOf(manifest: PluginManifest): IframePanelDeclaration[] {
  return (manifest.panels ?? []).map((panel, index) => ({
    id: `${manifest.id}-${index + 1}`,
    pluginId: manifest.id,
    slot: panel.slot,
    title: panel.title,
    a11yTitle: panel.title,
    url: `plugin://${manifest.id}/${panel.page}`,
    maxHeight: panel.maxHeight ?? 320,
    order: 100 + index,
  }));
}

export function isServiceDefinition(value: unknown): value is ServiceDefinition {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return isNonEmptyString(record['name']) && isStringArray(record['dependencies']);
}

export function parsePluginEvent(value: unknown): PluginEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as unknown as Record<string, unknown>;
  const { type, pluginId } = record;
  if (!isNonEmptyString(pluginId)) {
    return null;
  }
  if (type === PLUGIN_LOADED_EVENT) {
    return { type: PLUGIN_LOADED_EVENT, pluginId };
  }
  const { reason } = record;
  if (type === PLUGIN_UNLOADED_EVENT && isNonEmptyString(reason)) {
    return { type: PLUGIN_UNLOADED_EVENT, pluginId, reason };
  }
  const { file } = record;
  if (type === PLUGIN_HMR_EVENT && isNonEmptyString(file)) {
    const kind = pluginChangeKind(file);
    return {
      type: PLUGIN_HMR_EVENT,
      pluginId,
      file,
      ...(kind === null ? {} : { kind }),
    };
  }
  const { title, body, taskComplete } = record;
  if (
    type === NOTIFY_TEST_EVENT &&
    isNonEmptyString(title) &&
    isNonEmptyString(body) &&
    typeof taskComplete === 'boolean'
  ) {
    return { type: NOTIFY_TEST_EVENT, pluginId, title, body, taskComplete };
  }
  const { memberId, active } = record;
  if (type === MEMBER_ACTIVITY_EVENT && isNonEmptyString(memberId) && typeof active === 'boolean') {
    return { type: MEMBER_ACTIVITY_EVENT, pluginId, memberId, active };
  }
  if (type === HEALTH_REPORT_EVENT) {
    return {
      type: HEALTH_REPORT_EVENT,
      pluginId,
      report: record['report'],
      ...(typeof record['at'] === 'number' ? { at: record['at'] } : {}),
    };
  }
  if (type === RENDER_RUN_STATE_EVENT && isRecord(record['state'])) {
    return { type: RENDER_RUN_STATE_EVENT, pluginId, state: record['state'] };
  }
  if (type === GROUPS_STATE_EVENT && isRecord(record['state'])) {
    const page = record['page'];
    return {
      type: GROUPS_STATE_EVENT,
      pluginId,
      state: record['state'],
      ...(isRecord(page) ? { page } : {}),
    };
  }
  if (type === GROUPS_TIMELINE_EVENT) {
    return parseGroupsTimelineEvent(value);
  }
  if (type === GROUPS_PREVIEW_EVENT) {
    return parseGroupsPreviewEvent(value);
  }
  if (type === GROUPS_SESSION_DELETED_EVENT) {
    return parseGroupsSessionDeletedEvent(value);
  }
  if (type === AVATAR_UPDATED_EVENT) {
    return parseAvatarUpdatedEvent(value);
  }
  if (
    type === APPROVAL_STATE_EVENT ||
    type === APPROVAL_DECISION_EVENT ||
    type === APPROVAL_NOTICE_EVENT
  ) {
    return parseApprovalEvent(value);
  }
  if (type === GUARD_HIT_EVENT) {
    return parseGuardHitEvent(value);
  }
  if (type === AUDIT_ENTRY_EVENT) {
    return parseAuditEntryEvent(value);
  }
  if (type === DISPATCH_STATE_EVENT || type === DISPATCH_NOTICE_EVENT) {
    return parseDispatchEvent(value);
  }
  if (type === TASK_BOARD_STATE_EVENT || type === TASK_BOARD_LOG_EVENT) {
    return parseTaskBoardEvent(value);
  }
  if (type === WORKTREES_STATE_EVENT) {
    return parseWorktreesStateEvent(value);
  }
  if (type === WORKTREES_PATH_EVENT) {
    return parseWorktreesPathEvent(value);
  }
  if (type === MEMORY_STATE_EVENT) {
    return parseMemoryStateEvent(value);
  }
  if (type === DISPATCH_RULES_STATE_EVENT) {
    return parseDispatchRulesStateEvent(value);
  }
  if (type === HOST_REQUEST_EVENT) {
    return parseHostAskRequest(value);
  }
  if (type === MEMBER_FENG_STATE_EVENT) {
    return parseMemberFengStateEvent(value);
  }
  if (ACP_EVENT_NAMES.includes(type as string)) {
    return parseAcpEvent(value);
  }
  if (type === SESSION_CLEANUP_STATE_EVENT) {
    return value as SessionCleanupStateEvent;
  }
  if (type === SCHEDULE_STATE_EVENT || type === SCHEDULE_NOTICE_EVENT) {
    return parseScheduleEvent(value);
  }
  if (PASS_THROUGH_EVENT_NAMES.includes(type as string)) {
    return value as PassThroughEvent;
  }
  return null;
}

export interface PluginClientEntry {
  readonly pluginId: string;
  readonly title: string;
  readonly url: string;
}

export interface PluginCatalogEntry {
  readonly pluginId: string;
  readonly title: string;
  /** 设置页插件列表名字下面那句说明；插件清单没写就没有这个键。 */
  readonly summary?: string;
  /** 插件中心的分类；插件清单没写就没有这个键，界面归「其他」。 */
  readonly category?: string;
  /** 它硬依赖的别的插件编号：去重、不含自己。 */
  readonly requires: readonly string[];
}

export interface PluginCommand {
  readonly type: 'plugin:load' | 'plugin:unload';
  readonly pluginId: string;
  readonly requestId: string;
}

/** 测试与后续事件源共用的假事件命令，只放行示例插件的两个事件名。 */
export interface PluginFireEventCommand {
  readonly type: 'plugin:event';
  readonly pluginId: string;
  readonly requestId: string;
  readonly event: PluginEventCommandName;
  readonly payload: Record<string, unknown>;
}

export type AnyPluginCommand = PluginCommand | PluginFireEventCommand | AcpPluginCommand;

export interface CommandFailure {
  readonly code: string;
  readonly message: string;
}

function isCommandFailure(value: unknown): value is CommandFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    isNonEmptyString((value as Record<string, unknown>)['code']) &&
    isNonEmptyString((value as Record<string, unknown>)['message'])
  );
}

export interface PluginStateMessage {
  readonly type: 'plugins:state';
  readonly requestId: string | null;
  readonly plugins: readonly PluginClientEntry[];
  /** 命令失败时按 requestId 回给调用方；成功回包不带这个字段。 */
  readonly error?: CommandFailure;
}

/** 一条 WS 命令最多认这几个字段：多出来的按非法命令丢弃，不让它占着消息体往上送。 */
export const MAX_PLUGIN_COMMAND_FIELDS = 8;

export function parsePluginCommand(value: unknown): AnyPluginCommand | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as unknown as Record<string, unknown>;
  if (Object.keys(record).length > MAX_PLUGIN_COMMAND_FIELDS) {
    return null;
  }
  const { type, pluginId, requestId } = record;
  if (!isNonEmptyString(pluginId) || !isNonEmptyString(requestId)) {
    return null;
  }
  if (type === 'plugin:load' || type === 'plugin:unload') {
    return { type, pluginId, requestId };
  }
  if (type === 'acp:command') {
    return parseAcpCommand(value);
  }
  if (type === 'plugin:event') {
    const { event, payload } = record;
    if (
      !(
        event === SAMPLE_NOTIFY_EVENT ||
        event === SAMPLE_MEMBER_ACTIVITY_EVENT ||
        event === RENDER_RUN_COMMAND_EVENT ||
        event === BUTLER_COMMAND_EVENT ||
        event === GEMINI_BRIDGE_COMMAND_EVENT ||
        event === KNOWLEDGE_COMMAND_EVENT ||
        event === MODEL_SERVICES_COMMAND_EVENT ||
        event === APPROVAL_COMMAND_EVENT ||
        event === GUARD_COMMAND_EVENT ||
        event === GROUPS_COMMAND_EVENT ||
        event === DISPATCH_COMMAND_EVENT ||
        event === TASK_BOARD_COMMAND_EVENT ||
        event === WORKTREES_COMMAND_EVENT ||
        event === MEMORY_COMMAND_EVENT ||
        event === DISPATCH_RULES_COMMAND_EVENT ||
        event === MEMBER_FENG_COMMAND_EVENT ||
        event === MEMBER_MARVIS_COMMAND_EVENT ||
        event === HOST_REPLY_EVENT ||
        event === HEALTH_COMMAND_EVENT ||
        event === SESSION_CLEANUP_COMMAND_EVENT ||
        event === UI_FRAME_COMMAND_EVENT ||
        event === SCHEDULE_COMMAND_EVENT ||
        event === CANVAS_COMMAND_EVENT ||
        event === NOVEL_COMMAND_EVENT ||
        event === PROJECTS_COMMAND_EVENT ||
        event === QUICK_MEMO_COMMAND_EVENT ||
        event === MY_RESOURCES_COMMAND_EVENT
      ) ||
      !isRecord(payload)
    ) {
      return null;
    }
    return {
      type: 'plugin:event' as const,
      pluginId,
      requestId,
      event,
      payload,
    };
  }
  return null;
}

function isPluginClientEntry(value: unknown): value is PluginClientEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return (
    isNonEmptyString(record['pluginId']) &&
    isNonEmptyString(record['title']) &&
    isNonEmptyString(record['url'])
  );
}

export function parsePluginStateMessage(value: unknown): PluginStateMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as unknown as Record<string, unknown>;
  const { type, requestId, plugins } = record;
  if (type !== 'plugins:state') {
    return null;
  }
  if (!Array.isArray(plugins) || !plugins.every((entry: unknown) => isPluginClientEntry(entry))) {
    return null;
  }
  if (requestId !== null && !isNonEmptyString(requestId)) {
    return null;
  }
  const rawError = record['error'];
  if (rawError !== undefined && !isCommandFailure(rawError)) {
    return null;
  }
  return {
    type,
    requestId,
    plugins,
    ...(rawError === undefined ? {} : { error: rawError }),
  };
}

export function parsePluginClientList(value: unknown): readonly PluginClientEntry[] | null {
  if (!Array.isArray(value) || !value.every((entry: unknown) => isPluginClientEntry(entry))) {
    return null;
  }
  return value;
}

export interface PluginControl {
  readonly type: PluginCommand['type'];
  readonly pluginId: string;
}

export function parsePluginControl(value: unknown): PluginControl | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as unknown as Record<string, unknown>;
  const { type, pluginId } = record;
  if ((type !== 'plugin:load' && type !== 'plugin:unload') || !isNonEmptyString(pluginId)) {
    return null;
  }
  return { type, pluginId };
}

/** 内核代管的资源种类。 */
export type PluginResourceKind =
  'timer' | 'listener' | 'child' | 'file' | 'slot' | 'service' | 'port';

export interface PluginResourceCounts {
  readonly timer: number;
  readonly listener: number;
  readonly child: number;
  readonly file: number;
  readonly slot: number;
  readonly service: number;
  readonly port: number;
  readonly total: number;
}

export interface PluginEventTarget {
  on(event: string, listener: (payload: unknown) => void): unknown;
  off(event: string, listener: (payload: unknown) => void): unknown;
}

export interface JobWriteStream {
  write(text: string): boolean;
  end(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface JobReadStream {
  setEncoding(encoding: 'utf8'): void;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  on(event: 'error' | 'close', listener: () => void): unknown;
}

export interface JobProcessHandle extends Disposable {
  readonly pid: number | null;
  readonly jobId: string;
  readonly stdin: JobWriteStream | null;
  readonly stdout: JobReadStream | null;
  readonly stderr: JobReadStream | null;
  killParent(): void;
  isAlive(): Promise<boolean>;
}

/** 单次 exec.run 的默认输出上限；超出即截断并在文本末尾标明。 */
export const EXEC_OUTPUT_LIMIT_BYTES = 1024 * 1024;
export const EXEC_TRUNCATED_MARKER = '\n[... 输出已截断]';

export interface ExecRunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly input?: string;
}

export interface ExecRunResult {
  /** 正常退出的退出码；被信号结束时为 null。 */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** 内核下发给插件的资源入口：从这里拿的资源一律由内核逆序收回。 */
export interface PluginResources {
  timer: {
    setInterval(callback: () => void, ms: number): Disposable;
    setTimeout(callback: () => void, ms: number): Disposable;
  };
  listener: {
    on(target: PluginEventTarget, event: string, handler: (payload: unknown) => void): Disposable;
  };
  child: { spawn(command: string, args: readonly string[]): Disposable & { pid: number | null } };
  /** 受控命令执行：不经 shell，等结果、可超时，输出超上限截断。 */
  exec: {
    run(command: string, args: readonly string[], options?: ExecRunOptions): Promise<ExecRunResult>;
  };
  /** Windows 作业对象代持的子进程：关闭时连孙进程一起回收，插件拿不到原生句柄。 */
  job: {
    spawn(
      command: string,
      args: readonly string[],
      options?: { readonly env?: Readonly<Record<string, string>>; readonly cwd?: string },
    ): Promise<JobProcessHandle>;
  };
  file: {
    open(path: string): Promise<Disposable & { write(text: string): Promise<void> }>;
  };
  slot: { inject(slot: string, render: () => void): Disposable };
  /** 端口由内核代持：插件只能申请，不能自选，卸载即关闭。 */
  net: { listen(host: string, port: number): Promise<Disposable & { port: number }> };
  /** 服务名由内核加「插件编号:」前缀，插件不能自带前缀，也不能覆盖别家的服务。 */
  provide(name: string, value: unknown): Disposable;
  /** 插件自己的目录，内核给出，供插件读自己的静态文件；写运行期数据请用 dataDir。 */
  readonly pluginDir: string;
  /** 插件的运行数据目录：由窗口壳算好、经基座传下来，插件写长期数据用这里，不碰用户目录。 */
  readonly dataDir: string;
}

/** 全流程只抛这一种错误：带 code 与一句人话文案，界面只显示码和文案。 */
export class AppError extends Error {
  readonly code: string;
  readonly isOperational = true;

  constructor(code: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.code = code;
  }
}

export * from './acp.js';
export * from './approvals.js';
export * from './butler-secrets.js';
export * from './settings.js';
export * from './thinking-level.js';
export * from './quick-memo.js';
export * from './slots.js';
export * from './bridge.js';
export * from './csp.js';
export * from './hmr.js';
export * from './plugin-host.js';
export * from './memory.js';
export * from './worktrees.js';
export * from './schedules.js';
export * from './schedule-plugin.js';
export * from './dispatch-rules.js';
export * from './member-registry.js';
export * from './task-center.js';
export * from './member-feng.js';
export * from './member-marvis.js';
export * from './host-bridge.js';
export * from './feng-prompt.js';
export * from './dispatch-quota.js';
export * from './dispatch-session.js';
export * from './portable.js';
export * from './local-address.js';
export * from './task-delivery.js';
// 交付收集与任务中心按名字直接取这几项；显式再导出一次，避免星号导出在云端 Node 上被同名类型遮住。
export {
  MAX_NEW_FILE_BYTES,
  MAX_TOTAL_DIFF_CHARS,
  buildArtifacts,
  diffText,
  safeRelativePath,
} from './task-delivery.js';
export * from './user-extensions.js';
export * from './user-mcp.js';
export {
  TASK_MCP_PUSH_DISPATCH_NOTICE,
  parseTaskMcpDispatchNoticePayload,
  type TaskMcpDispatchNoticePayload,
} from './task-mcp-pipe.js';
export * from './task-mcp-pipe.js';
export * from './session-scope.js';
export * from './session-model.js';
export * from './chat-mode.js';
export * from './workspace-files.js';
