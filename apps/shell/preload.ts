import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { isPortableReleaseChoices, isPortableUpdateState, isStartMode } from '@feng/contracts';
import type {
  DaemonStatus,
  DispatchConfigView,
  DispatchMemberPatch,
  HostStatus,
  MemoryHomeChoice,
  MemoryHomeChoiceResult,
  MemoryHomeState,
  UserPluginView,
  UserThemeView,
  StartMode,
  PluginClientEntry,
  PortableActionResult,
  PortableReleaseChoice,
  PortableStateView,
  PortableUpdateState,
  SettingsPatchResult,
  SettingsRestoreResult,
  SettingsView,
} from '@feng/contracts';

// 沙箱化 preload 不能引本地模块，通道名在此硬编码，页面拿不到 invoke 本身。
function onChannel<T>(
  channel: string,
  valid: (value: unknown) => value is T,
  callback: (value: T) => void,
): () => void {
  const listener = (_event: unknown, ...args: unknown[]): void => {
    const value = args[0];
    if (valid(value)) {
      callback(value);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isUndefined = (value: unknown): value is undefined => value === undefined;
const isShortcutStatus = (value: unknown): value is { accelerator: string; ok: boolean } => {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['accelerator'] === 'string' && typeof record['ok'] === 'boolean';
};
const isDaemonStatus = (value: unknown): value is DaemonStatus =>
  value === 'running' || value === 'restarting' || value === 'stopped';

const isStartModeState = (value: unknown): value is HostStatus => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return isStartMode(record['startMode']) && typeof record['startModeReason'] === 'string';
};

// 沙箱化 preload 不能 import 本地模块；与 src/plugin-control-input.ts 的纯校验保持一致。
const PLUGIN_CONTROL_ACTIONS = ['plugin:load', 'plugin:unload'];
const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_PLUGIN_ID_LENGTH = 64;

function isValidPluginControlAction(value: unknown): boolean {
  return PLUGIN_CONTROL_ACTIONS.some((action) => action === value);
}

function isValidPluginId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PLUGIN_ID_LENGTH &&
    PLUGIN_ID_PATTERN.test(value)
  );
}

// 沙箱化 preload 只能自带校验，不能引本地模块。
const isPluginClientList = (value: unknown): value is readonly PluginClientEntry[] => {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((entry: unknown): boolean => {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }
    const record = entry as unknown as Record<string, unknown>;
    return (
      typeof record['pluginId'] === 'string' &&
      typeof record['title'] === 'string' &&
      typeof record['url'] === 'string'
    );
  });
};

interface HmrEventView {
  readonly pluginId: string;
  readonly file: string;
}

/** S26 预览窗格：主进程推回来的状态，字段与 src/preview-state.ts 的 PreviewStateView 一致。 */
interface PreviewStateView {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed';
  readonly visible: boolean;
  readonly url: string;
  readonly source: { path: string; name: string; kind: string } | null;
  readonly failure: { reason: string; title: string; message: string; filePath: string } | null;
}

const isSettingsView = (value: unknown): value is SettingsView => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return (
    typeof record['values'] === 'object' &&
    record['values'] !== null &&
    typeof record['origins'] === 'object' &&
    record['origins'] !== null &&
    Array.isArray(record['changedDefaults']) &&
    Array.isArray(record['problems'])
  );
};

// 沙箱化 preload 不能引本地模块；四种状态与 contracts 的 StartMenuState 保持一致。
const START_MENU_STATES = ['present', 'missing', 'stale', 'unsupported'];

const isPortableStateView = (value: unknown): value is PortableStateView => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  const startMenu = record['startMenu'];
  return (
    typeof record['dataRoot'] === 'string' &&
    typeof record['logsDir'] === 'string' &&
    typeof record['programRoot'] === 'string' &&
    typeof record['computerName'] === 'string' &&
    typeof startMenu === 'string' &&
    START_MENU_STATES.includes(startMenu)
  );
};

// 沙箱化 preload 不能引本地模块；预览状态的字段与 src/preview-state.ts 保持一致。
const PREVIEW_STATUSES = ['idle', 'loading', 'ready', 'failed'];

