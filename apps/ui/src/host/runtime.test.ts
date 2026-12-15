import { describe, expect, it, vi } from 'vitest';
import { definePlugin, serviceRef, type PluginHost, type UiPluginDefinition } from './define';
import type { Dict } from './kit/read';
import { createHostRuntime, type HostBridge, type RuntimeOptions } from './runtime';
import type { PortableStateView } from '@feng/contracts';

type Activate = NonNullable<UiPluginDefinition['activate']>;

const Empty = () => null;

function harness(
  plugins: readonly UiPluginDefinition[],
  loaded: readonly string[] | null,
  options: Pick<RuntimeOptions, 'testing'> = {},
) {
  const events = new Set<(event: Dict) => void>();
  const connections = new Set<(connected: boolean) => void>();
  const pluginChanges = new Set<(plugins: unknown) => void>();
  let list: readonly string[] | null = loaded;
  const groupsCommand = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
  const approvalCommand = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
  const renderRunCommand = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
  const sessionCleanupCommand = vi.fn((payload: Record<string, unknown>) =>
    Promise.resolve(payload),
  );
  const geminiBridgeCommand = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
  const canvasCommand = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
  // 画布放图不走命令通道，直落素材文件夹；返回的是一份放好的图。
  const canvasPutAsset = vi.fn(() =>
    Promise.resolve([{ relative: '放在画布素材里', width: 10, height: 10 }]),
  );
  const bridge: HostBridge = {
    canvasPutAsset,
    groupsCommand,
    approvalCommand,
    renderRunCommand,
    sessionCleanupCommand,
    geminiBridgeCommand,
    canvasCommand,
    healthCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    taskBoardCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    uiFrameCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    knowledgeCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    novelCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    projectsCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    quickMemoCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    myResourcesCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    memoryCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    scheduleCommand: vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload)),
    onPluginEvent: (callback) => {
      events.add(callback);
      return () => events.delete(callback);
    },
    onHostConnectionChange: (callback) => {
      connections.add(callback);
      return () => connections.delete(callback);
    },
    onHostPluginsChange: (callback) => {
      pluginChanges.add(callback);
      return () => pluginChanges.delete(callback);
    },
    onHostPluginHmr: () => () => undefined,
    getPortableState: () => Promise.resolve({} as PortableStateView),
    getHostStatus: () => Promise.resolve({ connected: false }),
    onPortableState: () => () => undefined,
  };
  const fetchJson = vi.fn(() =>
    list === null
      ? Promise.reject(new Error('基座没连上'))
      : Promise.resolve(list.map((pluginId) => ({ pluginId }))),
  );
  const log = vi.fn();
  const runtime = createHostRuntime({ bridge, plugins, fetchJson, log, ...options });
  return {
    runtime,
    bridge,
    canvasPutAsset,
    groupsCommand,
    approvalCommand,
    renderRunCommand,
    geminiBridgeCommand,
    canvasCommand,
    log,
    fetchJson,
    status: (id: string) => runtime.store.getState().status[id],
    emit: (event: Dict) => [...events].forEach((callback) => callback(event)),
    connect: (connected: boolean) => [...connections].forEach((callback) => callback(connected)),
    /** 基座换了一份插件名单，并照真机那样发一次变动通知。 */
    load: async (next: readonly string[]) => {
      list = next;
      [...pluginChanges].forEach((callback) => callback(next));
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    listeners: () => events.size + connections.size + pluginChanges.size,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('界面插件只拿清单声明过的命令能力', () => {
  it('task-board 能发 resolveDecision，别的插件和未声明 op 直接被拒', async () => {
    const command = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
    vi.stubGlobal('window', { fengApp: { dispatchCommand: command } });
    const hosts = new Map<string, PluginHost>();
    const plugin = (id: string, dispatchCommands: readonly string[]) =>
      definePlugin({
        id,
        title: id,
        dispatchCommands,
        activate: (host) => {
          hosts.set(id, host);
        },
        contributes: [],
      });
    const test = harness(
      [plugin('task-board', ['resolveDecision']), plugin('groups', [])],
      ['task-board', 'groups'],
    );
    const stop = test.runtime.start();
    try {
      await settle();
      await hosts.get('task-board')?.dispatch.command('resolveDecision', {
        decisionId: 'd-1',
        optionId: 'short',
      });
      expect(command).toHaveBeenCalledWith({
        decisionId: 'd-1',
        optionId: 'short',
        op: 'resolveDecision',
      });
      await expect(hosts.get('task-board')?.dispatch.command('setReadOnly', {})).rejects.toThrow(
        '未声明命令',
      );
      await expect(hosts.get('groups')?.dispatch.command('resolveDecision', {})).rejects.toThrow(
        '未声明命令',
      );
      expect(command).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it('测试钩子由宿主接口递进，插件不读全局对象', async () => {
    const hook = vi.fn((_op: string, payload: Record<string, unknown>) => Promise.resolve(payload));
    vi.stubGlobal('window', {});
    let received: PluginHost | undefined;
    const test = harness(
      [
        definePlugin({
          id: 'task-board',
          title: '任务清单',
          dispatchCommands: ['resolveDecision'],
          activate: (host) => {
            received = host;
          },
          contributes: [],
        }),
      ],
      ['task-board'],
      { testing: { command: hook } },
    );
    const stop = test.runtime.start();
    try {
      await settle();
      await received?.testing.command('resolveDecision', { decisionId: 'd-1', optionId: 'a' });
      expect(hook).toHaveBeenCalledWith('resolveDecision', { decisionId: 'd-1', optionId: 'a' });
      await expect(received?.testing.command('setReadOnly', {})).rejects.toThrow('未声明测试命令');
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it('宿主没给 testing 时，裸全局钩子和冻结桥分支都不作为回退', async () => {
    const hook = vi.fn((payload: Record<string, unknown>) => Promise.resolve(payload));
    vi.stubGlobal(
      'window',
      Object.freeze({
        __taskBoardTestResolve: hook,
        fengApp: Object.freeze({ __taskBoardTestResolve: hook }),
      }),
    );
    let received: PluginHost | undefined;
    const test = harness(
      [
        definePlugin({
          id: 'task-board',
          title: '任务清单',
          dispatchCommands: ['resolveDecision'],
          activate: (host) => {
            received = host;
          },
          contributes: [],
        }),
      ],
      ['task-board'],
    );
    const stop = test.runtime.start();
    try {
      await settle();
      await expect(
        received?.testing.command('resolveDecision', { decisionId: 'd-1', optionId: 'a' }),
      ).rejects.toThrow('风的后台服务暂时无法响应操作');
      expect(hook).not.toHaveBeenCalled();
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });
});

describe('界面插件跟着基座插件开关', () => {
  it('基座装着才装上；基座卸了就卸下，登记过的东西一样不剩', async () => {
    const stopped = vi.fn();
    const plugin = definePlugin({
      id: 'groups',
      title: '群',
      backend: 'groups',
      activate: (host) => {
        host.events.on('groups/state', () => undefined);
        host.connection.on(() => undefined);
        host.commands.register('groups.newGroup', { label: '建一个群', run: () => undefined });
        host.navigation.handle('session', () => undefined);
        host.services.provide(serviceRef<number>('groups.workspace'), 1);
        return stopped;
      },
      contributes: [{ slot: 'region.left', component: Empty }],
    });
    const test = harness([plugin], ['groups']);
    const stop = test.runtime.start();
    await settle();
    expect(test.status('groups')).toBe('active');
    expect(test.runtime.held('groups')).toBe(5);
    expect(test.runtime.store.getState().slots['region.left']).toHaveLength(1);

    await test.load([]);
    expect(test.status('groups')).toBe('inactive');
    expect(test.runtime.held('groups')).toBe(0);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(test.runtime.store.getState().slots['region.left']).toHaveLength(0);
    expect(test.runtime.store.getState().services).toEqual({});

    await test.load(['groups']);
    expect(test.status('groups')).toBe('active');
    stop();
    expect(test.status('groups')).toBe('inactive');
    expect(test.runtime.held('groups')).toBe(0);
    expect(test.listeners()).toBe(0);
  });

  it('同一份插件名单反复来（每条命令的回包都带一份），不反复装卸', async () => {
    const activate = vi.fn(() => undefined);
    const test = harness(
      [definePlugin({ id: 'groups', title: '群', backend: 'groups', activate, contributes: [] })],
      ['groups', 'approvals'],
    );
    test.runtime.start();
    await settle();
    await test.load(['groups', 'approvals']);
    await test.load(['approvals', 'groups']);
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('还不知道基座装了什么（没连上）时不启动带后端的插件', () => {
    const test = harness(
      [definePlugin({ id: 'groups', title: '群', backend: 'groups', contributes: [] })],
      null,
    );
    test.runtime.start();
    expect(test.status('groups')).toBe('inactive');
  });
});

describe('服务依赖', () => {
  const WORKSPACE = serviceRef<{ readonly name: string }>('groups.workspace');
  const provider = definePlugin({
    id: 'groups',
    title: '群',
    backend: 'groups',
    activate: (host) => {
      host.services.provide(WORKSPACE, { name: '群工作区' });
      return undefined;
    },
    contributes: [],
  });
  const consumer = definePlugin({
    id: 'chat',
    title: '对话',
    requires: [WORKSPACE],
    contributes: [
      { slot: 'region.center', component: Empty, region: { name: '群聊', tab: '群聊' } },
    ],
  });

  it('要的服务有人提供了才装；提供方卸下，依赖方跟着卸，栏名退回默认', async () => {
    const test = harness([consumer, provider], ['groups']);
    test.runtime.start();
    await settle();
    expect(test.status('chat')).toBe('active');
    expect(test.runtime.store.getState().regions.center.meta.name).toBe('群聊');

    await test.load([]);
    expect(test.status('groups')).toBe('inactive');
    expect(test.status('chat')).toBe('inactive');
    expect(test.runtime.store.getState().regions.center.meta.name).toBe('主区');
  });

  it('服务和命令编号要以自己的插件编号开头，事件只能收自己后端的', async () => {
    const cases: readonly [string, Activate][] = [
      ['服务', (host) => host.services.provide(serviceRef('approvals.queue'), 1)],
      [
        '命令',
        (host) =>
          host.commands.register('approvals.open', { label: '开审批', run: () => undefined }),
      ],
      ['事件', (host) => host.events.on('approvals/state', () => undefined)],
    ];
    for (const [, activate] of cases) {
      const test = harness(
        [definePlugin({ id: 'groups', title: '群', backend: 'groups', activate, contributes: [] })],
        ['groups'],
      );
      test.runtime.start();
      await settle();
      expect(test.status('groups')).toBe('failed');
      expect(test.runtime.held('groups')).toBe(0);
    }
  });
});

describe('出错只影响自己', () => {
  it('一个插件启动失败只标它自己，别的照装；重试后再装一次', () => {
    let attempts = 0;
    const broken = definePlugin({
      id: 'approvals',
      title: '审批',
      activate: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('坏了');
        }
        return undefined;
      },
      contributes: [{ slot: 'region.right', component: Empty }],
    });
    const fine = definePlugin({ id: 'render-run', title: '执行条', contributes: [] });
    const test = harness([broken, fine], null);
    test.runtime.start();
    expect(test.status('approvals')).toBe('failed');
    expect(test.status('render-run')).toBe('active');
    expect(test.runtime.store.getState().slots['region.right'][0]?.kind).toBe('failed');
    expect(test.log).toHaveBeenCalledWith('[界面插件 approvals] 启动失败', expect.any(Error));

    test.runtime.retry('approvals');
    expect(test.status('approvals')).toBe('active');
    expect(test.runtime.store.getState().slots['region.right'][0]?.kind).toBe('active');
  });

  it('一个插件处理事件出错，同一事件的别的监听照常收到', async () => {
    const received: string[] = [];
    const listen =
      (name: string, fail: boolean): Activate =>
      (host) => {
        host.events.on('groups/state', () => {
          if (fail) {
            throw new Error('处理不了');
          }
          received.push(name);
        });
        return undefined;
      };
    const test = harness(
      [
        definePlugin({
          id: 'a',
          title: '甲',
          backend: 'groups',
          activate: listen('甲', true),
          contributes: [],
        }),
        definePlugin({
          id: 'b',
          title: '乙',
          backend: 'groups',
          activate: listen('乙', false),
          contributes: [],
        }),
      ],
      ['groups'],
    );
    test.runtime.start();
    await settle();
    test.emit({ type: 'groups/state' });
    expect(received).toEqual(['乙']);
    expect(test.log).toHaveBeenCalledWith(
      '[界面插件 a] 处理事件 groups/state 出错',
      expect.any(Error),
    );
  });

  it('卸下后晚到的登记不挂到账上，也发不出后端命令', async () => {
    let saved: PluginHost | null = null;
    const test = harness(
      [
        definePlugin({
          id: 'groups',
          title: '群',
          backend: 'groups',
          activate: (host) => {
            saved = host;
            return undefined;
          },
          contributes: [],
        }),
      ],
      ['groups'],
    );
    test.runtime.start();
    await test.load([]);
    const host = saved as PluginHost | null;
    host?.commands.register('groups.late', { label: '晚到的命令', run: () => undefined });
    expect(test.runtime.held('groups')).toBe(0);
    await expect(host?.backend.command({ op: 'state' })).rejects.toThrow('已经卸下');
  });
});

describe('跳转、焦点和布局', () => {
  it('跳转交给接这一类的插件；没人接时说没接；焦点由画目标的插件对上后清掉', () => {
    const opened: string[] = [];
    let requester: PluginHost | null = null;
    const test = harness(
      [
        definePlugin({
          id: 'approvals',
          title: '审批',
          activate: (host) => {
            requester = host;
            return undefined;
          },
          contributes: [],
        }),
        definePlugin({
          id: 'groups',
          title: '群',
          activate: (host) => {
            host.navigation.handle('session', ({ sessionId }) => opened.push(sessionId));
            return undefined;
          },
          contributes: [],
        }),
      ],
      ['groups'],
    );
    test.runtime.start();
    const host = requester as PluginHost | null;
    expect(host?.navigation.request('session', { sessionId: 's1' })).toBe(true);
    expect(opened).toEqual(['s1']);

    host?.focus.request('approval:a1');
    host?.layout.show('center');
    expect(test.runtime.store.getState()).toMatchObject({
      focus: 'approval:a1',
      tab: 'center',
      drawerOpen: false,
    });
    host?.focus.done('approval:other');
    expect(test.runtime.store.getState().focus).toBe('approval:a1');
    host?.focus.done('approval:a1');
    expect(test.runtime.store.getState().focus).toBe('');

    test.runtime.show('right');
    expect(test.runtime.store.getState()).toMatchObject({ tab: 'right', drawerOpen: true });
  });

  it('插件开自己的整页；要一栏露出来时整页先收起；别人的页、没有的页开不了', () => {
    let pager: PluginHost | null = null;
    let other: PluginHost | null = null;
    const test = harness(
      [
        definePlugin({
          id: 'task-board',
          title: '任务中心',
          activate: (host) => {
            pager = host;
            return undefined;
          },
          contributes: [
            {
              slot: 'app.page',
              component: Empty,
              page: { id: 'main', label: '任务中心', icon: 'list' },
            },
          ],
        }),
        definePlugin({
          id: 'canvas',
          title: '画布',
          activate: (host) => {
            other = host;
            return undefined;
          },
          contributes: [],
        }),
      ],
      [],
    );
    test.runtime.start();
    const host = pager as PluginHost | null;
    const stranger = other as PluginHost | null;
    expect(stranger?.layout.openPage('main')).toBe(false);
    expect(host?.layout.openPage('nope')).toBe(false);
    expect(test.runtime.store.getState().page).toBe('');

    expect(host?.layout.openPage('main')).toBe(true);
    const key = test.runtime.store.getState().page;
    expect(key.startsWith('task-board:')).toBe(true);

    // 壳自己切栏（Esc、窄档入口）不碰整页；插件要跳去对话看才收起。
    test.runtime.show('center');
    expect(test.runtime.store.getState().page).toBe(key);
    host?.layout.show('center');
    expect(test.runtime.store.getState()).toMatchObject({ page: '', tab: 'center' });

    test.runtime.openPage(key);
    expect(test.runtime.store.getState().page).toBe(key);
    test.runtime.openPage('');
    expect(test.runtime.store.getState().page).toBe('');
  });

  it('后端命令只走自己后端的口子', async () => {
    let groupsHost: PluginHost | null = null;
    const test = harness(
      [
        definePlugin({
          id: 'groups',
          title: '群',
          backend: 'groups',
          activate: (host) => {
            groupsHost = host;
            return undefined;
          },
          contributes: [],
        }),
      ],
      ['groups'],
    );
    test.runtime.start();
    await settle();
    const host = groupsHost as PluginHost | null;
    await host?.backend.command({ op: 'state' });
    expect(test.groupsCommand).toHaveBeenCalledWith({ op: 'state' });
    expect(test.approvalCommand).not.toHaveBeenCalled();
  });
});

describe('Gemini 桥接的后端命令通道', () => {
  it('gemini-bridge 后端的命令转到 geminiBridgeCommand', async () => {
    let geminiHost: PluginHost | null = null;
    const test = harness(
      [
        definePlugin({
          id: 'gemini-bridge',
          title: 'Gemini 桥接',
          backend: 'gemini-bridge',
          activate: (host) => {
            geminiHost = host;
            return undefined;
          },
          contributes: [],
        }),
      ],
      ['gemini-bridge'],
    );
    test.runtime.start();
    await settle();
    await (geminiHost as PluginHost | null)?.backend.command({ op: 'status' });
    expect(test.geminiBridgeCommand).toHaveBeenCalledWith({ op: 'status' });
  });
});

describe('命令表面向命令面板的那份视图', () => {
  it('登记时带的名字和键位进视图；跑得动；卸下后视图里也去掉', async () => {
    let groupsHost: PluginHost | null = null;
    const ran = vi.fn();
    const test = harness(
      [
        definePlugin({
          id: 'groups',
          title: '群',
          backend: 'groups',
          activate: (host) => {
            groupsHost = host;
            host.commands.register('groups.newSession', {
              label: '新对话',
              shortcut: 'Ctrl+N',
              keywords: ['开对话'],
              run: ran,
            });
            return undefined;
          },
          contributes: [],
        }),
      ],
      ['groups'],
    );
    test.runtime.start();
    await test.load(['groups']);
    const view = test.runtime.store.getState().commands['groups.newSession'];
    expect(view).toEqual({
      id: 'groups.newSession',
      pluginId: 'groups',
      label: '新对话',
      keywords: ['开对话'],
      shortcut: 'Ctrl+N',
    });

    expect(test.runtime.runCommand('groups.newSession')).toBe(true);
    expect(ran).toHaveBeenCalledTimes(1);
    expect(test.runtime.runCommand('groups.notThere')).toBe(false);

    await test.load([]);
    expect(test.runtime.store.getState().commands['groups.newSession']).toBeUndefined();
    expect(groupsHost).not.toBeNull();
  });
});

describe('同一插槽按声明 order 出场', () => {
  /** 两条落点声明只换 order，其余一样；order 决定同一插槽里面板的先后。 */
  const twoPanels = (leftOrder: number, rightOrder: number): UiPluginDefinition[] => [
    definePlugin({
      id: 'panel-a',
      title: '面板甲',
      contributes: [{ slot: 'region.left', component: Empty, order: leftOrder }],
    }),
    definePlugin({
      id: 'panel-b',
      title: '面板乙',
      contributes: [{ slot: 'region.left', component: Empty, order: rightOrder }],
    }),
  ];
  const orderOf = (test: ReturnType<typeof harness>) =>
    test.runtime.store.getState().slots['region.left'].map((entry) => entry.pluginId);

  it('两条声明 order 小的在前；order 互换后出场顺序跟着变', async () => {
    const before = harness(twoPanels(10, 20), ['panel-a', 'panel-b']);
    before.runtime.start();
    await settle();
    expect(orderOf(before)).toEqual(['panel-a', 'panel-b']);

    const after = harness(twoPanels(20, 10), ['panel-a', 'panel-b']);
    after.runtime.start();
    await settle();
    expect(orderOf(after)).toEqual(['panel-b', 'panel-a']);
  });
});

describe('画布放图只走 canvas 自己的落盘口', () => {
  const canvasPlugin = (hosts: Map<string, PluginHost>) =>
    definePlugin({
      id: 'canvas',
      title: '画布',
      backend: 'canvas',
      activate: (host) => {
        hosts.set('canvas', host);
      },
      contributes: [],
    });
  const payload = { canvas: 'c-1', files: [{ fileName: 'a.png', base64: 'AAAA' }] };

  it('canvas 插件调 putCanvasAsset，原样转给 bridge.canvasPutAsset', async () => {
    const hosts = new Map<string, PluginHost>();
    const test = harness([canvasPlugin(hosts)], ['canvas']);
    const stop = test.runtime.start();
    try {
      await settle();
      const reply = await hosts.get('canvas')?.backend.putCanvasAsset?.(payload);
      expect(test.canvasPutAsset).toHaveBeenCalledWith(payload);
      expect(test.canvasPutAsset).toHaveBeenCalledTimes(1);
      expect(reply).toEqual([{ relative: '放在画布素材里', width: 10, height: 10 }]);
    } finally {
      stop();
    }
  });

  it('别的插件调 putCanvasAsset 直接被拒，桥一次都不走', async () => {
    const hosts = new Map<string, PluginHost>();
    const other = definePlugin({
      id: 'groups',
      title: '群',
      backend: 'groups',
      activate: (host) => {
        hosts.set('groups', host);
      },
      contributes: [],
    });
    const test = harness([canvasPlugin(hosts), other], ['canvas', 'groups']);
    const stop = test.runtime.start();
    try {
      await settle();
      await expect(hosts.get('groups')?.backend.putCanvasAsset?.(payload)).rejects.toThrow(
        '不能往画布放图片',
      );
      expect(test.canvasPutAsset).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('bridge 没这条口子时也拒，不留别的退路', async () => {
    const hosts = new Map<string, PluginHost>();
    const test = harness([canvasPlugin(hosts)], ['canvas']);
    delete test.bridge.canvasPutAsset;
    const stop = test.runtime.start();
    try {
      await settle();
      await expect(hosts.get('canvas')?.backend.putCanvasAsset?.(payload)).rejects.toThrow(
        '不能往画布放图片',
      );
      expect(test.canvasPutAsset).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
