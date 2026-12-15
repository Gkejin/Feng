import type {
  ButlerSecretState,
  DaemonStatus,
  DispatchConfigView,
  DispatchMemberPatch,
  DispatchNoticeEvent,
  DispatchStateView,
  HostStatus,
  MemoryHomeChoice,
  MemoryHomeChoiceResult,
  MemoryHomeState,
  UserPluginView,
  UserThemeView,
  ModelService,
  ModelServiceType,
  PluginClientEntry,
  PortableActionResult,
  PortableReleaseChoice,
  PortableStateView,
  PortableUpdateState,
  SettingsPatchResult,
  SettingsRestoreResult,
  SettingsView,
  StartMode,
} from '@feng/contracts';

/** S26 预览窗格的状态：主进程是唯一真源，界面只照抄。 */
interface PreviewStateView {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed';
  readonly visible: boolean;
  readonly url: string;
  readonly source: { readonly path: string; readonly name: string; readonly kind: string } | null;
  readonly failure: {
    readonly reason: 'missing' | 'unsupported' | 'load-failed';
    readonly title: string;
    readonly message: string;
    readonly filePath: string;
  } | null;
}

/** 基座经壳转给界面的插件事件（群、时间线、审批），字段按事件类型各不相同。 */
interface PluginEventView {
  readonly type: string;
  readonly pluginId: string;
  readonly [key: string]: unknown;
}

/** 新建或修改一条服务的资料；界面不传密钥编号，编号由壳分配。 */
interface ModelServiceDraft {
  readonly id?: string;
  readonly name: string;
  readonly type: ModelServiceType;
  readonly baseUrl: string;
  readonly models: readonly string[];
  readonly enabled: boolean;
}

/** 一条服务的密钥状态：只有状态与掩码，永远没有明文。 */
interface ModelServiceKeyStatus {
  readonly state: ButlerSecretState;
  readonly maskedTail: string | null;
}

/** 页面上的一份模型服务状态：清单、解析问题、每条服务的密钥状态、两处选用。 */
interface ModelServicesView {
  readonly services: readonly ModelService[];
  readonly problems: readonly string[];
  readonly keys: Readonly<Record<string, ModelServiceKeyStatus>>;
  readonly butlerModel: string;
  readonly fengModel: string;
  readonly knowledgeModel: string;
}

/** 测连通的结果：成功给模型名列表；失败给人话原因，不回显服务商原文。 */
type ModelServicesTestResult =
  | { readonly ok: true; readonly models: readonly string[] }
  | { readonly ok: false; readonly reason: string };

