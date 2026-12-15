import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification as SystemNotification,
  powerMonitor,
  powerSaveBlocker,
  screen,
  shell,
  type Tray,
} from 'electron';
import {
  ACP_EVENT_NAMES,
  APPROVAL_COMMAND_EVENT,
  APPROVAL_DECISION_EVENT,
  APPROVAL_NOTICE_EVENT,
  APPROVAL_STATE_EVENT,
  CANVAS_COMMAND_EVENT,
  CANVAS_STATE_EVENT,
  NOVEL_COMMAND_EVENT,
  PROJECTS_COMMAND_EVENT,
  QUICK_MEMO_COMMAND_EVENT,
  QUICK_MEMO_OP_LIST,
  QUICK_MEMO_STATE_EVENT,
  MY_RESOURCES_COMMAND_EVENT,
  GEMINI_BRIDGE_COMMAND_EVENT,
  GROUPS_COMMAND_EVENT,
  GROUPS_PREVIEW_EVENT,
  HEALTH_COMMAND_EVENT,
  GROUPS_STATE_EVENT,
  isStartMode,
  parseStartMode,
  START_MODE_ARG_PREFIX,
  GROUPS_TIMELINE_EVENT,
  GROUPS_SESSION_DELETED_EVENT,
  AVATAR_UPDATED_EVENT,
  GUARD_COMMAND_EVENT,
  GUARD_HIT_EVENT,
  DISPATCH_COMMAND_EVENT,
  DISPATCH_NOTICE_EVENT,
  DISPATCH_STATE_EVENT,
  SCHEDULE_COMMAND_EVENT,
  SCHEDULE_NOTICE_EVENT,
  SCHEDULE_STATE_EVENT,
  TASK_BOARD_COMMAND_EVENT,
  MODEL_SERVICES_COMMAND_EVENT,
  MODEL_SERVICES_SETTING_KEY,
  FENG_MODEL_LAUNCH_PATH,
  FENG_MODEL_LAUNCH_ROLES,
  fengModelLaunchOf,
  parseModelServices,
  TASK_BOARD_LOG_EVENT,
  TASK_BOARD_STATE_EVENT,
  WORKTREES_COMMAND_EVENT,
  WORKTREES_PATH_EVENT,
  WORKTREES_STATE_EVENT,
  MEMBER_ACTIVITY_EVENT,
  MEMBER_ATTENTION_EVENT,
  MEMORY_COMMAND_EVENT,
  isMemoryCommandOp,
  MEMORY_STATE_EVENT,
  NOTIFY_TEST_EVENT,
  parseAcpEvent,
  parsePluginControl,
  RENDER_RUN_COMMAND_EVENT,
  RENDER_RUN_STATE_EVENT,
  SAMPLE_PLUGIN_EVENTS,
  SESSION_CLEANUP_COMMAND_EVENT,
  UI_FRAME_COMMAND_EVENT,
  isUiFrameCommandOp,
  TOKEN_HEADER,
  AVATAR_GET_CHANNEL,
  BUTLER_SECRET_SET_CHANNEL,
  BUTLER_SECRET_STATUS_CHANNEL,
  BUTLER_SECRET_CLEAR_CHANNEL,
  BUTLER_SECRET_TTL_MS,
  BUTLER_COMMAND_EVENT,
  DISPATCH_RULES_COMMAND_EVENT,
  DISPATCH_RULES_STATE_EVENT,
  MEMBER_FENG_COMMAND_EVENT,
  MEMBER_MARVIS_COMMAND_EVENT,
  HOST_BUTLER_ASK_CHANNEL,
  parseButlerSecretAskRequest,
  parseButlerSecretRefRequest,
  parseButlerSecretSetRequest,
  type AcpEvent,
  type DaemonStatus,
  type Handshake,
  type StartMode,
  type StartModeSwitch,
  type NotifyTestEvent,
  type MemberActivityEvent,
  type PluginClientEntry,
  type PluginEvent,
  type PluginEventCommandName,
  type SamplePluginEventName,
  type PortableActionResult,
  type PortableReleaseChoice,
  type PortableStateView,
  type PortableUpdateState,
  type SettingsView,
  type StoreFaultMessage,
  type StartupFailure,
  type MemberHealthReportView,
  type DispatchQuota,
  type DispatchStateView,
  type ScheduleView,
  type MemoryHomeChoiceResult,
  type MemoryHomeState,
  type UserPluginView,
  type UserThemeView,
  USER_PLUGINS_DIR_NAME,
  USER_THEMES_DIR_NAME,
} from '@feng/contracts';
import { createModelServicesForward } from './src/model-services-ipc-forward';
import { getUserPlugins, listUserThemes } from './src/user-extensions';
import { extensionSourceDir, prepareExtensionDir } from './src/gemini-extension';
import { getAppInfo } from './src/app-info';
import {
  installGlobalShortcut,
  installQuickMemoShortcut,
  setQuickMemoShortcutActive,
  setQuickAskShortcutEnabled,
  setQuickMemoShortcutEnabled,
  activeQuickMemoAccelerator,
  setShortcutRecording,
  SHORTCUT_RECORDING_CHANNEL,
  updateQuickAskShortcut,
  updateQuickMemoShortcut,
  lastShortcutStatus,
  lastQuickMemoShortcutStatus,
  SHORTCUT_STATUS_GET_CHANNEL,
  QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL,
} from './src/global-shortcut';
import {
  QUICK_ASK_SETTING_KEY,
  DEFAULT_QUICK_ASK_ACCELERATOR,
  QUICK_MEMO_SETTING_KEY,
  DEFAULT_QUICK_MEMO_ACCELERATOR,
  QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY,
  QUICK_ASK_ENABLED_SETTING_KEY,
  QUICK_MEMO_ENABLED_SETTING_KEY,
  QUICK_MEMO_ALWAYS_ON_TOP_SETTING_KEY,
} from '@feng/contracts';
import {
  CAPTURE_SIZE,
  createQuickMemoHost,
  FLOAT_SIZE,
  QUICK_MEMO_FLOAT_CHANNEL,
  QUICK_MEMO_INVOKE_CHANNEL,
  QUICK_MEMO_PLUGIN_ID,
} from './src/quick-memo-window';
import { captureHtml, floatButtonHtml, pageDataUrl } from './src/quick-memo-pages';
import { handleToDecimal, probeForegroundWindow } from './src/foreground-window';
import { ACP_DRIVER_PLUGIN_ID, PLUGIN_TARGET_FIELD } from '@feng/contracts';
import { HOST_PLUGIN_EVENT_CHANNEL, isRendererEvent } from './src/renderer-events';
import {
  connectBaseEvents,
  HOST_CONNECTION_CHANNEL,
  HOST_PLUGIN_HMR_CHANNEL,
  HOST_PLUGINS_CHANNEL,
  HOST_PLUGIN_CONTROL_CHANNEL,
  HOST_PLUGIN_ERROR_CHANNEL,
  HOST_SETTINGS_CHANNEL,
  toCommandError,
  type BaseEventController,
  type ShellCommand,
} from './src/base-events';
import {
  matchRunningBase,
  retireRunningBase,
  startSupervisedBase,
  updateStartAddressTimeoutMs,
  type DaemonState,
  type SupervisedDaemon,
} from './src/daemon';
import { checkWithSettingsGate, createPortableUpdateService } from './src/portable-update';
import { createShellLog } from './src/shell-log';
import { PORTABLE_LAYOUT, portableRootOf } from './src/portable-layout';
import { createKnowledgeFileValidator } from './src/knowledge-file-validator';
import { createButlerSecretManager, createButlerSecretStore } from './src/butler-secrets';
import { handleModelSecretCommand } from './src/model-secret';
import {
  ensureMemoryHome,
  hasCoreMemoryFile,
  MEMORY_HOME_DIR_NAME,
  memoryFolderProblem,
  memoryHomeNeedsChoice,
  memoryHomeSettings,
  memoryHomeSwitchSettings,
  probeMemoryHome,
  type MemoryTemplateDeps,
} from './src/memory-template';
import {
  decideLoginItemDefault,
  createsWindowOnStartup,
  isLoginStartArg,
  LOGIN_ITEM_DEFAULTED_KEY,
  loginItemTarget,
  readLoginItem,
  relaunchArgs,
  startedAtLogin,
  writeLoginItem,
} from './src/login-item';
import { HOST_REPLY_EVENT, handleHostRequest, type HostBridgeDeps } from './src/host-bridge';
import { createCanvasImportHost } from './src/canvas-import';
import { createCanvasExportHost } from './src/canvas-export';
import {
  copyFile as copyFileAsync,
  lstat as lstatAsync,
  mkdir as mkdirAsync,
  readFile as readFileAsync,
  readdir as readdirAsync,
  realpath as realpathAsync,
  rm as rmAsync,
  stat as statAsync,
  writeFile as writeFileAsync,
} from 'node:fs/promises';
import { createKnowledgeForward, KNOWLEDGE_FORWARD_TIMEOUT_MS } from './src/knowledge-ipc-forward';
import {
  centerResultOf,
  createTaskDeliveryFileValidator,
  findTaskOf,
  manifestOfTask,
} from './src/task-delivery-file-validator';
import { createButlerSecretPushClient } from './src/butler-secret-push';
import { shellSafeStorage } from './src/safe-storage';
import { STARTUP_HANDSHAKE_TIMEOUT_MS, readFailuresPerStepOverride } from './src/recovery';
import { resolveDataDirs, resolveRuntimeDataDirs } from './src/data-root';
import {
  isFullScreenToggle,
  readPlacement,
  WINDOW_PLACEMENT_FILE,
  writePlacement,
} from './src/window-placement';
import { seedFengHome } from './src/feng-home';
import {
  type JournalSend,
  replayJournalOnStartup,
  replayTaskCenterJournal,
} from './src/task-center-journal';
import { createTaskCenterStore, openStore } from '@feng/store';
import { DATA_ROOT_ARG_PREFIX, dataDirOverride } from './src/data-dir';
import type { DataBlock } from './src/data-blocker-page';
import {
  assessOpen,
  nextPortableRecord,
  probeDataDirs,
  readPortableRecord,
  resolveProgramRoot,
  writePortableRecord,
} from './src/portable';
import {
  APP_USER_MODEL_ID,
  ensureStartMenuShortcut,
  inspectStartMenu,
  placeStartMenuShortcut,
  removeStartMenuShortcut,
  type StartMenuDeps,
} from './src/start-menu';
import { launchLogin, type LoginLaunchDeps } from './src/login-launcher';
import {
  createStateWaiter,
  readGroupsSnapshot,
  runFirstOpen,
  type GroupsSnapshot,
} from './src/first-run';
import { installNavigationGuards } from './src/navigation';
import {
  attachPreviewProtocol,
  createPreviewController,
  installPreviewIsolation,
  isAllowedPreviewFrameNavigation,
  isAllowedPreviewNavigation,
  isPreviewTestMode,
  previewSession,
  registerPreviewIpc,
  PREVIEW_CHANNELS,
  type PreviewController,
  type PreviewViewLike,
} from './src/preview-view';
import {
  isButlerCommandOp,
  isDispatchRulesCommandOp,
  isGeminiBridgeCommandOp,
  isHealthCommandOp,
  isMemberFengCommandOp,
  isModelServicesCommandOp,
  isMemberMarvisCommandOp,
  isTaskBoardCommandOp,
  isTaskCenterUserAction,
  taskCenterUserInput,
  TASK_CENTER_USER_ACTIONS,
} from './src/plugin-command-whitelist';
import { buildHostStatus, DAEMON_STATUS_CHANNEL, HOST_STATUS_CHANNEL } from './src/host-status';
import { TITLE_BAR_COLORS_CHANNEL, TITLE_BAR_HEIGHT, titleBarColorsOf } from './src/title-bar';
import {
  attachPluginProtocol,
  attachUiProtocol,
  isAllowedOrigin,
  registerAppScheme,
} from './src/ui-protocol';
import {
  getSettings,
  patchSettings,
  restoreSetting,
  restoreSettings,
  restoreSettingsGroup,
  queryAudit,
  type AuditRowView,
} from './src/settings-client';
import {
  createNotifier,
  settingsFromValues,
  type NotificationOptions,
  type NotifySettings,
} from './src/notify';
import {
  APP_ICON_PATH,
  createShellQuitter,
  createTray,
  createTrayActivityTracker,
  handleWindowClose,
  refreshTray,
  TRAY_COMMAND_CHANNEL,
  TRAY_COMMAND_TAKE_CHANNEL,
  type TrayCommand,
  notifyTrayHideOnce,
  quitScopeOf,
  setTrayMode,
  type ShellQuitTrigger,
  TRAY_HIDE_NOTICE_SETTING_KEY,
  type TrayHandlers,
} from './src/tray';
import {
  cleanupDispatchTempFiles,
  dispatchConfigPath,
  ensureDispatchConfig,
  patchDispatchMember,
  readDispatchConfig,
  readDispatchQuota,
  readRemovedExecutions,
} from './src/dispatch-config';
import {
  createHealthCheckRunner,
  parseMemberHealthReport,
  shouldClearHealthOnUnload,
} from './src/member-health';
import { createWakeLockController, type WakeLockStatus } from './src/wake-lock';

const SETTINGS_GET_CHANNEL = 'settings:get';
const SETTINGS_PATCH_CHANNEL = 'settings:patch';
const SETTINGS_RESTORE_CHANNEL = 'settings:restore';
const SETTINGS_RESTORE_KEY_CHANNEL = 'settings:restore-key';
const SETTINGS_RESTORE_GROUP_CHANNEL = 'settings:restore-group';
const DISPATCH_GET_CHANNEL = 'dispatch:get';
const DISPATCH_PATCH_CHANNEL = 'dispatch:patch';
const FILE_PICKER_CHANNEL = 'file:pick';
const RESTART_BASE_CHANNEL = 'host:restart-base';
const HOST_START_MODE_CHANNEL = 'host:start-mode';
const SET_START_MODE_CHANNEL = 'host:set-start-mode';
const HOST_FIRE_PLUGIN_EVENT_CHANNEL = 'host:fire-plugin-event';
const HOST_ACP_COMMAND_CHANNEL = 'host:acp-command';
const HOST_RENDER_RUN_COMMAND_CHANNEL = 'host:render-run-command';
const HOST_APPROVAL_COMMAND_CHANNEL = 'host:approval-command';
const HOST_SESSION_CLEANUP_COMMAND_CHANNEL = 'host:session-cleanup-command';
const HOST_GEMINI_BRIDGE_COMMAND_CHANNEL = 'host:gemini-bridge-command';
const HOST_CANVAS_COMMAND_CHANNEL = 'host:canvas-command';
const HOST_NOVEL_COMMAND_CHANNEL = 'host:novel-command';
const HOST_PROJECTS_COMMAND_CHANNEL = 'host:projects-command';
const HOST_QUICK_MEMO_COMMAND_CHANNEL = 'host:quick-memo-command';
const HOST_MY_RESOURCES_COMMAND_CHANNEL = 'host:my-resources-command';
const CANVAS_PUT_ASSET_CHANNEL = 'canvas:putAsset';
const HOST_HEALTH_COMMAND_CHANNEL = 'host:health-command';
const HOST_TASK_BOARD_COMMAND_CHANNEL = 'host:task-board-command';
const HOST_UI_FRAME_COMMAND_CHANNEL = 'host:ui-frame-command';
const HOST_GUARD_COMMAND_CHANNEL = 'host:guard-command';
const HOST_AUDIT_QUERY_CHANNEL = 'host:audit-query';
const HOST_GROUPS_COMMAND_CHANNEL = 'host:groups-command';
const HOST_WORKTREES_COMMAND_CHANNEL = 'host:worktrees-command';
const HOST_DISPATCH_COMMAND_CHANNEL = 'host:dispatch-command';
const HOST_DISPATCH_STATE_CHANNEL = 'host:dispatch-state';
const HOST_DISPATCH_NOTICE_CHANNEL = 'host:dispatch-notice';
const QUOTA_SET_MANUAL_CHANNEL = 'quota:set-manual';
const HOST_DISPATCH_RULES_COMMAND_CHANNEL = 'host:dispatch-rules-command';
const HOST_MEMBER_FENG_COMMAND_CHANNEL = 'host:member-feng-command';
const HOST_MEMBER_MARVIS_COMMAND_CHANNEL = 'host:member-marvis-command';
const HOST_BUTLER_COMMAND_CHANNEL = 'host:butler-command';
const HOST_MEMORY_COMMAND_CHANNEL = 'host:memory-command';
const HOST_SCHEDULE_COMMAND_CHANNEL = 'host:schedule-command';

/** 定时任务插件的命令白名单：界面只能转这几条给它。 */
const SCHEDULE_COMMAND_OPS: readonly string[] = [
  'schedule-add',
  'schedule-pause',
  'schedule-resume',
  'schedule-remove',
  'schedule-list',
  'schedule-set-catchup',
];
const HOST_KNOWLEDGE_COMMAND_CHANNEL = 'host:knowledge-command';
const HOST_KNOWLEDGE_RECOMMEND_CHANNEL = 'host:knowledge-recommend-command';
const HOST_KNOWLEDGE_PASSAGES_CHANNEL = 'host:knowledge-passages-command';
const KNOWLEDGE_STATE_EVENT = 'knowledge/state';
const HOST_MODEL_SERVICES_COMMAND_CHANNEL = 'host:model-services-command';
const MODEL_SERVICES_STATE_EVENT = 'model-services/state';
const FENG_LAUNCH_OP = 'fengLaunch';
const HOST_LOGIN_ITEM_COMMAND_CHANNEL = 'host:login-item-command';
const HOST_PICK_FOLDER_CHANNEL = 'host:pick-folder';
const CONTROLLED_FILE_COMMAND_CHANNEL = 'host:controlled-file-command';
const PORTABLE_STATE_CHANNEL = 'portable:state';
const PORTABLE_STATE_CHANGED_CHANNEL = 'portable:state-changed';
const PORTABLE_STORAGE_RECONNECT_CHANNEL = 'portable:storage-reconnect';
const PORTABLE_START_MENU_CHANNEL = 'portable:start-menu';
const PORTABLE_OPEN_LOGIN_CHANNEL = 'portable:open-login';
const PORTABLE_DATA_ROOT_RETRY_CHANNEL = 'portable:data-root-retry';
const PORTABLE_DATA_ROOT_CHOOSE_CHANNEL = 'portable:data-root-choose';
const MEMORY_HOME_STATE_CHANNEL = 'memory-home:state';
const MEMORY_HOME_CHOOSE_CHANNEL = 'memory-home:choose';
const USER_PLUGINS_CHANNEL = 'extensions:user-plugins';
const USER_THEMES_CHANNEL = 'extensions:user-themes';
const EXTENSION_FOLDER_CHANNEL = 'extensions:open-folder';
const PORTABLE_OPEN_LOGS_CHANNEL = 'portable:open-logs';
const PORTABLE_UPDATE_CHANNEL = 'portable:update';
const PORTABLE_UPDATE_CHANGED_CHANNEL = 'portable:update-changed';
const PORTABLE_UPDATE_RELEASES_CHANNEL = 'portable:update-releases';

interface ShellDebugState {
  readonly notifications: readonly NotificationOptions[];
  readonly notifySettings: NotifySettings;
  readonly wakeLock: WakeLockStatus;
  readonly acpEvents: readonly AcpEvent[];
  readonly canvasStates: readonly Record<string, unknown>[];
  readonly renderRunStates: readonly Record<string, unknown>[];
  readonly approvalStates: readonly Record<string, unknown>[];
  readonly approvalDecisions: readonly Record<string, unknown>[];
  readonly approvalNotices: readonly Record<string, unknown>[];
  readonly guardHits: readonly Record<string, unknown>[];
  readonly auditRows: readonly AuditRowView[];
  readonly groupStates: readonly Record<string, unknown>[];
  readonly groupTimelines: readonly Record<string, unknown>[];
  readonly groupPreviews: readonly Record<string, unknown>[];
  readonly avatarViews: readonly Record<string, unknown>[];
  readonly dispatchStates: readonly Record<string, unknown>[];
  readonly dispatchNotices: readonly Record<string, unknown>[];
  readonly taskBoardStates: readonly Record<string, unknown>[];
  readonly taskBoardLogs: readonly Record<string, unknown>[];
  readonly worktreeStates: readonly Record<string, unknown>[];
  readonly worktreePaths: readonly Record<string, unknown>[];
  readonly memoryStates: readonly Record<string, unknown>[];
  readonly realNotificationShowCount: number;
  healthCheckCount: number;
  setHealthReport?: (value: unknown) => void;
  getHealthReport?: () => MemberHealthReportView | null;
  /** 只在 e2e 挂：替外面的调度给任务中心发动作，带调度身份；界面那条路只认用户。 */
  taskCenterCommand?: (payload: Record<string, unknown>) => Promise<unknown>;
  /** 只在 e2e 挂：替成员那头给工作副本发命令（打撤回点、登记撤不回的动作），界面那条路不放这两样。 */
  worktreesCommand?: (payload: Record<string, unknown>) => Promise<unknown>;
}

const debugState: ShellDebugState = {
  notifications: [],
  notifySettings: { mode: 'always', sound: true, quietHours: 'off', taskCompletion: true },
  wakeLock: { enabled: true, id: null, activeMembers: [] },
  acpEvents: [],
  canvasStates: [],
  renderRunStates: [],
  approvalStates: [],
  approvalDecisions: [],
  approvalNotices: [],
  guardHits: [],
  auditRows: [],
  groupStates: [],
  groupTimelines: [],
  groupPreviews: [],
  avatarViews: [],
  dispatchStates: [],
  dispatchNotices: [],
  taskBoardStates: [],
  taskBoardLogs: [],
  worktreeStates: [],
  worktreePaths: [],
  memoryStates: [],
  realNotificationShowCount: 0,
  healthCheckCount: 0,
};

/**
 * 端到端调试快照只在端到端（FENG_E2E_HIDDEN=1）和源码运行时记：装好的风平时用，
 * 主进程不再无上限地攒插件事件，私有内存不随派活时长一直涨。
 */
const debugRecording = process.env['FENG_E2E_HIDDEN'] === '1' || !app.isPackaged;
/** 整份状态快照留最后几份，逐条事件留最后几条；端到端断言读的是末尾、整体计数和最近几条。 */
const DEBUG_SNAPSHOT_KEEP = 50;
const DEBUG_EVENT_KEEP = 500;
/** acp 事件端到端会从绝对下标往后读（m9-global-pause 的 eventsBeforeChat），留得比别的逐条事件宽。 */
const DEBUG_ACP_EVENT_KEEP = 2000;

