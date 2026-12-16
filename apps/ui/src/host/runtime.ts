/**
 * 界面插件的宿主：按定义装上、卸下插件，管服务、命令、事件、跳转、焦点和三栏布局。
 * 插件开的监听、登记的服务和命令都记在它自己的账上，卸下时一并释放；一个插件出错只标它自己。
 */
import type {
  AnyContribution,
  CanvasAssetPayload,
  CanvasExportPayload,
  CommandDefinition,
  Disposer,
  PluginHost,
  RegionMeta,
  UiPluginDefinition,
} from './define';
import { SLOT_NAMES, type NavKind, type RegionId, type SlotName } from './contracts/slots';
import type { IconName } from './kit/icons';
import { dispatchCommand, HostCommandUnavailableError } from './contracts/dispatch';
import { asDict, list, text, type Dict } from './kit/read';
import { createStore, type StoreApi } from './kit/store';
import type { PortableStateView, ThemePackage } from '@feng/contracts';

/** 宿主用到的预加载接口；单测里换成假的。 */
export interface HostBridge {
  groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
  renderRunCommand(payload: Record<string, unknown>): Promise<unknown>;
  sessionCleanupCommand(payload: Record<string, unknown>): Promise<unknown>;
  geminiBridgeCommand(payload: Record<string, unknown>): Promise<unknown>;
  healthCommand(payload: Record<string, unknown>): Promise<unknown>;
  taskBoardCommand(payload: Record<string, unknown>): Promise<unknown>;
  uiFrameCommand(payload: Record<string, unknown>): Promise<unknown>;
  canvasCommand(payload: Record<string, unknown>): Promise<unknown>;
  novelCommand(payload: Record<string, unknown>): Promise<unknown>;
  projectsCommand(payload: Record<string, unknown>): Promise<unknown>;
  quickMemoCommand(payload: Record<string, unknown>): Promise<unknown>;
  myResourcesCommand(payload: Record<string, unknown>): Promise<unknown>;
  /** 粘贴、拖入的图片直交外壳落盘；旧外壳没有这条时画布只认按钮选图。 */
  canvasPutAsset?(payload: CanvasAssetPayload): Promise<unknown>;
  /** 画布导出直交外壳写盘；旧外壳没有这条时画布照旧走命令通道。 */
  canvasExportFiles?(payload: CanvasExportPayload): Promise<unknown>;
  knowledgeCommand(payload: Record<string, unknown>): Promise<unknown>;
  memoryCommand(payload: Record<string, unknown>): Promise<unknown>;
  scheduleCommand(payload: Record<string, unknown>): Promise<unknown>;
  onPluginEvent(callback: (event: Dict) => void): () => void;
  onHostConnectionChange(callback: (connected: boolean) => void): () => void;
  onHostPluginsChange(callback: (plugins: unknown) => void): () => void;
  onHostPluginHmr(callback: () => void): () => void;
  getPortableState(): Promise<PortableStateView>;
  /** 跟基座连上没有的初值：插件装上时问一次，之后跟连接变化事件。 */
  getHostStatus(): Promise<{ readonly connected: boolean }>;
  onPortableState(callback: (view: PortableStateView) => void): () => void;
}

export type PluginStatus = 'inactive' | 'active' | 'failed';

export type SlotEntry =
  | {
      readonly kind: 'active';
      readonly key: string;
      readonly pluginId: string;
      readonly title: string;
      readonly contribution: AnyContribution;
      readonly host: PluginHost;
    }
  | {
      readonly kind: 'failed';
      readonly key: string;
      readonly pluginId: string;
      readonly title: string;
      readonly contribution: AnyContribution;
    };

export type ActiveEntry = Extract<SlotEntry, { kind: 'active' }>;

export interface RegionView {
  readonly meta: RegionMeta;
  /** 给这一栏报件数的那份贡献；没有就不显示件数。 */
  readonly badge: ActiveEntry | null;
}

/** 命令面板照这份清单列命令：编号、谁登记的、显示什么、右边写哪个键。 */
export interface CommandView {
  readonly id: string;
  readonly pluginId: string;
  readonly label: string;
  readonly keywords: readonly string[];
  /** 没有键位就是空串；面板据此决定画不画芯片。 */
  readonly shortcut: string;
  /** 写了的左栏入口：壳按它画按钮，插件卸下时命令表没了，按钮也一起没了。 */
  readonly sideShortcut?:
    { readonly icon: IconName; readonly testId: string; readonly sideLabel?: string } | undefined;
}