declare global {
  interface Window {
    fengApp: {
      getAppInfo(): { title: string };
      setTitleBarColors?(colors: { color: string; symbolColor: string }): void;
      getHostStatus(): Promise<HostStatus>;
      onHostConnectionChange(callback: (connected: boolean) => void): () => void;
      onDaemonStatusChange(callback: (status: DaemonStatus) => void): () => void;
      onFocusComposer(callback: () => void): () => void;
      onShortcutStatus(
        callback: (status: { accelerator: string; ok: boolean; skipped?: boolean }) => void,
      ): () => void;
      /** 界面晚加载时主动取最近一次注册结果；还没注册过是 null。 */
      getShortcutStatus(): Promise<{
        accelerator: string;
        ok: boolean;
        skipped?: boolean;
      } | null>;
      /** 随手记快捷键的注册结果推送；旧外壳没有这条。 */
      onQuickMemoShortcutStatus?(
        callback: (status: { accelerator: string; ok: boolean; skipped?: boolean }) => void,
      ): () => void;
      /** 随手记快捷键最近一次注册结果；还没注册过是 null。 */
      getQuickMemoShortcutStatus?(): Promise<{
        accelerator: string;
        ok: boolean;
        skipped?: boolean;
      } | null>;
      /** 设置页开始、结束录新键；旧外壳没有这条。 */
      setShortcutRecording?(recording: boolean): void;
      /** 托盘留了事（点了「新对话」）时的通知；旧外壳没有这条。 */
      onTrayCommand?(callback: () => void): () => void;
      /** 取走托盘留下的事；没有是 null。旧外壳没有这条。 */
      takeTrayCommand?(): Promise<'newChat' | null>;
      onHostPluginsChange(callback: (plugins: readonly PluginClientEntry[]) => void): () => void;
      onPluginCommandError(
        callback: (error: {
          code: string;
          message: string;
          cause?: unknown;
          action: 'plugin:load' | 'plugin:unload';
          pluginId: string;
        }) => void,
      ): () => void;
      onHostPluginHmr(callback: (event: { pluginId: string; file: string }) => void): () => void;
      getWakeLockStatus(): Promise<{
        enabled: boolean;
        id: number | null;
        activeMembers: readonly string[];
      }>;
      getSettings(): Promise<SettingsView>;
      patchSettings(values: Record<string, unknown>): Promise<SettingsPatchResult>;
      restoreSettings(from?: string): Promise<SettingsRestoreResult>;
      restoreSetting(key: string): Promise<SettingsRestoreResult>;
      restoreSettingsGroup(group: string): Promise<SettingsRestoreResult>;
      restartBase(): Promise<boolean>;
      switchStartMode(mode: StartMode): Promise<boolean>;
      onHostStartModeChange(callback: (status: HostStatus) => void): () => void;
      firePluginTestEvent(
        event: 'sample/notify' | 'sample/member-activity',
        payload: Record<string, unknown>,
      ): Promise<readonly PluginClientEntry[]>;
      onSettingsChange(callback: (view: SettingsView) => void): () => void;
      getDispatchConfig(): Promise<DispatchConfigView>;
      onDispatchConfig(callback: (view: DispatchConfigView) => void): () => void;
      patchDispatchMember(payload: DispatchMemberPatch): Promise<DispatchConfigView>;
      pickFile(): Promise<string | null>;
      onPluginEvent(callback: (event: PluginEventView) => void): () => void;
      onDispatchState(callback: (state: DispatchStateView) => void): () => void;
      onDispatchNotice(callback: (event: DispatchNoticeEvent) => void): () => void;
      dispatchCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
      groupsCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      worktreesCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      memoryCommand(payload: Record<string, unknown>): Promise<unknown>;
      scheduleCommand(payload: Record<string, unknown>): Promise<unknown>;
      knowledgeCommand(payload: Record<string, unknown>): Promise<unknown>;
      knowledgeRecommendCommand(payload: {
        directory: string;
        path: string;
        limit?: number;
      }): Promise<
        readonly { path: string; title: string; score: number; reasons: readonly string[] }[]
      >;
      /** 找原文：按词找加按意思找合排；semantic 说清按意思找这次用没用上、为什么。 */
      knowledgePassagesCommand(payload: {
        directory: string;
        question: string;
        limit?: number;
      }): Promise<{
        readonly passages: readonly {
          path: string;
          title: string;
          heading: string;
          startLine: number;
          endLine: number;
          text: string;
          score: number;
          matched: readonly string[];
        }[];
        readonly semantic:
          | { readonly state: 'off' }
          | { readonly state: 'ready'; readonly total: number }
          | { readonly state: 'indexing'; readonly done: number; readonly total: number }
          | { readonly state: 'failed'; readonly reason: string };
      }>;
      /** 受控文件命令：来源名 + 文件标识 + 动作；壳按来源校验后才碰本机。 */
      controlledFileCommand(payload: {
        source: string;
        id: string;
        action: 'open' | 'reveal' | 'copyPath' | 'drag';
      }): Promise<{ ok: boolean; reason?: string }>;
      approvalCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      renderRunCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      memberFengCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      /** 用风打开 Marvis（带调试端口，风才能帮你自动确认）；结果发成一条通知。 */
      memberMarvisCommand(op: 'open'): Promise<readonly PluginClientEntry[]>;
      dispatchRulesCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      sessionCleanupCommand(
        payload: Record<string, unknown>,
      ): Promise<readonly PluginClientEntry[]>;
      /** Gemini 桥接：界面只能问一次连接状态；问话与回执只给任务中心 MCP。 */
      geminiBridgeCommand(payload: Record<string, unknown>): Promise<readonly PluginClientEntry[]>;
      healthCommand(payload: Record<string, unknown>): Promise<unknown>;
      taskBoardCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 提示词模板的增删改查和用一次、要一份总体状态；结果经 ui-frame 的事件回。 */
      uiFrameCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 画布：列出、新建、打开、保存画布；结果经 canvas/state 事件按 requestId 回。 */
      canvasCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 写小说：所有调用一个口子；结果经 novel/state 事件按 requestId 回。 */
      novelCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 项目工作台：登记、改、移出项目和公开体检；结果经 projects/state 事件按 requestId 回。 */
      projectsCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 随手记整页：列表、编辑、归档、汇总；结果经 quick-memo/state 事件按 requestId 回。 */
      quickMemoCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 我的资源整页：列清单、新增、编辑、删除；结果经 my-resources/state 事件按 requestId 回。 */
      myResourcesCommand(payload: Record<string, unknown>): Promise<unknown>;
      /** 粘贴、拖入的图片字节直接交外壳落盘，绕开基座 ws 的 64 KB 上限。 */
      canvasPutAsset(payload: {
        readonly canvas: string;
        readonly files: readonly { readonly fileName: string; readonly base64: string }[];
      }): Promise<
        | {
            readonly files: readonly {
              readonly fileName: string;
              readonly relative: string;
              readonly width?: number;
              readonly height?: number;
            }[];
            readonly skipped: readonly { readonly name: string; readonly reason: string }[];
          }
        | { readonly error: string }
      >;
      /** 开机启动：读状态或开关；开发版、测试环境回不可用和原因。 */
      loginItemCommand(
        payload: { readonly op: 'state' } | { readonly op: 'set'; readonly openAtLogin: boolean },
      ): Promise<
        | { readonly available: false; readonly reason: string }
        | { readonly available: true; readonly openAtLogin: boolean }
      >;
      /** 模型服务命令：增删改服务、存密钥、测连通、选模型；密钥明文永远不回界面。 */
      modelServicesCommand(
        payload:
          | { readonly op: 'list' }
          | { readonly op: 'save'; readonly service: ModelServiceDraft }
          | { readonly op: 'remove'; readonly id: string }
          | { readonly op: 'clearKey'; readonly id: string }
          | {
              readonly op: 'choose';
              readonly target: 'butler' | 'feng' | 'knowledge';
              readonly choice: string;
            },
      ): Promise<ModelServicesView>;
      modelServicesCommand(payload: {
        readonly op: 'setKey';
        readonly id: string;
        readonly apiKey: string;
      }): Promise<ModelServiceKeyStatus>;
      modelServicesCommand(payload: {
        readonly op: 'test';
        readonly id: string;
      }): Promise<ModelServicesTestResult>;
      controlPlugin(
        action: 'plugin:load' | 'plugin:unload',
        pluginId: string,
      ): Promise<readonly PluginClientEntry[]>;
      /** 第一次打开「我的」是空的、规则路径也没设过时 needsChoice 为 true。 */
      getMemoryHomeState(): Promise<MemoryHomeState>;
      /** existing 弹窗选自己已有的记忆文件夹；blank 在「我的」建一份空白的。成了都接进设置。 */
      chooseMemoryHome(choice: MemoryHomeChoice): Promise<MemoryHomeChoiceResult>;
      /** 数据文件夹里的插件和各自的状态（等你确认、装着、停用、没起来、装不了）。 */
      listUserPlugins(): Promise<readonly UserPluginView[]>;
      /** 数据文件夹里的主题：能用的带整份样式，用不了的带原因。 */
      listUserThemes(): Promise<readonly UserThemeView[]>;
      /** 打开数据文件夹里放插件或主题的那一格；没有就先建。 */
      openExtensionFolder(kind: 'plugins' | 'themes'): Promise<PortableActionResult>;
      getPortableState(): Promise<PortableStateView>;
      onPortableState(callback: (view: PortableStateView) => void): () => void;
      reconnectStorage(): Promise<PortableActionResult>;
      placeStartMenuShortcut(): Promise<PortableActionResult>;
      removeStartMenuShortcut(): Promise<PortableActionResult>;
      openMemberLogin(memberId: string): Promise<PortableActionResult>;
      retryDataRoot(): Promise<PortableActionResult>;
      /** 用系统窗口选一个文件夹；取消时是空字符串。 */
      pickFolder(title: string): Promise<string>;
      chooseDataRoot(): Promise<PortableActionResult>;
      openLogsFolder(): Promise<PortableActionResult>;
      getPortableUpdate(): Promise<PortableUpdateState>;
      checkPortableUpdate(): Promise<PortableUpdateState>;
      /** 新版备好了：交给启动器去换，风随后自己退出。 */
      applyPortableUpdate(): Promise<PortableUpdateState>;
      /** 'latest' 装最新版；别的是 listPortableReleases 给的 id。 */
      installPortableUpdate(id: string): Promise<PortableUpdateState>;
      listPortableReleases(): Promise<readonly PortableReleaseChoice[]>;
      onPortableUpdate(callback: (state: PortableUpdateState) => void): () => void;
      previewOpen(payload: { path: string } | { url: string }): Promise<PreviewStateView>;
      previewRefresh(): Promise<PreviewStateView>;
      previewHide(): Promise<PreviewStateView>;
      previewShow(): Promise<PreviewStateView>;
      previewSetBounds(payload: {
        x: number;
        y: number;
        width: number;
        height: number;
        visible: boolean;
      }): Promise<PreviewStateView>;
      previewSnapshot(): Promise<string>;
      /** 只给 e2e 探针，正式包不挂。 */
      previewPdfPage?(page: number): Promise<PreviewStateView>;
      previewPdfZoom?(factor: number): Promise<PreviewStateView>;
      previewState(): Promise<PreviewStateView>;
      /** 开成了回 true；能直接执行的类型主进程不开、改在文件夹里显示，回 false。 */
      previewOpenExternal(payload: { path: string } | { url: string }): Promise<boolean>;
      previewReveal(payload: { path: string }): Promise<boolean>;
      onPreviewState(callback: (view: PreviewStateView) => void): () => void;
      /** 选的或拖进来的文件在本机的完整位置；拿不到回空串。 */
      pathForFile(file: File): string;
    };
  }
}

export {};
