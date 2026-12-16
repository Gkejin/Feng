import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_THEME_PACKAGE,
  THEME_CUSTOM_SETTING_KEY,
  type DaemonStatus,
  type HostStatus,
  type PortableStateView,
  type SettingsRestoreResult,
  type SettingsRestoreTarget,
  type SettingsView,
  SIDEBAR_PLUGIN_ORDER_SETTING_KEY,
} from '@feng/contracts';
import { layoutForWidth, type LayoutMode } from './layout';
import {
  Regions,
  StatusBar,
  TitleBar,
  type SideAlertSource,
  type SideShortcut,
  type SideShortcutGroups,
} from './components/ShellParts';
import { readPluginOrder, sortPluginEntries } from './components/sidebar-order';
import { SettingsPage } from './components/settings/SettingsPage';
import { settingTitleOf } from './components/SettingsForm';
import { modifiedSettingKeys } from './components/settings/settings-changes';
import { useNewUserPluginNotice } from './components/settings/UserPlugins';
import { useUserTheme } from './components/settings/UserThemes';
import { Slot, usePages, useRuntime, useRuntimeState } from './host/react';
import { PAGE_OPENING_EVENT } from './host/runtime';
import { PluginPage } from './components/plugin-page/PluginPage';
import { setConversationInView } from './host/kit/activity-store';
import { PluginCenterPage } from './components/plugin-center/PluginCenterPage';
import type { OpenedPlace } from './components/plugin-center/model';
import { openPreviewUrl, startPreview } from './components/preview/store';
import { currentOpener, handOffFocusReturn, type FocusReturn } from './components/preview/overlay';
import {
  CommandFailureBanner,
  type CommandFailureView,
} from './components/status/CommandFailureBanner';
import { CommandPalette, type PaletteItem } from './components/status/CommandPalette';
import { dispatchPaletteItems } from './components/status/dispatch-commands';
import { DispatchPauseNotice, useDispatchPause } from './components/status/DispatchPause';
import { OPEN_PLUGIN_CENTER_EVENT } from './components/status/NoPluginPanel';
import { RecoveryBanner } from './components/recovery/RecoveryBanner';
import { NoticeBar } from './components/status/NoticeBar';
import { InNoticeStack, NoticeFrame, NoticeStack } from './components/status/NoticeStack';
import { requestOpenUsage } from './components/status/UsageCard';
import { OPEN_FAILED_TEXT, useUndoResultNotice } from './components/status/useUndoResultNotice';
import { useQuickAskShortcut } from './components/quick-ask/useQuickAskShortcut';
import { useQuickMemoShortcut } from './components/quick-ask/useQuickMemoShortcut';
import { useRecoveryViews } from './components/recovery/recovery-state';
import {
  applyThemeOverrides,
  resolveAppearance,
  themeScope,
} from './components/settings/theme-settings';
import { DESIGN_PANEL_KEYS, DesignPanel } from './components/settings/DesignPanel';

/** 「边看边改」这一次：打开那一刻的外观三项，「取消改动」原样写回；从设置页打开的，关掉后回设置页。 */
interface DesignPanelSession {
  readonly before: Readonly<Record<string, unknown>>;
  readonly fromSettings: boolean;
}

const STATUS_TEXT: Record<DaemonStatus, string> = {
  running: '运行中',
  restarting: '重启中',
  stopped: '已停止',
};

async function apiRetry(api: Window['fengApp'], failure: CommandFailureView): Promise<void> {
  try {
    await api.controlPlugin(failure.action, failure.pluginId);
  } catch {
    // 再失败就留在原横幅上，等下一次重试；错误细节仍由桥带回来。
  }
}

type HostView = HostStatus;

function initialHostView(overrides: Partial<HostView> = {}): HostView {
  return {
    pid: 0,
    version: '加载中',
    connected: false,
    status: 'running',
    startMode: 'normal',
    skippedPlugins: [],
    startModeReason: '',
    lastGoodAt: '',
    startModeSwitch: null,
    startupFailure: null,
    storeRecovery: null,
    ...overrides,
  };
}

function applyTheme(modeValue: unknown, packageValue: unknown) {
  const appearance = resolveAppearance(
    modeValue,
    packageValue,
    window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  document.documentElement.dataset['theme'] = appearance.mode;
  document.documentElement.dataset['themePackage'] = appearance.packageId;
  return appearance;
}

/** 插件交来的「有问题」来源：形状对得上才认，对不上当没报。 */
function sideAlertOf(value: unknown): SideAlertSource | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const source = value as Partial<SideAlertSource>;
  return typeof source.getAlert === 'function' && typeof source.subscribe === 'function'
    ? (source as SideAlertSource)
    : undefined;
}

