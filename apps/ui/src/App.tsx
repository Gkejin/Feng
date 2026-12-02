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
} from '@feng/contracts';
import { layoutForWidth, type LayoutMode } from './layout';
import { Regions, StatusBar, TitleBar, type SideShortcut } from './components/ShellParts';
import { SettingsPage } from './components/settings/SettingsPage';
import { modifiedSettingKeys } from './components/settings/settings-changes';
import { Dialog } from './host';
import { MemoryPage, parseMemoryHash, type MemoryPageTarget } from './components/memory/MemoryPage';
import { MemoryHomeChoiceDialog } from './components/memory/MemoryHomeChoice';
import { DialogCloseX } from './components/DialogCloseX';
import { useNewUserPluginNotice } from './components/settings/UserPlugins';
import { useUserTheme } from './components/settings/UserThemes';
import { Slot, usePages, useRuntime, useRuntimeState } from './host/react';
import { PluginPage } from './components/plugin-page/PluginPage';
import { openPreviewUrl, startPreview } from './components/preview/store';
import {
  CommandFailureBanner,
  type CommandFailureView,
} from './components/status/CommandFailureBanner';
import { CommandPalette, type PaletteItem } from './components/status/CommandPalette';
import { dispatchPaletteItems } from './components/status/dispatch-commands';
import { DispatchPauseNotice, useDispatchPause } from './components/status/DispatchPause';
import { RecoveryBanner } from './components/recovery/RecoveryBanner';
import { NoticeBar } from './components/status/NoticeBar';
import { useQuickAskShortcut } from './components/quick-ask/useQuickAskShortcut';
import { toRecoveryView } from './components/recovery/recovery-state';
import { UndoCenter } from './components/status/UndoCenter';
import { KnowledgeCenter } from './components/status/KnowledgeCenter';
import { ScheduleCenter } from './components/schedule/ScheduleCenter';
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
  const userPluginNotice = useNewUserPluginNotice();
  const shortcutNotice = useQuickAskShortcut();
  useUserTheme(settings?.values[THEME_CUSTOM_SETTING_KEY]);
  const previousStartMode = useRef<HostStatus['startMode'] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryTarget, setMemoryTarget] = useState<MemoryPageTarget | null>(null);
  const memoryReturn = useRef<{ hash: string; focus: HTMLElement | null }>({
    hash: '',
    focus: null,
  });
  const [undoOpen, setUndoOpen] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // 插件整页工作区（画布这类）开着哪一页：存贡献的 key，空串是都没开。
  const [pageKey, setPageKey] = useState('');
  const pages = usePages();
  const openPage = pages.find((page) => page.key === pageKey) ?? null;
  const [designPanel, setDesignPanel] = useState<DesignPanelSession | null>(null);
  const designFocusReturn = useRef<HTMLElement | null>(null);
  // 命令面板里的命令是记住的函数，读设置要读最新的一份，所以另存一份引用。
  const settingsValues = useRef<Readonly<Record<string, unknown>>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const dispatchPause = useDispatchPause();
  const paletteFocusReturn = useRef<HTMLElement | null>(null);
  const [deepLinkId, setDeepLinkId] = useState<string | null>(null);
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
  const topNotice =
    portable?.driveChange !== null && portable?.driveChange !== undefined
      ? `上次在 ${portable.driveChange.from}，这次在 ${portable.driveChange.to}`
      : portable?.startMenu === 'stale'
        ? '通知要放一个入口'
        : '';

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
          setSettingsError('设置读取失败，先用出厂设置显示');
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

  const openMemory = useCallback(
    (target: MemoryPageTarget | null = null): void => {
      if (!memoryOpen) {
        memoryReturn.current = {
          hash: window.location.hash,
          focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        };
      }
      setMemoryTarget(target);
      setMemoryOpen(true);
      const suffix =
        target === null
          ? '#/memory'
          : `#/memory/${target.kind}/${encodeURIComponent(target.value)}`;
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}${suffix}`,
      );
    },
    [memoryOpen],
  );

  // 左栏底四个入口：做的事和命令面板里打开这几张页的命令一样。
  const sideShortcuts = useMemo<readonly SideShortcut[]>(
    () => [
      {
        id: 'memory',
        label: '记忆管理',
        icon: 'brain',
        testId: 'open-memory-page',
        onOpen: () => openMemory(),
      },
      {
        id: 'knowledge',
        label: '资料库',
        icon: 'books',
        testId: 'open-knowledge-center',
        onOpen: () => setKnowledgeOpen(true),
      },
      {
        id: 'schedule',
        label: '定时任务',
        icon: 'clock',
        testId: 'open-schedule-center',
        onOpen: () => setScheduleOpen(true),
      },
      ...pages.map((page) => ({
        id: `page:${page.key}`,
        label: page.meta.label,
        icon: page.meta.icon,
        testId: `open-page-${page.pluginId}-${page.meta.id}`,
        onOpen: () => setPageKey(page.key),
      })),
      {
        id: 'settings',
        label: '设置',
        icon: 'settings',
        testId: 'open-settings-page',
        onOpen: () => setSettingsOpen(true),
      },
    ],
    [openMemory, pages],
  );

  const closeMemory = useCallback((): void => {
    setMemoryOpen(false);
    setMemoryTarget(null);
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}${memoryReturn.current.hash}`,
    );
    if (memoryReturn.current.focus !== null) {
      const focus = memoryReturn.current.focus;
      window.setTimeout(() => focus.focus(), 0);
    }
  }, []);

  useEffect(() => {
    const onDraft = (event: Event): void => {
      const detail = (event as CustomEvent<{ text?: unknown; label?: unknown }>).detail;
      if (typeof detail?.text !== 'string' || typeof detail?.label !== 'string') return;
      openMemory();
    };
    window.addEventListener('feng-memory-draft', onDraft);
    return () => window.removeEventListener('feng-memory-draft', onDraft);
  }, [openMemory]);

  // 边看边改：从设置页打开就先收起设置页，让出整个窗口；已经开着就接着这一次，不重记打开前的样子。
  const openDesignPanel = useCallback((fromSettings: boolean): void => {
    const values = settingsValues.current;
    // 设置还没读到时没有能改的，也没有能退回的样子。
    if (Object.keys(values).length === 0) return;
    if (fromSettings) {
      setSettingsOpen(false);
      setDeepLinkId(null);
      history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } else {
      designFocusReturn.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
  }, []);

  // 命令面板列的是宿主命令表加壳自己管的设置页；名字与菜单同名，键位真有才写。
  const commandTable = useRuntimeState((state) => state.commands);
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
      {
        id: 'shell.openMemory',
        label: '打开记忆管理',
        keywords: ['记忆', '规则', '群记忆', '成员记忆', '项目资料', '撤销'],
        run: () => openMemory(),
      },
      {
        id: 'shell.openUndoCenter',
        label: '打开撤回中心',
        keywords: ['撤回', '撤销', '恢复', '归档', '记忆'],
        run: () => setUndoOpen(true),
      },
      {
        id: 'shell.openKnowledge',
        label: '打开资料库',
        keywords: ['笔记', '知识库', '关联', '图片', '颜色', '风格', '搜索'],
        run: () => setKnowledgeOpen(true),
      },
      {
        id: 'shell.openSchedules',
        label: '打开定时任务',
        keywords: ['定时', '计划', '每天', '每周', '自动派活', 'cron'],
        run: () => setScheduleOpen(true),
      },
      ...pages.map((page) => ({
        id: `shell.openPage:${page.key}`,
        label: `打开${page.meta.label}`,
        keywords: page.meta.keywords ?? [],
        run: () => setPageKey(page.key),
      })),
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
  }, [commandTable, runtime, dispatchPause, openMemory, openDesignPanel, pages]);

  // Esc / 点外面关面板时把焦点还回打开前的地方；执行了命令就让命令自己落焦点。
  const closePalette = (restoreFocus: boolean): void => {
    setPaletteOpen(false);
    const target = paletteFocusReturn.current;
    paletteFocusReturn.current = null;
    if (restoreFocus && target !== null) {
      window.setTimeout(() => target.focus(), 0);
    }
  };

  const closeSettings = (): void => {
    setSettingsOpen(false);
    setDeepLinkId(null);
    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  };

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
    // 从命令面板打开时记下的是面板的输入框，面板已经收起，就不还了。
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
      if (event.key === 'Escape' && memoryOpen) {
        closeMemory();
      }
      if (event.key === 'Escape' && (undoOpen || knowledgeOpen || scheduleOpen)) {
        setUndoOpen(false);
        setKnowledgeOpen(false);
        setScheduleOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    drawerOpen,
    memoryOpen,
    undoOpen,
    knowledgeOpen,
    scheduleOpen,
    paletteOpen,
    settingsOpen,
    tab,
    runtime,
    closeMemory,
  ]);

  useEffect(() => {
    const syncHash = (): void => {
      const memory = parseMemoryHash(window.location.hash);
      if (memory !== undefined) {
        setMemoryTarget(memory);
        setMemoryOpen(true);
        return;
      }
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
      setDeepLinkId(targetId);
      setSettingsOpen(true);
    };
    window.addEventListener('feng-open-setting', openSetting);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('feng-open-setting', openSetting);
    };
  }, []);

  // 状态栏与设置页共用同一把尺：和出厂值不同才算「已改」，不是「本地存过」。
  const changedCount = modifiedSettingKeys(settings?.values ?? {}).size;
  const startupProblems = settings?.problems ?? [];
  const locateStartupProblem = (key: string): void => {
    setDeepLinkId(key);
    setSettingsOpen(true);
  };
  const recoveryView = toRecoveryView(host);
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
      <TitleBar notice={topNotice} onNotice={() => undefined} narrow={layout === 'narrow'} />
      {recoveryView !== null && (
        <RecoveryBanner
          key={recoveryView.kind}
          view={recoveryView}
          commandFailure={commandFailure}
          onRetry={retryCommand}
          onBackToNormal={() => setCommandFailure(null)}
        />
      )}
      {recoveryView === null && commandFailure !== null && (
        <CommandFailureBanner
          failure={commandFailure}
          onRetry={retryCommand}
          onOpenSettings={() => setSettingsOpen(true)}
          onDismiss={() => setCommandFailure(null)}
        />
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
      <Regions shortcuts={sideShortcuts} />
      {settingsError !== '' && (
        <div className="is-error" role="alert">
          {settingsError}
        </div>
      )}
      {startupProblems.length > 0 ? (
        <div className="app-settings-banner" role="alert">
          有 {startupProblems.length} 项设置没存上，已退回上次能用的值
          {startupProblems.map((problem) => (
            <button
              key={problem.key}
              type="button"
              className="link-btn"
              onClick={() => locateStartupProblem(problem.key)}
            >
              定位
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
          onOpenMemory={() => openMemory()}
          onOpenDesignPanel={() => openDesignPanel(true)}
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
      {memoryOpen ? (
        <MemoryPage
          bridge={{
            command: (payload) => window.fengApp.memoryCommand(payload),
            subscribe: (listener) => window.fengApp.onPluginEvent(listener),
            getSettings: () => window.fengApp.getSettings(),
            patchSettings: (values) => window.fengApp.patchSettings(values),
          }}
          target={memoryTarget}
          onNavigate={(target) => {
            setMemoryTarget(target);
            window.history.replaceState(
              null,
              '',
              `${window.location.pathname}${window.location.search}#/memory/${target.kind}/${encodeURIComponent(target.value)}`,
            );
          }}
          onBack={closeMemory}
        />
      ) : null}
      <Dialog.Root open={undoOpen} onOpenChange={setUndoOpen}>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">撤回中心</Dialog.Title>
          <DialogCloseX />
          <UndoCenter />
        </Dialog.Content>
      </Dialog.Root>
      <Dialog.Root open={knowledgeOpen} onOpenChange={setKnowledgeOpen}>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">资料库</Dialog.Title>
          <DialogCloseX />
          <KnowledgeCenter onNavigate={() => setKnowledgeOpen(false)} />
        </Dialog.Content>
      </Dialog.Root>
      <Dialog.Root open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide" aria-describedby={undefined}>
          <Dialog.Title className="dialog-title">定时任务</Dialog.Title>
          <DialogCloseX />
          <ScheduleCenter />
        </Dialog.Content>
      </Dialog.Root>
      <CommandPalette open={paletteOpen} items={paletteItems} onClose={closePalette} />
      <MemoryHomeChoiceDialog connected={host?.connected === true} />
      <Slot name="app.overlay" />
    </div>
  );
}