export interface RuntimeState {
  readonly status: Readonly<Record<string, PluginStatus>>;
  readonly slots: Readonly<Record<SlotName, readonly SlotEntry[]>>;
  readonly regions: Readonly<Record<RegionId, RegionView>>;
  readonly services: Readonly<Record<string, unknown>>;
  /** 基座眼下装着的插件；还不知道时是 null，界面插件先照装。 */
  readonly backendPlugins: ReadonlySet<string> | null;
  /** 等着落焦点的目标，比如「approval:编号」；空串是没有。 */
  readonly focus: string;
  /** 窄屏显示哪一栏。 */
  readonly tab: RegionId;
  /** 中宽时右栏抽屉开没开。 */
  readonly drawerOpen: boolean;
  /** 开着哪一张插件整页（app.page 贡献的 key）；空串是都没开。 */
  readonly page: string;
  /** 宿主命令表：命令面板和键位说明都照这一份列。 */
  readonly commands: Readonly<Record<string, CommandView>>;
  readonly theme: 'light' | 'dark';
  readonly themePackage: ThemePackage;
  /** 设置里「实时改设计」的原文；插件面板照它换令牌，空串是没改。 */
  readonly themeOverrides: string;
}

export interface HostRuntime {
  readonly bridge: HostBridge;
  readonly store: StoreApi<RuntimeState>;
  /** 接上预加载接口、装插件；返回的函数断开并卸下全部插件。 */
  readonly start: () => Disposer;
  /** 启动失败的插件再装一次。 */
  readonly retry: (pluginId: string) => void;
  readonly setTab: (region: RegionId) => void;
  readonly setDrawer: (open: boolean) => void;
  /** 让某一栏露出来：窄屏切到那一页，中宽只有右栏要开抽屉。 */
  readonly show: (region: RegionId) => void;
  /** 开一张插件整页，传空串关掉。 */
  readonly openPage: (pageKey: string) => void;
  readonly setTheme: (
    theme: 'light' | 'dark',
    packageId?: ThemePackage,
    overrides?: string,
  ) => void;
  /** 跑一条登记过的命令；没人接返回 false。面板和键位都走这里。 */
  readonly runCommand: (id: string) => boolean;
  readonly logError: (pluginId: string, message: string, error?: unknown) => void;
  /** 某个插件还挂着几样没释放的监听、服务、命令和跳转；卸下后必须是 0。 */
  readonly held: (pluginId: string) => number;
}

export interface RuntimeOptions {
  readonly bridge: HostBridge;
  readonly plugins: readonly UiPluginDefinition[];
  /** 取基座的 /plugins；单测里换成假的。 */
  readonly fetchJson?: (url: string) => Promise<unknown>;
  readonly log?: (message: string, error?: unknown) => void;
  /** 测试模式才由宿主显式注入；插件只经 host.testing 使用，不读全局对象。 */
  readonly testing?: PluginHost['testing'];
}

/** 后端插件编号 → 预加载里给它发命令的那个口子。 */
/** 中栏要换页（开设置、插件页，或跳回对话）时宿主发的窗口事件：自己管页的插件（记忆页）收到就让位。 */
export const PAGE_OPENING_EVENT = 'feng-page-opening';

const BACKEND_CHANNELS: Readonly<
  Record<
    string,
    | 'groupsCommand'
    | 'approvalCommand'
    | 'renderRunCommand'
    | 'sessionCleanupCommand'
    | 'geminiBridgeCommand'
    | 'healthCommand'
    | 'taskBoardCommand'
    | 'uiFrameCommand'
    | 'canvasCommand'
    | 'novelCommand'
    | 'projectsCommand'
    | 'quickMemoCommand'
    | 'myResourcesCommand'
    | 'knowledgeCommand'
    | 'memoryCommand'
    | 'scheduleCommand'
  >
> = {
  groups: 'groupsCommand',
  approvals: 'approvalCommand',
  'render-run': 'renderRunCommand',
  'session-cleanup': 'sessionCleanupCommand',
  'gemini-bridge': 'geminiBridgeCommand',
  health: 'healthCommand',
  'task-board': 'taskBoardCommand',
  'ui-frame': 'uiFrameCommand',
  canvas: 'canvasCommand',
  novel: 'novelCommand',
  projects: 'projectsCommand',
  'quick-memo': 'quickMemoCommand',
  'my-resources': 'myResourcesCommand',
  knowledge: 'knowledgeCommand',
  memory: 'memoryCommand',
  schedule: 'scheduleCommand',
};

