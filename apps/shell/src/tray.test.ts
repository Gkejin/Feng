import { readFileSync } from 'node:fs';
import type { Tray } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createShellQuitter,
  createTrayActivityTracker,
  refreshTray,
  trayBusyText,
  trayReplyText,
  trayTooltip,
  type TrayActivity,
  handleWindowClose,
  notifyTrayHideOnce,
  quitScopeOf,
  setTrayMode,
  SHELL_QUIT_WATCHDOG_MS,
  TRAY_HIDE_NOTICE_MESSAGE,
  TRAY_HIDE_NOTICE_SETTING_KEY,
  type TrayHandlers,
} from './tray';

vi.mock('electron', () => ({
  app: { exit: vi.fn() },
  // 把模板原样交回：单测看的是菜单里出现了哪几项，不需要真的 Menu 对象。
  Menu: { buildFromTemplate: (template: unknown) => template },
  nativeImage: {},
  Tray: class {},
}));

interface TestMenuItem {
  label?: string;
  type?: string;
  enabled?: boolean;
  accelerator?: string;
  registerAccelerator?: boolean;
  click?: () => void;
}

const idle: TrayActivity = {
  connected: true,
  paused: false,
  runningTasks: 0,
  replyingChats: 0,
  newReplies: 0,
  waitingYou: 0,
};

const makeHandlers = (): TrayHandlers => ({
  onShow: vi.fn(),
  onCloseWindow: vi.fn(),
  onQuit: vi.fn(),
  onStartWith: vi.fn(),
});