type DebugListKey =
  | 'acpEvents'
  | 'canvasStates'
  | 'renderRunStates'
  | 'approvalStates'
  | 'approvalDecisions'
  | 'approvalNotices'
  | 'guardHits'
  | 'groupStates'
  | 'groupTimelines'
  | 'groupPreviews'
  | 'avatarViews'
  | 'dispatchStates'
  | 'dispatchNotices'
  | 'taskBoardStates'
  | 'taskBoardLogs'
  | 'worktreeStates'
  | 'worktreePaths'
  | 'memoryStates';

const debugKeepLimit: Record<DebugListKey, number> = {
  acpEvents: DEBUG_ACP_EVENT_KEEP,
  canvasStates: DEBUG_EVENT_KEEP,
  renderRunStates: DEBUG_SNAPSHOT_KEEP,
  approvalStates: DEBUG_EVENT_KEEP,
  approvalDecisions: DEBUG_EVENT_KEEP,
  approvalNotices: DEBUG_EVENT_KEEP,
  guardHits: DEBUG_EVENT_KEEP,
  groupStates: DEBUG_SNAPSHOT_KEEP,
  groupTimelines: DEBUG_SNAPSHOT_KEEP,
  groupPreviews: DEBUG_EVENT_KEEP,
  avatarViews: DEBUG_EVENT_KEEP,
  dispatchStates: DEBUG_SNAPSHOT_KEEP,
  dispatchNotices: DEBUG_EVENT_KEEP,
  taskBoardStates: DEBUG_SNAPSHOT_KEEP,
  taskBoardLogs: DEBUG_EVENT_KEEP,
  worktreeStates: DEBUG_SNAPSHOT_KEEP,
  worktreePaths: DEBUG_EVENT_KEEP,
  memoryStates: DEBUG_EVENT_KEEP,
};

/** 记一份调试快照：没在记就整条跳过；记的每一份 push 完就裁到上限（整份换的写法照 auditRows）。 */
function recordDebug(key: DebugListKey, value: unknown): void {
  if (!debugRecording) return;
  const list = debugState[key] as unknown as unknown[];
  list.push(value);
  const limit = debugKeepLimit[key];
  if (list.length > limit) list.splice(0, list.length - limit);
}

// PDF 探针开关在主进程启动时定一次；正式包一律不开，结果经启动参数递给 preload。
const previewTestMode = isPreviewTestMode(process.env, app.isPackaged);
// 只有 e2e 启动的主进程挂注入探针；渲染进程没有这条 IPC，也不能伪造体检结论。
if (process.env['FENG_E2E_HIDDEN'] === '1') {
  debugState.setHealthReport = (value: unknown): void => {
    acceptHealthReport(value);
  };
  debugState.getHealthReport = () => latestHealthReport;
  debugState.taskCenterCommand = (payload) =>
    sendM7PluginCommand('task-board', TASK_BOARD_COMMAND_EVENT, { ...payload, op: 'center' });
  debugState.worktreesCommand = (payload) =>
    sendM7PluginCommand('worktrees', WORKTREES_COMMAND_EVENT, payload);
}
// e2e 读主进程判定结果；不进渲染进程、不进日志。正式包平时不挂，免得留一份没人读的状态。
if (debugRecording) {
  (globalThis as typeof globalThis & { __fengAppDebug?: ShellDebugState }).__fengAppDebug =
    debugState;
}

const notifier = createNotifier((options) => {
  if (process.env['FENG_TEST_NOTIFY'] === '1') {
    (debugState.notifications as NotificationOptions[]).push(options);
    return { show: () => undefined };
  }
  const notification = new SystemNotification({
    title: options.title,
    body: options.body,
    silent: options.silent,
  });
  return {
    show: () => {
      (debugState as { realNotificationShowCount: number }).realNotificationShowCount += 1;
      notification.show();
    },
  };
});
const wakeLock = createWakeLockController(powerSaveBlocker);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只留数组里的字符串；不是数组当空。 */
function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function refreshDebugState(): void {
  (debugState as { notifySettings: NotifySettings }).notifySettings = notifierSettings;
  (debugState as { wakeLock: WakeLockStatus }).wakeLock = wakeLock.status();
}

type QuotaWindowSource = 'auto_error' | 'auto_status' | 'manual';

interface QuotaWindowField {
  readonly resetAt: number;
  readonly source: QuotaWindowSource;
  readonly observedAt: number;
  readonly remainingPercent: number | null;
  readonly exhausted: boolean;
}

interface QuotaRowField {
  readonly memberId: string;
  readonly account: string;
  readonly display: string | null;
  readonly current: boolean;
  readonly suspectSwitched: boolean;
  readonly five_hour?: QuotaWindowField;
  readonly weekly?: QuotaWindowField;
}

interface QuotaManualField {
  readonly memberId: string;
  readonly account: string;
  readonly window: 'five_hour' | 'weekly';
  readonly resetAt: number;
  readonly now?: number;
}

interface QuotaWindowsApi {
  readonly loadQuotaWindows: (dir: string) => Record<string, unknown>;
  readonly saveQuotaWindows: (dir: string, data: unknown) => boolean;
  readonly mergeQuotaWindow: (
    data: unknown,
    event: Record<string, unknown>,
  ) => Record<string, unknown>;
  readonly quotaView: (data: unknown, now: number) => Record<string, unknown>;
}

interface QuotaAccountApi {
  readonly currentAccount: (memberId: string, env: NodeJS.ProcessEnv) => string | null;
}

/** 派活配置在哪：设了 FENG_DISPATCH_CONFIG（测试、开发）就照它，否则是数据目录「设置」里那份。 */
function defaultDispatchConfigFile(): string {
  return join(dataDirs.settings, '派活配置.json');
}

function dispatchConfigFile(): string {
  return dispatchConfigPath(process.env, defaultDispatchConfigFile());
}

/** 读过的名额按文件改动时间留一份：派活每报一次状态就要比一次指纹，不每次都重读文件。 */
let quotaCache: { file: string; mtimeMs: number; quota: DispatchQuota | null } | null = null;

function currentDispatchQuota(): DispatchQuota | null {
  const file = dispatchConfigFile();
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    mtimeMs = -1;
  }
  if (quotaCache !== null && quotaCache.file === file && quotaCache.mtimeMs === mtimeMs) {
    return quotaCache.quota;
  }
  const quota = mtimeMs < 0 ? null : readDispatchQuota(file);
  quotaCache = { file, mtimeMs, quota };
  return quota;
}

/** 插件数据目录下的额度窗口；外壳和派活插件读写同一份文件。 */
function quotaDataDir(): string {
  return join(dataDirs.pluginData, 'dispatch');
}

/** 插件里的 .mjs 不让 tsc 解析，按运行时路径导入，和任务管道那条路一样。 */
function quotaModuleUrl(file: string): string {
  return pathToFileURL(join(__dirname, '..', '..', '..', 'plugins', 'dispatch', file)).href;
}

function quotaWindowField(value: unknown): QuotaWindowField | undefined {
  if (!isRecord(value)) return undefined;
  const resetAt = value['resetAt'];
  const source = value['source'];
  if (
    typeof resetAt !== 'number' ||
    !Number.isFinite(resetAt) ||
    (source !== 'auto_error' && source !== 'auto_status' && source !== 'manual')
  ) {
    return undefined;
  }
  const observedAt = value['observedAt'];
  const remainingPercent = value['remainingPercent'];
  return {
    resetAt,
    source,
    observedAt: typeof observedAt === 'number' && Number.isFinite(observedAt) ? observedAt : 0,
    remainingPercent:
      typeof remainingPercent === 'number' && Number.isFinite(remainingPercent)
        ? remainingPercent
        : null,
    exhausted: value['exhausted'] === true,
  };
}

/** 额度窗口按成员、账号摊平成行；当前账号排本成员第一，别的一律照原样带出。 */
function quotaRowsFromView(
  view: Record<string, unknown>,
  current: Readonly<Record<string, string | null>>,
): QuotaRowField[] {
  const rows: QuotaRowField[] = [];
  for (const [memberId, accounts] of Object.entries(view)) {
    if (!isRecord(accounts)) continue;
    const memberRows: QuotaRowField[] = [];
    for (const [account, value] of Object.entries(accounts)) {
      if (!isRecord(value)) continue;
      const display = typeof value['display'] === 'string' ? value['display'] : null;
      const fiveHour = quotaWindowField(value['five_hour']);
      const weekly = quotaWindowField(value['weekly']);
      memberRows.push({
        memberId,
        account,
        display,
        current: (current[memberId] ?? null) === account,
        suspectSwitched: value['suspectSwitched'] === true,
        ...(fiveHour === undefined ? {} : { five_hour: fiveHour }),
        ...(weekly === undefined ? {} : { weekly }),
      });
    }
    memberRows.sort((a, b) => Number(b.current) - Number(a.current));
    rows.push(...memberRows);
  }
  return rows;
}

/** 读额度窗口文件和当下账号，算出界面和派活状态都要带的那一份行。 */
let latestQuotaState: {
  view: Record<string, unknown>;
  current: Readonly<Record<string, string | null>>;
} = { view: {}, current: {} };
let latestQuotaRows: readonly QuotaRowField[] = [];

async function refreshQuotaState(now = Date.now()): Promise<void> {
  const [quotaWindows, quotaAccount] = await Promise.all([
    import(quotaModuleUrl('quota-windows.mjs')) as Promise<QuotaWindowsApi>,
    import(quotaModuleUrl('quota-account.mjs')) as Promise<QuotaAccountApi>,
  ]);
  const view = quotaWindows.quotaView(quotaWindows.loadQuotaWindows(quotaDataDir()), now);
  const current: Record<string, string | null> = {};
  for (const memberId of Object.keys(view)) {
    current[memberId] = quotaAccount.currentAccount(memberId, process.env);
  }
  latestQuotaState = { view, current };
  latestQuotaRows = quotaRowsFromView(view, current);
}

/** 手填一档后把新行推给界面：群状态给活动栏的 store，派活状态给设置页。 */
function pushQuotaRowsToWindow(manual?: QuotaManualField): void {
  if (latestGroupsState !== null) {
    const prior = (latestGroupsState as unknown as Record<string, unknown>)['state'];
    const state: Record<string, unknown> = {
      ...(isRecord(prior) ? prior : {}),
      quota: {
        ...latestQuotaState,
        ...(manual === undefined ? {} : { manual }),
      },
    };
    sendToWindow(HOST_PLUGIN_EVENT_CHANNEL, { ...latestGroupsState, state });
  }
  if (latestDispatchState !== null) {
    const state = { ...latestDispatchState, quotaRows: latestQuotaRows };
    latestDispatchState = state;
    sendToWindow(HOST_DISPATCH_STATE_CHANNEL, state);
  }
}

/**
 * 把成员名额（上限、休息、在岗）交给派活插件。同一份指纹 10 秒内只交一次：
 * 万一派活那头一直对不上，也不会你来我往地刷。
 */
let quotaPushInFlight = false;
let lastQuotaPush: { stamp: string | null; at: number } | null = null;
const QUOTA_REPUSH_MS = 10_000;

function pushDispatchQuota(): void {
  // 名册跟名额同一份配置：名额指纹一变，名册也照这一轮交过去。
  pushDispatchRoster();
  if (baseEvents === null || quotaPushInFlight) return;
  const quota = currentDispatchQuota();
  const stamp = quota?.stamp ?? null;
  if (
    lastQuotaPush !== null &&
    lastQuotaPush.stamp === stamp &&
    Date.now() - lastQuotaPush.at < QUOTA_REPUSH_MS
  ) {
    return;
  }
  quotaPushInFlight = true;
  lastQuotaPush = { stamp, at: Date.now() };
  void refreshQuotaState().then(
    () => pushQuotaRowsToWindow(),
    (error: unknown) => console.warn('按账号的额度行没算出来：', error),
  );
  void sendM7PluginCommand('dispatch', DISPATCH_COMMAND_EVENT, { op: 'memberQuota', quota })
    .catch((error: unknown) => {
      console.warn('成员名额没交给派活：', error);
    })
    .finally(() => {
      quotaPushInFlight = false;
    });
}

/** 派活报来的指纹和配置对不上（刚装好、重载过、配置刚改过），就再交一次。 */
function syncDispatchQuota(state: DispatchStateView): void {
  if ((state.quotaStamp ?? null) !== (currentDispatchQuota()?.stamp ?? null)) {
    pushDispatchQuota();
  }
}

/** BEGIN 名册推送：主进程拿到已装载清单才把名册交给分工规则；这段由单测直接取源码验行为。 */
const DISPATCH_RULES_PLUGIN_ID = 'dispatch-rules';

interface RosterQuota {
  readonly stamp: string;
  readonly members: Readonly<Record<string, { readonly limit: number | null }>>;
}
interface RosterEvent {
  readonly type: string;
  readonly pluginId?: string;
}
interface DispatchRosterDeps {
  readonly send: (payload: Record<string, unknown>) => Promise<unknown>;
  readonly quota: () => RosterQuota | null;
  readonly removed: () => readonly string[];
  readonly now: () => number;
  readonly warn: (error: unknown) => void;
  readonly repushMs: number;
}

function createDispatchRosterPush(deps: DispatchRosterDeps) {
  let loaded: ReadonlySet<string> | null = null;
  let inFlight = false;
  let last: { stamp: string | null; at: number } | null = null;
  function ready(): boolean {
    return loaded?.has(DISPATCH_RULES_PLUGIN_ID) === true;
  }
  function push(): void {
    if (!ready() || inFlight) return;
    const quota = deps.quota();
    const stamp = quota?.stamp ?? null;
    if (last !== null && last.stamp === stamp && deps.now() - last.at < deps.repushMs) return;
    inFlight = true;
    const members: Record<string, number | null> = {};
    for (const [memberId, entry] of Object.entries(quota?.members ?? {})) {
      members[memberId] = entry.limit;
    }
    void Promise.resolve(deps.send({ op: 'roster', members, removed: deps.removed(), stamp }))
      .then(
        () => {
          last = { stamp, at: deps.now() };
        },
        (error: unknown) => {
          // 没交成功就别记已交：否则 QUOTA_REPUSH_MS 会把下一次补交挡掉。
          last = null;
          deps.warn(error);
        },
      )
      .finally(() => {
        inFlight = false;
      });
  }
  function setLoaded(ids: readonly string[]): void {
    loaded = new Set(ids);
    if (ready()) push();
  }
  function onPluginEvent(event: RosterEvent): void {
    if (event.type === 'plugin/loaded' && event.pluginId === DISPATCH_RULES_PLUGIN_ID) {
      loaded ??= new Set();
      if (!loaded.has(DISPATCH_RULES_PLUGIN_ID)) setLoaded([...loaded, DISPATCH_RULES_PLUGIN_ID]);
      return;
    }
    if (event.type === 'plugin/unloaded' && event.pluginId === DISPATCH_RULES_PLUGIN_ID) {
      loaded = null;
      last = null;
    }
  }
  return { push, setLoaded, onPluginEvent, ready };
}
/** END 名册推送 */

const dispatchRoster = createDispatchRosterPush({
  send: (payload) => sendM7PluginCommand('dispatch-rules', DISPATCH_RULES_COMMAND_EVENT, payload),
  quota: () => currentDispatchQuota(),
  removed: () => [...readRemovedExecutions(dispatchConfigFile())],
  now: () => Date.now(),
  warn: (error) => console.warn('成员名册没交给分工规则：', error),
  repushMs: QUOTA_REPUSH_MS,
});

function pushDispatchRoster(): void {
  if (baseEvents === null) return;
  dispatchRoster.push();
}

/** 分工规则报来的名册指纹和配置对不上（刚装好、重载过），就再交一次。 */
function syncDispatchRoster(state: { readonly rosterStamp?: string | null }): void {
  if ((state.rosterStamp ?? null) !== (currentDispatchQuota()?.stamp ?? null)) {
    pushDispatchRoster();
  }
}

function refreshDispatchConfig(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) return;
  const view = readDispatchConfig(
    dispatchConfigFile(),
    Date.now(),
    latestHealthReport,
    runningCounts(),
  );
  sendToWindow(DISPATCH_GET_CHANNEL, view);
}

let notifierSettings: NotifySettings = debugState.notifySettings;
let settingsValues: Readonly<Record<string, unknown>> = {};
/** 设置从基座读到之前，更新来源只是一张空牌：命令行更新和自动查新版都先等着。 */
let settingsSourceReady = false;

/**
 * 命令行更新等设置的上限：设置插件没装上、getSettings 一直失败时，给命令行一个明确的失败收场，
 * 不让 --更新 永远挂着（两分钟够正常启动取设置，又不至于把命令行卡到天荒地老）。
 */
const STARTUP_UPDATE_TIMEOUT_MS = 120_000;
let startupUpdateTimer: ReturnType<typeof setTimeout> | null = null;

function clearStartupUpdateTimeout(): void {
  if (startupUpdateTimer === null) return;
  clearTimeout(startupUpdateTimer);
  startupUpdateTimer = null;
}

/** 挂起一次启动时的 --更新 转交；设置没到要等，到了就取消兜底。 */
function queueStartupUpdate(forwarded = false): void {
  startupUpdatePending = true;
  // 自己那份要单独记：设置到了或超时后，只有它能决定主实例退不退。
  if (!forwarded) startupUpdateOwn = true;
  if (startupUpdateTimer !== null) return;
  startupUpdateTimer = setTimeout(() => {
    startupUpdateTimer = null;
    startupUpdatePending = false;
    const own = startupUpdateOwn;
    startupUpdateOwn = false;
    shellLog('[命令行更新] 设置一直没到，--更新 没法查新版：等了两分钟，按失败退出');
    // 只有主实例自己那份 --更新 才按失败退出：第二实例转交的请求只记日志，主实例照常跑。
    if (own) process.exit(1);
  }, STARTUP_UPDATE_TIMEOUT_MS);
}

function applyShellSettings(view: SettingsView): void {
  const previousHotkey = settingsValues[QUICK_ASK_SETTING_KEY];
  const previousMemoHotkey = settingsValues[QUICK_MEMO_SETTING_KEY];
  const previousFloat = settingsValues[QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY];
  settingsValues = view.values;
  settingsSourceReady = true;
  clearStartupUpdateTimeout();
  if (startupUpdatePending) {
    startupUpdatePending = false;
    const own = startupUpdateOwn;
    startupUpdateOwn = false;
    // 同一份更新只跑一趟：主实例自己那份优先，失败按自己的份退出；只有转交时按转交路径不退出。
    void updateFromCommandLine({ forwarded: !own });
  }
  notifier.updateSettings(view.values);
  notifierSettings = settingsFromValues(view.values);
  const enabled = view.values['wakeLock.enabled'];
  wakeLock.setEnabled(typeof enabled === 'boolean' ? enabled : true);
  // 两个全局快捷键各有开关：关着就放掉键留给别的软件，先按开关定好再处理改键。
  setQuickAskShortcutEnabled(view.values[QUICK_ASK_ENABLED_SETTING_KEY] !== false);
  setQuickMemoShortcutEnabled(view.values[QUICK_MEMO_ENABLED_SETTING_KEY] !== false);
  // 随手记小窗置顶：设置里关掉后小窗当普通窗口，任务栏里找得到；没设过照旧置顶。
  quickMemoHost.setPinned(view.values[QUICK_MEMO_ALWAYS_ON_TOP_SETTING_KEY] !== false);
  // 随手问快捷键从设置读，改了就重新注册，不用重启。
  const hotkey = view.values[QUICK_ASK_SETTING_KEY];
  if (typeof hotkey === 'string' && hotkey !== '' && hotkey !== previousHotkey) {
    updateQuickAskShortcut(hotkey);
  }
  // 随手记快捷键：清空就是不要；改了就重新注册。悬浮按钮跟着开关显示或藏起。
  const memoHotkey = view.values[QUICK_MEMO_SETTING_KEY];
  if (typeof memoHotkey === 'string' && memoHotkey !== previousMemoHotkey) {
    updateQuickMemoShortcut(memoHotkey);
  }
  const floatOn = view.values[QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY] === true;
  if (floatOn !== (previousFloat === true) && app.isReady()) {
    void quickMemoHost.setFloatingButton(floatOn).catch((error: unknown) => {
      console.warn('随手记悬浮按钮没摆出来', error);
    });
  }
  // 托盘「随手记」旁边写的键跟着设置走：改键、关掉快捷键都重建一次菜单。
  scheduleTrayRefresh();
  // 更新来源、怎么更新是设置里的：设置一到或一改，界面上「关于与更新」跟着换。
  sendToWindow(PORTABLE_UPDATE_CHANGED_CHANNEL, portableUpdate.state());
  refreshDebugState();
}