const isPreviewStateView = (value: unknown): value is PreviewStateView => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return (
    typeof record['status'] === 'string' &&
    PREVIEW_STATUSES.includes(record['status']) &&
    typeof record['visible'] === 'boolean' &&
    typeof record['url'] === 'string'
  );
};

// 沙箱化 preload 不能引本地模块；名单与 src/renderer-events.ts 保持一致（单测会对）。
const HOST_PLUGIN_EVENT_CHANNEL = 'host:plugin-event';
const HOST_DISPATCH_STATE_CHANNEL = 'host:dispatch-state';
const HOST_DISPATCH_NOTICE_CHANNEL = 'host:dispatch-notice';
const HOST_FOCUS_COMPOSER_CHANNEL = 'host:focus-composer';
const HOST_SHORTCUT_STATUS_CHANNEL = 'host:shortcut-status';
const HOST_SHORTCUT_STATUS_GET_CHANNEL = 'host:shortcut-status:get';
const HOST_QUICK_MEMO_SHORTCUT_STATUS_CHANNEL = 'host:quick-memo-shortcut-status';
const HOST_QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL = 'host:quick-memo-shortcut-status:get';
const HOST_SHORTCUT_RECORDING_CHANNEL = 'host:shortcut-recording';
const HOST_TRAY_COMMAND_CHANNEL = 'host:tray-command';
const HOST_TRAY_COMMAND_TAKE_CHANNEL = 'host:tray-command:take';
const RENDERER_EVENT_OWNERS: Readonly<Record<string, string>> = {
  'groups/state': 'groups',
  'groups/timeline': 'groups',
  'groups/running-stale-alert': 'groups',
  'approvals/state': 'approvals',
  'approvals/decision': 'approvals',
  'approvals/notice': 'approvals',
  'render-run/state': 'render-run',
  'session-cleanup/state': 'session-cleanup',
  'dispatch/state': 'dispatch',
  'dispatch/notice': 'dispatch',
  'task-board/state': 'task-board',
  'health/report': 'health',
  'health/progress': 'health',
  'member-feng/state': 'member-feng',
  'dispatch-rules/state': 'dispatch-rules',
  'memory/state': 'memory',
  'worktrees/state': 'worktrees',
  'ui-frame/templates': 'ui-frame',
  'ui-frame/overall-status': 'ui-frame',
  'gemini-bridge/state': 'gemini-bridge',
  'canvas/state': 'canvas',
  'novel/state': 'novel',
  'novel/event': 'novel',
  'projects/state': 'projects',
  'quick-memo/state': 'quick-memo',
  'my-resources/state': 'my-resources',
  'knowledge/state': 'knowledge',
};

interface PluginEventView {
  readonly type: string;
  readonly pluginId: string;
  readonly [key: string]: unknown;
}

const isPluginEventView = (value: unknown): value is PluginEventView => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return (
    typeof record['type'] === 'string' &&
    typeof record['pluginId'] === 'string' &&
    RENDERER_EVENT_OWNERS[record['type']] === record['pluginId']
  );
};

const isPluginHmrEvent = (value: unknown): value is HmrEventView => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as unknown as Record<string, unknown>;
  return (
    record['type'] === 'plugin/hmr' &&
    typeof record['pluginId'] === 'string' &&
    typeof record['file'] === 'string'
  );
};