describe('托盘菜单', () => {
  it('什么入口都没给时只有打开风和两项退出，退出的字写清后台停不停', () => {
    const menu = buildTrayMenuTemplate(makeHandlers()) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
  });

  it('给了随手记入口就在打开风下面多一项随手记，点了呼出速记框', () => {
    const onQuickMemo = vi.fn();
    const menu = buildTrayMenuTemplate({ ...makeHandlers(), onQuickMemo }) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      '随手记',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
    menu[1]!.click?.();
    expect(onQuickMemo).toHaveBeenCalledTimes(1);
  });

  it('随手记插件关着：那一项置灰、写明插件没开，点不动', () => {
    const onQuickMemo = vi.fn();
    const menu = buildTrayMenuTemplate({
      ...makeHandlers(),
      onQuickMemo,
      quickMemoEnabled: false,
    }) as TestMenuItem[];
    expect(menu[1]).toMatchObject({ label: '随手记（插件没开）', enabled: false });
    expect(menu[1]!.click).toBeUndefined();
  });

  it.each(['last-good', 'safe'] as const)('处在 %s 档时多一项回到正常启动', (mode) => {
    const handlers = { ...makeHandlers(), currentMode: mode };
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      '回到正常启动',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
    menu[1]!.click?.();
    expect(handlers.onStartWith).toHaveBeenCalledWith('normal');
  });

  it('启动档变了按新档重建菜单：安全档有回到正常启动，换回正常档后这项没了', () => {
    const handlers: TrayHandlers = { ...makeHandlers(), currentMode: 'safe' };
    const setContextMenu = vi.fn();
    const tray = { setContextMenu } as unknown as Tray;
    const labelsOf = (menu: TestMenuItem[]): (string | undefined)[] =>
      menu.map((item) => item.label ?? item.type);
    // 建托盘那一刻是安全档，菜单里带着「回到正常启动」。
    expect(labelsOf(buildTrayMenuTemplate(handlers) as TestMenuItem[])).toContain('回到正常启动');

    setTrayMode(tray, handlers, 'normal');
    expect(setContextMenu).toHaveBeenCalledTimes(1);
    const menu = setContextMenu.mock.calls[0]![0] as TestMenuItem[];
    expect(labelsOf(menu)).toEqual([
      '打开风',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
    // 重建后回调还是原来那几个，点「打开风」照样开窗口。
    menu[0]!.click?.();
    expect(handlers.onShow).toHaveBeenCalledTimes(1);
  });

  it('降到上次可用档或安全档时重建出回到正常启动，点它按正常档换档', () => {
    const setContextMenu = vi.fn();
    const tray = { setContextMenu } as unknown as Tray;
    const handlers: TrayHandlers = { ...makeHandlers(), currentMode: 'normal' };
    setTrayMode(tray, handlers, 'last-good');
    const menu = setContextMenu.mock.calls[0]![0] as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '打开风',
      '回到正常启动',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
    menu[1]!.click?.();
    expect(handlers.onStartWith).toHaveBeenCalledWith('normal');
  });

  it('打开、关闭窗口、退出风各接各的回调', () => {
    const handlers = makeHandlers();
    const menu = buildTrayMenuTemplate(handlers) as TestMenuItem[];
    menu[0]!.click?.();
    menu[2]!.click?.();
    menu[3]!.click?.();
    expect(handlers.onShow).toHaveBeenCalledTimes(1);
    expect(handlers.onCloseWindow).toHaveBeenCalledTimes(1);
    expect(handlers.onQuit).toHaveBeenCalledTimes(1);
  });
});

describe('托盘上的状态和常用入口', () => {
  it('在不在忙：闲着、几件任务在跑、几个对话在回话、全部暂停、后台没连上各一句', () => {
    expect(trayBusyText(idle)).toBe('风闲着');
    expect(trayBusyText({ ...idle, runningTasks: 2 })).toBe('正在干活：2 件任务在跑');
    expect(trayBusyText({ ...idle, runningTasks: 1, replyingChats: 3 })).toBe(
      '正在干活：1 件任务在跑，3 个对话在回话',
    );
    expect(trayBusyText({ ...idle, paused: true })).toBe('已全部暂停');
    expect(trayBusyText({ ...idle, paused: true, runningTasks: 1 })).toBe(
      '已全部暂停，还有 1 件任务在跑',
    );
    expect(trayBusyText({ ...idle, connected: false, runningTasks: 4 })).toBe('后台没连上');
  });

  it('有没有新回复：没有就是空，有就写几个对话、几处等你回话；没连上不写', () => {
    expect(trayReplyText(idle)).toBe('');
    expect(trayReplyText({ ...idle, newReplies: 2, waitingYou: 1 })).toBe(
      '2 个对话有新回复，1 处等你回话',
    );
    expect(trayReplyText({ ...idle, connected: false, newReplies: 2 })).toBe('');
  });

  it('悬停字：还没收到后台消息只写风，收到后把两句接在后面', () => {
    expect(trayTooltip(undefined)).toBe('风');
    expect(trayTooltip(idle)).toBe('风 · 风闲着');
    expect(trayTooltip({ ...idle, runningTasks: 1, newReplies: 1 })).toBe(
      '风 · 正在干活：1 件任务在跑 · 1 个对话有新回复',
    );
  });

  it('全给齐时菜单顺序：两行状态（点不动）、打开风、新对话、随手记带键、全部暂停、两项退出', () => {
    const onNewChat = vi.fn();
    const onPauseAll = vi.fn();
    const onQuickMemo = vi.fn();
    const menu = buildTrayMenuTemplate({
      ...makeHandlers(),
      onNewChat,
      onQuickMemo,
      quickMemoAccelerator: 'Alt+Shift+N',
      onPauseAll,
      onResumeAll: vi.fn(),
      activity: { ...idle, runningTasks: 1, newReplies: 2 },
    }) as TestMenuItem[];
    expect(menu.map((item) => item.label ?? item.type)).toEqual([
      '正在干活：1 件任务在跑',
      '2 个对话有新回复',
      'separator',
      '打开风',
      '新对话',
      '随手记',
      '全部暂停',
      'separator',
      '关闭窗口（后台继续干活）',
      '彻底退出（后台一起停）',
    ]);
    expect(menu[0]!.enabled).toBe(false);
    expect(menu[1]!.enabled).toBe(false);
    // 键只写在旁边当提示，不让菜单再去占一遍全局键。
    expect(menu[5]).toMatchObject({ accelerator: 'Alt+Shift+N', registerAccelerator: false });
    menu[4]!.click?.();
    menu[6]!.click?.();
    expect(onNewChat).toHaveBeenCalledTimes(1);
    expect(onPauseAll).toHaveBeenCalledTimes(1);
  });

  it('群聊插件关着：不出新对话（开不了）', () => {
    const menu = buildTrayMenuTemplate({
      ...makeHandlers(),
      onNewChat: vi.fn(),
      newChatEnabled: false,
    }) as TestMenuItem[];
    expect(menu.map((item) => item.label)).not.toContain('新对话');
  });

  it('随手记快捷键关了或没设：菜单项旁边不写键', () => {
    const menu = buildTrayMenuTemplate({
      ...makeHandlers(),
      onQuickMemo: vi.fn(),
      quickMemoAccelerator: '',
    }) as TestMenuItem[];
    expect(menu[1]!.accelerator).toBeUndefined();
  });

  it('已全部暂停时那一项换成全部继续；后台没连上时点不动', () => {
    const onResumeAll = vi.fn();
    const handlers = { ...makeHandlers(), onPauseAll: vi.fn(), onResumeAll };
    const paused = buildTrayMenuTemplate({
      ...handlers,
      activity: { ...idle, paused: true },
    }) as TestMenuItem[];
    const resume = paused.find((item) => item.label === '全部继续')!;
    expect(resume.enabled).toBe(true);
    resume.click?.();
    expect(onResumeAll).toHaveBeenCalledTimes(1);
    const offline = buildTrayMenuTemplate({
      ...handlers,
      activity: { ...idle, connected: false },
    }) as TestMenuItem[];
    expect(offline.find((item) => item.label === '全部暂停')!.enabled).toBe(false);
  });

  it('refreshTray 按最新样子重建菜单并换悬停字', () => {
    const setContextMenu = vi.fn();
    const setToolTip = vi.fn();
    const tray = { setContextMenu, setToolTip } as unknown as Tray;
    refreshTray(tray, { ...makeHandlers(), activity: { ...idle, waitingYou: 1 } });
    expect(setToolTip).toHaveBeenCalledWith('风 · 风闲着 · 1 处等你回话');
    const menu = setContextMenu.mock.calls[0]![0] as TestMenuItem[];
    expect(menu[1]!.label).toBe('1 处等你回话');
  });
});

describe('托盘攒状态', () => {
  it('没连上之前是没连上；连上后派活任务只数没收尾的会话', () => {
    const tracker = createTrayActivityTracker();
    expect(tracker.snapshot().connected).toBe(false);
    expect(tracker.setConnected(true)).toBe(true);
    expect(
      tracker.acceptDispatchState({
        paused: false,
        runningSessions: [
          { sessionId: 'a', status: 'running' },
          { sessionId: 'b', status: 'closed' },
          { sessionId: 'c' },
        ],
      }),
    ).toBe(true);
    expect(tracker.snapshot()).toMatchObject({ connected: true, runningTasks: 2, paused: false });
    // 同样的状态再来一遍不算变，外壳就不重建菜单。
    expect(
      tracker.acceptDispatchState({
        paused: false,
        runningSessions: [{ sessionId: 'a' }, { sessionId: 'c' }],
      }),
    ).toBe(false);
  });

  it('对话在回话：有成员在回就算一个，回完、删掉、群聊插件关了都不再算', () => {
    const tracker = createTrayActivityTracker();
    tracker.acceptChatRunning('s1', ['m1', 'm2']);
    tracker.acceptChatRunning('s2', ['m1']);
    expect(tracker.snapshot().replyingChats).toBe(2);
    tracker.acceptChatRunning('s1', []);
    expect(tracker.snapshot().replyingChats).toBe(1);
    tracker.acceptChatRunning('s1', ['m1']);
    tracker.forgetChats('s2');
    expect(tracker.snapshot().replyingChats).toBe(1);
    tracker.forgetChats();
    expect(tracker.snapshot().replyingChats).toBe(0);
  });

  it('新回复和等你回话：只记人没在看时来的，同一处只算一次，回到主窗口清零', () => {
    const tracker = createTrayActivityTracker();
    tracker.setConnected(true);
    tracker.acceptAttention({ sessionId: 's1', memberId: 'm1', reason: 'completed' }, true);
    expect(tracker.snapshot().newReplies).toBe(0);
    tracker.acceptAttention({ sessionId: 's1', memberId: 'm1', reason: 'completed' }, false);
    tracker.acceptAttention({ sessionId: 's1', memberId: 'm2', reason: 'completed' }, false);
    tracker.acceptAttention(
      { sessionId: 'x', conversationId: 's2', memberId: 'm1', reason: 'waiting_answer' },
      false,
    );
    tracker.acceptAttention(
      { sessionId: 'x', conversationId: 's2', memberId: 'm1', reason: 'waiting_answer' },
      false,
    );
    // 同一个对话两个成员回完算一个对话有新回复；同一处等你回话只算一处。
    expect(tracker.snapshot()).toMatchObject({ newReplies: 1, waitingYou: 1 });
    // 被停下的不算等你；等你那处后来回完了，就从等你挪到新回复。
    tracker.acceptAttention(
      { sessionId: 'x', conversationId: 's2', memberId: 'm1', reason: 'completed' },
      false,
    );
    expect(tracker.snapshot()).toMatchObject({ newReplies: 2, waitingYou: 0 });
    tracker.acceptAttention({ sessionId: 's3', memberId: 'm1', reason: 'aborted' }, false);
    expect(tracker.snapshot()).toMatchObject({ newReplies: 2, waitingYou: 0 });
    expect(tracker.markSeen()).toBe(true);
    expect(tracker.snapshot()).toMatchObject({ newReplies: 0, waitingYou: 0 });
  });

  it('后台断了：在跑的数清零，重连后按新事件重新数', () => {
    const tracker = createTrayActivityTracker();
    tracker.setConnected(true);
    tracker.acceptDispatchState({ paused: true, runningSessions: [{ sessionId: 'a' }] });
    tracker.acceptChatRunning('s1', ['m1']);
    tracker.setConnected(false);
    expect(tracker.snapshot()).toMatchObject({
      connected: false,
      paused: false,
      runningTasks: 0,
      replyingChats: 0,
    });
  });

  it('派活插件关了：任务数和暂停都清掉', () => {
    const tracker = createTrayActivityTracker();
    tracker.acceptDispatchState({ paused: true, runningSessions: [{ sessionId: 'a' }] });
    tracker.forgetDispatch();
    expect(tracker.snapshot()).toMatchObject({ paused: false, runningTasks: 0 });
  });
});

/** 每一步都记进 calls，用来查先后：基座收手必须在关停之前。 */
const makeQuitter = (prepare: () => Promise<unknown> = () => Promise.resolve(undefined)) => {
  const calls: string[] = [];
  const prepareBaseShutdown = vi.fn(() => {
    calls.push('prepare');
    return prepare();
  });
  const stopBase = vi.fn(() => {
    calls.push('基座停');
  });
  const shutdownShell = vi.fn(() => {
    calls.push('关界面');
  });
  const quit = createShellQuitter({ prepareBaseShutdown, stopBase, shutdownShell });
  return { quit, calls, prepareBaseShutdown, stopBase, shutdownShell };
};

describe('托盘两项各退到哪一层', () => {
  it('点第一项只关界面：不喊基座收手，也不停基座', () => {
    const { quit, calls, prepareBaseShutdown, stopBase, shutdownShell } = makeQuitter();
    quit('close-window');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(stopBase).not.toHaveBeenCalled();
    expect(shutdownShell).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['关界面']);
  });

  it('点第二项：先喊基座收手，收到再停基座、关界面', async () => {
    const { quit, calls, prepareBaseShutdown, shutdownShell } = makeQuitter();
    quit('tray-quit');
    expect(prepareBaseShutdown).toHaveBeenCalledTimes(1);
    // 基座还没回话之前不许关停，否则在跑的轮次会被掐掉。
    expect(shutdownShell).not.toHaveBeenCalled();
    expect(calls).toEqual(['prepare']);
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['prepare', '基座停', '关界面']);
  });

  it('stopBase 的 Promise resolve 后才关界面', async () => {
    const calls: string[] = [];
    let finishStop: () => void = () => undefined;
    const stopBase = vi.fn(() => {
      calls.push('基座停');
      return new Promise<void>((resolve) => {
        finishStop = resolve;
      });
    });
    const shutdownShell = vi.fn(() => {
      calls.push('关界面');
    });
    const quit = createShellQuitter({
      prepareBaseShutdown: () => Promise.resolve(undefined),
      stopBase,
      shutdownShell,
      watchdogMs: 1000,
    });
    quit('tray-quit');
    await vi.waitFor(() => expect(stopBase).toHaveBeenCalledTimes(1));
    // 基座还没真退：界面必须留着，不能让退出链掐断正在进行的收手。
    expect(shutdownShell).not.toHaveBeenCalled();
    expect(calls).toEqual(['基座停']);

    finishStop();
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['基座停', '关界面']);
  });

  it('before-quit 默认不停基座', () => {
    const { quit, calls, prepareBaseShutdown, stopBase } = makeQuitter();
    expect(quitScopeOf('before-quit')).toBe('ui-only');
    quit('before-quit');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(stopBase).not.toHaveBeenCalled();
    expect(calls).toEqual(['关界面']);
  });

  it('关窗口、Alt+F4 只关界面；系统关机连基座一起退', () => {
    expect(quitScopeOf('close-window')).toBe('ui-only');
    expect(quitScopeOf('alt-f4')).toBe('ui-only');
    expect(quitScopeOf('session-end')).toBe('with-base');
    expect(quitScopeOf('tray-quit')).toBe('with-base');
  });

  it('基座没答应收手也照样关停', async () => {
    const shutdownShell = vi.fn();
    const warn = vi.fn();
    const quit = createShellQuitter({
      prepareBaseShutdown: () => Promise.reject(new Error('基座没连上')),
      shutdownShell,
      warn,
    });
    quit('tray-quit');
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('连点两下只走一趟，不会收手和关停交织', () => {
    const { quit, prepareBaseShutdown, shutdownShell } = makeQuitter();
    quit('close-window');
    quit('tray-quit');
    expect(prepareBaseShutdown).not.toHaveBeenCalled();
    expect(shutdownShell).toHaveBeenCalledTimes(1);
  });
});

/** 主进程起不来单测（要 Electron 运行时），退出静音只钉住 main.ts 里的接线。 */
const mainSource = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');

function quitAppBody(): string {
  const index = mainSource.indexOf('function quitApp(');
  expect(index).toBeGreaterThanOrEqual(0);
  return mainSource.slice(index, mainSource.indexOf('\n}', index));
}

describe('握手换档跟着重建托盘菜单（钉住 main.ts 的接线）', () => {
  it('档位变了才按新档重建，托盘还没建就跳过', () => {
    // 找换档那一处：随手记插件开关也会重建托盘（applyQuickMemoPlugin），那处不归这条管。
    const call = mainSource.indexOf(
      'setTrayMode(tray, trayMenuHandlers',
      mainSource.indexOf('const previousStartMode'),
    );
    expect(call).toBeGreaterThanOrEqual(0);
    const around = mainSource.slice(call - 300, call + 60);
    expect(around).toContain('previousStartMode');
    expect(around).toContain('tray !== null && trayMenuHandlers !== null');
  });
});

describe('退出时通知静音', () => {
  it('退出含后台时先静音再关停', () => {
    const body = quitAppBody();
    const mute = body.indexOf('notifier.setQuiet(true)');
    const quitShell = body.indexOf('quitShell(trigger)');
    expect(body).toContain("if (quitScopeOf(trigger) === 'with-base') {");
    expect(mute).toBeGreaterThanOrEqual(0);
    // 静音要在 quitShell 之前：喊基座收手、停基座都在这之后。
    expect(quitShell).toBeGreaterThan(mute);
  });

  it('只关窗口不退后台时不静音', () => {
    const shutdown = mainSource.indexOf('function shutdownShellUi(): void');
    expect(shutdown).toBeGreaterThanOrEqual(0);
    const body = mainSource.slice(shutdown, mainSource.indexOf('app.quit()', shutdown));
    expect(body).not.toContain('setQuiet');
  });
});

describe('关窗口缩到右下角', () => {
  it('没在退出时拦下 close，只隐藏窗口，基座和插件不停', () => {
    const event = { preventDefault: vi.fn() };
    const window = { hide: vi.fn() };
    const onHideToTray = vi.fn();
    handleWindowClose(event, window, { isQuitting: () => false, onHideToTray });
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(onHideToTray).toHaveBeenCalledTimes(1);
  });

  it('退出标记置上后 close 真关，不再拦', () => {
    const event = { preventDefault: vi.fn() };
    const window = { hide: vi.fn() };
    const onHideToTray = vi.fn();
    handleWindowClose(event, window, { isQuitting: () => true, onHideToTray });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(window.hide).not.toHaveBeenCalled();
    expect(onHideToTray).not.toHaveBeenCalled();
  });

  it('第一次缩到托盘提示一次，设置记住后不再提示', () => {
    const settings: Record<string, unknown> = {};
    const notify = vi.fn();
    const setSetting = vi.fn((key: string, value: boolean) => {
      settings[key] = value;
    });
    expect(notifyTrayHideOnce({ settings, setSetting, notify })).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith(TRAY_HIDE_NOTICE_MESSAGE);
    expect(setSetting).toHaveBeenCalledExactlyOnceWith(TRAY_HIDE_NOTICE_SETTING_KEY, true);

    notify.mockClear();
    setSetting.mockClear();
    expect(notifyTrayHideOnce({ settings, setSetting, notify })).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    expect(setSetting).not.toHaveBeenCalled();
  });
});

describe('含后台退出的整体兜底', () => {
  it('兜底默认 15 秒', () => {
    expect(SHELL_QUIT_WATCHDOG_MS).toBe(15_000);
  });

  it('基座一直不回话时到点强退进程，不再干等', async () => {
    const shutdownShell = vi.fn();
    const stopBase = vi.fn();
    const exitProcess = vi.fn();
    const quit = createShellQuitter({
      prepareBaseShutdown: () => new Promise<never>(() => undefined),
      stopBase,
      shutdownShell,
      exitProcess,
      watchdogMs: 20,
    });
    quit('tray-quit');
    // 刚喊完收手不许立刻退：基座还在跑的话要给它落盘的机会。
    expect(exitProcess).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(exitProcess).toHaveBeenCalledTimes(1));
    expect(stopBase).not.toHaveBeenCalled();
    expect(shutdownShell).not.toHaveBeenCalled();
  });

  it('走完关停就撤掉兜底，不再强退', async () => {
    const exitProcess = vi.fn();
    const shutdownShell = vi.fn();
    const quit = createShellQuitter({
      prepareBaseShutdown: () => Promise.resolve(undefined),
      shutdownShell,
      exitProcess,
      watchdogMs: 20,
    });
    quit('tray-quit');
    await vi.waitFor(() => expect(shutdownShell).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(exitProcess).not.toHaveBeenCalled();
  });

  it('兜底退过之后基座才回话，不再补一遍收手和关停', async () => {
    const shutdownShell = vi.fn();
    const stopBase = vi.fn();
    const exitProcess = vi.fn();
    let release: () => void = () => undefined;
    const quit = createShellQuitter({
      prepareBaseShutdown: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      stopBase,
      shutdownShell,
      exitProcess,
      watchdogMs: 20,
    });
    quit('tray-quit');
    await vi.waitFor(() => expect(exitProcess).toHaveBeenCalledTimes(1));
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopBase).not.toHaveBeenCalled();
    expect(shutdownShell).not.toHaveBeenCalled();
  });
});

describe('换版关停不卡住（钉住 main.ts 的接线）', () => {
  it('prepare 的 fetch 带 10 秒超时', () => {
    const start = mainSource.indexOf('async function prepareBaseShutdown');
    expect(start).toBeGreaterThanOrEqual(0);
    const body = mainSource.slice(start, mainSource.indexOf('\n}', start));
    expect(body).toContain('/shutdown/prepare');
    expect(body).toContain('AbortSignal.timeout(10_000)');
  });

  it('shutdownShellUi 只防自己的重入，不因 quitting 已置真跳过 app.quit()', () => {
    const start = mainSource.indexOf('function shutdownShellUi(): void');
    expect(start).toBeGreaterThanOrEqual(0);
    const body = mainSource.slice(start, mainSource.indexOf('\n  app.quit();', start));
    expect(body).not.toContain('if (quitting)');
    expect(body).toContain('if (uiShutdown)');
    expect(body).toContain('uiShutdown = true');
    expect(body).toContain('quitting = true;');
  });
});