app.enableSandbox();
// 预览窗格的视图跑在自己的会话里：导航守卫多放一条 preview://，别的一概照拦。
installNavigationGuards({
  isPreviewContents: (contents) => contents.session === previewSession(),
  isAllowedPreviewNavigation,
  isAllowedPreviewFrameNavigation,
});
app.setName('风');
// 运行数据跟着应用走：打包后落在便携根目录的 数据\（和「程序」并排），开发时落在仓库根目录的 运行数据\；
// 数据文件夹里的「我的」是用户自己的东西，程序不往里写。
// 必须在 app ready 之前改路径：Electron 此后建用户数据、缓存、日志与崩溃转储都按新位置来，
// 不再碰 %APPDATA%。测试与 e2e 可用 FENG_DATA_DIR 把整个布局压进临时目录。
const devRepoRoot = join(__dirname, '..', '..', '..');
const dataDirs = resolveRuntimeDataDirs(
  process.env,
  { isPackaged: app.isPackaged, exeDir: dirname(process.execPath), devRepoRoot },
  process.argv,
);
// 程序文件夹现算、不落盘：打包后是 exe 所在文件夹，开发时是仓库根目录。
const programRoot = resolveProgramRoot({
  isPackaged: app.isPackaged,
  execPath: process.execPath,
  devRepoRoot,
});
// 打包后主程序在「程序」里时，上一级是便携根目录：启动器、「程序.新」都在那里。开发时和旧的平铺结构没有。
const portableRoot = app.isPackaged ? portableRootOf(programRoot) : null;
const launcherPath = portableRoot === null ? null : join(portableRoot, PORTABLE_LAYOUT.launcher);
// 窗口壳日志：数据/缓存/日志/窗口壳-<日期>.log，和基座日志同目录；更新服务的结果和失败原因都写进来，
// 打包后没有控制台，只 console.error 的话打包版里一个字都查不到。
const shellLog = createShellLog(dataDirs.logs);
const portableUpdate = createPortableUpdateService({
  programRoot,
  portableRoot,
  packaged: app.isPackaged,
  fallbackVersion: app.getVersion(),
  log: shellLog,
  source: () =>
    typeof settingsValues['update.source'] === 'string' ? settingsValues['update.source'] : '',
  mode: () => (settingsValues['update.mode'] === 'manual' ? 'manual' : 'auto'),
  // 下载的包放系统临时目录，按便携根目录分开；更新全程不读写「数据」。
  tempRoot: join(
    tmpdir(),
    `风更新-${createHash('sha256')
      .update(portableRoot ?? programRoot)
      .digest('hex')
      .slice(0, 12)}`,
  ),
  argv: process.argv,
  settingsReady: () => settingsSourceReady,
  onState: (state) => sendToWindow(PORTABLE_UPDATE_CHANGED_CHANNEL, state),
});
const dataSubdirs = [
  dataDirs.app,
  dataDirs.logs,
  dataDirs.crashDumps,
  dataDirs.settings,
  dataDirs.pluginData,
];
// 数据目录先真写一下：只读、没权限、盘满、盘没插好都在这里挡住——三栏不出、只出挡板，也不起基座。
const dataProbe = probeDataDirs(dataDirs.cache, dataSubdirs);
const dataBlock: DataBlock | null = dataProbe.ok
  ? null
  : { path: dataProbe.path, reason: dataProbe.reason };
// 挡板时 Chromium 自己的缓存和日志先放临时目录，窗口才起得来；写不进去的地方一个字都不写。
const blockerScratchDir = join(
  tmpdir(),
  `风-挡板-${createHash('sha256').update(dataDirs.folder).digest('hex').slice(0, 12)}`,
);
if (dataBlock !== null) {
  mkdirSync(blockerScratchDir, { recursive: true });
}
// 打包后风执行器的家放进数据文件夹的「设置」：程序文件夹里那份在只读的包里，配置和会话删了也回不来。
// 基座、插件宿主、风都从环境变量继承。测试显式给了 FENG_HOME 就用它；开发时不设，风照旧用仓库里的 apps/风/。
if (app.isPackaged && dataBlock === null && process.env['FENG_HOME'] === undefined) {
  const fengHome = dataDirs.fengHome;
  try {
    seedFengHome(fengHome, join(app.getAppPath(), 'apps', '风'));
  } catch (error: unknown) {
    console.error('风执行器的默认设置没补进数据文件夹，风第一次干活时会报读不到设置', error);
  }
  process.env['FENG_HOME'] = fengHome;
}
const chromiumDir = dataBlock === null ? dataDirs.app : blockerScratchDir;
const logsDir = dataBlock === null ? dataDirs.logs : blockerScratchDir;
app.setPath('userData', chromiumDir);
// 单实例锁按 userData 区分：Electron 把它放在数据目录里，数据目录不同的实例（例如 e2e）各锁各的。
// 放在用户数据路径设置之后、任何窗口与基座启动之前，拿不到锁的第二次启动立刻退出，不碰已有数据。
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
/** 启动器换版时请旧版退出的参数：风.exe --退出（窗口关着时 WM_CLOSE 没有窗口可收）。 */
const QUIT_ARG = '--退出';
/** 风没开着时带 --退出 起来：请残留后台收手、等它退的上限；到点照退，不强杀正在落盘的后台。 */
const RESIDUAL_QUIT_TIMEOUT_MS = 60_000;
const RESIDUAL_QUIT_POLL_MS = 100;

/**
 * 风没开着时带 --退出 起来：这一份是第一个实例，自己没起窗口和后台，但上一次留下的后台可能还在跑。
 * 「数据/缓存/运行/基座地址.json」指着同一份程序的后台还活着时，照启动器「请它收手」那条路
 * （POST /shutdown/prepare 请它停派新活，再请它关停）请它退、等它退，到点照退；
 * 没有活着的同程序根后台就直接退，和原来一样。
 */