/** 没有插件给某一栏起名时用的名字。 */
const DEFAULT_REGIONS: Readonly<Record<RegionId, RegionMeta>> = {
  left: { name: '侧栏', tab: '侧栏' },
  center: { name: '主区', tab: '主区' },
  right: { name: '副栏', tab: '副栏', rail: '副栏' },
};

function emptySlots(): Record<SlotName, SlotEntry[]> {
  const slots: Partial<Record<SlotName, SlotEntry[]>> = {};
  for (const name of SLOT_NAMES) {
    slots[name] = [];
  }
  return slots as Record<SlotName, SlotEntry[]>;
}

function regionsOf(
  slots: Readonly<Record<SlotName, readonly SlotEntry[]>>,
): Record<RegionId, RegionView> {
  const view = (region: RegionId): RegionView => {
    const entries = slots[`region.${region}`];
    const meta = entries.find((entry) => entry.contribution.region !== undefined)?.contribution
      .region;
    const badge = entries.find(
      (entry): entry is ActiveEntry =>
        entry.kind === 'active' && entry.contribution.useBadge !== undefined,
    );
    return { meta: meta ?? DEFAULT_REGIONS[region], badge: badge ?? null };
  };
  return { left: view('left'), center: view('center'), right: view('right') };
}

/** 取基座的一个只读地址，按 JSON 读回来。 */
export function fetchJson(url: string): Promise<unknown> {
  return fetch(url).then((response) => response.json() as Promise<unknown>);
}

interface Owned<T> {
  readonly pluginId: string;
  readonly value: T;
}