/**
 * 外壳自己的两张中栏页：和插件整页记在宿主运行时的同一处（state.page），一次只开一张；
 * 点左栏的对话（插件走 layout.show）就一起收起，左栏一直在，不靠「回到对话」返回。
 */
export const SETTINGS_PAGE = 'shell:settings';
export const PLUGIN_CENTER_PAGE = 'shell:plugin-center';

/** 插件中心「去看看」：左栏入口是命令的那几个插件，打开它们的命令。 */
const SIDE_OPEN_COMMANDS: Readonly<Record<string, string>> = {
  memory: 'memory.open',
  knowledge: 'knowledge.open',
  schedule: 'schedule.open',
};

export function App() {
  const [layout, setLayout] = useState<LayoutMode>(() =>
    layoutForWidth(document.documentElement.clientWidth),
  );
  const [textScale, setTextScale] = useState(1);
  const runtime = useRuntime();
  const drawerOpen = useRuntimeState((state) => state.drawerOpen);
  const tab = useRuntimeState((state) => state.tab);
  const [host, setHost] = useState<HostView | null>(null);
  const [portable, setPortable] = useState<PortableStateView | null>(null);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [settingsError, setSettingsError] = useState('');
  const [commandFailure, setCommandFailure] = useState<CommandFailureView | null>(null);
  const [justRecovered, setJustRecovered] = useState(false);
  const [driveNoticeSeen, setDriveNoticeSeen] = useState('');
  const userPluginNotice = useNewUserPluginNotice();
  const shortcutNotice = useQuickAskShortcut();
  const memoShortcutNotice = useQuickMemoShortcut();
  const undoNotice = useUndoResultNotice();
  useUserTheme(settings?.values[THEME_CUSTOM_SETTING_KEY]);
  const previousStartMode = useRef<HostStatus['startMode'] | null>(null);
  // 中栏开着哪一页：插件整页存贡献的 key，设置、插件中心存上面两个固定名，空串是在看对话。
  // 记在宿主运行时里：插件自己能开自己的页，跳去对话时宿主替它收起。
  const pageKey = useRuntimeState((state) => state.page);
  const setPageKey = runtime.openPage;
  const settingsOpen = pageKey === SETTINGS_PAGE;
  const pluginCenterOpen = pageKey === PLUGIN_CENTER_PAGE;
  // 开就换成这一页；关只在还开着这一页时才回对话，别的页已经换上来就不动。
  const setSettingsOpen = useCallback(
    (open: boolean): void => {
      if (open) runtime.openPage(SETTINGS_PAGE);
      else if (runtime.store.getState().page === SETTINGS_PAGE) runtime.openPage('');
    },
    [runtime],
  );
  const setPluginCenterOpen = useCallback(
    (open: boolean): void => {
      if (open) runtime.openPage(PLUGIN_CENTER_PAGE);
      else if (runtime.store.getState().page === PLUGIN_CENTER_PAGE) runtime.openPage('');
    },
    [runtime],
  );
  const pages = usePages();
  // 命令面板和左栏共用宿主命令表；写了 sideShortcut 的命令在左栏底也有入口。
  const commandTable = useRuntimeState((state) => state.commands);
  const openPage = pages.find((page) => page.key === pageKey) ?? null;
  const [designPanel, setDesignPanel] = useState<DesignPanelSession | null>(null);
  const designFocusReturn = useRef<FocusReturn | null>(null);
  // 命令面板里的命令是记住的函数，读设置要读最新的一份，所以另存一份引用。
  const settingsValues = useRef<Readonly<Record<string, unknown>>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const dispatchPause = useDispatchPause();
  const paletteFocusReturn = useRef<HTMLElement | null>(null);
  const [deepLinkId, setDeepLinkId] = useState<string | null>(null);
  // 打开设置并定位到某一项。同一项再点一次也要重新定位：先清掉、下一帧再写回，设置页的定位才会再跑。
  const goToSetting = useCallback(
    (key: string): void => {
      setDeepLinkId(null);
      window.requestAnimationFrame(() => setDeepLinkId(key));
      setSettingsOpen(true);
    },
    [setSettingsOpen],
  );
  const openPluginCenter = useCallback((): void => {
    setDeepLinkId(null);
    setPluginCenterOpen(true);
  }, [setPluginCenterOpen]);
  /** 插件中心「去看看」：左栏那类打开它的页，设置页那类打开设置滚到那一节，成员去「成员」。 */
  const goFromPluginCenter = useCallback(
    (place: OpenedPlace): void => {
      setPluginCenterOpen(false);
      if (place.kind === 'section') {
        goToSetting(place.settingKey);
        return;
      }
      if (place.kind === 'member') {
        goToSetting('section:成员');
        return;
      }
      const command = SIDE_OPEN_COMMANDS[place.pluginId];
      if (command !== undefined) {
        runtime.runCommand(command);
        return;
      }
      const page = pages.find((entry) => entry.pluginId === place.pluginId);
      if (page !== undefined) setPageKey(page.key);
    },
    [goToSetting, pages, runtime, setPageKey, setPluginCenterOpen],
  );
  const themeRef = useRef<{ mode: unknown; packageId: unknown; overrides?: unknown }>({
    mode: 'system',
    packageId: DEFAULT_THEME_PACKAGE,
  });

  useEffect(() => {
    const resize = (): void => {
      setLayout(layoutForWidth(document.documentElement.clientWidth, textScale));
    };
    window.addEventListener('resize', resize);
    resize();
    return () => window.removeEventListener('resize', resize);
  }, [textScale]);

  // S26 预览窗格：状态以主进程为准，这里只订上事件，换源换状态都由它推过来。
  useEffect(() => startPreview(), []);

  useEffect(() => {
    let active = true;
    void window.fengApp
      .getHostStatus()
      .then((status: HostStatus) => {
        if (active) setHost(status);
      })
      .catch(() => {
        if (active) {
          setHost(initialHostView({ version: '未取到', status: 'stopped' }));
        }
      });
    const offConnection = window.fengApp.onHostConnectionChange((connected) => {
      setHost((current) => ({ ...(current ?? initialHostView()), connected }));
    });
    const offStatus = window.fengApp.onDaemonStatusChange((status) => {
      setHost((current) => ({ ...(current ?? initialHostView()), status }));
    });
    const offStartMode = window.fengApp.onHostStartModeChange((status) => {
      if (active) setHost(status);
    });
    return () => {
      active = false;
      offConnection();
      offStatus();
      offStartMode();
    };
  }, []);

  useEffect(() => {
    const mode = host?.startMode ?? null;
    const previous = previousStartMode.current;
    previousStartMode.current = mode;
    if (mode !== 'normal' || (previous !== 'safe' && previous !== 'last-good')) return;
    setCommandFailure(null);
    setJustRecovered(true);
    const timer = window.setTimeout(() => setJustRecovered(false), 3000);
    return () => window.clearTimeout(timer);
  }, [host?.startMode]);

  // 设置页或插件整页一开，先请记忆页让位：它层级最高，不收起新开的页就落在它底下，看着点了没反应。
  // 从设置页里开记忆页时设置还开着、这里不再触发，记忆页照样盖在设置上，关了回到设置。
  useEffect(() => {
    if (pageKey !== '') window.dispatchEvent(new Event(PAGE_OPENING_EVENT));
  }, [pageKey]);

  // 通知「看过的自动清」只认对话真摆在眼前：设置页或插件整页盖着时不算看着。
  useEffect(() => {
    setConversationInView(!settingsOpen && pageKey === '');
  }, [settingsOpen, pageKey]);

  useEffect(() => {
    let active = true;
    void window.fengApp.getPortableState().then(
      (view) => {
        if (active) setPortable(view);
      },
      () => undefined,
    );
    const off = window.fengApp.onPortableState((view) => {
      if (active) setPortable(view);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const reconnectStorage = (): void => {
    void window.fengApp.reconnectStorage();
  };

  // 插件装卸的失败从命令回包里带码上来：这里统一收口成顶部横幅，成功就收起。
  useEffect(() => {
    return window.fengApp.onPluginCommandError((error) => {
      // message 和 cause 在壳里已经脱敏，横幅拿它们分类、出人话。
      setCommandFailure({
        code: error.code,
        message: error.message,
        cause: error.cause,
        action: error.action,
        pluginId: error.pluginId,
      });
    });
  }, []);

  const retryCommand = (failure: CommandFailureView): void => {
    void apiRetry(window.fengApp, failure);
  };
  const portableAction = (name: 'place' | 'remove' | 'claude' | 'codex'): void => {
    const action =
      name === 'place'
        ? () => window.fengApp.placeStartMenuShortcut()
        : name === 'remove'
          ? () => window.fengApp.removeStartMenuShortcut()
          : () => window.fengApp.openMemberLogin(name);
    void action();
  };
  // 停写的事只在横幅里说一次；顶栏中间照规格只报全局提示，不重复报断盘。
  // 换了位置只是告知，点一下收起；开始菜单入口过期要补，点了去设置里「什么时候提醒」那项补。
  const driveNotice =
    portable?.driveChange !== null && portable?.driveChange !== undefined
      ? `上次在 ${portable.driveChange.from}，这次在 ${portable.driveChange.to} · 知道了`
      : '';
  const showDrive = driveNotice !== '' && driveNotice !== driveNoticeSeen;
  const topNotice = showDrive
    ? driveNotice
    : portable?.startMenu === 'stale'
      ? '开始菜单入口过期了，系统通知可能弹不出来 · 去设置补上'
      : '';
  const onTopNotice = (): void => {
    if (showDrive) {
      setDriveNoticeSeen(driveNotice);
      return;
    }
    goToSetting('notify.mode');
  };

  // 主题包、明暗和「实时改设计」一起套：颜色覆盖按主题包和明暗分开存，跟随系统切深浅时也要重套。
  const applyAppearance = useCallback((): void => {
    const current = themeRef.current;
    const appearance = applyTheme(current.mode, current.packageId);
    applyThemeOverrides(document.documentElement, current.overrides, {
      scope: themeScope(appearance.packageId, appearance.mode),
      readToken: (name) => getComputedStyle(document.documentElement).getPropertyValue(name),
    });
    runtime.setTheme(
      appearance.mode,
      appearance.packageId,
      typeof current.overrides === 'string' ? current.overrides : '',
    );
  }, [runtime]);

  const receive = useCallback(
    (view: SettingsView): void => {
      setSettings(view);
      settingsValues.current = view.values;
      setSettingsError('');
      themeRef.current = {
        mode: view.values['theme'],
        packageId: view.values['theme.package'],
        overrides: view.values['theme.overrides'],
      };
      applyAppearance();
      const scale = view.values['reading.fontSize'];
      setTextScale(typeof scale === 'number' && scale > 0 ? scale / 100 : 1);
    },
    [applyAppearance],
  );

  // 三级恢复走现成的后端接口；返回值就是新视图，先推给界面再让表单重取，不等事件绕一圈。
  const restore = useCallback(
    async (target: SettingsRestoreTarget): Promise<SettingsRestoreResult> => {
      let result: SettingsRestoreResult;
      if ('from' in target) {
        result = await window.fengApp.restoreSettings(target.from);
      } else if (target.scope === 'key') {
        result = await window.fengApp.restoreSetting(target.key);
      } else if (target.scope === 'group') {
        result = await window.fengApp.restoreSettingsGroup(target.group);
      } else {
        result = await window.fengApp.restoreSettings();
      }
      receive(result.view);
      return result;
    },
    [receive],
  );

  useEffect(() => {
    let active = true;
    void window.fengApp
      .getSettings()
      .then((view) => {
        if (active) receive(view);
      })
      .catch(() => {
        if (active) {
          setSettingsError('没能读到设置，先按出厂设置显示。重启风再试');
          themeRef.current = { mode: 'system', packageId: DEFAULT_THEME_PACKAGE };
          applyAppearance();
        }
      });
    const off = window.fengApp.onSettingsChange((view) => {
      if (active) receive(view);
    });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = (): void => {
      if (themeRef.current.mode === 'system') applyAppearance();
    };
    media.addEventListener('change', onSystemChange);
    return () => {
      active = false;
      off();
      media.removeEventListener('change', onSystemChange);
    };
  }, [receive, applyAppearance]);

  // 左栏底入口分两组（插件中心规格 3.1）：上面插件组是开着的插件带来的入口，按 sidebar.pluginOrder 排；
  // 下面必备组钉在最下，依次是任务中心、插件中心、设置。做的事和命令面板里打开这几张页的命令一样。
  // 每次读设置都是新数组：拼成一串比内容，顺序没变就不重排。
  const pluginOrderKey = readPluginOrder(settings?.values[SIDEBAR_PLUGIN_ORDER_SETTING_KEY]).join(
    '\n',
  );
  // 插件组排了新顺序就写设置；设置拒收（值不合规）按写不上处理，左栏排回原样并报原因。
  const savePluginOrder = useCallback(async (next: readonly string[]): Promise<void> => {
    const result = await window.fengApp.patchSettings({ [SIDEBAR_PLUGIN_ORDER_SETTING_KEY]: next });
    const rejected = result.rejected.find((verdict) => !verdict.ok);
    if (rejected !== undefined) throw new Error(rejected.message);
  }, []);
  const services = useRuntimeState((state) => state.services);
  const sideShortcuts = useMemo<SideShortcutGroups>(() => {
    const entries: SideShortcut[] = [];
    // 记忆管理那条要记忆插件登记了命令才有：插件关着时命令表里没有它，这个入口也一起没有。
    if (commandTable['memory.open'] !== undefined) {
      entries.push({
        id: 'memory',
        label: '记忆管理',
        icon: 'brain',
        testId: 'open-memory-page',
        // 记忆页是记忆插件自己管的页：先收起中栏开着的页，一次只开一张。
        onOpen: () => {
          setPageKey('');
          runtime.runCommand('memory.open');
        },
      });
    }
    // 定时任务那条要定时插件登记了 schedule.open 才有：插件关着时命令表里没有它，入口也一起没有。
    if (commandTable['schedule.open'] !== undefined) {
      entries.push({
        id: 'schedule',
        label: '定时任务',
        icon: 'clock',
        testId: 'open-schedule-center',
        onOpen: () => runtime.runCommand('schedule.open'),
      });
    }
    for (const command of Object.values(commandTable)) {
      const side = command.sideShortcut;
      if (side === undefined) continue;
      entries.push({
        // 顺序里记插件编号（命令编号点号前那段），换了命令名也认得。
        id: command.id.split('.')[0] ?? command.id,
        label: side.sideLabel ?? command.label,
        icon: side.icon,
        testId: side.testId,
        onOpen: () => runtime.runCommand(command.id),
      });
    }
    for (const page of pages) {
      // 插件可以经服务「<插件编号>.side-alert」报自己有问题（比如 Gemini 连不上），入口右边出警示小点。
      const alert = sideAlertOf(services[`${page.pluginId}.side-alert`]);
      entries.push({
        ...(alert === undefined ? {} : { alert }),
        // 页的 key 带着装载次数，重开插件会变；顺序里记插件编号，一个插件多张页才带上页编号。
        id:
          page.meta.id === 'main'
            ? `page:${page.pluginId}`
            : `page:${page.pluginId}:${page.meta.id}`,
        label: page.meta.label,
        icon: page.meta.icon,
        testId: `open-page-${page.pluginId}-${page.meta.id}`,
        pageKey: page.key,
        current: page.key === pageKey,
        onOpen: () => {
          // 换成插件页：设置、插件中心和它记在同一处，一换就收起。
          setDeepLinkId(null);
          setPageKey(page.key);
        },
      });
    }
    const taskBoard = entries.find((entry) => entry.id === 'page:task-board');
    const essentials: SideShortcut[] = [
      ...(taskBoard === undefined ? [] : [taskBoard]),
      {
        id: 'plugin-center',
        label: '插件中心',
        icon: 'puzzle',
        testId: 'open-plugin-center',
        current: pageKey === PLUGIN_CENTER_PAGE,
        onOpen: () => openPluginCenter(),
      },
      {
        id: 'settings',
        label: '设置',
        icon: 'settings',
        testId: 'open-settings-page',
        current: pageKey === SETTINGS_PAGE,
        onOpen: () => setSettingsOpen(true),
      },
    ];
    const order = pluginOrderKey === '' ? [] : pluginOrderKey.split('\n');
    return {
      plugins: sortPluginEntries(entries, order),
      essentials,
      pluginOrder: order,
      saveOrder: savePluginOrder,
    };
  }, [
    commandTable,
    pages,
    pageKey,
    runtime,
    setPageKey,
    setSettingsOpen,
    openPluginCenter,
    pluginOrderKey,
    savePluginOrder,
    services,
  ]);

  // 边看边改：从设置页打开就先收起设置页，让出整个窗口；已经开着就接着这一次，不重记打开前的样子。
  const openDesignPanel = useCallback(
    (fromSettings: boolean): void => {
      const values = settingsValues.current;
      // 设置还没读到时没有能改的，也没有能退回的样子。
      if (Object.keys(values).length === 0) return;
      if (fromSettings) {
        setSettingsOpen(false);
        setDeepLinkId(null);
        history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      } else {
        // 从命令面板打开的，记的是面板交过来的「打开面板前的焦点」，不是已经收起的面板输入框。
        designFocusReturn.current = currentOpener();
      }
      setDesignPanel(
        (current) =>
          current ?? {
            before: Object.fromEntries(
              DESIGN_PANEL_KEYS.filter((key) => values[key] !== undefined).map((key) => [
                key,
                values[key],
              ]),
            ),
            fromSettings,
          },
      );
    },
    [setSettingsOpen],
  );

  // 命令面板列的是宿主命令表加壳自己管的设置页；名字与菜单同名，键位真有才写。
  const paletteItems = useMemo<readonly PaletteItem[]>(() => {
    const registered = Object.values(commandTable).map((command) => ({
      id: command.id,
      label: command.label,
      shortcut: command.shortcut,
      keywords: command.keywords,
      run: () => {
        runtime.runCommand(command.id);
      },
    }));
    return [
      ...registered,
      ...dispatchPaletteItems(dispatchPause),
      {
        id: 'shell.previewOpenAddress',
        label: '在预览里打开本机地址',
        keywords: ['预览', '本机应用', '本机地址', '地址', 'localhost', '127.0.0.1'],
        run: () => undefined,
        prompt: {
          placeholder: 'http://localhost:3000',
          submit: (value) => openPreviewUrl(value),
        },
      },
      // 插件自己登记了同名的「打开…」命令（资料库要给设置搜索、插件中心用）就不再列一条重名的。
      ...pages
        .filter((page) => !registered.some((item) => item.label === `打开${page.meta.label}`))
        .map((page) => ({
          id: `shell.openPage:${page.key}`,
          label: `打开${page.meta.label}`,
          keywords: page.meta.keywords ?? [],
          run: () => {
            setDeepLinkId(null);
            setPageKey(page.key);
          },
        })),
      {
        id: 'shell.openPluginCenter',
        label: '打开插件中心',
        keywords: ['插件', '插件开关', '打开插件', '关掉插件', '功能开关'],
        run: () => openPluginCenter(),
      },
      {
        id: 'shell.openSettings',
        label: '打开设置',
        shortcut: 'Ctrl+,',
        keywords: ['首选项', '偏好', '设置页'],
        run: () => setSettingsOpen(true),
      },
      {
        id: 'shell.openDesignPanel',
        label: '边看边改界面设计',
        keywords: ['外观', '主题', '颜色', '字号', '间距', '圆角', '实时改设计'],
        run: () => openDesignPanel(false),
      },
    ];
  }, [
    commandTable,
    runtime,
    dispatchPause,
    openDesignPanel,
    openPluginCenter,
    pages,
    setPageKey,
    setSettingsOpen,
  ]);

  // Esc / 点外面关面板时把焦点还回打开前的地方；执行了命令就让命令自己落焦点。
  const closePalette = (restoreFocus: boolean): void => {
    setPaletteOpen(false);
    const target = paletteFocusReturn.current;
    paletteFocusReturn.current = null;
    if (restoreFocus) {
      if (target !== null) window.setTimeout(() => target.focus(), 0);
      return;
    }
    // 执行了命令：命令要是开了对话框或设置页（撤回中心之类），打开面板前的焦点就当它的打开者，关上时还回这里。
    handOffFocusReturn(target);
  };

  const closeSettings = useCallback((): void => {
    setSettingsOpen(false);
    setDeepLinkId(null);
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, [setSettingsOpen]);

  // 关面板：取消就把打开前的样子写回去；从设置页来的回到设置页那一项，别处来的把焦点还回去。
  const closeDesignPanel = (cancel: boolean): void => {
    const session = designPanel;
    if (session === null) return;
    if (cancel) void window.fengApp.patchSettings(session.before);
    setDesignPanel(null);
    if (session.fromSettings) {
      setDeepLinkId('theme.overrides');
      setSettingsOpen(true);
      return;
    }
    // 记下的打开者已经卸下（比如那一条对话关了）就不还了。
    const target = designFocusReturn.current;
    designFocusReturn.current = null;
    if (target?.isConnected === true) window.setTimeout(() => target.focus(), 0);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey) {
        if (event.key === ',') {
          // Ctrl+, 打开设置（与命令面板同址登记）。
          event.preventDefault();
          setSettingsOpen(true);
          return;
        }
        if (event.key.toLowerCase() === 'f') {
          // Ctrl+F 聚焦设置里的搜索；设置没开就先打开。
          event.preventDefault();
          setSettingsOpen(true);
          window.requestAnimationFrame(() => {
            document.querySelector<HTMLInputElement>('[data-testid="settings-search"]')?.focus();
          });
          return;
        }
        if (event.key.toLowerCase() === 'k') {
          // Ctrl+K 全局开命令面板；设置页不占、不拦。
          event.preventDefault();
          paletteFocusReturn.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setPaletteOpen(true);
          return;
        }
      }
      if (event.key === 'Escape' && (event.defaultPrevented || paletteOpen)) {
        // 一次 Esc 只收最上面一层：弹层、命令面板、改名框、看大图收自己时都会 preventDefault，这里认这个标记。
        // 只看 paletteOpen 不够：面板收起后状态当场刷新，这次按键冒泡到 window 时这里已读到新值。
        return;
      }
      if (event.key === 'Escape' && (drawerOpen || tab !== 'center')) {
        runtime.show('center');
      }
      if (event.key === 'Escape' && settingsOpen) {
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, paletteOpen, settingsOpen, tab, runtime, closeSettings, setSettingsOpen]);

  useEffect(() => {
    // 记忆页的 #/memory/… 由记忆插件自己认；这里只管设置页的深链。
    const syncHash = (): void => {
      const matched = /^#\/settings\/(.+)$/.exec(window.location.hash);
      if (matched === null) return;
      setDeepLinkId(decodeURIComponent(matched[1] ?? ''));
      setSettingsOpen(true);
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    const openSetting = (event: Event): void => {
      const detail = (event as CustomEvent<{ targetId?: unknown }>).detail;
      const targetId = detail?.targetId;
      if (typeof targetId !== 'string' || targetId === '') return;
      goToSetting(targetId);
    };
    window.addEventListener('feng-open-setting', openSetting);
    // 插件要打开「用量」浮层（时间线额度用完那行的「看用量」）：记一个待开请求，状态栏的「用量」按钮接走。
    const openUsage = (): void => requestOpenUsage();
    window.addEventListener('feng-open-usage', openUsage);
    // 「这次没打开插件」卡上的「打开插件中心」。
    window.addEventListener(OPEN_PLUGIN_CENTER_EVENT, openPluginCenter);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('feng-open-setting', openSetting);
      window.removeEventListener('feng-open-usage', openUsage);
      window.removeEventListener(OPEN_PLUGIN_CENTER_EVENT, openPluginCenter);
    };
  }, [goToSetting, openPluginCenter, setSettingsOpen]);

  // 状态栏与设置页共用同一把尺：和出厂值不同才算「已改」，不是「本地存过」。
  const changedCount = modifiedSettingKeys(settings?.values ?? {}).size;
  const startupProblems = settings?.problems ?? [];
  const locateStartupProblem = goToSetting;
  const recoveryViews = useRecoveryViews(host);
  const securityOff = settings?.values['security.mode'] === 'off';
  const reenableSecurity = (): void => {
    void window.fengApp.patchSettings({ 'security.mode': 'on' });
  };

  return (
    <div
      className="app"
      data-layout={layout}
      data-drawer={drawerOpen ? 'open' : 'closed'}
      data-tab={tab}
    >
      <TitleBar notice={topNotice} onNotice={onTopNotice} narrow={layout === 'narrow'} />
      {/* 备份恢复和退档各一条：同一次启动两件都发生时两条都出，安全模式的「回到正常启动」不被吞掉 */}
      {recoveryViews.map((view) => (
        <RecoveryBanner
          key={view.kind}
          view={view}
          commandFailure={commandFailure}
          onRetry={retryCommand}
          onBackToNormal={() => setCommandFailure(null)}
        />
      ))}
      {recoveryViews.length === 0 && commandFailure !== null && (
        // 命令失败那条也是提示条的样子，和别的提示条进同一个栈排开，不互相盖住。
        <InNoticeStack>
          <CommandFailureBanner
            failure={commandFailure}
            onRetry={retryCommand}
            onOpenSettings={() => setSettingsOpen(true)}
            onDismiss={() => setCommandFailure(null)}
          />
        </InNoticeStack>
      )}
      {justRecovered && (
        <NoticeBar className="app-recovered-notice" text="已回到正常启动" role="status" />
      )}
      {userPluginNotice.text !== '' && (
        <NoticeBar
          className="app-user-plugin-notice"
          text={userPluginNotice.text}
          role="status"
          onClose={userPluginNotice.dismiss}
        />
      )}
      {shortcutNotice.notice !== '' && (
        <NoticeBar
          className="app-shortcut-notice"
          text={shortcutNotice.notice}
          role="status"
          onClose={shortcutNotice.dismiss}
        />
      )}
      {memoShortcutNotice.notice !== '' && (
        <NoticeBar
          className="app-shortcut-notice"
          text={memoShortcutNotice.notice}
          role="status"
          onClose={memoShortcutNotice.dismiss}
        />
      )}
      {undoNotice.view !== null && (
        // 撤回结果：撤回中心关着时才出；「看撤回中心」带上那一条的编号，打开后摆到眼前。
        <NoticeFrame
          className={[
            'app-notice',
            'app-undo-notice',
            undoNotice.view.tone === 'danger' ? 'is-danger' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          role={undoNotice.view.role}
        >
          <span className="app-notice-text">{undoNotice.view.text}</span>
          {undoNotice.view.text === OPEN_FAILED_TEXT ? null : (
            <button type="button" className="link-btn" onClick={() => undoNotice.openCenter()}>
              看撤回中心
            </button>
          )}
          <button type="button" className="link-btn app-notice-close" onClick={undoNotice.dismiss}>
            关上
          </button>
        </NoticeFrame>
      )}
      <Regions shortcuts={sideShortcuts} />
      {settingsError !== '' && (
        <div className="is-error" role="alert">
          {settingsError}
        </div>
      )}
      {startupProblems.length > 0 ? (
        <div className="app-settings-banner" role="alert">
          有 {startupProblems.length} 项设置读出来不对，已退回上次能用的值
          {/* 按钮写设置项的名字，和设置页里那条横幅一样，好几项时分得清哪个对哪项。 */}
          {startupProblems.map((problem) => (
            <button
              key={problem.key}
              type="button"
              className="link-btn"
              onClick={() => locateStartupProblem(problem.key)}
            >
              {settingTitleOf(problem.key)}
            </button>
          ))}
        </div>
      ) : null}
      {portable?.storageFault !== null && portable?.storageFault !== undefined ? (
        <div className="app-storage-banner" role="alert">
          移动硬盘断开了：先停下了写入，看得到的内容都还在。
          <button type="button" className="link-btn" onClick={reconnectStorage}>
            重新连上
          </button>
        </div>
      ) : null}
      {securityOff ? (
        <div className="app-security-banner" role="status">
          危险动作现在不拦了，删文件、改系统都会直接做
          <button type="button" className="link-btn" onClick={reenableSecurity}>
            重新打开
          </button>
        </div>
      ) : null}
      <DispatchPauseNotice
        notice={dispatchPause.notice}
        failure={dispatchPause.failure}
        stoppedMembers={dispatchPause.readOnlyStoppedMembers}
        onClose={dispatchPause.dismissNotice}
      />
      <StatusBar
        connection={host?.connected === true ? '已连接' : '未连接'}
        version={host?.version ?? '加载中'}
        status={host === null ? '加载中' : STATUS_TEXT[host.status]}
        changedCount={changedCount}

        compact={textScale > 1.25}
        dispatchPause={dispatchPause}
      />
      {settingsOpen && (
        <SettingsPage
          values={settings?.values ?? {}}
          deepLinkId={deepLinkId}
          onClose={closeSettings}
          onChange={(next) => {
            void window.fengApp.patchSettings(next);
          }}
          onRestore={restore}
          onRestart={() => window.fengApp.restartBase()}
          securityOff={securityOff}
          onSecurityReenable={reenableSecurity}
          startupProblems={startupProblems}
          onOpenDesignPanel={() => openDesignPanel(true)}
          onOpenPluginCenter={openPluginCenter}
          startMenuPresent={portable?.startMenu === 'present'}
          onToggleShortcut={() =>
            portableAction(portable?.startMenu === 'present' ? 'remove' : 'place')
          }
          onOpenLogin={(member) => portableAction(member)}
          version={host?.version ?? '加载中'}
        />
      )}
      {designPanel === null || settings === null ? null : (
        <DesignPanel
          values={settings.values}
          onChange={(next) => {
            void window.fengApp.patchSettings(next);
          }}
          onDone={() => closeDesignPanel(false)}
          onCancel={() => closeDesignPanel(true)}
        />
      )}
      {openPage === null ? null : <PluginPage page={openPage} onBack={() => setPageKey('')} />}
      {!pluginCenterOpen ? null : (
        <PluginCenterPage
          values={settings?.values ?? {}}
          onBack={() => setPluginCenterOpen(false)}
          onGoTo={goFromPluginCenter}
        />
      )}
      <CommandPalette open={paletteOpen} items={paletteItems} onClose={closePalette} />
      <Slot name="app.overlay" />
      {/* 窗口里所有提示条都经门户排进这一个栈，同时出几条时往上依次排开 */}
      <NoticeStack />
    </div>
  );
}