async function quitResidualBaseThenExit(): Promise<void> {
  try {
    const found = matchRunningBase(dataDirs.cache, { programRoot });
    if (found.kind !== 'usable') return;
    const address = found.address;
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/shutdown/prepare`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: address.token },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`基座没答应收手：HTTP ${String(response.status)}`);
    } catch (error: unknown) {
      shellLog('[命令行退出] 请残留后台收手没成，照样退出', error);
      return;
    }
    await retireRunningBase(address.pid, {
      address: { port: address.port, token: address.token },
      timeoutMs: RESIDUAL_QUIT_TIMEOUT_MS,
      pollMs: RESIDUAL_QUIT_POLL_MS,
      // 到点照退，不在 Windows 上用 SIGTERM 强杀正在落盘的后台。
      signal: () => undefined,
    });
  } catch (error: unknown) {
    shellLog('[命令行退出] 请残留后台收手时出错，照样退出', error);
  } finally {
    app.exit(0);
  }
}
// 风已开着时再带 --更新 起一次（命令行里跑 风.exe --更新）：走和「检查更新」「重启完成更新」两个按钮同一套更新服务，
// 不开窗口；不带这个参数的照旧把窗口叫出来。
// 启动器换版时起的 风.exe --退出 也走这里：窗口关着、只剩后台的那份风没有窗口可收 WM_CLOSE，
// 认出这个参数就照「彻底退出（后台一起停）」那条路退（先请基座收手、再停基座、再关界面），几秒内退干净。
app.on('second-instance', (_event, argv) => {
  if (argv.includes(QUIT_ARG)) {
    quitApp();
    return;
  }
  if (argv.includes(UPDATE_ARG)) {
    // 第二实例只转交请求：设置没到就挂起，设置到了也走转交路径，失败绝不退出主实例。
    if (settingsSourceReady) void updateFromCommandLine({ forwarded: true });
    else queueStartupUpdate(true);
    return;
  }
  restoreExistingWindow();
});
// 风没开着时这一份就是第一个实例：没有窗口和后台要起，但上一次留下的后台可能还在跑。
// 地址文件指着同一份程序的后台还活着时先请它收手、等它退；没有就直接退（这个函数自己收场）。
if (process.argv.includes(QUIT_ARG)) {
  void quitResidualBaseThenExit();
}
app.setPath('sessionData', chromiumDir);
app.setPath('logs', logsDir);
app.setPath('crashDumps', dataBlock === null ? dataDirs.crashDumps : blockerScratchDir);
if (process.platform === 'win32') {
  // 固定串：通知、任务栏分组都认它；用户点「放一个」建的开始菜单入口里写的是同一串。
  app.setAppUserModelId(APP_USER_MODEL_ID);
}
// 测试数据目录下默认不跑首次启动、不动开始菜单：不建群、不跑体检；要测首次启动时设 FENG_FIRST_RUN=1。
const testDataDir = dataDirOverride(process.env) !== null;
const firstRunEnabled =
  dataBlock === null && (!testDataDir || process.env['FENG_FIRST_RUN'] === '1');
const computerName = hostname();
// 每个用户一份自己的 Ai-Memory：「我的」里有东西，第一次打开直接接上；空的先由界面问用户，
// 选自己已有的记忆文件夹，或在「我的」建一份空白的。程序自己不往「我的」里写。
const memoryHomeDir = join(dataDirs.folder, MEMORY_HOME_DIR_NAME);
/** 这次运行里自动建出来的那份记忆目录（空白模板）：「换用已有文件夹」要据此把指着它的两项换成新选的。 */
let autoCreatedMemoryHomeDir: string | null = null;
const readdirOrNull = (path: string): Promise<readonly string[] | null> =>
  readdirAsync(path).catch(() => null);
const memoryHomeProbe = firstRunEnabled
  ? probeMemoryHome(memoryHomeDir, readdirOrNull)
  : Promise.resolve(null);
const memoryTemplateDeps: MemoryTemplateDeps = {
  readdir: (path) => readdirAsync(path),
  mkdir: (path) => mkdirAsync(path, { recursive: true }).then(() => undefined),
  writeFile: (path, text) => writeFileAsync(path, text, 'utf8'),
  git: (cwd, args) =>
    new Promise((resolve) => {
      const child = spawn('git', [...args], { cwd, windowsHide: true, stdio: 'ignore' });
      child.once('error', () => resolve(null));
      child.once('exit', (code) => resolve(code ?? 1));
    }),
};

/**
 * 把一个记忆文件夹接进设置：只填还空着的项，用户自己设过的不动。
 * 从「换用已有文件夹」进来时把 replaceFrom 传成自动建的那份：两项正指着它的，改成新选的目录；
 * 用户手动改过的照旧不覆盖。
 */
async function connectMemoryHome(
  dir: string,
  kind: 'created' | 'existing',
  replaceFrom: string | null = null,
): Promise<void> {
  const handshake = currentHandshake;
  if (handshake === null) throw new Error('应用还没准备好');
  const { values } = await getSettings(handshake.port, handshake.token);
  const patch = {
    ...memoryHomeSwitchSettings(values, replaceFrom, dir),
    ...memoryHomeSettings(values, dir, kind, hasCoreMemoryFile(await readdirOrNull(dir))),
  };
  if (Object.keys(patch).length > 0) {
    await patchSettings(handshake.port, handshake.token, patch);
  }
}
const previousOpen = dataBlock === null ? readPortableRecord(dataDirs.cache) : null;
const openFacts = assessOpen(previousOpen, { computerName, programRoot });
Menu.setApplicationMenu(null);
registerAppScheme();

const butlerSecretManager = createButlerSecretManager({
  // 密钥删了回不来，跟设置放一起，不放进「缓存」。
  store: createButlerSecretStore({ appDataDir: dataDirs.settings }),
  safeStorage: shellSafeStorage,
});
const pushButlerSecret = createButlerSecretPushClient();

let getDaemonState: (() => DaemonState) | null = null;
let supervisedDaemon: SupervisedDaemon | null = null;
let baseEvents: BaseEventController | null = null;
/**
 * 模型服务命令转给插件：基座的回包里只有插件列表，插件那条 state 随后才到，
 * 按 requestId 认领它，界面才拿得到新服务的编号和密钥状态。
 */
const modelServicesForward = createModelServicesForward((command) => {
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，这项系统操作暂时发不出去');
  }
  return controller.sendCommandWithState(command, 30_000);
});
/**
 * 资料库命令的回执 state 随后才到，按 requestId 认领，别拿上一次图谱的旧状态当答案。
 * 插件里整次搜索的模型预算有 60 秒，这里等得比它长：模型一慢也不会先到点报错、
 * 把字面结果的兜底回执挡在外面。
 */
const knowledgeForward = createKnowledgeForward((command) => {
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，资料库暂时不可用');
  }
  return controller.sendCommandWithState(command, KNOWLEDGE_FORWARD_TIMEOUT_MS);
});
let mainWindow: BrowserWindow | null = null;
/** S26 预览窗格：整台应用只有一个控制器、一个原生视图，关掉预览只是藏起来。 */
let previewController: PreviewController | null = null;
let tray: Tray | null = null;
/** 建托盘时那份回调留着：握手换了启动档要拿它按新档重建菜单。 */
let trayMenuHandlers: TrayHandlers | null = null;
/** 托盘上显示的风现在的样子：后台事件一到就攒进来，变了才重建菜单。 */
const trayActivity = createTrayActivityTracker();
let trayRefreshTimer: NodeJS.Timeout | null = null;
/** 托盘点「新对话」时记一笔，主窗口界面加载好、收到通知后来取走；取过就清。 */
let pendingTrayCommand: TrayCommand | null = null;
/** 群聊插件在不在：关着时托盘不出「新对话」。没收到插件清单前当它在。 */
let groupsPluginOn = true;
let connectionState = false;
let currentHandshake: Handshake | null = null;
let latestHealthReport: MemberHealthReportView | null = null;
/** 插件发来的原样报告：界面要级别、用时、超时这些字段自己解析，壳那份只留派活用的几项。 */
let latestHealthRaw: unknown = null;
let latestDispatchState: DispatchStateView | null = null;
let latestGroupsState: PluginEvent | null = null;
// 定时任务的条目由定时任务插件发，界面照旧从派活状态里读：这里存一份，并进派活状态再发给界面。
let latestSchedules: readonly ScheduleView[] = [];
let daemonStatus: DaemonStatus = 'running';
let quitting = false;
/** 界面只清一趟，和 quitting 分开：quitting 还用来判断窗口 close 要不要拦。 */
let uiShutdown = false;
/** e2e 隐藏窗口那次已经请后台收手过，别在重复进 before-quit 时又发一遍信号。 */
let e2eBaseStopStarted = false;
/** 基座还没连上也要记住提示已经弹过，别在启动阶段反复弹。 */
let trayHideNoticeShownInMemory = false;
/** 数据盘读写出错、基座已停写；点「重新连上」重拉基座握上手后清掉。 */
let storageFault: StoreFaultMessage | null = null;
let storageReconnecting = false;
const groupsStateWaiter = createStateWaiter<GroupsSnapshot | null>();
let firstRunStarted = false;
/**
 * 群插件在不在基座已装的插件里。它不在握手前必装那一组，握手后才装；
 * 连上就去要群状态会撞「插件还没加载」，这一趟就不说话了（慢机器上首次打开没有欢迎语）。
 */
let groupsPluginLoaded = false;
/** 「我的」接进设置那一步不等群插件，连上就走一次。 */
let memoryHomeStarted = false;
/** 首次启动要群状态时最多等这么久；等不到就这次不说话，下次打开再试。 */
const FIRST_RUN_STATE_TIMEOUT_MS = 15_000;

function reportError(error: unknown): void {
  console.error(error);
  quitApp();
}

/** 本趟从启动参数读到的首档；没带参数就是 normal。 */
const initialStartMode: StartMode = readInitialStartMode(process.argv);
/** 上一次握手定下的启动档：重启清掉 currentHandshake 时用它比对档位是否变化。 */
let lastStartMode: StartMode = initialStartMode;
let startModeReason = '';
let lastGoodAt = '';
let startModeSwitch: StartModeSwitch | null = null;
let startupFailure: StartupFailure | null = null;

function readInitialStartMode(argv: readonly string[]): StartMode {
  const hit = argv.find((arg) => arg.startsWith(START_MODE_ARG_PREFIX));
  return hit === undefined ? 'normal' : parseStartMode(hit.slice(START_MODE_ARG_PREFIX.length));
}

function pushStartModeState(): void {
  sendToWindow(HOST_START_MODE_CHANNEL, currentHostStatus());
}

function currentHostStatus() {
  const state: DaemonState = getDaemonState?.() ?? {
    pid: null,
    handshake: null,
    status: daemonStatus,
  };
  return buildHostStatus(state, connectionState, {
    startModeReason,
    lastGoodAt,
    startModeSwitch,
    startupFailure,
  });
}

/**
 * 启动阶段在后台盯这一趟握手，等不到就按上限放弃（窗口和托盘已经在了，基座自己继续重拉）。
 * 窗口不等它：建好就出启动页，握手到了由 onHandshake 换成真界面。
 * 只等第一趟，之后再握手不会复用这个已结算的结果。
 */
let startupHandshakeWait: Promise<Handshake | null> | null = null;

function waitStartupHandshakeOnce(): Promise<Handshake | null> {
  startupHandshakeWait ??= waitForHandshake(
    () => getDaemonState?.() ?? { pid: null, handshake: null, status: daemonStatus },
    STARTUP_HANDSHAKE_TIMEOUT_MS,
  ).catch((error: unknown) => {
    console.error(error);
    return null;
  });
  return startupHandshakeWait;
}

/** 窗口当前停的是启动页（握手没到时协议层给的那张），握手一到要换回真界面。 */
let windowShowsStartupPage = false;

/** 窗口首屏还在加载时别插第二次导航，否则会把这次加载打断（ERR_ABORTED），先记下来等加载落地再换。 */
let windowLoading = false;
let uiSwitchPending = false;

/** 把窗口刷成真界面；握手没到就别刷，协议层这时只会给启动页。 */
function loadShellUi(): void {
  if (currentHandshake === null || mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  void mainWindow
    .loadURL('app://local/')
    .then(() => {
      // 真界面刚好补推状态
      pushHostState();
    })
    .catch((error: unknown) => {
      console.error(error);
    });
}

/** 把连接与基座状态整包推给界面：窗口比握手早建好、或握手超时，都靠这一下把现状说清。 */
function pushHostState(): void {
  sendToWindow(HOST_CONNECTION_CHANNEL, connectionState);
  sendToWindow(DAEMON_STATUS_CHANNEL, getDaemonState?.().status ?? daemonStatus);
  pushStartModeState();
}

function onDaemonStatus(status: DaemonStatus): void {
  daemonStatus = status;
  if (status === 'restarting' || (status === 'stopped' && !quitting)) {
    // 重启或意外停下后旧握手和事件流立即作废，防止接口继续打向正在退出的旧基座。
    currentHandshake = null;
    connectionState = false;
    baseEvents?.close();
    baseEvents = null;
    sendToWindow(HOST_CONNECTION_CHANNEL, false);
    trayActivityChanged(trayActivity.setConnected(false));
  }
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(DAEMON_STATUS_CHANNEL, status);
  }
  pushStartModeState();
}

function sendToWindow(channel: string, payload: unknown): void {
  if (mainWindow === null || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
    return;
  }
  try {
    mainWindow.webContents.send(channel, payload);
  } catch (error) {
    console.error(`界面消息没发出去：${channel}`, error);
  }
}

/**
 * 体检报告落地：壳留派活要用的那份，界面拿原样的；空报告表示旧结论作废。
 * 读不懂的也原样转，由界面报「读不懂」，不吞成「还没查」。
 * 真事件、体检插件卸下、e2e 注入都走这一段，三条路的界面和设置页看到的一样。
 */
function acceptHealthReport(raw: unknown): void {
  latestHealthReport = raw === null ? null : parseMemberHealthReport(raw);
  latestHealthRaw = raw;
  refreshDispatchConfig();
  sendToWindow(HOST_PLUGIN_EVENT_CHANNEL, {
    type: 'health/report',
    pluginId: 'health',
    report: latestHealthRaw,
    at: latestHealthReport?.checkedAt ?? Date.now(),
  });
}

/** 按会话编号问 render-run 的运行状态；读不到或没连上就当没有会话。旧任务资料包导出和插件代办共用这一份。 */
async function readRenderRunState(sessionId: string): Promise<unknown> {
  if (baseEvents === null) return null;
  const reply = await baseEvents.sendCommandWithState(
    {
      type: 'plugin:event',
      pluginId: 'render-run',
      event: RENDER_RUN_COMMAND_EVENT,
      payload: { op: 'state', sessionId },
    },
    30000,
  );
  const runEvent = reply.states[RENDER_RUN_STATE_EVENT];
  return isRecord(runEvent) ? runEvent['state'] : null;
}

/** 画布导入：拷进插件数据/canvas/画布（和画布插件后端同一处），对话框挂主窗口，宽高读自 electron。 */
const canvasImportHost = createCanvasImportHost({
  canvasRoot: join(dataDirs.pluginData, 'canvas', '画布'),
  dialog: {
    showOpenDialog: ({ title, defaultPath, filters, properties }) => {
      const options = {
        title,
        ...(defaultPath === undefined ? {} : { defaultPath }),
        filters: filters.map((item) => ({ name: item.name, extensions: [...item.extensions] })),
        properties: [...properties],
      };
      return mainWindow === null || mainWindow.isDestroyed()
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(mainWindow, options);
    },
  },
  fs: {
    lstat: lstatAsync,
    stat: statAsync,
    exists: (path) => Promise.resolve(existsSync(path)),
    mkdir: (path, options) => mkdirAsync(path, options).then(() => undefined),
    copyFile: copyFileAsync,
    readFile: (path) => readFileAsync(path),
    writeFile: (path, bytes) => writeFileAsync(path, bytes).then(() => undefined),
  },
  nativeImage,
});

/** 画布导出：弹选文件夹，把图片按安全文件名写进去，写完打开那个文件夹；对话框挂主窗口。 */
const canvasExportHost = createCanvasExportHost({
  dialog: {
    showOpenDialog: ({ title, properties }) => {
      const options = {
        title,
        properties: [...properties],
      };
      return mainWindow === null || mainWindow.isDestroyed()
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(mainWindow, options);
    },
  },
  fs: {
    exists: (path) => Promise.resolve(existsSync(path)),
    mkdir: (path, options) => mkdirAsync(path, options).then(() => undefined),
    writeFile: (path, bytes) => writeFileAsync(path, bytes).then(() => undefined),
  },
  openPath: (path) => shell.openPath(path),
});

/**
 * 随手记的外壳底座：快捷键、托盘、悬浮按钮都调 quickMemoHost.open() 呼出速记小窗。
 * 窗口参数、剪贴板、读前台窗口在这里接上 Electron，逻辑都在 src/quick-memo-window.ts。
 */
const QUICK_MEMO_OWN_PROCESS_NAMES = [basename(process.execPath), 'electron'];
const quickMemoHost = createQuickMemoHost({
  createWindow: (kind) =>
    new BrowserWindow({
      ...(kind === 'capture' ? CAPTURE_SIZE : FLOAT_SIZE),
      title: kind === 'capture' ? '随手记' : '随手记按钮',
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      // 悬浮按钮不抢焦点：点它只是呼出速记框，用户手上那个窗口的焦点留着。
      ...(kind === 'float' ? { focusable: false, transparent: true, hasShadow: false } : {}),
      icon: APP_ICON_PATH,
      webPreferences: {
        preload: join(__dirname, 'quick-memo-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
      },
    }),
  pageUrl: (kind) => pageDataUrl(kind === 'capture' ? captureHtml() : floatButtonHtml()),
  readClipboardImage: async () => {
    // 新版剪贴板接口是异步的：找出带 PNG 的那一项读出字节，缩略图另由 nativeImage 缩一张小的。
    const items = await clipboard.read();
    const item = items.find((entry) => entry.types.includes('image/png'));
    if (item === undefined) return null;
    const blob = await item.getType('image/png');
    const png = Buffer.from(await blob.arrayBuffer());
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) return null;
    return { png, thumb: image.resize({ height: 96 }).toDataURL() };
  },
  cursorWorkArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
  workAreaAt: (x, y) =>
    screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea,
  pluginDataDir: join(dataDirs.pluginData, QUICK_MEMO_PLUGIN_ID),
  fs: {
    mkdir: (path) => mkdirAsync(path, { recursive: true }).then(() => undefined),
    writeFile: (path, bytes) => writeFileAsync(path, bytes).then(() => undefined),
    remove: (path) => rmAsync(path, { force: true }),
  },
  sendCommand: (payload) =>
    sendM7PluginCommand(QUICK_MEMO_PLUGIN_ID, QUICK_MEMO_COMMAND_EVENT, payload),
  probe: (skip) => probeForegroundWindow(skip, { ownProcessNames: QUICK_MEMO_OWN_PROCESS_NAMES }),
  handleOf: (window) => handleToDecimal(window.getNativeWindowHandle()),
  // 小窗里按图钉：记进设置，下次开机、设置页都认这个值。后台没连上时这次只改窗口。
  savePinned: (on) => {
    const handshake = currentHandshake;
    if (handshake === null) return;
    void patchSettings(handshake.port, handshake.token, {
      [QUICK_MEMO_ALWAYS_ON_TOP_SETTING_KEY]: on,
    }).catch((error: unknown) => {
      console.warn('随手记置顶没记进设置', error);
    });
  },
});

ipcMain.handle(QUICK_MEMO_INVOKE_CHANNEL, (event, payload: unknown) =>
  quickMemoHost.handleInvoke(event.sender.id, payload),
);
ipcMain.on(QUICK_MEMO_FLOAT_CHANNEL, (event, payload: unknown) => {
  quickMemoHost.handleFloat(event.sender.id, payload);
});

/** 随手记插件此刻在不在：没收到插件清单前当它在，基座还没连上时快捷键、托盘照旧能用。 */
let quickMemoPluginOn = true;

/**
 * 随手记插件装上或关掉：关掉时放掉全局快捷键、藏起悬浮按钮、托盘项置灰；装回来全恢复。
 * 照 AGENTS.md「插件关掉时把它的界面元素全部释放」：插件关了外壳不再替它占着全局键。
 */
function applyQuickMemoPlugin(on: boolean): void {
  if (on === quickMemoPluginOn) return;
  quickMemoPluginOn = on;
  setQuickMemoShortcutActive(on);
  void quickMemoHost.setPluginLoaded(on).catch((error: unknown) => {
    console.warn('随手记悬浮按钮没跟着插件开关摆好', error);
  });
  if (tray !== null && trayMenuHandlers !== null) {
    trayMenuHandlers = { ...trayMenuHandlers, quickMemoEnabled: on };
    setTrayMode(tray, trayMenuHandlers, lastStartMode);
  }
}

function openQuickMemo(): void {
  void quickMemoHost.open().catch((error: unknown) => {
    console.warn('随手记小窗没打开', error);
  });
}

/** 托盘重建菜单、换悬停字：后台事件一阵一阵来，攒 300 毫秒合成一次，省得菜单闪。 */
const TRAY_REFRESH_DELAY_MS = 300;

function scheduleTrayRefresh(): void {
  if (trayRefreshTimer !== null) return;
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    if (tray === null || trayMenuHandlers === null || tray.isDestroyed()) return;
    const handlers: TrayHandlers = {
      ...trayMenuHandlers,
      activity: trayActivity.snapshot(),
      quickMemoAccelerator: activeQuickMemoAccelerator(),
      quickMemoEnabled: quickMemoPluginOn,
      newChatEnabled: groupsPluginOn,
    };
    trayMenuHandlers = handlers;
    refreshTray(tray, { ...handlers, currentMode: lastStartMode });
  }, TRAY_REFRESH_DELAY_MS);
}

function trayActivityChanged(changed: boolean): void {
  if (changed) scheduleTrayRefresh();
}

/** 把主窗口调到最前：藏着就露出来、最小化了就还原，再给焦点。没有窗口就现建一扇。 */
function showMainWindow(): void {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  // 开机只起后台时还没有窗口：点托盘才现建一扇，建好就露出来。
  void createWindow({ show: true });
}

/**
 * 托盘「新对话」：先把主窗口调出来，再请界面开一个新对话。
 * 界面可能还没加载好收不到推送，所以先记下来，界面加载好后来取（TRAY_COMMAND_TAKE_CHANNEL）。
 */
function openNewChatFromTray(): void {
  pendingTrayCommand = 'newChat';
  showMainWindow();
  sendToWindow(TRAY_COMMAND_CHANNEL, undefined);
}

/** 托盘「全部暂停」「全部继续」：和状态栏那颗按钮发同一条派活命令。 */
function sendDispatchPauseFromTray(op: 'pause' | 'resume'): void {
  void sendM7PluginCommand('dispatch', DISPATCH_COMMAND_EVENT, { op }).catch((error: unknown) => {
    console.warn(op === 'pause' ? '托盘全部暂停没发出去' : '托盘全部继续没发出去', error);
  });
}

/** 插件请本体代办的几件事：弹另存为、选文件夹、在资源管理器里选中。 */
const hostBridgeDeps: HostBridgeDeps = {
  saveDialog: async ({ title, defaultName, extensions }) => {
    const options = {
      title,
      defaultPath: join(app.getPath('documents'), defaultName),
      filters: [{ name: extensions.join('、').toUpperCase(), extensions: [...extensions] }],
    };
    const picked =
      mainWindow === null || mainWindow.isDestroyed()
        ? await dialog.showSaveDialog(options)
        : await dialog.showSaveDialog(mainWindow, options);
    return picked.canceled || picked.filePath === undefined || picked.filePath === ''
      ? null
      : picked.filePath;
  },
  pickFolder: async (title) => {
    const options = { title, properties: ['openDirectory' as const, 'createDirectory' as const] };
    const picked =
      mainWindow === null || mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(mainWindow, options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  },
  writeText: (path, text) => writeFileAsync(path, text, 'utf8'),
  reveal: (path) => shell.showItemInFolder(path),
  canvasImport: (args) => canvasImportHost.run(args),
  canvasExport: (args) => canvasExportHost.run(args),
  reply: (pluginId, payload) => {
    if (baseEvents === null) return Promise.resolve();
    return baseEvents.sendCommand({
      type: 'plugin:event',
      pluginId,
      event: HOST_REPLY_EVENT,
      payload,
    });
  },
  secretStatus: (request) => butlerSecretManager.status(request),
  secretClear: (request) => butlerSecretManager.clear(request),
  secretReveal: (request) => butlerSecretManager.reveal(request),
  // 任务资料包四件代办：各项都复用外壳已有的那一份实现，不在宿主底座里另写。
  dialog: {
    showOpenDialog: ({ title, properties }) => {
      const options = {
        ...(title === undefined ? {} : { title }),
        properties: [...properties],
      };
      return mainWindow === null || mainWindow.isDestroyed()
        ? dialog.showOpenDialog(options)
        : dialog.showOpenDialog(mainWindow, options);
    },
  },
  fs: {
    realpath: realpathAsync,
    lstat: lstatAsync,
    mkdir: (path, options) => mkdirAsync(path, options).then(() => undefined),
    writeFile: (path, text, encoding) => writeFileAsync(path, text, encoding as BufferEncoding),
    copyFile: copyFileAsync,
  },
  taskSnapshot: taskCenterTask,
  renderRunState: readRenderRunState,
  clipboard,
  openPath: (path) => shell.openPath(path),
  showItemInFolder: (path) => shell.showItemInFolder(path),
  taskDeliveryValidator: (id) => taskDeliveryFileValidator(id),
  // 插件只给服务编号，地址、类型、密钥编号都由外壳从设置里现查。
  modelService: async (serviceId) => {
    const handshake = requireHandshake();
    const { values } = await getSettings(handshake.port, handshake.token);
    const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
    return services.find((item) => item.id === serviceId) ?? null;
  },
  fetch,
};

function onShellEvent(event: PluginEvent): void {
  // 速记小窗等着的那条回执先交给它；照样往界面转，开着的随手记整页据此刷新列表。
  if (event.type === QUICK_MEMO_STATE_EVENT) quickMemoHost.acceptEvent(event);
  if (
    (event.type === 'plugin/loaded' || event.type === 'plugin/unloaded') &&
    event.pluginId === QUICK_MEMO_PLUGIN_ID
  ) {
    applyQuickMemoPlugin(event.type === 'plugin/loaded');
  }
  if (event.type === 'plugin/loaded' || event.type === 'plugin/unloaded') {
    const loaded = event.type === 'plugin/loaded';
    if (event.pluginId === 'groups') {
      // 群聊插件关了：不再算哪个对话在回话，托盘也不出「新对话」。
      groupsPluginOn = loaded;
      if (!loaded) trayActivity.forgetChats();
      scheduleTrayRefresh();
    }
    if (event.pluginId === 'dispatch' && !loaded) {
      trayActivityChanged(trayActivity.forgetDispatch());
    }
  }
  if (event.type === KNOWLEDGE_STATE_EVENT) {
    // 资料库命令的回执随后到，先交给转发处按 requestId 认领；认领了的事件不再往下走。
    if (knowledgeForward.acceptEvent(event)) return;
  }
  if (event.type === MODEL_SERVICES_STATE_EVENT) {
    const state = event as unknown as Record<string, unknown>;
    // 回显了 requestId 的那条是某条界面命令的回执，先交给转发处认领。
    modelServicesForward.acceptEvent(state);
    if (state['op'] === FENG_LAUNCH_OP && isRecord(state['result'])) {
      applyFengLaunchRoles(state['result']['roles'], currentHandshake);
    }
  }
  if (event.type === 'host/request') {
    void handleHostRequest(event, hostBridgeDeps).catch((error: unknown) => {
      console.error('替插件代办没回上话', error);
    });
    return;
  }
  if (event.type === 'health/report') {
    acceptHealthReport(event.report);
  }
  if (
    event.type === 'plugin/unloaded' &&
    event.pluginId === 'health' &&
    shouldClearHealthOnUnload(event.reason)
  ) {
    acceptHealthReport(null);
  }
  dispatchRoster.onPluginEvent(event);
  if (event.type === RENDER_RUN_STATE_EVENT) {
    recordDebug('renderRunStates', event.state);
  }
  if (event.type === GROUPS_STATE_EVENT) {
    latestGroupsState = event;
    const groupsState: unknown = event.state;
    if (isRecord(groupsState) && typeof groupsState['sessionId'] === 'string') {
      trayActivityChanged(
        trayActivity.acceptChatRunning(
          groupsState['sessionId'],
          stringList(groupsState['running']),
        ),
      );
    }
    recordDebug('groupStates', event.state);
    groupsStateWaiter.notify(readGroupsSnapshot(event.state));
  }
  if (event.type === GROUPS_TIMELINE_EVENT) {
    recordDebug('groupTimelines', event);
    const timeline: Record<string, unknown> = event as unknown as Record<string, unknown>;
    if (typeof timeline['sessionId'] === 'string' && Array.isArray(timeline['running'])) {
      trayActivityChanged(
        trayActivity.acceptChatRunning(timeline['sessionId'], stringList(timeline['running'])),
      );
    }
  }
  if (event.type === GROUPS_SESSION_DELETED_EVENT) {
    trayActivityChanged(trayActivity.forgetChats(event.sessionId));
  }
  if (event.type === GROUPS_PREVIEW_EVENT) {
    recordDebug('groupPreviews', event);
  }
  if (event.type === AVATAR_UPDATED_EVENT) {
    recordDebug('avatarViews', event);
  }
  if (event.type === APPROVAL_STATE_EVENT) {
    recordDebug('approvalStates', event.state);
  }
  if (event.type === APPROVAL_DECISION_EVENT) {
    recordDebug('approvalDecisions', {
      approvalId: event.approvalId,
      allowed: event.allowed,
      ...(event.reason === undefined ? {} : { reason: event.reason }),
    });
  }
  if (event.type === APPROVAL_NOTICE_EVENT) {
    recordDebug('approvalNotices', {
      taskId: event.taskId,
      category: event.category,
      delayed: event.delayed,
      message: event.message,
    });
  }
  if (event.type === GUARD_HIT_EVENT) {
    recordDebug('guardHits', event.hit);
  }
  if (event.type === DISPATCH_STATE_EVENT) {
    // 定时任务的条目现在由定时任务插件管，界面这一轮还没搬：并进来再发，界面看到的和以前一样。
    const state = { ...event.state, schedules: latestSchedules, quotaRows: latestQuotaRows };
    latestDispatchState = state;
    trayActivityChanged(trayActivity.acceptDispatchState(state));
    syncDispatchQuota(state);
    recordDebug('dispatchStates', state);
    sendToWindow(HOST_DISPATCH_STATE_CHANNEL, state);
  }
  if (event.type === DISPATCH_RULES_STATE_EVENT) {
    syncDispatchRoster(event.state as { readonly rosterStamp?: string | null });
  }
  if (event.type === SCHEDULE_STATE_EVENT) {
    latestSchedules = event.state.schedules;
    if (latestDispatchState !== null) {
      const state = { ...latestDispatchState, schedules: latestSchedules };
      latestDispatchState = state;
      // e2e 调试快照也按 schedule-list 的频率记一份：分家前定时条目走派活状态，
      // 现在得让这里跟着插件新算的 schedules 走，pollSchedule 才读得到刚处理完的命令。
      recordDebug('dispatchStates', state);
      sendToWindow(HOST_DISPATCH_STATE_CHANNEL, state);
    }
  }
  if (event.type === SCHEDULE_NOTICE_EVENT) {
    // 定时任务的提示条也照旧走派活提示通道：界面上的提示条是同一套，这一轮不动界面。
    sendToWindow(HOST_DISPATCH_NOTICE_CHANNEL, event);
  }
  if (event.type === DISPATCH_NOTICE_EVENT) {
    recordDebug('dispatchNotices', event);
    sendToWindow(HOST_DISPATCH_NOTICE_CHANNEL, event);
    // 出新版要跑一阵，出好、没出成都弹一条，人不在窗口前也知道；开始出只上提示条。
    if (event.kind === 'self_release_done' || event.kind === 'self_release_failed') {
      notifier.notify({
        title: event.kind === 'self_release_done' ? '风做好了新版' : '风没能做成新版',
        body: event.message,
        taskComplete: true,
        background: mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isFocused(),
      });
    }
  }
  if (event.type === TASK_BOARD_STATE_EVENT) {
    recordDebug('taskBoardStates', event.state);
  }
  if (event.type === TASK_BOARD_LOG_EVENT) {
    recordDebug('taskBoardLogs', event.log);
  }
  if (event.type === WORKTREES_STATE_EVENT) {
    recordDebug('worktreeStates', event.state);
  }
  if (event.type === WORKTREES_PATH_EVENT) {
    recordDebug('worktreePaths', event);
  }
  if (event.type === CANVAS_STATE_EVENT) {
    // 画布回执也记进 e2e 调试快照：画布页的命令按 requestId 认领，这里留一份给端到端核对。
    recordDebug('canvasStates', event['state']);
  }
  if (event.type === MEMORY_STATE_EVENT) {
    recordDebug('memoryStates', event.state);
  }
  if (ACP_EVENT_NAMES.includes(event.type)) {
    const acpEvent = parseAcpEvent(event);
    if (acpEvent !== null) {
      recordDebug('acpEvents', acpEvent);
    }
  }
  if (event.type === MEMBER_ATTENTION_EVENT) {
    const attention = event;
    const background = mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isFocused();
    // 人没在看主窗口时来的回复、等你回话记到托盘上，回到主窗口就清零。
    trayActivityChanged(trayActivity.acceptAttention(attention, !background));
    notifier.notify({
      title: attention.title,
      body: attention.body,
      taskComplete: attention.taskComplete,
      background,
    });
    return;
  }
  if (event.type === NOTIFY_TEST_EVENT) {
    const notifyEvent: NotifyTestEvent = event;
    const background = mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isFocused();
    notifier.notify({
      title: notifyEvent.title,
      body: notifyEvent.body,
      taskComplete: notifyEvent.taskComplete,
      background,
    });
    return;
  }
  if (event.type === MEMBER_ACTIVITY_EVENT) {
    const activityEvent: MemberActivityEvent = event;
    wakeLock.setMemberActive(activityEvent.memberId, activityEvent.active);
    refreshDebugState();
    return;
  }
  if (isRendererEvent(event.type, event.pluginId) && event.type !== 'health/report') {
    sendToWindow(HOST_PLUGIN_EVENT_CHANNEL, withDutyInGroupState(event));
  }
  sendToWindow(HOST_PLUGIN_HMR_CHANNEL, event);
}

let firstHandshakeLogged = false;
let updateStarted = false;
/** 风没开时带 --更新 起来：握手先记着，等设置到了再查，免得空来源按 GitHub 查。 */
let startupUpdatePending = false;
/** 主实例自己带 --更新：设置没到时挂起，失败必须按自己的那份决定退不退。 */
let startupUpdateOwn = false;
/** 已经在查新版或换版：第二次转交只记日志，不叠第二个启动器。 */
let updateRunning = false;

function onHandshake(handshake: Handshake): void {
  if (!firstHandshakeLogged) {
    // 启动慢不慢以这句为准：从进程起来到第一次握上手的秒数，e2e 的壳和基座输出里都有
    firstHandshakeLogged = true;
    console.warn(`基座握上手，进程起来 ${process.uptime().toFixed(1)} 秒`);
  }
  // 握手前的档位：降档、换回正常档都靠它认出档位变了。
  const previousStartMode = lastStartMode;
  currentHandshake = handshake;
  // 守护换档后基座重拉、再握手，档位跟着变：托盘菜单按新档重建，换回正常档就撤掉「回到正常启动」。
  const startMode = handshake.startMode ?? initialStartMode;
  lastStartMode = startMode;
  if (startMode !== previousStartMode && tray !== null && trayMenuHandlers !== null) {
    setTrayMode(tray, trayMenuHandlers, startMode);
  }
  // 基座每次（重新）起来内存都是空的，重连成功后再叫插件把用户选的模型推一份过去。
  if (!updateStarted) {
    // 带着 --更新完成 起来的新版：连上基座就写「启动成功」，启动器收工；再收拾上次更新留下的、开始定时查新版。
    updateStarted = true;
    portableUpdate.markHealthy();
    void portableUpdate.afterStart().catch((error: unknown) => console.error(error));
    portableUpdate.startAutoCheck();
    // 风没开时直接带 --更新 起来：先记着，设置到了再走命令行更新。
    if (process.argv.includes(UPDATE_ARG)) {
      if (settingsSourceReady) void updateFromCommandLine();
      else queueStartupUpdate();
    }
  }
  startModeReason = handshake.startModeReason ?? '';
  lastGoodAt = handshake.lastGoodAt ?? '';
  // 坏库被备份顶回来时留一行日志；界面横幅由 host:get-status 里的 storeRecovery 决定。
  const storeRecovery = handshake.storeRecovery ?? null;
  if (storeRecovery !== null) {
    console.warn(`设置库已从备份恢复：${storeRecovery.restoredFrom}`);
  }
  pushStartModeState();
  if (storageReconnecting) {
    // 盘插回来、基座重拉后握上手：停写解除，界面收横幅、出「重新连上了」。
    storageReconnecting = false;
    storageFault = null;
    pushPortableState();
  }
  // 窗口开在握手之前时，页面上只有启动页；握手一到（含超时后又连上）就换回真界面。
  if (windowShowsStartupPage) {
    if (windowLoading) {
      // 首屏还在加载：先记下，等这次加载落地后再换，免得把它打断。
      uiSwitchPending = true;
    } else {
      windowShowsStartupPage = false;
      loadShellUi();
    }
  }
  baseEvents?.close();
  baseEvents = connectBaseEvents(
    handshake.port,
    handshake.token,
    (connected) => {
      connectionState = connected;
      // 连接状态整包推给界面
      pushHostState();
      trayActivityChanged(trayActivity.setConnected(connected));
      if (connected) {
        startFirstRun();
        ensureStartupHealthCheck();
        pushDispatchQuota();
        replayJournalSoon();
        // 基座重连后内存是空的：叫插件重算风成员、管家的启动模型，明文仍由外壳补。
        pushFengModelLaunch();
      }
    },
    (plugins) => {
      dispatchRoster.setLoaded(plugins.map((entry) => entry.pluginId));
      applyQuickMemoPlugin(plugins.some((entry) => entry.pluginId === QUICK_MEMO_PLUGIN_ID));
      sendToWindow(HOST_PLUGINS_CHANNEL, plugins);
      groupsPluginLoaded = plugins.some((entry) => entry.pluginId === 'groups');
      // 群插件比连上晚装好：等它到了再走首次打开。
      if (connectionState) startFirstRun();
    },
    onShellEvent,
    (view) => {
      applyShellSettings(view);
      sendToWindow(HOST_SETTINGS_CHANNEL, view);
    },
    (error) => {
      sendToWindow(HOST_PLUGIN_ERROR_CHANNEL, error);
    },
  );
  void getSettings(handshake.port, handshake.token)
    .then(applyShellSettings)
    .catch((error: unknown) => {
      shellLog('[命令行更新] 取设置没成，命令行更新接着等设置', error);
      console.error(error);
    });
}

// 风没开时主会话记下的任务中心改动：连上基座后补写。任务清单插件可能比连上晚一点起来，
// 没补成的隔一会儿再试，最多试几次，剩下的留到下次打开。
const JOURNAL_RETRY_MS = [3_000, 15_000, 60_000] as const;
// 每次打开风算一次：插件晚起来时这几次重放都不算新的没补进，别把正常的记录挪进「任务中心补不进」
const JOURNAL_RUN_ID = `run-${Date.now()}`;
let journalAppliedStore: ReturnType<typeof createTaskCenterStore> | null = null;
let journalAppliedTried = false;
function journalApplied(): ReturnType<typeof createTaskCenterStore> | undefined {
  if (journalAppliedTried) return journalAppliedStore ?? undefined;
  journalAppliedTried = true;
  try {
    journalAppliedStore = createTaskCenterStore(openStore(join(dataDirs.settings, 'settings.db')));
  } catch (error) {
    console.warn('任务中心台账打不开，补写不查台账：', error);
    journalAppliedStore = null;
  }
  return journalAppliedStore ?? undefined;
}

/** 风起来之前、任务管道还没开时先直写一遍待写：基座没起，没人跟我们抢库。 */
async function replayJournalDirectOnStartup(): Promise<void> {
  if (dataBlock !== null) return;
  // main.ts 编到 apps/shell/dist，插件在仓库根的 plugins 下；按运行时路径找，不让 tsc 去解析 .mjs 类型。
  const modulePath = join(
    __dirname,
    '..',
    '..',
    '..',
    'plugins',
    'dispatch',
    'mcp',
    'replay-journal-direct.mjs',
  );
  const { replayJournalDirect } = (await import(pathToFileURL(modulePath).href)) as {
    replayJournalDirect: (options: {
      dataDir: string;
    }) => Promise<{ done: number; failed: number; left: number }>;
  };
  const result = await replayJournalDirect({ dataDir: dataDirs.folder });
  if (result.done > 0) console.info(`任务中心启动前直写了 ${result.done} 条`);
}
let journalReplaying = false;
function replayJournalSoon(attempt = 0, sendOverride?: JournalSend): void {
  const delay = JOURNAL_RETRY_MS[attempt];
  if (delay === undefined || journalReplaying || dataBlock !== null) return;
  setTimeout(() => {
    if (baseEvents === null || journalReplaying || dataBlock !== null) return;
    const events = baseEvents;
    const send =
      sendOverride ??
      ((command) => events.sendCommandWithState(command as unknown as ShellCommand, 30_000));
    journalReplaying = true;
    void replayTaskCenterJournal(dataDirs.settings, send, JOURNAL_RUN_ID, journalApplied())
      .then(({ done, left }) => {
        if (done > 0) console.info(`任务中心补写了风没开时记下的 ${done} 条`);
        if (left > 0) replayJournalSoon(attempt + 1);
      })
      .catch((error: unknown) => console.error('任务中心补写没成', error))
      .finally(() => {
        journalReplaying = false;
      });
  }, delay);
}

/** 只退界面：清托盘、断管道、收锁，基座留着继续跑。关窗口、Alt+F4、before-quit 都走这条。 */
function shutdownShellUi(): void {
  // 只防重入：界面清一趟就够。不能看 quitting——系统关机、before-quit 会先把 quitting 置真，
  // 那时这里若直接返回，app.quit() 就永远发不出去，换版时旧版会一直挂着等到启动器超时强杀。
  if (uiShutdown) {
    return;
  }
  uiShutdown = true;
  quitting = true;
  tray?.destroy();
  tray = null;
  trayMenuHandlers = null;
  quickMemoHost.dispose();
  baseEvents?.close();
  baseEvents = null;
  wakeLock.dispose();
  portableUpdate.dispose();
  refreshDebugState();
  app.quit();
}

/** 让基座收手：带口令喊它停派新活、等在跑的轮次落盘，之后再往下关停。 */
async function prepareBaseShutdown(): Promise<void> {
  const handshake = currentHandshake;
  if (handshake === null) {
    return;
  }
  const response = await fetch(`http://127.0.0.1:${handshake.port}/shutdown/prepare`, {
    method: 'POST',
    headers: { [TOKEN_HEADER]: handshake.token },
    // 基座卡住不应答时不能把整条退出链一起挂住：换版时启动器等旧版退，等满就强杀。
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`基座没答应收手：HTTP ${response.status}`);
  }
}