contextBridge.exposeInMainWorld('fengApp', {
  getAppInfo: () => ({ title: '风' }),
  /** 手填某成员某账号某档的重置时刻：外壳写额度窗口文件，来源记 manual。 */
  setManualQuota: (payload: {
    memberId: string;
    account: string;
    window: 'five_hour' | 'weekly';
    resetAt: number;
  }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('quota:set-manual', payload) as Promise<{ ok: boolean }>,
  /** 主题换了，把顶栏的底色和字色报给主进程，三个窗口按钮跟着换色。 */
  setTitleBarColors: (colors: { color: string; symbolColor: string }): void => {
    ipcRenderer.send('window:title-bar-colors', colors);
  },
  getHostStatus: (): Promise<HostStatus> =>
    ipcRenderer.invoke('host:get-status') as Promise<HostStatus>,
  onHostConnectionChange: (callback: (connected: boolean) => void): (() => void) =>
    onChannel('host:connection-change', isBoolean, callback),
  onDaemonStatusChange: (callback: (status: DaemonStatus) => void): (() => void) =>
    onChannel('host:daemon-status', isDaemonStatus, callback),
  onFocusComposer: (callback: () => void): (() => void) =>
    onChannel(HOST_FOCUS_COMPOSER_CHANNEL, isUndefined, callback),
  onShortcutStatus: (
    callback: (status: { accelerator: string; ok: boolean }) => void,
  ): (() => void) => onChannel(HOST_SHORTCUT_STATUS_CHANNEL, isShortcutStatus, callback),
  /** 界面晚加载时主动取一次最近结果；还没注册过是 null。 */
  getShortcutStatus: (): Promise<{ accelerator: string; ok: boolean } | null> =>
    ipcRenderer.invoke(HOST_SHORTCUT_STATUS_GET_CHANNEL) as Promise<{
      accelerator: string;
      ok: boolean;
    } | null>,
  onQuickMemoShortcutStatus: (
    callback: (status: { accelerator: string; ok: boolean }) => void,
  ): (() => void) => onChannel(HOST_QUICK_MEMO_SHORTCUT_STATUS_CHANNEL, isShortcutStatus, callback),
  /** 随手记快捷键最近一次注册结果；还没注册过是 null。 */
  getQuickMemoShortcutStatus: (): Promise<{ accelerator: string; ok: boolean } | null> =>
    ipcRenderer.invoke(HOST_QUICK_MEMO_SHORTCUT_STATUS_GET_CHANNEL) as Promise<{
      accelerator: string;
      ok: boolean;
    } | null>,
  /** 设置页开始、结束录新键：开始时外壳先放掉全局键，录完占回来。 */
  setShortcutRecording: (recording: boolean): void => {
    ipcRenderer.send(HOST_SHORTCUT_RECORDING_CHANNEL, recording === true);
  },
  /** 托盘留了事（点了「新对话」）时通知一声；收到就去取。 */
  onTrayCommand: (callback: () => void): (() => void) =>
    onChannel(HOST_TRAY_COMMAND_CHANNEL, isUndefined, callback),
  /** 取走托盘留下的事；没有是 null。 */
  takeTrayCommand: (): Promise<'newChat' | null> =>
    ipcRenderer.invoke(HOST_TRAY_COMMAND_TAKE_CHANNEL) as Promise<'newChat' | null>,
  groupsCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('群服务命令格式不合法');
    }
    return ipcRenderer.invoke('host:groups-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  worktreesCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('工作副本命令格式不合法');
    }
    return ipcRenderer.invoke('host:worktrees-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  memoryCommand: (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('记忆命令格式不合法');
    }
    return ipcRenderer.invoke('host:memory-command', payload) as Promise<Record<string, unknown>>;
  },
  scheduleCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('定时任务命令格式不合法');
    }
    return ipcRenderer.invoke('host:schedule-command', payload) as Promise<unknown>;
  },
  knowledgeCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('知识命令格式不合法');
    }
    return ipcRenderer.invoke('host:knowledge-command', payload) as Promise<unknown>;
  },
  knowledgeRecommendCommand: (payload: {
    directory: string;
    path: string;
    limit?: number;
  }): Promise<
    readonly { path: string; title: string; score: number; reasons: readonly string[] }[]
  > => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('知识推荐命令格式不合法');
    }
    return ipcRenderer.invoke('host:knowledge-recommend-command', payload) as Promise<
      readonly { path: string; title: string; score: number; reasons: readonly string[] }[]
    >;
  },
  knowledgePassagesCommand: (payload: {
    directory: string;
    question: string;
    limit?: number;
    statusOnly?: boolean;
  }): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('知识段落命令格式不合法');
    }
    return ipcRenderer.invoke('host:knowledge-passages-command', payload) as Promise<unknown>;
  },

  controlledFileCommand: (payload: {
    source: string;
    id: string;
    action: 'open' | 'reveal' | 'copyPath' | 'drag';
  }): Promise<{ ok: boolean; reason?: string }> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('受控文件命令格式不合法');
    }
    return ipcRenderer.invoke('host:controlled-file-command', payload) as Promise<{
      ok: boolean;
      reason?: string;
    }>;
  },
  getAvatar: (payload: { kind: string; id: string }): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('avatar:get', payload) as Promise<Record<string, unknown>>,
  onHostPluginsChange: (callback: (plugins: readonly PluginClientEntry[]) => void): (() => void) =>
    onChannel('host:plugins-change', isPluginClientList, callback),
  onPluginCommandError: (
    callback: (error: {
      code: string;
      message: string;
      cause?: unknown;
      action: 'plugin:load' | 'plugin:unload';
      pluginId: string;
    }) => void,
  ): (() => void) =>
    onChannel(
      'host:plugin-command-error',
      (value): value is Parameters<typeof callback>[0] => {
        if (typeof value !== 'object' || value === null) return false;
        const record = value as Record<string, unknown>;
        return (
          typeof record['code'] === 'string' &&
          typeof record['message'] === 'string' &&
          typeof record['pluginId'] === 'string' &&
          (record['action'] === 'plugin:load' || record['action'] === 'plugin:unload')
        );
      },
      callback,
    ),
  onHostPluginHmr: (callback: (event: HmrEventView) => void): (() => void) =>
    onChannel('host:plugin-hmr', isPluginHmrEvent, callback),
  onPluginEvent: (callback: (event: PluginEventView) => void): (() => void) =>
    onChannel(HOST_PLUGIN_EVENT_CHANNEL, isPluginEventView, callback),
  onDispatchState: (callback: (state: Record<string, unknown>) => void): (() => void) =>
    onChannel(
      HOST_DISPATCH_STATE_CHANNEL,
      (value): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value),
      callback,
    ),
  onDispatchNotice: (callback: (event: PluginEventView) => void): (() => void) =>
    onChannel(
      HOST_DISPATCH_NOTICE_CHANNEL,
      (value): value is PluginEventView =>
        typeof value === 'object' &&
        value !== null &&
        typeof (value as Record<string, unknown>)['type'] === 'string' &&
        typeof (value as Record<string, unknown>)['kind'] === 'string' &&
        typeof (value as Record<string, unknown>)['message'] === 'string',
      callback,
    ),
  getWakeLockStatus: (): Promise<{
    enabled: boolean;
    id: number | null;
    activeMembers: readonly string[];
  }> =>
    ipcRenderer.invoke('wake-lock:get') as Promise<{
      enabled: boolean;
      id: number | null;
      activeMembers: readonly string[];
    }>,
  getSettings: (): Promise<SettingsView> =>
    ipcRenderer.invoke('settings:get') as Promise<SettingsView>,
  patchSettings: (values: Record<string, unknown>): Promise<SettingsPatchResult> =>
    ipcRenderer.invoke('settings:patch', values) as Promise<SettingsPatchResult>,
  restoreSettings: (from?: string): Promise<SettingsRestoreResult> =>
    ipcRenderer.invoke('settings:restore', from) as Promise<SettingsRestoreResult>,
  restoreSetting: (key: string): Promise<SettingsRestoreResult> =>
    ipcRenderer.invoke('settings:restore-key', key) as Promise<SettingsRestoreResult>,
  restoreSettingsGroup: (group: string): Promise<SettingsRestoreResult> =>
    ipcRenderer.invoke('settings:restore-group', group) as Promise<SettingsRestoreResult>,
  getDispatchConfig: (): Promise<DispatchConfigView> =>
    ipcRenderer.invoke('dispatch:get') as Promise<DispatchConfigView>,
  onDispatchConfig: (callback: (view: DispatchConfigView) => void): (() => void) =>
    onChannel(
      'dispatch:get',
      (value): value is DispatchConfigView => {
        if (typeof value !== 'object' || value === null) return false;
        const record = value as Record<string, unknown>;
        return Array.isArray(record['members']) && typeof record['error'] === 'string';
      },
      callback,
    ),
  pickFile: (): Promise<string | null> => ipcRenderer.invoke('file:pick') as Promise<string | null>,
  patchDispatchMember: (payload: DispatchMemberPatch): Promise<DispatchConfigView> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('成员设置格式不合法');
    }
    return ipcRenderer.invoke('dispatch:patch', payload) as Promise<DispatchConfigView>;
  },
  restartBase: (): Promise<boolean> => ipcRenderer.invoke('host:restart-base') as Promise<boolean>,
  switchStartMode: (mode: StartMode): Promise<boolean> =>
    ipcRenderer.invoke('host:set-start-mode', mode) as Promise<boolean>,
  onHostStartModeChange: (callback: (status: HostStatus) => void): (() => void) =>
    onChannel('host:start-mode', isStartModeState, callback),
  onSettingsChange: (callback: (view: SettingsView) => void): (() => void) =>
    onChannel('host:settings-change', isSettingsView, callback),
  firePluginTestEvent: (
    event: 'sample/notify' | 'sample/member-activity',
    payload: Record<string, unknown>,
  ): Promise<readonly PluginClientEntry[]> =>
    ipcRenderer.invoke('host:fire-plugin-event', { event, payload }) as Promise<
      readonly PluginClientEntry[]
    >,
  controlPlugin: (
    action: 'plugin:load' | 'plugin:unload',
    pluginId: string,
  ): Promise<readonly PluginClientEntry[]> => {
    if (!isValidPluginControlAction(action)) {
      throw new Error('插件动作不在白名单里');
    }
    if (!isValidPluginId(pluginId)) {
      throw new Error('插件编号不合法');
    }
    return ipcRenderer.invoke('host:control-plugin', {
      type: action,
      pluginId,
    }) as Promise<readonly PluginClientEntry[]>;
  },
  acpCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('ACP 命令格式不合法');
    }
    return ipcRenderer.invoke('host:acp-command', payload) as Promise<readonly PluginClientEntry[]>;
  },
  renderRunCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('render-run 命令格式不合法');
    }
    return ipcRenderer.invoke('host:render-run-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  approvalCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('审批命令格式不合法');
    }
    return ipcRenderer.invoke('host:approval-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  sessionCleanupCommand: (
    payload: Record<string, unknown>,
  ): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('会话清理命令格式不合法');
    }
    return ipcRenderer.invoke('host:session-cleanup-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  geminiBridgeCommand: (
    payload: Record<string, unknown>,
  ): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('Gemini 桥接命令格式不合法');
    }
    return ipcRenderer.invoke('host:gemini-bridge-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  canvasCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('画布命令格式不合法');
    }
    return ipcRenderer.invoke('host:canvas-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  quickMemoCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('随手记命令格式不合法');
    }
    return ipcRenderer.invoke('host:quick-memo-command', payload);
  },
  novelCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('写小说命令格式不合法');
    }
    return ipcRenderer.invoke('host:novel-command', payload);
  },
  projectsCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('项目命令格式不合法');
    }
    return ipcRenderer.invoke('host:projects-command', payload);
  },
  myResourcesCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('我的资源命令格式不合法');
    }
    return ipcRenderer.invoke('host:my-resources-command', payload);
  },
  /** 粘贴、拖入的图片字节直接交外壳落盘，不经过基座 ws。 */
  canvasPutAsset: (payload: {
    readonly canvas: string;
    readonly files: readonly { readonly fileName: string; readonly base64: string }[];
    /** 对话里图片路径「放进画布」：外壳照导入规矩从这些本机路径拷进素材。 */
    readonly paths?: readonly string[];
  }): Promise<
    readonly {
      readonly fileName: string;
      readonly relative: string;
      readonly width?: number;
      readonly height?: number;
    }[]
  > => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('画布素材格式不合法');
    }
    return ipcRenderer.invoke('canvas:putAsset', payload) as Promise<
      readonly {
        readonly fileName: string;
        readonly relative: string;
        readonly width?: number;
        readonly height?: number;
      }[]
    >;
  },
  healthCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('体检命令格式不合法');
    }
    return ipcRenderer.invoke('host:health-command', payload);
  },
  taskBoardCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('任务中心命令格式不合法');
    }
    return ipcRenderer.invoke('host:task-board-command', payload);
  },
  uiFrameCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('模板命令格式不合法');
    }
    return ipcRenderer.invoke('host:ui-frame-command', payload);
  },
  butlerAsk: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('管家问话格式不合法');
    }
    return ipcRenderer.invoke('host:butler-ask', payload) as Promise<readonly PluginClientEntry[]>;
  },
  dispatchCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('派活命令格式不合法');
    }
    return ipcRenderer.invoke('host:dispatch-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  dispatchRulesCommand: (
    payload: Record<string, unknown>,
  ): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('派活规则命令格式不合法');
    }
    return ipcRenderer.invoke('host:dispatch-rules-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  memberFengCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('风成员命令格式不合法');
    }
    return ipcRenderer.invoke('host:member-feng-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  memberMarvisCommand: (op: 'open'): Promise<readonly PluginClientEntry[]> =>
    ipcRenderer.invoke('host:member-marvis-command', { op }) as Promise<
      readonly PluginClientEntry[]
    >,
  butlerCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('管家命令格式不合法');
    }
    return ipcRenderer.invoke('host:butler-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  loginItemCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('开机启动命令格式不合法');
    }
    return ipcRenderer.invoke('host:login-item-command', payload) as Promise<unknown>;
  },
  modelServicesCommand: (payload: Record<string, unknown>): Promise<unknown> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('模型服务命令格式不合法');
    }
    return ipcRenderer.invoke('host:model-services-command', payload) as Promise<unknown>;
  },
  guardCommand: (payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]> => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error('闸门命令格式不合法');
    }
    return ipcRenderer.invoke('host:guard-command', payload) as Promise<
      readonly PluginClientEntry[]
    >;
  },
  queryAudit: (taskId?: string): Promise<readonly Record<string, unknown>[]> =>
    ipcRenderer.invoke('host:audit-query', taskId) as Promise<readonly Record<string, unknown>[]>,
  // 第一次打开问用户怎么接上记忆：选自己已有的记忆文件夹，或在「我的」建一份空白的。
  getMemoryHomeState: (): Promise<MemoryHomeState> =>
    ipcRenderer.invoke('memory-home:state') as Promise<MemoryHomeState>,
  chooseMemoryHome: (choice: MemoryHomeChoice): Promise<MemoryHomeChoiceResult> => {
    if (choice !== 'existing' && choice !== 'blank') {
      throw new Error('接上记忆的选法不对');
    }
    return ipcRenderer.invoke('memory-home:choose', choice) as Promise<MemoryHomeChoiceResult>;
  },
  // 风改自己：数据文件夹里的插件清单和状态、主题文件，打开这两个文件夹。
  listUserPlugins: (): Promise<readonly UserPluginView[]> =>
    ipcRenderer.invoke('extensions:user-plugins') as Promise<readonly UserPluginView[]>,
  listUserThemes: (): Promise<readonly UserThemeView[]> =>
    ipcRenderer.invoke('extensions:user-themes') as Promise<readonly UserThemeView[]>,
  openExtensionFolder: (kind: 'plugins' | 'themes'): Promise<PortableActionResult> => {
    if (kind !== 'plugins' && kind !== 'themes') {
      throw new Error('只能打开插件或主题文件夹');
    }
    return ipcRenderer.invoke('extensions:open-folder', kind) as Promise<PortableActionResult>;
  },
  // 免安装文件夹版：数据放哪、开始菜单入口、去登录、拔盘后重新连上、数据目录挡板的三个按钮。
  getPortableState: (): Promise<PortableStateView> =>
    ipcRenderer.invoke('portable:state') as Promise<PortableStateView>,
  onPortableState: (callback: (view: PortableStateView) => void): (() => void) =>
    onChannel('portable:state-changed', isPortableStateView, callback),
  reconnectStorage: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:storage-reconnect') as Promise<PortableActionResult>,
  placeStartMenuShortcut: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:start-menu', 'place') as Promise<PortableActionResult>,
  removeStartMenuShortcut: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:start-menu', 'remove') as Promise<PortableActionResult>,
  openMemberLogin: (memberId: string): Promise<PortableActionResult> => {
    if (!isValidPluginId(memberId)) {
      throw new Error('成员编号不合法');
    }
    return ipcRenderer.invoke('portable:open-login', memberId) as Promise<PortableActionResult>;
  },
  retryDataRoot: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:data-root-retry') as Promise<PortableActionResult>,
  pickFolder: (title: string): Promise<string> =>
    ipcRenderer.invoke('host:pick-folder', { title }) as Promise<string>,
  chooseDataRoot: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:data-root-choose') as Promise<PortableActionResult>,
  openLogsFolder: (): Promise<PortableActionResult> =>
    ipcRenderer.invoke('portable:open-logs') as Promise<PortableActionResult>,
  getPortableUpdate: (): Promise<PortableUpdateState> =>
    ipcRenderer.invoke('portable:update', 'state') as Promise<PortableUpdateState>,
  checkPortableUpdate: (): Promise<PortableUpdateState> =>
    ipcRenderer.invoke('portable:update', 'check') as Promise<PortableUpdateState>,
  applyPortableUpdate: (): Promise<PortableUpdateState> =>
    ipcRenderer.invoke('portable:update', 'apply') as Promise<PortableUpdateState>,
  installPortableUpdate: (id: string): Promise<PortableUpdateState> => {
    if (typeof id !== 'string' || id === '' || id.length > 4096) {
      throw new Error('要装哪一版不合法');
    }
    return ipcRenderer.invoke('portable:update', 'install', id) as Promise<PortableUpdateState>;
  },
  listPortableReleases: async (): Promise<readonly PortableReleaseChoice[]> => {
    const list: unknown = await ipcRenderer.invoke('portable:update-releases');
    return isPortableReleaseChoices(list) ? list : [];
  },
  onPortableUpdate: (callback: (state: PortableUpdateState) => void): (() => void) =>
    onChannel('portable:update-changed', isPortableUpdateState, callback),
  // S26 预览窗格：只转发这几件事，原生视图在主进程，界面拿不到视图本身。
  previewOpen: (payload: { path: string } | { url: string }): Promise<PreviewStateView> => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('预览来源不合法');
    }
    if ('path' in payload && typeof payload.path === 'string') {
      return ipcRenderer.invoke('preview:open', {
        path: payload.path,
      }) as Promise<PreviewStateView>;
    }
    if ('url' in payload && typeof payload.url === 'string') {
      return ipcRenderer.invoke('preview:open', { url: payload.url }) as Promise<PreviewStateView>;
    }
    throw new Error('预览来源不合法');
  },
  previewRefresh: (): Promise<PreviewStateView> =>
    ipcRenderer.invoke('preview:refresh') as Promise<PreviewStateView>,
  previewHide: (): Promise<PreviewStateView> =>
    ipcRenderer.invoke('preview:hide') as Promise<PreviewStateView>,
  previewShow: (): Promise<PreviewStateView> =>
    ipcRenderer.invoke('preview:show') as Promise<PreviewStateView>,
  previewSetBounds: (payload: {
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }): Promise<PreviewStateView> =>
    ipcRenderer.invoke('preview:set-bounds', payload) as Promise<PreviewStateView>,
  previewSnapshot: (): Promise<string> => ipcRenderer.invoke('preview:snapshot') as Promise<string>,
  // 只给 e2e 探针用；主进程启动时把决定写进 argv，preload 自己不读环境变量。
  ...(process.argv.includes('--preview-test-mode=1')
    ? {
        previewPdfPage: (page: number): Promise<PreviewStateView> =>
          ipcRenderer.invoke('preview:pdf-page', { page }) as Promise<PreviewStateView>,
        previewPdfZoom: (factor: number): Promise<PreviewStateView> =>
          ipcRenderer.invoke('preview:pdf-zoom', { factor }) as Promise<PreviewStateView>,
      }
    : {}),
  previewState: (): Promise<PreviewStateView> =>
    ipcRenderer.invoke('preview:state') as Promise<PreviewStateView>,
  previewOpenExternal: (payload: { path: string } | { url: string }): Promise<boolean> => {
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('预览来源不合法');
    }
    if ('path' in payload && typeof payload.path === 'string') {
      return ipcRenderer.invoke('preview:open-external', {
        path: payload.path,
      }) as Promise<boolean>;
    }
    if ('url' in payload && typeof payload.url === 'string') {
      return ipcRenderer.invoke('preview:open-external', { url: payload.url }) as Promise<boolean>;
    }
    throw new Error('预览来源不合法');
  },
  previewReveal: (payload: { path: string }): Promise<boolean> => {
    if (typeof payload !== 'object' || payload === null || typeof payload.path !== 'string') {
      throw new Error('路径不合法');
    }
    return ipcRenderer.invoke('preview:reveal', { path: payload.path }) as Promise<boolean>;
  },
  onPreviewState: (callback: (view: PreviewStateView) => void): (() => void) =>
    onChannel('preview:state-changed', isPreviewStateView, callback),
  // 选的、拖进来的文件在本机的完整位置（Electron 32 起 File 不再带 path，官方给的就是这个）
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