export function createHostRuntime(options: RuntimeOptions): HostRuntime {
  const { bridge } = options;
  const getJson = options.fetchJson ?? fetchJson;
  const log =
    options.log ??
    ((message: string, error?: unknown) => {
      console.error(message, error);
    });
  const plugins = options.plugins.filter(
    (plugin, index, all) => all.findIndex((other) => other.id === plugin.id) === index,
  );

  const ledgers = new Map<string, Set<Disposer>>();
  const hosts = new Map<string, PluginHost>();
  const generations = new Map<string, number>();
  const serviceOwners = new Map<string, string>();
  const listeners = new Map<string, Set<Owned<(event: Dict) => void>>>();
  const connectionListeners = new Set<Owned<(connected: boolean) => void>>();
  const commandTable = new Map<string, Owned<CommandDefinition>>();
  const navHandlers = new Map<NavKind, Owned<(params: unknown) => void>>();
  let stopped = true;

  const initialSlots = emptySlots();
  const store = createStore<RuntimeState>(() => ({
    status: Object.fromEntries(plugins.map((plugin) => [plugin.id, 'inactive' as const])),
    slots: initialSlots,
    regions: regionsOf(initialSlots),
    services: {},
    backendPlugins: null,
    focus: '',
    tab: 'center',
    drawerOpen: false,
    page: '',
    commands: {},
    theme: 'light',
    themePackage: 'eye-care',
    themeOverrides: '',
  }));

  function logError(pluginId: string, message: string, error?: unknown): void {
    log(`[界面插件 ${pluginId}] ${message}`, error);
  }

  function setStatus(pluginId: string, status: PluginStatus): void {
    store.setState((state) => ({ status: { ...state.status, [pluginId]: status } }));
  }

  /** 记到插件账上；释放过一次再调不再生效。 */
  function own(ledger: Set<Disposer>, dispose: Disposer): Disposer {
    let released = false;
    const release: Disposer = () => {
      if (released) {
        return;
      }
      released = true;
      ledger.delete(release);
      dispose();
    };
    ledger.add(release);
    return release;
  }

  function hostFor(plugin: UiPluginDefinition, ledger: Set<Disposer>): PluginHost {
    const pluginId = plugin.id;
    const alive = (): boolean => ledgers.get(pluginId) === ledger;
    /** 插件卸下后还想登记东西（比如异步回来晚了），不让它挂到账外。 */
    const register = (what: string, add: () => Disposer): Disposer => {
      if (!alive()) {
        logError(pluginId, `已经卸下，不再登记${what}`);
        return () => undefined;
      }
      return own(ledger, add());
    };
    const checkPrefix = (id: string, what: string): void => {
      if (!id.startsWith(`${pluginId}.`)) {
        throw new Error(`${what}编号要以「${pluginId}.」开头：${id}`);
      }
    };
    const allowedOps = new Set(plugin.dispatchCommands ?? []);
    return {
      pluginId,
      events: {
        on: (type, listener) => {
          if (plugin.backend === undefined || !type.startsWith(`${plugin.backend}/`)) {
            throw new Error(`只能收自己后端（${plugin.backend ?? '没有'}）的事件：${type}`);
          }
          return register('事件监听', () => {
            const entry = { pluginId, value: listener };
            const set = listeners.get(type) ?? new Set<Owned<(event: Dict) => void>>();
            set.add(entry);
            listeners.set(type, set);
            return () => {
              set.delete(entry);
            };
          });
        },
      },
      backend: {
        command: (payload) => {
          const channel =
            plugin.backend === undefined ? undefined : BACKEND_CHANNELS[plugin.backend];
          if (channel === undefined) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 没有后端命令通道`));
          }
          if (!alive()) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 已经卸下`));
          }
          return bridge[channel](payload);
        },
        putCanvasAsset: (payload) => {
          if (plugin.backend !== 'canvas' || bridge.canvasPutAsset === undefined) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 不能往画布放图片`));
          }
          if (!alive()) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 已经卸下`));
          }
          return bridge.canvasPutAsset(payload);
        },
        exportCanvasFiles: (payload) => {
          if (plugin.backend !== 'canvas' || bridge.canvasExportFiles === undefined) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 不能导出画布文件`));
          }
          if (!alive()) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 已经卸下`));
          }
          return bridge.canvasExportFiles(payload);
        },
      },
      dispatch: {
        command: (op, payload) => {
          if (!allowedOps.has(op)) {
            return Promise.reject(new Error(`插件 ${pluginId} 未声明命令：${op}`));
          }
          if (!alive()) {
            return Promise.reject(new Error(`界面插件 ${pluginId} 已经卸下`));
          }
          return dispatchCommand(op, payload);
        },
      },
      testing: {
        command: (op, payload) => {
          if (!allowedOps.has(op)) {
            return Promise.reject(new Error(`插件 ${pluginId} 未声明测试命令：${op}`));
          }
          if (options.testing === undefined) {
            return Promise.reject(new HostCommandUnavailableError());
          }
          return options.testing.command(op, payload);
        },
      },
      connection: {
        on: (listener) =>
          register('连接监听', () => {
            const entry = { pluginId, value: listener };
            connectionListeners.add(entry);
            return () => {
              connectionListeners.delete(entry);
            };
          }),
      },
      services: {
        provide: (ref, impl) => {
          checkPrefix(ref.id, '服务');
          if (serviceOwners.has(ref.id)) {
            throw new Error(`服务 ${ref.id} 已经有人提供了`);
          }
          const release = register('服务', () => {
            serviceOwners.set(ref.id, pluginId);
            store.setState((state) => ({ services: { ...state.services, [ref.id]: impl } }));
            return () => {
              serviceOwners.delete(ref.id);
              store.setState((state) => ({
                services: Object.fromEntries(
                  Object.entries(state.services).filter(([id]) => id !== ref.id),
                ),
              }));
              reconcile();
            };
          });
          reconcile();
          return release;
        },
        get: <T>(ref: { readonly id: string }) =>
          store.getState().services[ref.id] as T | undefined,
      },
      commands: {
        register: (id, command) => {
          checkPrefix(id, '命令');
          if (commandTable.has(id)) {
            throw new Error(`命令 ${id} 已经登记过了`);
          }
          return register('命令', () => {
            commandTable.set(id, { pluginId, value: command });
            publishCommands();
            return () => {
              commandTable.delete(id);
              publishCommands();
            };
          });
        },
        run: (id) => runCommand(id),
      },
      navigation: {
        request: (kind, params) => requestNavigation(kind, params),
        handle: (kind, handler) => {
          if (navHandlers.has(kind)) {
            throw new Error(`跳转 ${kind} 已经有插件接了`);
          }
          return register('跳转', () => {
            navHandlers.set(kind, { pluginId, value: handler as (params: unknown) => void });
            return () => {
              navHandlers.delete(kind);
            };
          });
        },
      },
      focus: {
        request: (target) => {
          if (alive()) {
            store.setState({ focus: target });
          }
        },
        done: (target) => {
          if (store.getState().focus === target) {
            store.setState({ focus: '' });
          }
        },
      },
      layout: {
        // 插件要哪一栏露出来，多半是要跳去对话看：先收起中栏的整页（插件页、设置、插件中心），
        // 再请自己管页的（记忆页）让位，跳过去才看得见。
        show: (region) => {
          if (alive()) {
            store.setState({ page: '' });
            if (typeof window !== 'undefined') window.dispatchEvent(new Event(PAGE_OPENING_EVENT));
          }
          show(region);
        },
        openPage: (pageId) => {
          const entry = store
            .getState()
            .slots['app.page'].find(
              (item) =>
                item.kind === 'active' &&
                item.pluginId === pluginId &&
                item.contribution.page?.id === pageId,
            );
          if (entry === undefined || !alive()) {
            return false;
          }
          store.setState({ page: entry.key });
          return true;
        },
      },
      log: { error: (message, error) => logError(pluginId, message, error) },
    };
  }

  /** 命令表的对外视图：只给显示用的字段，run 留在宿主里。 */
  function publishCommands(): void {
    const view: Record<string, CommandView> = {};
    for (const [id, entry] of commandTable) {
      view[id] = {
        id,
        pluginId: entry.pluginId,
        label: entry.value.label,
        keywords: entry.value.keywords ?? [],
        shortcut: entry.value.shortcut ?? '',
        sideShortcut: entry.value.sideShortcut,
      };
    }
    store.setState({ commands: view });
  }

  function runCommand(id: string): boolean {
    const command = commandTable.get(id);
    if (command === undefined) {
      return false;
    }
    try {
      command.value.run();
    } catch (error: unknown) {
      logError(command.pluginId, `命令 ${id} 出错`, error);
    }
    return true;
  }

  function requestNavigation(kind: NavKind, params: unknown): boolean {
    if (kind === 'settings') {
      const target = text(asDict(params)['targetId']);
      if (target === '') return false;
      window.dispatchEvent(new CustomEvent('feng-open-setting', { detail: { targetId: target } }));
      return true;
    }
    if (kind === 'usage') {
      // 用量浮层长在外壳的状态栏上，不归哪个插件：和去设置一样发窗口事件，由外壳接。
      window.dispatchEvent(new CustomEvent('feng-open-usage'));
      return true;
    }
    const handler = navHandlers.get(kind);
    if (handler === undefined) {
      return false;
    }
    try {
      handler.value(params);
    } catch (error: unknown) {
      logError(handler.pluginId, `跳转 ${kind} 出错`, error);
    }
    return true;
  }

  function release(pluginId: string): void {
    const ledger = ledgers.get(pluginId);
    ledgers.delete(pluginId);
    hosts.delete(pluginId);
    if (ledger === undefined) {
      return;
    }
    for (const dispose of [...ledger].reverse()) {
      try {
        dispose();
      } catch (error: unknown) {
        logError(pluginId, '卸下时释放出错', error);
      }
    }
    ledger.clear();
  }

  function activate(plugin: UiPluginDefinition): void {
    const ledger = new Set<Disposer>();
    const host = hostFor(plugin, ledger);
    ledgers.set(plugin.id, ledger);
    hosts.set(plugin.id, host);
    generations.set(plugin.id, (generations.get(plugin.id) ?? 0) + 1);
    // 先标成装上：启动里登记的服务会让依赖它的插件在下一遍跟着装。
    setStatus(plugin.id, 'active');
    try {
      const dispose = plugin.activate?.(host);
      if (typeof dispose === 'function') {
        own(ledger, dispose);
      }
    } catch (error: unknown) {
      release(plugin.id);
      setStatus(plugin.id, 'failed');
      logError(plugin.id, '启动失败', error);
    }
  }

  function wanted(plugin: UiPluginDefinition, state: RuntimeState): boolean {
    if (stopped) {
      return false;
    }
    const loaded = state.backendPlugins;
    // 还不知道基座装了什么时不要凭猜测启动后端插件：安全模式下会向未装载的业务插件发命令，
    // 基座只能回 PLUGIN_NOT_FOUND。等 /plugins 的第一份清单到了再按真实装载集合决定。
    const backendOn = plugin.backend === undefined || loaded?.has(plugin.backend) === true;
    return backendOn && (plugin.requires ?? []).every((ref) => ref.id in state.services);
  }

  /** 走一遍：该装的装、该卸的卸；返回这一遍动没动过。 */
  function pass(): boolean {
    let changed = false;
    for (const plugin of plugins) {
      const state = store.getState();
      const status = state.status[plugin.id] ?? 'inactive';
      const want = wanted(plugin, state);
      if (status === 'active' && !want) {
        release(plugin.id);
        setStatus(plugin.id, 'inactive');
        changed = true;
      } else if (status === 'failed' && !want) {
        setStatus(plugin.id, 'inactive');
        changed = true;
      } else if (status === 'inactive' && want) {
        activate(plugin);
        changed = true;
      }
    }
    return changed;
  }

  let reconciling = false;
  function reconcile(): void {
    if (reconciling) {
      return;
    }
    reconciling = true;
    try {
      // 走到一遍下来谁都没动为止；上限只防写错的依赖关系把这里转死。
      let rounds = plugins.length * 3 + 3;
      while (rounds > 0 && pass()) {
        rounds -= 1;
      }
    } finally {
      reconciling = false;
    }
    publish();
  }

  /** 按各插件的状态重排插槽和三栏的名字、件数。 */
  function publish(): void {
    const state = store.getState();
    const next = emptySlots();
    for (const plugin of plugins) {
      const status = state.status[plugin.id] ?? 'inactive';
      if (status === 'inactive') {
        continue;
      }
      const host = hosts.get(plugin.id);
      const generation = generations.get(plugin.id) ?? 0;
      plugin.contributes.forEach((contribution, index) => {
        const base = {
          key: `${plugin.id}:${index}:${generation}`,
          pluginId: plugin.id,
          title: plugin.title,
          contribution,
        };
        next[contribution.slot].push(
          status === 'active' && host !== undefined
            ? { kind: 'active', ...base, host }
            : { kind: 'failed', ...base },
        );
      });
    }
    for (const name of SLOT_NAMES) {
      next[name].sort(
        (left, right) => (left.contribution.order ?? 0) - (right.contribution.order ?? 0),
      );
    }
    store.setState({ slots: next, regions: regionsOf(next) });
  }

  function setBackendPlugins(ids: readonly string[]): void {
    const next = new Set(ids);
    const current = store.getState().backendPlugins;
    if (current?.size === next.size && [...next].every((id) => current.has(id))) {
      return;
    }
    store.setState({ backendPlugins: next });
    reconcile();
  }

  /** 插件一有变动就重取装着哪些；命令回包也会带来变动通知，所以名单真变了才装卸。 */
  function loadBackendPlugins(): void {
    getJson('/plugins')
      .then((entries) => {
        if (!stopped && Array.isArray(entries)) {
          setBackendPlugins(
            list(entries)
              .map((entry) => text(asDict(entry)['pluginId']))
              .filter((id) => id !== ''),
          );
        }
      })
      .catch(() => undefined);
  }

  function show(region: RegionId): void {
    store.setState({ tab: region, drawerOpen: region === 'right' });
  }

  function start(): Disposer {
    stopped = false;
    const offs = [
      bridge.onPluginEvent((event) => {
        const type = text(event['type']);
        for (const entry of [...(listeners.get(type) ?? [])]) {
          try {
            entry.value(event);
          } catch (error: unknown) {
            logError(entry.pluginId, `处理事件 ${type} 出错`, error);
          }
        }
      }),
      bridge.onHostConnectionChange((connected) => {
        for (const entry of [...connectionListeners]) {
          try {
            entry.value(connected);
          } catch (error: unknown) {
            logError(entry.pluginId, '处理连接变化出错', error);
          }
        }
      }),
      bridge.onHostPluginsChange(() => loadBackendPlugins()),
      bridge.onHostPluginHmr(() => loadBackendPlugins()),
    ];
    reconcile();
    loadBackendPlugins();
    return () => {
      stopped = true;
      for (const off of offs) {
        off();
      }
      reconcile();
    };
  }

  function held(pluginId: string): number {
    const mine = (entry: { readonly pluginId: string }): boolean => entry.pluginId === pluginId;
    let count = [...serviceOwners.values()].filter((owner) => owner === pluginId).length;
    for (const set of listeners.values()) {
      count += [...set].filter(mine).length;
    }
    count += [...connectionListeners].filter(mine).length;
    count += [...commandTable.values()].filter(mine).length;
    count += [...navHandlers.values()].filter(mine).length;
    return count;
  }

  return {
    bridge: options.bridge,
    store,
    start,
    retry: (pluginId) => {
      if (store.getState().status[pluginId] === 'failed') {
        setStatus(pluginId, 'inactive');
        reconcile();
      }
    },
    setTab: (region) => store.setState({ tab: region }),
    setDrawer: (open) => store.setState({ drawerOpen: open }),
    show,
    openPage: (pageKey) => store.setState({ page: pageKey }),
    setTheme: (theme, packageId = 'eye-care', overrides = '') =>
      store.setState({ theme, themePackage: packageId, themeOverrides: overrides }),
    runCommand,
    logError,
    held,
  };
}