/** 退出入口都从这进：托盘菜单、系统关机、关窗口各按范围走。 */
const quitShell = createShellQuitter({
  prepareBaseShutdown,
  stopBase: () => {
    const daemon = supervisedDaemon;
    supervisedDaemon = null;
    // 等基座真退再关界面：早退会把请它收手的等候掐断，留下占数据和单实例锁的后台。
    return daemon?.stopAndWait() ?? Promise.resolve();
  },
  shutdownShell: shutdownShellUi,
});

/** 连基座一起退：托盘「彻底退出（后台一起停）」、系统关机、换版本交接、启动失败走这条。 */
function quitApp(trigger: ShellQuitTrigger = 'tray-quit'): void {
  // 一进退出就先立标记：更新流程正收尾时再来的转交请求一律忽略，别叠第二次换版。
  quitting = true;
  // 退出期间成员断线会冒「成员出错了」「ACP 命令失败」，这些不该再弹；只退界面时照旧提醒。
  if (quitScopeOf(trigger) === 'with-base') {
    notifier.setQuiet(true);
  }
  quitShell(trigger);
}

ipcMain.on(TITLE_BAR_COLORS_CHANNEL, (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) return;
  const colors = titleBarColorsOf(payload);
  if (colors === null || mainWindow === null || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setTitleBarOverlay({ ...colors, height: TITLE_BAR_HEIGHT });
  } catch (error: unknown) {
    // 只影响三个窗口按钮的颜色，不拦别的。
    console.warn('窗口按钮颜色没换上：', error);
  }
});

ipcMain.handle(HOST_STATUS_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  return currentHostStatus();
});

ipcMain.handle(HOST_PLUGIN_CONTROL_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const control = parsePluginControl(payload);
  if (control === null) {
    throw new Error('装卸命令的格式不对');
  }
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，扩展操作暂时发不出去');
  }
  try {
    return await controller.sendCommand(control);
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_FIRE_PLUGIN_EVENT_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('插件事件格式不对');
  }
  const eventName = payload['event'];
  const eventPayload = payload['payload'];
  if (typeof eventName !== 'string' || !isRecord(eventPayload)) {
    throw new Error('插件事件不在白名单里');
  }
  if (!(SAMPLE_PLUGIN_EVENTS as readonly string[]).includes(eventName)) {
    throw new Error('插件事件不在白名单里');
  }
  if (eventName === 'sample/notify') {
    // 试发走壳侧真实通知通道，不依赖示例面板是否加载。
    const title = eventPayload['title'];
    const body = eventPayload['body'];
    const taskComplete = eventPayload['taskComplete'];
    notifier.notify({
      title: typeof title === 'string' ? title : '试试的提醒',
      body: typeof body === 'string' ? body : '这是一条试试的提醒',
      taskComplete: taskComplete === true,
      background: mainWindow === null || mainWindow.isDestroyed() || !mainWindow.isFocused(),
    });
    return [];
  }
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，扩展消息暂时发不出去');
  }
  const command: {
    type: 'plugin:event';
    pluginId: string;
    event: SamplePluginEventName;
    payload: Record<string, unknown>;
  } = {
    type: 'plugin:event',
    pluginId: 'sample-panel',
    event: eventName as SamplePluginEventName,
    payload: eventPayload,
  };
  return await controller.sendCommand(command);
});

ipcMain.handle(HOST_RENDER_RUN_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('这项运行操作的参数不对，无法执行');
  }
  const op = payload['op'];
  const allowedOps = [
    'state',
    'editResend',
    'restore',
    'restoreOptions',
    'rerun',
    'rerunAll',
    'recordStep',
    'determinacy',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('这项运行操作不在允许范围内，已被拦截');
  }
  const commandPayload = isRecord(payload['payload']) ? payload['payload'] : {};
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，这项运行操作暂时发不出去');
  }
  const command: {
    type: 'plugin:event';
    pluginId: string;
    event: PluginEventCommandName;
    payload: Record<string, unknown>;
  } = {
    type: 'plugin:event',
    pluginId: 'render-run',
    event: RENDER_RUN_COMMAND_EVENT,
    payload: { ...commandPayload, op },
  };
  try {
    return await controller.sendCommand(command, 30000);
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_ACP_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('这项协作操作的参数不对，无法执行');
  }
  const op = payload['op'];
  const allowedOps = [
    'start',
    'prompt',
    'cancel',
    'restore',
    'close',
    'checkpoints',
    'kill-parent',
    'ping',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('这项协作操作不在允许范围内，已被拦截');
  }
  const commandPayload = isRecord(payload['payload']) ? payload['payload'] : {};
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，这项协作操作暂时发不出去');
  }
  try {
    return await controller.sendCommand(
      {
        type: 'acp:command',
        pluginId: 'dispatch',
        payload: {
          ...commandPayload,
          [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
          op,
        },
      },
      30000,
    );
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

function sendM7PluginCommand(
  pluginId: string,
  event: PluginEventCommandName,
  payload: Record<string, unknown>,
): Promise<readonly PluginClientEntry[]> {
  const controller = baseEvents;
  if (controller === null) {
    throw new Error('风的后台服务还没连上，这项系统操作暂时发不出去');
  }
  return controller.sendCommand({ type: 'plugin:event', pluginId, event, payload }, 30000);
}

ipcMain.handle(HOST_APPROVAL_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('审批命令格式不对');
  }
  const op = payload['op'];
  const allowedOps = [
    'state',
    'snapshot',
    'dispatch',
    'enqueue',
    'approve',
    'reject',
    'edit',
    'execute',
    'plan',
    'planWrite',
    'executePlan',
    // 计划卡「接着改」：不放行计划，把理由回给成员重新规划。
    'revisePlan',
    'interrupt',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('审批命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('approvals', APPROVAL_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_SESSION_CLEANUP_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('会话清理命令格式不对');
  }
  const op = payload['op'];
  if (op !== 'list' && op !== 'cleanAll' && op !== 'cleanSome') {
    throw new Error('会话清理命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('session-cleanup', SESSION_CLEANUP_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

// Gemini 桥接：界面只问一次连接状态；问话和回执留给任务中心 MCP，不从界面发。
ipcMain.handle(HOST_GEMINI_BRIDGE_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('Gemini 桥接命令格式不对');
  }
  const op = payload['op'];
  if (!isGeminiBridgeCommandOp(op)) {
    throw new Error('Gemini 桥接命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('gemini-bridge', GEMINI_BRIDGE_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 画布界面能发的命令：列画布、新建、打开、保存，别的 op 一律不发。 */
const CANVAS_COMMAND_OPS = [
  'canvas.list',
  'canvas.create',
  'canvas.load',
  'canvas.save',
  'canvas.import',
  'canvas.export',
  'canvas.asset',
] as const;

function isCanvasCommandOp(value: unknown): value is string {
  return typeof value === 'string' && (CANVAS_COMMAND_OPS as readonly string[]).includes(value);
}

// 画布：界面发命令，插件后端收 canvas/command，回执经 canvas/state 事件按 requestId 认领。
ipcMain.handle(HOST_CANVAS_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('画布命令格式不对');
  }
  const op = payload['op'];
  if (!isCanvasCommandOp(op)) {
    throw new Error('画布命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('canvas', CANVAS_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 写小说界面能发的命令：一次调用，或者大请求分段送。 */
const NOVEL_COMMAND_OPS = ['novel.call', 'novel.part'] as const;

function isNovelCommandOp(value: unknown): value is string {
  return typeof value === 'string' && (NOVEL_COMMAND_OPS as readonly string[]).includes(value);
}

// 写小说：界面发命令，插件后端收 novel/command，回执经 novel/state 事件按 requestId 认领。
ipcMain.handle(HOST_NOVEL_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('写小说命令格式不对');
  }
  const op = payload['op'];
  if (!isNovelCommandOp(op)) {
    throw new Error('写小说命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('novel', NOVEL_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 项目工作台界面能发的命令：列清单、选文件夹看一眼、登记、改、重新定位、移出、查路径、公开体检、打开文件夹。 */
const PROJECTS_COMMAND_OPS = [
  'projects.list',
  'projects.inspect',
  'projects.add',
  'projects.update',
  'projects.relocate',
  'projects.remove',
  'projects.check',
  'projects.gate',
  'projects.reveal',
] as const;

function isProjectsCommandOp(value: unknown): value is string {
  return typeof value === 'string' && (PROJECTS_COMMAND_OPS as readonly string[]).includes(value);
}

// 项目工作台：界面发命令，插件后端收 projects/command，回执经 projects/state 事件按 requestId 认领。
ipcMain.handle(HOST_PROJECTS_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('项目命令格式不对');
  }
  const op = payload['op'];
  if (!isProjectsCommandOp(op)) {
    throw new Error('项目命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('projects', PROJECTS_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 随手记整页能发的命令（contracts 那一份）；速记小窗不走这条，走自己的专属通道。 */
const QUICK_MEMO_COMMAND_OPS = QUICK_MEMO_OP_LIST;

function isQuickMemoCommandOp(value: unknown): value is string {
  return typeof value === 'string' && (QUICK_MEMO_COMMAND_OPS as readonly string[]).includes(value);
}

// 随手记整页：界面发命令，插件后端收 quick-memo/command，回执经 quick-memo/state 事件按 requestId 认领。
ipcMain.handle(HOST_QUICK_MEMO_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('随手记命令格式不对');
  }
  const op = payload['op'];
  if (!isQuickMemoCommandOp(op)) {
    throw new Error('随手记命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand(QUICK_MEMO_PLUGIN_ID, QUICK_MEMO_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 我的资源整页能发的命令：列清单、新增、编辑、删除。 */
const MY_RESOURCES_COMMAND_OPS = [
  'resources.list',
  'resources.add',
  'resources.update',
  'resources.remove',
] as const;

function isMyResourcesCommandOp(value: unknown): value is string {
  return (
    typeof value === 'string' && (MY_RESOURCES_COMMAND_OPS as readonly string[]).includes(value)
  );
}

// 我的资源整页：界面发命令，插件后端收 my-resources/command，回执经 my-resources/state 事件按 requestId 认领。
ipcMain.handle(HOST_MY_RESOURCES_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('我的资源命令格式不对');
  }
  const op = payload['op'];
  if (!isMyResourcesCommandOp(op)) {
    throw new Error('我的资源命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('my-resources', MY_RESOURCES_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

// 画布粘贴、拖入的图片字节直接经 IPC 交外壳落盘，绕开基座 ws 的 64 KB 上限。
ipcMain.handle(CANVAS_PUT_ASSET_CHANNEL, async (event, payload: unknown) => {
  try {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (!isRecord(payload)) {
      throw new Error('画布素材格式不对');
    }
    return await canvasImportHost.putAssets(
      payload as {
        readonly canvas: string;
        readonly files?: readonly { readonly fileName: string; readonly base64: string }[];
        readonly paths?: readonly string[];
      },
    );
  } catch (error: unknown) {
    // 整体错误回 {error: 中文}，不让 Electron 的英文前缀露到渲染进程。
    return { error: error instanceof Error ? error.message : String(error) };
  }
});

// 体检：重查走壳里同一个跑法，同时来几次只跑一遍，结果照常经事件回；
// latest 给壳里存的最近一份：启动体检在界面开好之前就跑完时，界面靠它补上
ipcMain.handle(HOST_HEALTH_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('体检命令格式不对');
  }
  const op = payload['op'];
  if (!isHealthCommandOp(op)) {
    throw new Error('体检命令不在白名单里');
  }
  if (op === 'latest') return { report: latestHealthRaw };
  try {
    await runHealthCheck();
    return { report: latestHealthRaw };
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

// 任务清单：界面开起来、重新加载后要一份快照，回答照常经 task-board/state 事件回
ipcMain.handle(HOST_TASK_BOARD_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('任务中心命令格式不对');
  }
  const op = payload['op'];
  if (!isTaskBoardCommandOp(op)) {
    throw new Error('任务中心命令不在白名单里');
  }
  // 任务中心：只转用户能做的几件，载荷在这里按动作挑字段重拼、不带身份，身份由后端按 role user 卡，界面冒充不了调度。
  let command: Record<string, unknown> = { op };
  if (op === 'center') {
    const action = payload['action'];
    if (!isTaskCenterUserAction(action)) {
      throw new Error('任务中心里界面能做的只有：' + TASK_CENTER_USER_ACTIONS.join('、'));
    }
    const requestId = payload['requestId'];
    command = {
      op: 'center',
      action,
      input: taskCenterUserInput(action, payload['input']),
      ...(typeof requestId === 'string' && requestId.length <= 200 ? { requestId } : {}),
    };
  }
  // 任务资料包和交付文件：只转这几个字段，路径、文件夹由插件请外壳代办时再核。
  if (op === 'exportHandoff' || op === 'deliveryFile') {
    const pick = (key: string): string => {
      const value = payload[key];
      return typeof value === 'string' ? value : '';
    };
    command = { op, requestId: pick('requestId'), taskId: pick('taskId') };
    if (op === 'deliveryFile')
      command = { ...command, relative: pick('relative'), action: pick('action') };
  }
  try {
    return await sendM7PluginCommand('task-board', TASK_BOARD_COMMAND_EVENT, command);
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

// 提示词模板和总体状态：只转白名单里的几种，结果照常经 ui-frame/templates、ui-frame/overall-status 事件回
ipcMain.handle(HOST_UI_FRAME_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('模板命令格式不对');
  }
  const op = payload['op'];
  if (!isUiFrameCommandOp(op)) {
    throw new Error('模板命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('ui-frame', UI_FRAME_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_GUARD_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('闸门命令格式不对');
  }
  const op = payload['op'];
  if (op !== 'setEnabled' && op !== 'state') {
    throw new Error('闸门命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('guard', GUARD_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_GROUPS_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('群服务命令格式不对');
  }
  const op = payload['op'];
  const allowedOps = [
    'state',
    'createGroup',
    'switchGroup',
    'setRoles',
    'updateGroup',
    'removeMember',
    'deleteGroup',
    'createSession',
    'renameSession',
    'searchSessions',
    'archiveSession',
    'trashSession',
    'trashSessions',
    'trashGroupSessions',
    'untrashSession',
    'untrashSessions',
    'purgeSession',
    'emptyTrash',
    'saveDraft',
    'restoreSession',
    'send',
    'enqueue',
    'sendQueued',
    'editQueued',
    'removeQueued',
    'moveQueued',
    'cancel',
    'pauseMember',
    'resumeMember',
    'message',
    'listMessages',
    'pageMessages',
    'inboxUpsert',
    'inboxReadAll',
    'inboxRead',
    'preview',
    'avatarUpload',
    'avatarGet',
    'forkSession',
    'forkFromSummary',
    'exportMarkdown',
    'exportToFile',
    'historyByMember',
    'searchHistory',
    'sideQuestion',
    'relayToSource',
    'closeSideQuestion',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('群服务命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('groups', GROUPS_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_WORKTREES_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('工作副本操作的参数不对，无法执行');
  }
  const op = payload['op'];
  const allowedOps = [
    'state',
    'create',
    'list',
    'remove',
    'checkPath',
    'write',
    'previewMerge',
    'diff',
    'merge',
    'undo',
    'undoHistory',
    // 撤回中心按页取更早的写入记录。
    'undoHistoryPage',
    // 撤回中心按页取更早的恢复点。
    'checkpointHistoryPage',
    // 撤回中心：按记录编号取前后全文，就地展开按行对比。
    'undoDetail',
    'undoWrite',
    // 撤回中心：先看撤到这个撤回点会改哪些文件，再撤。
    'previewUndoCheckpoint',
    'undoCheckpoint',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('这项工作副本操作不在允许范围内，已被拦截');
  }
  try {
    return await sendM7PluginCommand('worktrees', WORKTREES_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_MEMORY_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('记忆命令格式不对');
  }
  const op = payload['op'];
  // 白名单和契约同一份；引用回链 openCitation 由插件自己先接住，不走契约解析。
  if (typeof op !== 'string' || !(op === 'openCitation' || isMemoryCommandOp(op))) {
    throw new Error('记忆命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('memory', MEMORY_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_SCHEDULE_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('定时任务命令格式不对');
  }
  const op = payload['op'];
  if (typeof op !== 'string' || !SCHEDULE_COMMAND_OPS.includes(op)) {
    throw new Error('定时任务命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('schedule', SCHEDULE_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

let knowledgeScanDirectory = '';
/** 图片搜索登记过的路径：每次搜图片重写。 */
const knowledgeImagePaths = new Set<string>();
/** 刷新资料、找原文登记过的路径：和图片分开存，互不清空。 */
const knowledgeNotePaths = new Set<string>();
/** 统一索引里的仓库文档目录（代码结构、机制、测试状态）。 */
const knowledgeDocumentDirectories = new Set<string>();
const knowledgeFileValidator = createKnowledgeFileValidator({
  directory: () => knowledgeScanDirectory,
  indexed: () => new Set([...knowledgeImagePaths, ...knowledgeNotePaths]),
  documentDirectories: () => knowledgeDocumentDirectories,
});

/** 搜索结果里的笔记路径登记进放行集合：图片、图谱、段落三种回包形状都认。 */
function rememberKnowledgePaths(result: unknown, target: Set<string>): void {
  const add = (item: unknown): void => {
    if (isRecord(item) && typeof item['path'] === 'string') target.add(item['path']);
  };
  if (Array.isArray(result)) {
    for (const item of result) add(item);
    return;
  }
  if (isRecord(result)) {
    for (const item of (result['nodes'] as unknown[]) ?? []) add(item);
    for (const item of (result['passages'] as unknown[]) ?? []) add(item);
  }
}

/** 资料库实际能搜的仓库文档目录：设置里配了源码仓库就收这三份，目录不在也不影响。 */
function rememberKnowledgeDocumentDirectories(values: Record<string, unknown>): void {
  knowledgeDocumentDirectories.clear();
  const root = values['knowledge.repoRoot'];
  if (typeof root !== 'string' || root.trim() === '') return;
  for (const sub of ['代码结构', '机制', '测试状态']) {
    knowledgeDocumentDirectories.add(resolve(root, 'docs', sub));
  }
}

ipcMain.handle(HOST_KNOWLEDGE_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (
    !isRecord(payload) ||
    typeof payload['directory'] !== 'string' ||
    !isAbsolute(payload['directory'])
  ) {
    throw new Error('资料文件夹必须是这台电脑上的完整文件夹位置');
  }
  const directory = payload['directory'];
  const handshake = requireHandshake();
  const settings = await getSettings(handshake.port, handshake.token);
  const allowed = settings.values['knowledge.directory'];
  if (typeof allowed !== 'string') {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  const allowedPath = resolve(allowed);
  const requestedPath = resolve(directory);
  if (
    process.platform === 'win32'
      ? allowedPath.toLocaleLowerCase() !== requestedPath.toLocaleLowerCase()
      : allowedPath !== requestedPath
  ) {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  const op = payload['op'];
  if (op === 'graph') {
    const result = await knowledgeForward.forward('graph', { directory });
    knowledgeScanDirectory = directory;
    rememberKnowledgeDocumentDirectories(settings.values);
    rememberKnowledgePaths(result, knowledgeNotePaths);
    return result;
  }
  if (op === 'images') {
    const result = await knowledgeForward.forward('images', {
      directory,
      query: typeof payload['query'] === 'string' ? payload['query'] : '',
      color: typeof payload['color'] === 'string' ? payload['color'] : '',
      style: typeof payload['style'] === 'string' ? payload['style'] : '',
    });
    // 受控文件命令仍认这次搜索登记过的文件；图片路径每次重写，笔记路径和文档目录照旧留着。
    knowledgeScanDirectory = directory;
    rememberKnowledgeDocumentDirectories(settings.values);
    knowledgeImagePaths.clear();
    rememberKnowledgePaths(result, knowledgeImagePaths);
    return result;
  }
  if (op === 'ask') {
    // 问句和保留的几段原文交给资料库主力模型；入参由转发层挡格式和上限，回包原样给界面。
    // 资料文件夹和 graph 一样在上面核过，这里照 graph 登记扫描目录和仓库文档目录。
    const result = await knowledgeForward.forward('ask', {
      directory,
      question: payload['question'],
      passages: payload['passages'],
    });
    knowledgeScanDirectory = directory;
    rememberKnowledgeDocumentDirectories(settings.values);
    return result;
  }
  throw new Error('知识命令格式不对');
});

ipcMain.handle(HOST_KNOWLEDGE_RECOMMEND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (
    !isRecord(payload) ||
    typeof payload['directory'] !== 'string' ||
    !isAbsolute(payload['directory']) ||
    typeof payload['path'] !== 'string' ||
    !isAbsolute(payload['path'])
  ) {
    throw new Error('生成推荐需要提供资料文件夹和笔记在这台电脑上的完整位置');
  }
  const limit = payload['limit'];
  if (limit !== undefined && typeof limit !== 'number') {
    throw new Error('推荐数量必须是数字');
  }
  const directory = payload['directory'];
  const handshake = requireHandshake();
  const settings = await getSettings(handshake.port, handshake.token);
  const allowed = settings.values['knowledge.directory'];
  if (typeof allowed !== 'string') {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  const allowedPath = resolve(allowed);
  const requestedPath = resolve(directory);
  if (
    process.platform === 'win32'
      ? allowedPath.toLocaleLowerCase() !== requestedPath.toLocaleLowerCase()
      : allowedPath !== requestedPath
  ) {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  return await knowledgeForward.forward('recommend', {
    directory,
    path: payload['path'],
    ...(limit === undefined ? {} : { limit }),
  });
});

ipcMain.handle(HOST_KNOWLEDGE_PASSAGES_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (
    !isRecord(payload) ||
    typeof payload['directory'] !== 'string' ||
    !isAbsolute(payload['directory']) ||
    typeof payload['question'] !== 'string'
  ) {
    throw new Error('段落检索命令必须给资料文件夹和问题');
  }
  const limit = payload['limit'];
  if (limit !== undefined && typeof limit !== 'number') {
    throw new Error('段落数量必须是数字');
  }
  const directory = payload['directory'];
  const handshake = requireHandshake();
  const settings = await getSettings(handshake.port, handshake.token);
  const allowed = settings.values['knowledge.directory'];
  if (typeof allowed !== 'string') {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  const allowedPath = resolve(allowed);
  const requestedPath = resolve(directory);
  if (
    process.platform === 'win32'
      ? allowedPath.toLocaleLowerCase() !== requestedPath.toLocaleLowerCase()
      : allowedPath !== requestedPath
  ) {
    throw new Error('资料文件夹和设置里选的文件夹不一致');
  }
  const statusOnly = payload['statusOnly'];
  if (statusOnly !== undefined && typeof statusOnly !== 'boolean') {
    throw new Error('statusOnly 必须是布尔值');
  }
  const result = await knowledgeForward.forward('passages', {
    directory,
    question: payload['question'],
    ...(limit === undefined ? {} : { limit }),
    ...(statusOnly === undefined ? {} : { statusOnly }),
  });
  knowledgeScanDirectory = directory;
  rememberKnowledgeDocumentDirectories(settings.values);
  rememberKnowledgePaths(result, knowledgeNotePaths);
  return result;
});

/**
 * 任务中心只读取件：按编号查（含已结束件）和按页翻已结束件。
 * 和界面同一条 center 入口，回执按请求号在 state.center.results 槽里认领；
 * 借 op=state 的只读通道带 action 进去，不覆盖界面正在等的那条结果。
 */
async function deliveryCenterCommand(action: string, input: Record<string, unknown>) {
  if (baseEvents === null) throw new Error('风的后台服务还没连上，暂时打不开任务中心');
  const requestId = `delivery-${action}-${randomBytes(8).toString('hex')}`;
  const reply = await baseEvents.sendCommandWithState(
    {
      type: 'plugin:event',
      pluginId: 'task-board',
      event: TASK_BOARD_COMMAND_EVENT,
      payload: { op: 'state', action, input, requestId },
    },
    30000,
  );
  const event = reply.states[TASK_BOARD_STATE_EVENT];
  const state = isRecord(event) && isRecord(event['state']) ? event['state'] : event;
  const result = centerResultOf(state, requestId);
  if (result === null) throw new Error('任务中心没回话，暂时查不到这件活');
  return result;
}

/**
 * 任务中心里的一件任务（只读快照）；找不到是 null。
 * 插件导资料包时还要用整张任务卡，这里按编号查、已结束件也查得到。
 */
async function taskCenterTask(taskId: string): Promise<Record<string, unknown> | null> {
  const found = await findTaskOf(taskId, {
    lookup: async (ids) => {
      const result = await deliveryCenterCommand('lookup', { taskIds: [...ids] });
      const tasks: readonly unknown[] = Array.isArray(result['tasks']) ? result['tasks'] : [];
      return tasks.filter((item): item is Record<string, unknown> => isRecord(item));
    },
    finishedPage: async (page, pageSize) => {
      const result = await deliveryCenterCommand('finishedPage', { page, pageSize });
      const pageResult = isRecord(result['page']) ? result['page'] : {};
      const total = pageResult['total'];
      return {
        total: typeof total === 'number' && Number.isFinite(total) ? total : 0,
        tasks: (Array.isArray(pageResult['tasks']) ? pageResult['tasks'] : []).filter(
          (item): item is Record<string, unknown> => isRecord(item),
        ),
      };
    },
  });
  return found ?? null;
}

/** 只读任务快照拼交付清单：已通过的件也拿得到，产物副本照样进包。 */
async function taskDeliveryManifest(taskId: string) {
  const task = await taskCenterTask(taskId);
  return task === null ? null : manifestOfTask(task);
}

const taskDeliveryFileValidator = createTaskDeliveryFileValidator({
  manifest: taskDeliveryManifest,
});

// 受控文件命令：界面只给来源名、文件标识和动作，壳先按来源校验，校验过才碰本机。
// 来源表里一行一个来源，新来源登记进来即可，命令本身不用改。
const controlledFileSources: Record<string, (id: string) => Promise<string>> = {
  知识库: knowledgeFileValidator,
  // 「用 Magpie 换模型」要的插件文件夹：由「Magpie 换模型」插件写在风的家里，壳只交出位置。
  Magpie插件: (id) => {
    if (id !== '风') return Promise.reject(new Error('只有风有 Magpie 插件'));
    const home = process.env['FENG_HOME'] ?? join(app.getAppPath(), 'apps', '风');
    const dir = join(home, 'Magpie插件');
    return existsSync(dir)
      ? Promise.resolve(dir)
      : Promise.reject(new Error('还没有插件文件夹：到设置的插件里打开「Magpie 换模型」'));
  },
  // Chrome 加载的 Gemini 扩展文件夹：交出的是风的数据文件夹里那份（设置/插件数据/gemini-bridge/扩展），
  // 便携版跟着风走，不落到 C 盘用户目录；不交「程序」里那份——换版会把「程序」整个换掉，
  // 配对文件跟着没了，扩展就连不回来。
  // 每次先按「程序」里的新版代码刷新稳定目录，配对文件由连接器写、这里不碰。
  Gemini扩展: (id) => {
    if (id !== 'folder') return Promise.reject(new Error('只有 folder 有 Gemini 扩展'));
    const source = extensionSourceDir(app.isPackaged, app.getAppPath());
    if (!existsSync(source)) {
      return Promise.reject(new Error('找不到扩展文件夹：到设置的插件里打开「Gemini 网页版」'));
    }
    try {
      const dir = prepareExtensionDir(source, dataDirs.pluginData);
      return Promise.resolve(dir);
    } catch (error: unknown) {
      return Promise.reject(
        new Error(
          '扩展文件夹没准备好：' + (error instanceof Error ? error.message : String(error)),
        ),
      );
    }
  },
};

ipcMain.handle(
  CONTROLLED_FILE_COMMAND_CHANNEL,
  async (event, payload: unknown): Promise<PortableActionResult> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (
      !isRecord(payload) ||
      typeof payload['source'] !== 'string' ||
      typeof payload['id'] !== 'string'
    ) {
      throw new Error('受控文件命令格式不对');
    }
    const action = payload['action'];
    if (action !== 'open' && action !== 'reveal' && action !== 'copyPath' && action !== 'drag') {
      throw new Error('受控文件命令的动作不对');
    }
    const validator = controlledFileSources[payload['source']];
    if (validator === undefined) {
      return { ok: false, reason: '文件来源未登记，不允许操作' };
    }
    let filePath: string;
    try {
      filePath = await validator(payload['id']);
    } catch (error: unknown) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (action === 'open') {
      const error = await shell.openPath(filePath);
      return error === '' ? { ok: true } : { ok: false, reason: error };
    }
    if (action === 'reveal') {
      shell.showItemInFolder(filePath);
      return { ok: true };
    }
    if (action === 'copyPath') {
      await clipboard.writeText(filePath);
      return { ok: true };
    }
    try {
      event.sender.startDrag({ file: filePath, icon: APP_ICON_PATH });
      return { ok: true };
    } catch (error: unknown) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
);

/** 派活规则插件只有 get/set/plan/preflight 四个指令，白名单走共享校验，界面才能经外壳发到基座。 */
ipcMain.handle(HOST_DISPATCH_RULES_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('派活规则命令格式不对');
  }
  const op = payload['op'];
  if (!isDispatchRulesCommandOp(op)) {
    throw new Error('派活规则命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('dispatch-rules', DISPATCH_RULES_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

// 风的系统提示词：读全部段、改其中一段；正文在风自己读的文件里，插件只转手不另存。
ipcMain.handle(HOST_MEMBER_FENG_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('风成员命令格式不对');
  }
  const op = payload['op'];
  if (!isMemberFengCommandOp(op)) {
    throw new Error('风成员命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('member-feng', MEMBER_FENG_COMMAND_EVENT, {
      ...payload,
      op,
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_MEMBER_MARVIS_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload) || !isMemberMarvisCommandOp(payload['op'])) {
    throw new Error('Marvis 命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('member-marvis', MEMBER_MARVIS_COMMAND_EVENT, {
      op: payload['op'],
    });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(HOST_DISPATCH_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('派活命令格式不对');
  }
  const op = payload['op'];
  const allowedOps = [
    'state',
    'configure',
    'queue',
    'decision',
    'dispatch',
    'resolveDecision',
    'handoff',
    'pause',
    'resume',
    'stopTask',
    'setReadOnly',
    'operation',
    'groupMessage',
    'mcpConfig',
    'summary',
    'dualDispatch',
    'compareDualPlans',
    'schedule-add',
    'schedule-pause',
    'schedule-resume',
    'schedule-remove',
    'schedule-list',
    'schedule-set-catchup',
    'selfRelease',
  ];
  if (typeof op !== 'string' || !allowedOps.includes(op)) {
    throw new Error('派活命令不在白名单里');
  }
  const handshake = ['dispatch', 'handoff', 'mcpConfig'].includes(op) ? requireHandshake() : null;
  const commandPayload: Record<string, unknown> = { ...payload, op };
  if (op === 'dispatch' || op === 'groupMessage' || op === 'dualDispatch') {
    commandPayload['duty'] = dutyMap();
  }
  if (handshake !== null) {
    commandPayload['basePort'] = handshake.port;
    commandPayload['baseToken'] = handshake.token;
  }
  try {
    // 定时任务已经搬进自己的插件：这几条指令转给它，界面发命令的地方下一轮跟着搬。
    if (SCHEDULE_COMMAND_OPS.includes(op)) {
      return await sendM7PluginCommand('schedule', SCHEDULE_COMMAND_EVENT, commandPayload);
    }
    return await sendM7PluginCommand('dispatch', DISPATCH_COMMAND_EVENT, commandPayload);
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/** 界面手填某成员某账号某档的重置时刻：落到额度窗口文件，来源写 manual。 */
ipcMain.handle(QUOTA_SET_MANUAL_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('手填额度格式不对');
  }
  const memberId = payload['memberId'];
  const account = payload['account'];
  const window = payload['window'];
  const resetAt = payload['resetAt'];
  if (
    typeof memberId !== 'string' ||
    memberId === '' ||
    typeof account !== 'string' ||
    account === '' ||
    (window !== 'five_hour' && window !== 'weekly') ||
    typeof resetAt !== 'number' ||
    !Number.isFinite(resetAt) ||
    resetAt <= 0
  ) {
    throw new Error('手填额度参数不对');
  }
  const now = Date.now();
  const quotaWindows = (await import(quotaModuleUrl('quota-windows.mjs'))) as QuotaWindowsApi;
  const next = quotaWindows.mergeQuotaWindow(quotaWindows.loadQuotaWindows(quotaDataDir()), {
    memberId,
    account,
    window,
    resetAt,
    source: 'manual',
    now,
  });
  quotaWindows.saveQuotaWindows(quotaDataDir(), next);
  await refreshQuotaState(now);
  pushQuotaRowsToWindow({ memberId, account, window, resetAt, now });
  return { ok: true };
});

ipcMain.handle(AVATAR_GET_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('头像查询格式不对');
  }
  const handshake = requireHandshake();
  const query = new URLSearchParams({
    kind: typeof payload['kind'] === 'string' ? payload['kind'] : '',
    id: typeof payload['id'] === 'string' ? payload['id'] : '',
  });
  const response = await fetch(`http://127.0.0.1:${handshake.port}/avatar?${query.toString()}`, {
    headers: { [TOKEN_HEADER]: handshake.token },
  });
  if (!response.ok) {
    throw new Error(`获取头像失败，请稍后重试（错误编号 ${response.status}）`);
  }
  return JSON.parse(await response.text()) as unknown;
});

ipcMain.handle(HOST_AUDIT_QUERY_CHANNEL, async (event, taskId: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (taskId !== undefined && typeof taskId !== 'string') {
    throw new Error('任务编号格式不对');
  }
  const handshake = requireHandshake();
  const rows = await queryAudit(handshake.port, handshake.token, taskId);
  (debugState.auditRows as AuditRowView[]).splice(0, debugState.auditRows.length, ...rows);
  return rows;
});

function requireHandshake(): Handshake {
  const handshake = currentHandshake;
  if (handshake === null) {
    throw new Error('风的后台服务还没连上，设置暂时读不到');
  }
  return handshake;
}

ipcMain.handle(SHORTCUT_STATUS_GET_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  return lastShortcutStatus();
});

ipcMain.handle(QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  return lastQuickMemoShortcutStatus();
});

// 设置页录新键：开始录时外壳先放掉两个全局键，不然按下现在这组键会被系统截走、界面收不到。
ipcMain.on(SHORTCUT_RECORDING_CHANNEL, (event, recording: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) return;
  setShortcutRecording(recording === true);
});

// 界面来取托盘留下的事（现在只有「新对话」）：取走就清，同一件不做两遍。
ipcMain.handle(TRAY_COMMAND_TAKE_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const command = pendingTrayCommand;
  pendingTrayCommand = null;
  return command;
});

ipcMain.handle('wake-lock:get', (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  refreshDebugState();
  return debugState.wakeLock;
});

ipcMain.handle(SETTINGS_GET_CHANNEL, async (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const handshake = requireHandshake();
  return getSettings(handshake.port, handshake.token);
});

ipcMain.handle(SETTINGS_PATCH_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('设置内容格式不对');
  }
  const handshake = requireHandshake();
  return patchSettings(handshake.port, handshake.token, payload as Record<string, unknown>);
});

ipcMain.handle(SETTINGS_RESTORE_CHANNEL, async (event, from: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const handshake = requireHandshake();
  return restoreSettings(
    handshake.port,
    handshake.token,
    typeof from === 'string' ? from : undefined,
  );
});

ipcMain.handle(SETTINGS_RESTORE_KEY_CHANNEL, async (event, key: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (typeof key !== 'string' || key === '') {
    throw new Error('设置项编号不对');
  }
  const handshake = requireHandshake();
  return restoreSetting(handshake.port, handshake.token, key);
});

ipcMain.handle(SETTINGS_RESTORE_GROUP_CHANNEL, async (event, group: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (typeof group !== 'string' || group === '') {
    throw new Error('设置分组不对');
  }
  const handshake = requireHandshake();
  return restoreSettingsGroup(handshake.port, handshake.token, group);
});

ipcMain.handle(FILE_PICKER_CHANNEL, async (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const result = await dialog.showOpenDialog({
    title: '选择规则文本文件',
    properties: ['openFile'],
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

ipcMain.handle(DISPATCH_GET_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  // 只读，不需要基座握手；路径可用环境变量换到临时副本（测试不碰真文件）。
  return readDispatchConfig(dispatchConfigFile(), Date.now(), latestHealthReport, runningCounts());
});

ipcMain.handle(DISPATCH_PATCH_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('成员设置格式不对');
  }
  const result = patchDispatchMember(
    dispatchConfigFile(),
    payload as never,
    Date.now(),
    latestHealthReport,
    runningCounts(),
  );
  if (result.error !== '') {
    throw new Error(result.error);
  }
  refreshDispatchConfig();
  // 上限、休息、在岗改了，派活下一件就照新的挡。
  pushDispatchQuota();
  try {
    await sendM7PluginCommand('groups', GROUPS_COMMAND_EVENT, { op: 'state' });
  } catch (error: unknown) {
    console.error('成员在岗状态未能同步到群聊', error);
  }
  return result;
});

/** 开机启动：读状态、开或关；开发版和测试数据目录下只回不可用和原因，从不碰注册表。 */
ipcMain.handle(HOST_LOGIN_ITEM_COMMAND_CHANNEL, (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const target = loginItemTarget({
    isPackaged: app.isPackaged,
    platform: process.platform,
    testDataDir,
    launcherPath,
  });
  const record =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
  if (record['op'] === 'state') return readLoginItem(app, target);
  if (record['op'] === 'set' && typeof record['openAtLogin'] === 'boolean') {
    return writeLoginItem(app, target, record['openAtLogin']);
  }
  throw new Error('开机启动命令格式不对');
});

/** 改了清单、密钥或选用以后，风成员下次启动要用的模型跟着变。 */
const FENG_MODEL_RESYNC_OPS = new Set(['save', 'remove', 'setKey', 'clearKey', 'choose']);

/**
 * 插件算出的启动配置不带明文：外壳按服务编号查设置、解密钥、推给基座。
 * 插件给的编号或模型认不出来就清掉那一位；失败只记一行，风照旧走默认。
 */
function applyFengLaunchRoles(rolesValue: unknown, handshake: Handshake | null): void {
  const roles = Array.isArray(rolesValue) ? (rolesValue as readonly unknown[]) : null;
  if (handshake === null || roles === null) return;
  void Promise.all(
    FENG_MODEL_LAUNCH_ROLES.map(async (role) => {
      try {
        const entry = roles.find(
          (value): value is Record<string, unknown> => isRecord(value) && value['role'] === role,
        );
        let launch: ReturnType<typeof fengModelLaunchOf> | null = null;
        if (
          isRecord(entry) &&
          typeof entry['serviceId'] === 'string' &&
          typeof entry['model'] === 'string'
        ) {
          const { values } = await getSettings(handshake.port, handshake.token);
          const service = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]).services.find(
            (item) => item.id === entry['serviceId'],
          );
          if (service !== undefined && service.enabled && service.models.includes(entry['model'])) {
            const revealed = await butlerSecretManager.reveal({ secretRef: service.secretRef });
            if (revealed.ok) {
              launch = fengModelLaunchOf(service, entry['model'], revealed.plaintext);
            }
          }
        }
        const response = await fetch(
          `http://127.0.0.1:${handshake.port}${FENG_MODEL_LAUNCH_PATH}?role=${role}`,
          {
            method: launch === null ? 'DELETE' : 'PUT',
            headers: {
              'content-type': 'application/json',
              [TOKEN_HEADER]: handshake.token,
            },
            ...(launch === null ? {} : { body: JSON.stringify(launch) }),
            signal: AbortSignal.timeout(3000),
          },
        );
        return response.ok;
      } catch {
        return false;
      }
    }),
  ).then((results) => {
    if (results.some((ok) => !ok)) console.warn('风成员用的模型没推到基座，这次先走默认');
  });
}

/** 基座重连或模型设置变了：叫插件按当前设置重算，明文那步仍留在外壳。 */
function pushFengModelLaunch(): void {
  void sendM7PluginCommand('model-services', MODEL_SERVICES_COMMAND_EVENT, {
    op: FENG_LAUNCH_OP,
  }).catch(() => console.warn('风成员用的模型没推到基座，这次先走默认'));
}

/**
 * 模型服务命令：setKey 带密钥明文，仍在外壳这边办；其余经基座转给 model-services 插件。
 * 风用的模型改过可能影响启动参数，转交前后都照旧补一次推送。
 */
ipcMain.handle(HOST_MODEL_SERVICES_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('模型服务命令格式不对');
  }
  const op = payload['op'];
  if (!isModelServicesCommandOp(op)) {
    throw new Error('模型服务命令不在白名单里');
  }
  const handshake = requireHandshake();
  const result =
    op === 'setKey'
      ? await handleModelSecretCommand(payload, {
          getSettings: () => getSettings(handshake.port, handshake.token),
          secretSet: (request) => butlerSecretManager.set(request),
        })
      : await modelServicesForward.forward(payload);
  if (FENG_MODEL_RESYNC_OPS.has(op)) pushFengModelLaunch();
  return result;
});

ipcMain.handle(BUTLER_SECRET_SET_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const request = parseButlerSecretSetRequest(payload);
  if (request === null) {
    throw new Error('密钥参数格式不对');
  }
  return butlerSecretManager.set(request);
});

ipcMain.handle(BUTLER_SECRET_STATUS_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const request = parseButlerSecretRefRequest(payload);
  if (request === null) {
    throw new Error('服务商编号不对');
  }
  return butlerSecretManager.status(request);
});

ipcMain.handle(BUTLER_SECRET_CLEAR_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const request = parseButlerSecretRefRequest(payload);
  if (request === null) {
    throw new Error('服务商编号不对');
  }
  return butlerSecretManager.clear(request);
});

/** 问话前先取明文、推基座，再把一次性随机数交给管家插件；任何失败都不把明文交出去。 */
ipcMain.handle(HOST_BUTLER_ASK_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const request = parseButlerSecretAskRequest(payload);
  if (request === null) {
    throw new Error('管家问话参数格式不对');
  }
  const handshake = currentHandshake;
  const controller = baseEvents;
  if (handshake === null || controller === null) {
    throw new Error('风的后台服务还没连上，给管家的话暂时发不出去');
  }
  const commandPayload: Record<string, unknown> = {
    op: 'ask',
    question: request.question,
    ...(request.provider !== undefined ? { provider: request.provider } : {}),
  };
  const revealed = await butlerSecretManager.reveal({
    secretRef: request.secretRef,
  });
  if (!revealed.ok) {
    commandPayload['secretError'] = {
      state: revealed.state,
      message:
        revealed.state === 'unconfigured'
          ? '管家密钥未配置，不能调用模型。'
          : '管家密钥解不开，不能调用模型。',
    };
  } else {
    const nonce = randomBytes(24).toString('hex');
    const pushed = await pushButlerSecret(handshake.port, handshake.token, {
      secretRef: request.secretRef,
      providerType: request.providerType,
      plaintext: revealed.plaintext,
      nonce,
      expiresAt: Date.now() + BUTLER_SECRET_TTL_MS,
    });
    if (pushed.ok) {
      commandPayload['secretNonce'] = nonce;
    } else {
      commandPayload['secretError'] = {
        state: 'shell-unavailable',
        message: '风的后台服务没有响应，暂时拿不到管家密钥。',
      };
    }
  }
  try {
    return await controller.sendCommand(
      {
        type: 'plugin:event',
        pluginId: 'butler',
        event: BUTLER_COMMAND_EVENT,
        payload: commandPayload,
      },
      30000,
    );
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

/**
 * 管家的 confirm/cancel 走这条通用通道；带密钥的问话仍走 HOST_BUTLER_ASK_CHANNEL，
 * 密钥明文永远不会经过这里。来源校验与其它 host: 通道一致。
 */
ipcMain.handle(HOST_BUTLER_COMMAND_CHANNEL, async (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isRecord(payload)) {
    throw new Error('管家命令格式不对');
  }
  const op = payload['op'];
  if (!isButlerCommandOp(op)) {
    throw new Error('管家命令不在白名单里');
  }
  try {
    return await sendM7PluginCommand('butler', BUTLER_COMMAND_EVENT, { ...payload, op });
  } catch (error: unknown) {
    throw toCommandError(error);
  }
});

ipcMain.handle(RESTART_BASE_CHANNEL, (event) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (quitting) {
    throw new Error('风正在退出，暂时不能重启');
  }
  const daemon = supervisedDaemon;
  if (daemon === null) {
    throw new Error('风的后台服务还没启动，暂时不能重启');
  }
  if (!daemon.restart()) {
    throw new Error('风的后台服务已经手动停止，暂时不能重启');
  }
  return true;
});

ipcMain.handle(SET_START_MODE_CHANNEL, (event, payload: unknown) => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (!isStartMode(payload)) {
    throw new Error('启动档位不合法');
  }
  const mode = parseStartMode(payload);
  const daemon = supervisedDaemon;
  if (daemon === null) {
    throw new Error('风的后台服务还没启动，暂时不能切换启动档位');
  }
  daemon.switchMode(mode);
  return true;
});

// ---------- 免安装文件夹版：开始菜单入口、去登录、首次启动、停写与重新连上、数据目录挡板 ----------

/**
 * 测试/e2e 专用开关：把开始菜单目录换成临时目录，不在真实开始菜单里建快捷方式。
 * 只在测试里设 FENG_START_MENU_DIR；真实程序不设，走 app.getPath('appData')。
 */
function startMenuDirOverride(env: NodeJS.ProcessEnv): string | null {
  const dir = env['FENG_START_MENU_DIR'];
  return dir === undefined || dir === '' ? null : dir;
}

function startMenuDeps(): StartMenuDeps {
  return {
    platform: process.platform,
    appDataDir: startMenuDirOverride(process.env) ?? app.getPath('appData'),
    // 便携版指向根目录的启动器：换版本时「程序」整个换掉，指着启动器才不会失效。
    target: launcherPath ?? process.execPath,
    // 开发时快捷方式指向 electron.exe，要带上这次的启动参数；打包后 exe 自己就是应用。
    args: app.isPackaged
      ? ''
      : process.argv
          .slice(1)
          .filter((arg) => !arg.startsWith(DATA_ROOT_ARG_PREFIX))
          .map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg))
          .join(' '),
    cwd: portableRoot ?? programRoot,
    icon: launcherPath ?? (app.isPackaged ? process.execPath : APP_ICON_PATH),
    exists: existsSync,
    readShortcut: (path) => shell.readShortcutLink(path),
    writeShortcut: (path, operation, details) => shell.writeShortcutLink(path, operation, details),
    trash: (path) => shell.trashItem(path),
  };
}

function startMenuStateNow(): PortableStateView['startMenu'] {
  try {
    return inspectStartMenu(startMenuDeps());
  } catch (error: unknown) {
    console.error(error);
    return 'missing';
  }
}

function portableState(): PortableStateView {
  return {
    dataRoot: dataDirs.folder,
    logsDir,
    programRoot,
    computerName,
    openKind: openFacts.kind,
    previousComputerName: openFacts.previousComputerName,
    driveChange: openFacts.driveChange,
    startMenu: startMenuStateNow(),
    storageFault,
    dataBlock,
  };
}

function pushPortableState(): void {
  sendToWindow(PORTABLE_STATE_CHANGED_CHANNEL, portableState());
}

/** 基座报数据盘读写出错、已停写：界面出横幅、把写的按钮关掉。 */
function onStoreFault(fault: StoreFaultMessage): void {
  if (storageFault !== null) {
    return;
  }
  storageFault = fault;
  console.error(`数据盘读写出错，基座已停写：${fault.code} ${fault.reason}`);
  pushPortableState();
}

function dutyMap(): Readonly<Record<string, boolean>> {
  return (
    readDispatchConfig(dispatchConfigFile(), Date.now(), latestHealthReport, runningCounts())
      .duty ?? {}
  );
}

function withDutyInGroupState(event: PluginEvent): PluginEvent {
  if (event.type !== GROUPS_STATE_EVENT) return event;
  const source: Record<string, unknown> = event.state;
  const duty = dutyMap();
  const decorate = (value: unknown): unknown => {
    if (!isRecord(value)) return value;
    const id = typeof value['id'] === 'string' ? value['id'] : '';
    return { ...value, onDuty: id === '' ? true : (duty[id] ?? true) };
  };
  const state: Record<string, unknown> = { ...source, quota: latestQuotaState };
  if (Array.isArray(source['groups'])) {
    state['groups'] = (source['groups'] as readonly unknown[]).map((group) => {
      if (!isRecord(group)) return group;
      const next = { ...group };
      if (Array.isArray(group['members'])) next['members'] = group['members'].map(decorate);
      if (Array.isArray(group['roster'])) next['roster'] = group['roster'].map(decorate);
      return next;
    });
  }
  if (Array.isArray(source['availableMembers'])) {
    state['availableMembers'] = source['availableMembers'].map(decorate);
  }
  return { ...event, state };
}

function runningCounts(): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const session of latestDispatchState?.runningSessions ?? []) {
    if (session.status === 'closed') continue;
    counts[session.memberId] = (counts[session.memberId] ?? 0) + 1;
  }
  return counts;
}

const runHealthCheckOnce = createHealthCheckRunner(
  () => sendM7PluginCommand('health', HEALTH_COMMAND_EVENT, { op: 'runHealthCheck' }),
  () => {
    debugState.healthCheckCount += 1;
  },
);

function runHealthCheck(): Promise<unknown> {
  return runHealthCheckOnce();
}

function ensureStartupHealthCheck(): void {
  if (latestHealthReport !== null) return;
  void runHealthCheck().catch((error: unknown) => console.error(error));
}

const loginDeps: LoginLaunchDeps = {
  platform: process.platform,
  comspec: process.env['ComSpec'] ?? 'cmd.exe',
  // windowsHide：登录用的外层 cmd 只是拿来 start /wait，它自己不许带出黑窗。
  spawn: (file, args, options) => spawn(file, [...args], { ...options, windowsHide: true }),
};

/** 要一份群状态：先挂好等待再发命令，免得群插件回得太快漏掉。 */
async function requestGroupsState(): Promise<GroupsSnapshot | null> {
  const pending = groupsStateWaiter.next(FIRST_RUN_STATE_TIMEOUT_MS);
  await sendM7PluginCommand('groups', GROUPS_COMMAND_EVENT, { op: 'state' });
  return pending;
}

/** 连上基座后只跑一次：第一次打开建管家群并说第一句，换了电脑说一句，再记下这次的电脑名和位置。 */
function startFirstRun(): void {
  if (!firstRunEnabled) {
    return;
  }
  if (!memoryHomeStarted) {
    memoryHomeStarted = true;
    // 这份数据第一次打开时「我的」里本来就有用户自己的东西（从 GitHub 下风、带着自己记忆的新用户），
    // 直接接进设置。只在第一次打开接一次，之后用户改掉了不再改回来；空的等界面问过用户再接。
    void memoryHomeProbe
      .then(async (probe) => {
        if (probe !== 'existing' || previousOpen !== null) return;
        await connectMemoryHome(memoryHomeDir, 'existing');
      })
      .catch((error: unknown) => console.error('「我的」没接进设置', error));
  }
  // 群插件还没装好就先不说话：基座推来新的插件清单时再来一次。
  if (firstRunStarted || !groupsPluginLoaded) {
    return;
  }
  firstRunStarted = true;
  void runFirstOpen(openFacts.kind, previousOpen?.welcomed === true, {
    sendGroups: (payload) => sendM7PluginCommand('groups', GROUPS_COMMAND_EVENT, payload),
    requestGroupsState,
    runHealthCheck,
    now: Date.now,
  })
    .then((result) => {
      writePortableRecord(
        dataDirs.cache,
        nextPortableRecord(previousOpen, openFacts, result.welcomed, new Date()),
      );
    })
    .catch((error: unknown) => {
      // 没走完不记打开记录：下次打开照样当这一种再试一遍。
      console.error('首次启动没走完，下次打开再试', error);
    });
}

function relaunchWith(extraArgs: readonly string[] | null): void {
  // 传 null 表示原样带回这次启动的全部参数：换过数据目录的用户点「再试一次」，
  // 不能把 --数据目录= 丢掉，否则会跳回默认目录。
  if (extraArgs === null) {
    // 自启那两个参数不带过去：开机自启后点「再试一次」，重开出来要照常开窗口，
    // 不能又变成只进托盘、看起来像应用没了。
    app.relaunch({ args: relaunchArgs(process.argv.slice(1)) });
    app.exit(0);
    return;
  }
  // 自启那两个参数也不带过去：换档、再试一次都是用户点出来的，重开后要开窗口。
  const args = process.argv
    .slice(1)
    .filter((arg) => !arg.startsWith(DATA_ROOT_ARG_PREFIX) && !isLoginStartArg(arg));
  app.relaunch({ args: [...args, ...extraArgs] });
  app.exit(0);
}

function relaunchToStartMode(mode: StartMode): void {
  relaunchWith([`${START_MODE_ARG_PREFIX}${mode}`]);
}

ipcMain.handle(PORTABLE_STATE_CHANNEL, (event): PortableStateView => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  return portableState();
});

ipcMain.handle(
  PORTABLE_UPDATE_CHANNEL,
  async (event, operation: unknown, id: unknown): Promise<PortableUpdateState> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (operation === 'state') return portableUpdate.state();
    if (operation === 'check') return portableUpdate.check(true);
    if (operation === 'install') {
      if (typeof id !== 'string' || id === '') throw new Error('要装哪一版没说');
      return portableUpdate.install(id);
    }
    if (operation === 'apply') {
      const state = await portableUpdate.apply();
      // 启动器等风全退出才换：交出去以后风自己退。
      if (state.phase === 'applying') setImmediate(() => quitApp());
      return state;
    }
    throw new Error('更新操作只认 state、check、install 和 apply');
  },
);

ipcMain.handle(
  PORTABLE_UPDATE_RELEASES_CHANNEL,
  async (event): Promise<readonly PortableReleaseChoice[]> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    return portableUpdate.releases();
  },
);

ipcMain.handle(PORTABLE_STORAGE_RECONNECT_CHANNEL, (event): PortableActionResult => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (storageFault === null) {
    return { ok: true };
  }
  const probe = probeDataDirs(dataDirs.cache, dataSubdirs);
  if (!probe.ok) {
    return { ok: false, reason: `盘还没回来：${probe.reason}` };
  }
  const daemon = supervisedDaemon;
  if (daemon === null) {
    return { ok: false, reason: '风的后台服务没有运行，重新打开风试试' };
  }
  // 换一条新连接最稳：整个基座重拉，握上手后在 onHandshake 里解除停写。
  storageReconnecting = true;
  daemon.restart();
  return { ok: true };
});

ipcMain.handle(
  PORTABLE_START_MENU_CHANNEL,
  async (event, operation: unknown): Promise<PortableActionResult> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (operation !== 'place' && operation !== 'remove') {
      throw new Error('开始菜单入口只认 place 和 remove');
    }
    try {
      const state =
        operation === 'place'
          ? placeStartMenuShortcut(startMenuDeps())
          : await removeStartMenuShortcut(startMenuDeps());
      pushPortableState();
      if (state === 'unsupported') {
        return { ok: false, reason: '这个系统没有开始菜单入口' };
      }
      const done = operation === 'place' ? state === 'present' : state === 'missing';
      return done ? { ok: true } : { ok: false, reason: '开始菜单入口没改成' };
    } catch (error: unknown) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
);

ipcMain.handle(PORTABLE_OPEN_LOGIN_CHANNEL, (event, memberId: unknown): PortableActionResult => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  if (typeof memberId !== 'string' || memberId === '') {
    throw new Error('去登录要给成员编号');
  }
  // 登录窗口关掉后叫体检重查，界面那一行跟着更新。
  return launchLogin(memberId, loginDeps, () => {
    runHealthCheck().catch((error: unknown) => {
      console.error(error);
    });
  });
});

ipcMain.handle(PORTABLE_DATA_ROOT_RETRY_CHANNEL, (event): PortableActionResult => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const probe = probeDataDirs(dataDirs.cache, dataSubdirs);
  if (!probe.ok) {
    return { ok: false, reason: `还是写不进去：${probe.reason}` };
  }
  relaunchWith(null);
  return { ok: true };
});

/** 让人用系统的文件夹窗口选一个文件夹，免得手敲路径（挑刺 2026-12-01 第 3 条）；取消时回空字符串。 */
ipcMain.handle(HOST_PICK_FOLDER_CHANNEL, async (event, payload: unknown): Promise<string> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const title =
    isRecord(payload) && typeof payload['title'] === 'string' && payload['title'] !== ''
      ? payload['title'].slice(0, 80)
      : '选一个文件夹';
  const options = { title, properties: ['openDirectory'] as 'openDirectory'[] };
  const picked =
    mainWindow === null || mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(mainWindow, options);
  return picked.canceled ? '' : (picked.filePaths[0] ?? '');
});

ipcMain.handle(PORTABLE_DATA_ROOT_CHOOSE_CHANNEL, async (event): Promise<PortableActionResult> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const options = {
    title: '选一个放数据的文件夹',
    properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
  };
  const picked =
    mainWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(mainWindow, options);
  const chosen = picked.filePaths[0];
  if (picked.canceled || chosen === undefined) {
    return { ok: false };
  }
  const chosenDirs = resolveDataDirs(chosen);
  const probe = probeDataDirs(chosenDirs.cache, [
    chosenDirs.app,
    chosenDirs.logs,
    chosenDirs.crashDumps,
    chosenDirs.settings,
    chosenDirs.pluginData,
  ]);
  if (!probe.ok) {
    return { ok: false, reason: `这个文件夹也写不进去：${probe.reason}` };
  }
  // 只管这一次运行：下次打开还是先找程序文件夹旁边的「数据」。
  relaunchWith([`${DATA_ROOT_ARG_PREFIX}${chosen}`]);
  return { ok: true };
});

ipcMain.handle(PORTABLE_OPEN_LOGS_CHANNEL, async (event): Promise<PortableActionResult> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const error = await shell.openPath(logsDir);
  return error === '' ? { ok: true } : { ok: false, reason: error };
});

// 第一次打开「我的」是空的、规则路径也没设过：界面问用户怎么接上记忆。没选就下次打开再问。
ipcMain.handle(MEMORY_HOME_STATE_CHANNEL, async (event): Promise<MemoryHomeState> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const handshake = currentHandshake;
  if (!firstRunEnabled || handshake === null) {
    return { needsChoice: false, dir: memoryHomeDir };
  }
  const probe = await probeMemoryHome(memoryHomeDir, readdirOrNull);
  const { values } = await getSettings(handshake.port, handshake.token);
  return {
    needsChoice: memoryHomeNeedsChoice(probe, values['memory.rulesPath']),
    dir: memoryHomeDir,
  };
});

ipcMain.handle(
  MEMORY_HOME_CHOOSE_CHANNEL,
  async (event, choice: unknown): Promise<MemoryHomeChoiceResult> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (choice !== 'existing' && choice !== 'blank') {
      throw new Error('接上记忆的选法不对');
    }
    if (currentHandshake === null) {
      return { ok: false, reason: '应用还没准备好，稍等几秒再点' };
    }
    try {
      if (choice === 'blank') {
        const result = await ensureMemoryHome(memoryHomeDir, memoryTemplateDeps);
        // 问的时候是空的，点之前用户自己往「我的」里放了东西：照有东西的接，一个字不写。
        const kind = result.created ? 'created' : result.existing ? 'existing' : null;
        if (kind === null) {
          return {
            ok: false,
            reason: `没能在这个记忆文件夹（${memoryHomeDir}）里新建空白记忆，请检查文件夹是否可用`,
          };
        }
        // 自动建出来的这份记下来：用户随后点「换用已有文件夹」选了别处，设置里指着它的两项要能换掉。
        if (result.created) autoCreatedMemoryHomeDir = memoryHomeDir;
        await connectMemoryHome(memoryHomeDir, kind);
        return { ok: true, dir: memoryHomeDir };
      }
      const options = {
        title: '选你的记忆文件夹',
        buttonLabel: '接上这个文件夹',
        properties: ['openDirectory'] as 'openDirectory'[],
      };
      const picked =
        mainWindow === null
          ? await dialog.showOpenDialog(options)
          : await dialog.showOpenDialog(mainWindow, options);
      const chosen = picked.filePaths[0];
      if (picked.canceled || chosen === undefined) {
        return { ok: false, canceled: true };
      }
      const problem = memoryFolderProblem(await readdirOrNull(chosen));
      if (problem !== null) {
        return { ok: false, reason: problem };
      }
      await connectMemoryHome(chosen, 'existing', autoCreatedMemoryHomeDir);
      return { ok: true, dir: chosen };
    } catch (error: unknown) {
      // 写设置时基座正好断开这类：不把底层报错原样甩给界面，说清没接上、能再点。
      console.error('接上记忆没成', error);
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: `没接上（${detail}），稍等几秒再点一次` };
    }
  },
);

// 风改自己：数据文件夹里的插件（基座管装卸，这里只转清单）和主题（普通 .css，读出来交给界面套）。
ipcMain.handle(USER_PLUGINS_CHANNEL, async (event): Promise<readonly UserPluginView[]> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  const handshake = currentHandshake;
  if (handshake === null) return [];
  return getUserPlugins(handshake.port, handshake.token);
});

ipcMain.handle(USER_THEMES_CHANNEL, async (event): Promise<readonly UserThemeView[]> => {
  if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
    throw new Error('页面来源不被允许');
  }
  return listUserThemes(join(dataDirs.settings, USER_THEMES_DIR_NAME));
});

ipcMain.handle(
  EXTENSION_FOLDER_CHANNEL,
  async (event, kind: unknown): Promise<PortableActionResult> => {
    if (!isAllowedOrigin(event.senderFrame?.origin ?? null)) {
      throw new Error('页面来源不被允许');
    }
    if (kind !== 'plugins' && kind !== 'themes') {
      throw new Error('只能打开扩展或外观主题的文件夹');
    }
    const dir = join(
      dataDirs.settings,
      kind === 'plugins' ? USER_PLUGINS_DIR_NAME : USER_THEMES_DIR_NAME,
    );
    await mkdirAsync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    return error === '' ? { ok: true } : { ok: false, reason: error };
  },
);

async function waitForHandshake(getState: () => DaemonState, timeoutMs = 5000): Promise<Handshake> {
  const deadline = Date.now() + timeoutMs;
  while (getState().handshake === null) {
    if (Date.now() >= deadline) {
      throw new Error('连接风的后台服务等太久没响应，请重试');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  const handshake = getState().handshake;
  if (handshake === null) {
    throw new Error('风的后台服务还没连接好，请稍等一下');
  }
  return handshake;
}

async function createWindow(options: { show?: boolean } = {}): Promise<void> {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    return;
  }
  // e2e 用隐藏窗口跑：不弹到用户屏幕、不抢焦点，但仍要渲染（否则 page.screenshot 截不到内容）。
  // 不设这个变量时行为不变——窗口照常显示。
  const e2eHidden = process.env['FENG_E2E_HIDDEN'] === '1';
  // 上次关窗时的位置和大小；那块屏幕还在才认，没记过或对不上就按首启摆（规格 3.2）。
  const placementFile = join(dataDirs.settings, WINDOW_PLACEMENT_FILE);
  const saved = e2eHidden
    ? null
    : readPlacement(
        placementFile,
        screen.getAllDisplays().map((display) => display.workArea),
      );
  // 首启内容区按 1280×800 算尺寸，工作区放不下就按工作区缩，保证一打开就是三栏并排；
  // 减去边框与标题栏的余量后取小值，保底仍是规格 3.1 的最小窗口。
  const workArea = screen.getPrimaryDisplay().workArea;
  const firstWidth = Math.min(1280, Math.max(1024, workArea.width - 32));
  const firstHeight = Math.min(800, Math.max(600, workArea.height - 64));
  // 开机自动拉起只进托盘、不弹窗口；点托盘图标或再打开一次风才显示。e2e 用隐藏窗口跑。
  // 用户要来的窗口（点托盘、再打开一次）由调用方给 show: true，一律露面。
  const showWhenReady = options.show ?? (!e2eHidden && !startedAtLogin(process.argv));
  const window = new BrowserWindow({
    ...(saved === null
      ? { width: firstWidth, height: firstHeight, useContentSize: true }
      : { x: saved.x, y: saved.y, width: saved.width, height: saved.height }),
    title: getAppInfo().title,
    // 不要 Windows 那条浅蓝标题栏：风自己的顶栏就是拖动区，最小化、最大化、关闭三个按钮画在它右侧，
    // 颜色跟着主题由页面报上来（TITLE_BAR_COLORS_CHANNEL）。
    titleBarStyle: 'hidden',
    // 页面报颜色之前先用默认主题（暖灰浅色）的底色，首帧不出透明块或黑块。
    titleBarOverlay: { color: '#f4f2ec', symbolColor: '#5f5a52', height: TITLE_BAR_HEIGHT },
    // 开发时窗口和任务栏用这张图；打包后 exe 自带的图标由安装包配置给（M15）。
    icon: APP_ICON_PATH,
    // 一律先不显示：首帧（启动页）画好再 show，窗口一露面就是启动页，不是一块白底。
    show: false,
    ...(e2eHidden ? { paintWhenInitiallyHidden: true } : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments: previewTestMode ? ['--preview-test-mode=1'] : [],
    },
  });
  // 一律最大化打开，不开小窗；上次的普通大小照旧记着，点「还原」时回到它。
  // 开机自启只进托盘时窗口还藏着，等第一次露面再最大化，免得一最大化就弹出来。e2e 隐藏窗口不动，截图尺寸照旧。
  if (!e2eHidden) {
    if (window.isVisible()) window.maximize();
    else window.once('show', () => window.maximize());
  }
  // F11 进出全屏，跟浏览器一个按法；按住 Ctrl/Alt/Shift 的不算，留给别的快捷键。
  window.webContents.on('before-input-event', (event, input) => {
    if (isFullScreenToggle(input)) {
      event.preventDefault();
      window.setFullScreen(!window.isFullScreen());
    }
  });
  // 人回到主窗口：托盘上记的新回复、等你回话都算看过了。
  window.on('focus', () => {
    trayActivityChanged(trayActivity.markSeen());
  });
  window.on('close', (event) => {
    if (!e2eHidden) {
      try {
        writePlacement(placementFile, {
          ...window.getNormalBounds(),
          maximized: window.isMaximized(),
        });
      } catch (error: unknown) {
        // 记不下来只影响下次开窗的位置，不拦关窗。
        console.warn('窗口位置没记下：', error);
      }
    }
    handleWindowClose(event, window, {
      // e2e 的隐藏窗口不能藏进托盘：那一藏 close 就永远不来，app.quit 也退不干净。
      isQuitting: () => quitting || e2eHidden,
      onHideToTray: () => {
        notifyTrayHideOnce({
          settings: {
            [TRAY_HIDE_NOTICE_SETTING_KEY]: trayHideNoticeShownInMemory,
            ...settingsValues,
          },
          setSetting: (key, value) => {
            // 基座还没连上时也记住这次，别在启动阶段反复弹同一条。
            trayHideNoticeShownInMemory = true;
            const handshake = currentHandshake;
            if (handshake === null) return;
            void patchSettings(handshake.port, handshake.token, {
              [key]: value,
            }).catch((error: unknown) => {
              console.warn('托盘提示没记进设置：', error);
            });
          },
          notify: (message) => {
            notifier.notify({
              title: getAppInfo().title,
              body: message,
              taskComplete: false,
              background: true,
            });
          },
        });
      },
    });
  });
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });
  window.on('query-session-end', () => {
    // 系统关机或注销：先立退出标记，close 就不再拦着藏窗口。
    quitting = true;
  });
  window.on('session-end', () => {
    // 会话真要结束时走统一退出：先让基座收手，再连基座、插件、管道一起收干净。
    quitApp('session-end');
  });
  if (process.platform === 'win32' && launcherPath !== null) {
    // 固定到任务栏的是启动器，不是「程序」里的主程序：换版本后任务栏那个图标照样能用。
    window.setAppDetails({
      appId: APP_USER_MODEL_ID,
      relaunchCommand: `"${launcherPath}"`,
      relaunchDisplayName: '风',
      appIconPath: launcherPath,
    });
  }
  mainWindow = window;
  if (showWhenReady) {
    // 窗口不等基座握手：启动页首帧画好就露面，握手到了再换成真界面。
    window.once('ready-to-show', () => {
      if (!window.isDestroyed() && !window.isVisible()) window.show();
    });
  }
  // 握手没到就先让协议层给启动页，握手到了由 onHandshake 换成真界面。
  windowShowsStartupPage = currentHandshake === null;
  windowLoading = true;
  try {
    await window.loadURL('app://local/');
  } catch (error: unknown) {
    // 首屏被后来的切换打断（ERR_ABORTED）不算启动失败：窗口还在，接着按现状推状态。
    console.error(error);
  } finally {
    windowLoading = false;
  }
  // ready-to-show 万一来不了（首帧没画成），加载收尾也把窗口露出来，别让人对着空桌面等。
  if (showWhenReady && !window.isDestroyed() && !window.isVisible()) {
    window.show();
  }
  if (uiSwitchPending && currentHandshake !== null) {
    uiSwitchPending = false;
    windowShowsStartupPage = false;
    loadShellUi();
  } else {
    uiSwitchPending = false;
  }
}

let loginItemDefaultApplied = false;

/**
 * 发布版第一次运行：默认把开机启动打开一次，并在设置里记下「已按默认设过」；
 * 之后再也不自动改，一律照设置走。标记和随手问快捷键等外壳设置同一份文件，不另建。
 */
async function applyLoginItemDefaultOnce(): Promise<void> {
  if (loginItemDefaultApplied) return;
  loginItemDefaultApplied = true;
  const target = loginItemTarget({
    isPackaged: app.isPackaged,
    platform: process.platform,
    testDataDir,
    launcherPath,
  });
  // 标记在基座的设置里，握手前读写不了，等它连上（超时这次就先不设）。
  const handshake = await waitStartupHandshakeOnce();
  if (handshake === null) return;
  try {
    const { values } = await getSettings(handshake.port, handshake.token);
    const alreadyDefaulted = values[LOGIN_ITEM_DEFAULTED_KEY] === true;
    const decision = decideLoginItemDefault(target, alreadyDefaulted, app);
    if (decision.write) writeLoginItem(app, target, true);
    if (decision.flag !== alreadyDefaulted) {
      await patchSettings(handshake.port, handshake.token, {
        [LOGIN_ITEM_DEFAULTED_KEY]: decision.flag,
      });
    }
  } catch (error: unknown) {
    console.warn('开机启动默认设置没记成：', error);
  }
}

async function start(): Promise<void> {
  await app.whenReady();
  // 启动就把 Gemini 扩展备到数据文件夹（换版后按新包刷新），不等第一次提问或点按钮；
  // 源目录不在或写盘失败都只记日志，不拦启动。
  try {
    prepareExtensionDir(extensionSourceDir(app.isPackaged, app.getAppPath()), dataDirs.pluginData);
  } catch (error: unknown) {
    console.warn('Gemini 扩展文件夹没准备好：', error);
  }
  // 发布版第一次运行默认打开开机启动一次，之后照设置走。
  void applyLoginItemDefaultOnce();
  // 应用就绪就注册随手问快捷键，不等窗口：开机只起后台时没有窗口也要能用。
  // 键从设置读，设置还没到就用默认值，到了再由 applyShellSettings 重注册。
  const savedHotkey = settingsValues[QUICK_ASK_SETTING_KEY];
  installGlobalShortcut(
    {
      getWindow: () => mainWindow,
      // 没有窗口时复用托盘那条建窗路径；createWindow 等页面加载完才返回，回来即可聚焦输入框。
      ensureWindow: async () => {
        await createWindow({ show: true });
        return mainWindow;
      },
    },
    typeof savedHotkey === 'string' && savedHotkey !== ''
      ? savedHotkey
      : DEFAULT_QUICK_ASK_ACCELERATOR,
  );
  // 随手记快捷键同样一就绪就注册；悬浮按钮按设置摆出来，设置晚到由 applyShellSettings 再摆。
  const savedMemoHotkey = settingsValues[QUICK_MEMO_SETTING_KEY];
  installQuickMemoShortcut(
    { onPress: openQuickMemo, getWindow: () => mainWindow },
    typeof savedMemoHotkey === 'string' ? savedMemoHotkey : DEFAULT_QUICK_MEMO_ACCELERATOR,
  );
  if (settingsValues[QUICK_MEMO_FLOATING_BUTTON_SETTING_KEY] === true) {
    void quickMemoHost.setFloatingButton(true).catch((error: unknown) => {
      console.warn('随手记悬浮按钮没摆出来', error);
    });
  }
  powerMonitor.on('resume', () => {
    if (baseEvents === null) {
      return;
    }
    void sendM7PluginCommand('schedule', SCHEDULE_COMMAND_EVENT, {
      op: 'schedule-catch-up',
    }).catch((error: unknown) => {
      console.warn('醒来补跑派活失败：', error);
    });
  });
  cleanupDispatchTempFiles(dirname(dispatchConfigFile()));
  // 第一次打开：默认位置还没有派活配置就照默认建一份，成员组的上限和休息一打开就能改；
  // 设了 FENG_DISPATCH_CONFIG 的照它指的那份，不另建。
  if (dispatchConfigFile() === defaultDispatchConfigFile()) {
    try {
      ensureDispatchConfig(dispatchConfigFile());
    } catch (error: unknown) {
      console.warn('没建成默认的派活配置：', error);
    }
  }
  // 协议和托盘都不依赖握手：协议取地址和口令时读的是 currentHandshake 的实时快照，
  // 基座连上后自动生效，所以先挂上，窗口才敢在握手之前就加载。
  attachUiProtocol(
    () => currentHandshake?.port ?? 0,
    () => currentHandshake?.token ?? '',
    () => dataBlock,
    // 协议层给出启动页（首屏、或基座重启期间的重新加载）就记下：握手一到 onHandshake 换回真界面。
    () => {
      windowShowsStartupPage = true;
    },
  );
  attachPluginProtocol(
    () => currentHandshake?.port ?? 0,
    () => currentHandshake?.token ?? '',
  );
  // 待写清单只让后台补：连上后台就发命令交给后台的任务中心插件补，没连上才退回窗口直写。
  void replayJournalOnStartup({
    connect: async () => {
      const handshake = await waitStartupHandshakeOnce();
      if (handshake === null && currentHandshake === null) return null;
      // 握手到了管道未必正好挂上，稍等一下；管道一直不来就按连不上处理。
      const deadline = Date.now() + 5_000;
      while (baseEvents === null && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      const events = baseEvents;
      if (events === null) return null;
      return (command) => events.sendCommandWithState(command as unknown as ShellCommand, 30_000);
    },
    askBase: (send) => {
      replayJournalSoon(0, send);
    },
    replayDirect: () => replayJournalDirectOnStartup(),
  }).catch((error: unknown) => console.error('任务中心启动前补写没成', error));
  // S26 预览窗格：本机文件走 preview://，只在这个会话里解得开；权限请求一律拒。
  installPreviewIsolation();
  attachPreviewProtocol();
  // 控制器一个就够：视图懒建、只建一次，窗口关掉（不是销毁）也照旧复用它。
  previewController = createPreviewController({
    attach: (view: PreviewViewLike) => {
      mainWindow?.contentView.addChildView(view as unknown as Electron.WebContentsView);
    },
    focusHost: () => {
      mainWindow?.webContents.focus();
    },
    notify: (state) => {
      sendToWindow(PREVIEW_CHANNELS.changed, state);
    },
  });
  registerPreviewIpc(previewController, {
    isAllowedOrigin,
    // PDF 翻页/缩放只给 e2e 探针，开关是启动时定下的那一个，正式包不挂这两个通道。
    testMode: previewTestMode,
    openPath: async (filePath) => {
      await shell.openPath(filePath);
    },
    revealPath: (filePath) => {
      shell.showItemInFolder(filePath);
    },
    openUrl: async (url) => {
      await shell.openExternal(url);
    },
  });
  trayMenuHandlers = {
    // 左键点图标、菜单「打开风」都走这里：窗口开着也要调到最前，最小化了还原。
    onShow: showMainWindow,
    onQuickMemo: openQuickMemo,
    onNewChat: openNewChatFromTray,
    onPauseAll: () => sendDispatchPauseFromTray('pause'),
    onResumeAll: () => sendDispatchPauseFromTray('resume'),
    onCloseWindow: () => quitShell('close-window'),
    onQuit: () => quitApp('tray-quit'),
    onStartWith: (mode) => {
      // 和界面入口走同一条换档通路：由守护软关停旧基座，再按新档重拉。
      // 守护还没起来时才退回原来的重启，让新外壳按启动参数接管。
      if (supervisedDaemon !== null) {
        supervisedDaemon.switchMode(mode);
        return;
      }
      relaunchToStartMode(mode);
    },
    currentMode: currentHandshake?.startMode ?? initialStartMode,
    quickMemoEnabled: quickMemoPluginOn,
    quickMemoAccelerator: activeQuickMemoAccelerator(),
    newChatEnabled: groupsPluginOn,
    activity: trayActivity.snapshot(),
  };
  tray = createTray(trayMenuHandlers);
  if (dataBlock !== null) {
    console.error(`数据目录写不进去，只出挡板：${dataBlock.path}：${dataBlock.reason}`);
    await createWindow();
    return;
  }
  // 基座的设置、插件数据目录都由窗口壳算好后随启动参数传下去，基座自己不再算用户目录。
  // 降档会连着重拉几趟（normal→last-good→safe），把失败阈值做成可注入的，e2e 不必等三整轮。
  const failuresPerStep = readFailuresPerStepOverride();
  supervisedDaemon = startSupervisedBase(
    __dirname,
    dataDirs,
    onHandshake,
    undefined,
    onDaemonStatus,
    // 客户端源码回落只在开发构建里开；打包后即使外部设了环境变量也强制关掉。
    !app.isPackaged,
    {
      startMode: initialStartMode,
      // 换版后第一次（带 --更新完成）：跟启动器一个口径等 300 秒，别在安全软件首扫时把新版插件判成失败、降档跳过；
      // 这趟也不降档：后台真起不来就停在正常档重拉，到点写不出「启动成功」，由启动器换回旧版。
      ...(process.argv.includes(PORTABLE_LAYOUT.verifyArg)
        ? {
            addressTimeoutMs: updateStartAddressTimeoutMs(),
            failuresPerStep: Number.MAX_SAFE_INTEGER,
          }
        : failuresPerStep !== null
          ? { failuresPerStep }
          : {}),
      hooks: { programRoot, onStoreFault },
      onStartFailure: (report) => {
        const waited = (report.waitedMs / 1000).toFixed(1);
        const why =
          report.reason === 'exit'
            ? `后台自己退了（退出码 ${String(report.exitCode ?? '未知')}）`
            : report.reason === 'spawn-error'
              ? '起后台进程就报错'
              : `等地址超时（${waited} 秒）${
                  report.stage === undefined
                    ? ''
                    : report.stage === null
                      ? '，基座还没写启动阶段（卡在进程起来或拿单实例锁之前）'
                      : `，基座停在「${report.stage}」这步`
                }`;
        shellLog(
          `[启动] 第 ${String(report.attempt)} 次没连上，${report.mode} 档，等了 ${waited} 秒：${why}`,
        );
      },
      onDowngrade: (event) => {
        shellLog(
          `[启动] 降到 ${event.to} 档：${event.from} 档连败 ${String(event.failures)} 次，先按上次可用配置试`,
        );
        startModeSwitch = event;
        pushStartModeState();
      },
      onStartupFailure: (failure) => {
        startupFailure = failure;
        pushStartModeState();
      },
    },
  );
  if (app.isPackaged && (!testDataDir || startMenuDirOverride(process.env) !== null)) {
    // 打包后启动时自建或更新开始菜单快捷方式：没有就建，指向不对就重写，都对就不动。
    // 带和 app.setAppUserModelId 同一个 AUMID；程序挪了位置也跟得上。
    // 不登记通知激活器、不写注册表：这一期只要程序开着时通知弹得出来、点了能回到窗口。
    // 测试/e2e 用开关把开始菜单目录换成临时目录才真的建；不设开关的测试数据目录模式不碰开始菜单。
    try {
      ensureStartMenuShortcut(startMenuDeps());
    } catch (error: unknown) {
      console.error(error);
    }
  }
  getDaemonState = supervisedDaemon.getState;
  // 开机只起后台：后台上面已经连上或拉起来了，这里不建窗口，等用户点托盘或再打开一次风。
  if (createsWindowOnStartup(process.argv)) {
    // 窗口不干等握手：建好就出启动页（协议层这时给的就是启动页），握手在后台继续等。
    await createWindow();
  }
  if (currentHandshake === null) {
    // 冷启动常要 8 秒，窗口先出来是常态，不是失败；先把现状推给启动页。
    pushHostState();
  }
  void waitStartupHandshakeOnce().then((handshake) => {
    // 超时照原来的收场：只在还没握上手时报一声、把现状再推一次，基座自己继续重拉。
    // 真连不上看后面有没有「基座握上手」那一句（U48）。
    if (handshake !== null || currentHandshake !== null) return;
    console.warn('基座等太久还没握上手：窗口先停在启动页，连上后自动换成真界面');
    pushHostState();
  });
}

/** 第二次启动走到这里时只有已持有锁的第一个实例；把藏起来或最小化的窗口恢复、聚焦。 */
/** 命令行更新的参数：风.exe --更新（启动器原样带给程序里的风）。 */
const UPDATE_ARG = '--更新';

/**
 * 命令行更新：查新版并备好（portableUpdate.check，和「检查更新」按钮同一个函数），备好就交给启动器换版
 * （portableUpdate.apply，和「重启完成更新」按钮同一个函数），风自己退出等启动器换上新版再起来。
 * 结果写进外壳日志；换没换成看启动器日志和 程序版本.json。
 */
async function updateFromCommandLine(
  options: { readonly forwarded?: boolean } = {},
): Promise<void> {
  const fail = (message: string, error?: unknown): void => {
    shellLog(message, error);
    // 第二实例只是转交：查不到、备不好都不许把正在跑的主实例带走。
    // 风没开着时这一份就是唯一的实例：裸退会把它拉起的后台留成孤儿，走「彻底退出（后台一起停）」那条路一起收掉。
    if (!options.forwarded) quitApp();
  };
  // 更新中或已经在退出：连着来的转交请求只记一行日志，不再查、不再起第二个启动器。
  if (updateRunning || quitting) {
    shellLog('[命令行更新] 已经在更新或正在退出，这次 --更新 请求忽略');
    if (!options.forwarded) quitApp();
    return;
  }
  if (!settingsSourceReady) {
    queueStartupUpdate(options.forwarded === true);
    return;
  }
  updateRunning = true;
  try {
    const checked = await checkWithSettingsGate(
      { ready: () => settingsSourceReady, check: (manual) => portableUpdate.check(manual) },
      true,
    );
    if (checked.phase !== 'staged') {
      fail(`[命令行更新] 没换版：${checked.message}`);
      return;
    }
    shellLog(`[命令行更新] 查到新版：${checked.message}`);
    const state = await portableUpdate.apply();
    if (state.phase === 'applying') {
      shellLog(`[命令行更新] ${state.message}`);
      setImmediate(() => quitApp());
      return;
    }
    fail(`[命令行更新] 没换成：${state.message}`);
  } catch (error: unknown) {
    fail('[命令行更新] 出错', error);
  } finally {
    updateRunning = false;
  }
}

function restoreExistingWindow(): void {
  const window = mainWindow;
  if (window === null || window.isDestroyed()) {
    // 开机只起后台时还没有窗口：再打开一次风就现建一扇，建好露出来。
    void createWindow({ show: true });
    return;
  }
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
}

app.on('before-quit', (event) => {
  // app.quit()、更新程序换版本交出去等路径也立标记，close 不再拦。
  // 这里只立标记、不动基座：关窗口、Alt+F4 这些默认只退界面。
  quitting = true;
  // e2e 用临时数据目录跑，后台又是脱离窗口起的：窗口退出时不请它收手，临时目录就一直被占着，
  // 测试收尾也跟着挂住。只在这条路上连后台一起停，正式使用照旧「关窗口留后台」。
  // 测「关窗后基座还在」的用例给 FENG_E2E_KEEP_BASE=1：走正式的只退界面，后台交给 launchApp 的 close 收，
  // 不然这里关窗就停后台，用例只能和收尾抢那几十毫秒。
  if (
    process.env['FENG_E2E_HIDDEN'] === '1' &&
    process.env['FENG_E2E_KEEP_BASE'] !== '1' &&
    !e2eBaseStopStarted
  ) {
    e2eBaseStopStarted = true;
    // 先拦住这次退出，等基座收手、退出后再真正退出。
    event.preventDefault();
    const pid = supervisedDaemon?.getState().pid ?? null;
    supervisedDaemon?.stop();
    supervisedDaemon = null;
    void prepareBaseShutdown()
      .catch((error: unknown) => console.warn('基座没来得及收手，照样停后台', error))
      .then(async () => {
        // 基座自己接了 SIGTERM：收手、卸插件、关任务中心管道，不需要 taskkill。
        if (pid !== null) await retireRunningBase(pid);
      })
      .catch((error: unknown) => console.warn('e2e 后台没停干净', error))
      .finally(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  // 窗口全关只退界面，基座留着继续跑，下次打开风直接连上；要连基座一起退点托盘第二项。
  quitShell('close-window');
});

// 带 --退出 起来的是第一实例要收残留后台的：等 quitResidualBaseThenExit 收完自己退，不再起窗口和后台。
if (!process.argv.includes(QUIT_ARG)) void start().catch(reportError);
