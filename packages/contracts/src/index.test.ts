import { describe, expect, it } from 'vitest';
import {
  isServiceDefinition,
  isShutdownMessage,
  HANDSHAKE_MESSAGE_TYPE,
  parseHandshakeMessage,
  parsePluginClientList,
  parsePluginCommand,
  parsePluginControl,
  parsePluginEvent,
  parsePluginManifest,
  parsePluginStateMessage,
  SHUTDOWN_MESSAGE_TYPE,
} from './index';

describe('关停消息契约', () => {
  it('关停类型是固定的 shutdown', () => {
    expect(SHUTDOWN_MESSAGE_TYPE).toBe('shutdown');
  });

  it('识别关停消息', () => {
    expect(isShutdownMessage({ type: SHUTDOWN_MESSAGE_TYPE })).toBe(true);
  });

  it.each([[null], [undefined], ['shutdown'], [{ type: 'ping' }]])(
    '其他取值不算关停消息：%j',
    (value) => {
      expect(isShutdownMessage(value)).toBe(false);
    },
  );
});

describe('parseHandshakeMessage', () => {
  const message = {
    type: HANDSHAKE_MESSAGE_TYPE,
    version: '0.1.0',
    port: 52134,
    token: 'abc123',
  };

  it('解析合法握手消息', () => {
    expect(parseHandshakeMessage(message)).toEqual(message);
  });

  it('保留降档原因和上次可用配置时间', () => {
    const downgraded = {
      ...message,
      startMode: 'last-good' as const,
      skippedPlugins: [{ id: 'task-board', title: '任务看板' }],
      startModeReason: '插件「任务看板」不在上次可用配置里，本次跳过',
      lastGoodAt: '2026-11-20T06:03:00.000Z',
    };

    expect(parseHandshakeMessage(downgraded)).toEqual(downgraded);
  });

  it('备份恢复结果只认路径和时刻，坏形状整份丢掉', () => {
    const restored = {
      ...message,
      storeRecovery: { restoredFrom: 'D:/数据/备份/settings-2026-12-04T10-00-00-123Z.db', at: 123 },
    };
    expect(parseHandshakeMessage(restored)).toEqual(restored);
    // 显式 null 等于没带；缺路径、时刻不是数字都按坏形状处理。
    expect(parseHandshakeMessage({ ...message, storeRecovery: null })).toEqual(message);
    expect(parseHandshakeMessage({ ...message, storeRecovery: { at: 1 } })).toEqual(message);
    expect(
      parseHandshakeMessage({ ...message, storeRecovery: { restoredFrom: 'x', at: 'now' } }),
    ).toEqual(message);
  });

  it('跳过清单只认带中文名的对象，老基座的纯编号数组整份丢掉', () => {
    expect(parseHandshakeMessage({ ...message, skippedPlugins: ['task-board'] })).toEqual(message);
    // 缺中文名、编号为空串、项不是对象，都按形状不对处理。
    expect(
      parseHandshakeMessage({
        ...message,
        skippedPlugins: [{ id: 'task-board' }],
      }),
    ).toEqual(message);
    expect(
      parseHandshakeMessage({
        ...message,
        skippedPlugins: [{ id: '', title: '任务看板' }],
      }),
    ).toEqual(message);
    expect(parseHandshakeMessage({ ...message, skippedPlugins: ['task-board', 1] })).toEqual(
      message,
    );
    // 空清单本身是合法值，照原样带出来。
    expect(parseHandshakeMessage({ ...message, skippedPlugins: [] })).toEqual({
      ...message,
      skippedPlugins: [],
    });
  });

  it('忽略老基座没有的档位扩展字段', () => {
    const parsed = parseHandshakeMessage({
      ...message,
      startModeReason: 42,
      lastGoodAt: null,
    });

    expect(parsed).toEqual(message);
  });

  it.each([
    { ...message, type: 'other' },
    { ...message, port: '52134' },
    { ...message, token: '' },
    { ...message, version: 1 },
    { ...message, port: 52134.5 },
    null,
    [],
  ])('非法消息返回 null：%j', (value) => {
    expect(parseHandshakeMessage(value)).toBeNull();
  });
});

const VALID_MANIFEST = {
  id: 'sample-panel',
  title: '示例面板',
  server: 'server/index.js',
  client: 'client/index.js',
  provides: ['sample'],
  requires: ['logger'],
  slots: ['sidebar'],
  permissions: ['timer'],
};

describe('parsePluginManifest', () => {
  it('解析合法清单', () => {
    expect(parsePluginManifest(VALID_MANIFEST)).toEqual(VALID_MANIFEST);
  });

  it('没写 client 的清单按空串装上：没界面的插件不露界面入口', () => {
    const withoutClient = { ...VALID_MANIFEST };
    delete (withoutClient as Partial<typeof VALID_MANIFEST>).client;
    expect(parsePluginManifest(withoutClient)).toEqual({ ...VALID_MANIFEST, client: '' });
  });

  it('client 写了空串也当没界面；写了别的类型仍不合格', () => {
    expect(parsePluginManifest({ ...VALID_MANIFEST, client: '' })).toEqual({
      ...VALID_MANIFEST,
      client: '',
    });
    expect(parsePluginManifest({ ...VALID_MANIFEST, client: 42 })).toBeNull();
    expect(parsePluginManifest({ ...VALID_MANIFEST, client: '   ' })).toBeNull();
  });

  it('没写 server 的清单按空串装上：只有界面的插件没有后端', () => {
    const withoutServer = { ...VALID_MANIFEST };
    delete (withoutServer as Partial<typeof VALID_MANIFEST>).server;
    expect(parsePluginManifest(withoutServer)).toEqual({ ...VALID_MANIFEST, server: '' });
  });

  it('server 写了空串也当没有后端；写了别的类型仍不合格', () => {
    expect(parsePluginManifest({ ...VALID_MANIFEST, server: '' })).toEqual({
      ...VALID_MANIFEST,
      server: '',
    });
    expect(parsePluginManifest({ ...VALID_MANIFEST, server: 42 })).toBeNull();
    expect(parsePluginManifest({ ...VALID_MANIFEST, server: '   ' })).toBeNull();
  });

  it('读清单里的说明：去掉首尾空白再带出', () => {
    expect(parsePluginManifest({ ...VALID_MANIFEST, summary: '  记下要办的事  ' })).toEqual({
      ...VALID_MANIFEST,
      summary: '记下要办的事',
    });
  });

  it('没写说明或写了空串：没有这个键', () => {
    expect(parsePluginManifest(VALID_MANIFEST)).not.toHaveProperty('summary');
    expect(parsePluginManifest({ ...VALID_MANIFEST, summary: '' })).not.toHaveProperty('summary');
  });

  it('说明写了别的类型：整份清单不合格', () => {
    expect(parsePluginManifest({ ...VALID_MANIFEST, summary: 42 })).toBeNull();
  });

  it('读清单里的分类：去掉首尾空白再带出', () => {
    expect(parsePluginManifest({ ...VALID_MANIFEST, category: '  工具  ' })).toEqual({
      ...VALID_MANIFEST,
      category: '工具',
    });
  });

  it('没写分类或写了空串、空白：没有这个键', () => {
    expect(parsePluginManifest(VALID_MANIFEST)).not.toHaveProperty('category');
    expect(parsePluginManifest({ ...VALID_MANIFEST, category: '' })).not.toHaveProperty('category');
    expect(parsePluginManifest({ ...VALID_MANIFEST, category: '   ' })).not.toHaveProperty(
      'category',
    );
  });

  it('分类写了别的类型：当没写，不判清单不合格', () => {
    const parsed = parsePluginManifest({ ...VALID_MANIFEST, category: 42 });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty('category');
  });

  it('解析声明的只读路径', () => {
    const withPaths = {
      ...VALID_MANIFEST,
      readonlyPaths: ['cross-spawn', '%ProgramFiles%/Tencent/Marvis'],
    };
    expect(parsePluginManifest(withPaths)).toEqual(withPaths);
  });

  it.each([
    [null],
    [[]],
    ['sample-panel'],
    [{ ...VALID_MANIFEST, id: 1 }],
    [{ ...VALID_MANIFEST, title: '' }],
    [{ ...VALID_MANIFEST, server: null }],
    [{ ...VALID_MANIFEST, requires: ['logger', 2] }],
    [{ ...VALID_MANIFEST, slots: 'sidebar' }],
    [{ ...VALID_MANIFEST, permissions: undefined }],
    [{ ...VALID_MANIFEST, readonlyPaths: 'package.json' }],
    [{ ...VALID_MANIFEST, readonlyPaths: [42] }],
  ])('非法清单返回 null：%j', (value) => {
    expect(parsePluginManifest(value)).toBeNull();
  });
});

describe('isServiceDefinition', () => {
  it('认得合法的服务声明', () => {
    expect(isServiceDefinition({ name: 'sample', dependencies: ['logger'] })).toBe(true);
    expect(isServiceDefinition({ name: 'sample', dependencies: [] })).toBe(true);
  });

  it.each([[null], [[]], ['sample'], [{ name: 'sample' }], [{ name: '', dependencies: [] }]])(
    '其他取值不是服务声明：%j',
    (value) => {
      expect(isServiceDefinition(value)).toBe(false);
    },
  );
});

describe('parsePluginEvent', () => {
  it('主助手状态、模板库结果、总体状态原样放过：以前守卫不认，基座广播时整条丢掉', () => {
    for (const event of [
      { type: 'butler/state', pluginId: 'butler', state: { toolResults: [] } },
      { type: 'ui-frame/templates', pluginId: 'ui-frame', op: 'listTemplates', templates: [] },
      { type: 'ui-frame/overall-status', pluginId: 'ui-frame', status: '就绪', members: {} },
    ]) {
      expect(parsePluginEvent(event)).toEqual(event);
    }
  });
  it('体检报告作为主进程插件事件解析，字段原样保留', () => {
    const report = { checkedAt: 1, rows: [] };
    const parsed = parsePluginEvent({
      type: 'health/report',
      pluginId: 'health',
      report,
      at: 1,
    });
    expect(parsed).toEqual({ type: 'health/report', pluginId: 'health', report, at: 1 });
  });
  it('解析插件和壳侧事件', () => {
    expect(parsePluginEvent({ type: 'plugin/loaded', pluginId: 'sample-panel' })).toEqual({
      type: 'plugin/loaded',
      pluginId: 'sample-panel',
    });
    expect(
      parsePluginEvent({ type: 'plugin/unloaded', pluginId: 'sample-panel', reason: '用户关闭' }),
    ).toEqual({
      type: 'plugin/unloaded',
      pluginId: 'sample-panel',
      reason: '用户关闭',
    });
    expect(
      parsePluginEvent({
        type: 'plugin/hmr',
        pluginId: 'sample-panel',
        file: 'server/index.js',
      }),
    ).toEqual({
      type: 'plugin/hmr',
      pluginId: 'sample-panel',
      file: 'server/index.js',
      kind: 'server',
    });
    expect(
      parsePluginEvent({
        type: 'notify/test',
        pluginId: 'sample-panel',
        title: '任务完成',
        body: '示例任务已完成',
        taskComplete: true,
      }),
    ).toEqual({
      type: 'notify/test',
      pluginId: 'sample-panel',
      title: '任务完成',
      body: '示例任务已完成',
      taskComplete: true,
    });
    expect(
      parsePluginEvent({
        type: 'member/activity',
        pluginId: 'sample-panel',
        memberId: 'm1',
        active: true,
      }),
    ).toEqual({
      type: 'member/activity',
      pluginId: 'sample-panel',
      memberId: 'm1',
      active: true,
    });
  });

  it.each([
    [null],
    [{ type: 'plugin/loaded' }],
    [{ type: 'plugin/loaded', pluginId: '' }],
    [{ type: 'plugin/unknown', pluginId: 'sample-panel' }],
    [{ type: 'plugin/unloaded', pluginId: 'sample-panel' }],
    [{ type: 'plugin/hmr', pluginId: 'sample-panel', file: 1 }],
    [{ type: 'notify/test', pluginId: 'sample-panel', title: '', body: 'x', taskComplete: true }],
    [{ type: 'member/activity', pluginId: 'sample-panel', memberId: 'm1', active: 'yes' }],
  ])('非法事件载荷返回 null：%j', (value) => {
    expect(parsePluginEvent(value)).toBeNull();
  });
});

describe('插件装卸命令与状态消息', () => {
  it('解析合法装卸命令与插件假事件命令', () => {
    const command = {
      type: 'plugin:load',
      pluginId: 'sample-panel',
      requestId: 'req-1',
    };
    expect(parsePluginCommand(command)).toEqual(command);
    const eventCommand = {
      type: 'plugin:event',
      pluginId: 'sample-panel',
      requestId: 'req-2',
      event: 'sample/notify',
      payload: { title: '任务完成' },
    };
    expect(parsePluginCommand(eventCommand)).toEqual(eventCommand);
  });

  it.each([
    [null],
    [{ type: 'plugin:load', pluginId: 'sample-panel' }],
    [{ type: 'plugin:unknown', pluginId: 'sample-panel', requestId: 'req-1' }],
    [{ type: 'plugin:load', pluginId: '', requestId: 'req-1' }],
    [{ type: 'plugin:unload', pluginId: 'sample-panel', requestId: 1 }],
    [{ type: 'plugin:event', pluginId: 'sample-panel', requestId: 'req-3', event: 'anything' }],
    [
      {
        type: 'plugin:event',
        pluginId: 'sample-panel',
        requestId: 'req-3',
        event: 'sample/notify',
        payload: [],
      },
    ],
  ])('非法装卸命令返回 null：%j', (value) => {
    expect(parsePluginCommand(value)).toBeNull();
  });

  it('解析插件清单状态消息', () => {
    const message = {
      type: 'plugins:state',
      requestId: null,
      plugins: [
        {
          pluginId: 'sample-panel',
          title: '示例面板',
          url: '/plugins/sample-panel/client/index.js',
        },
      ],
    };
    expect(parsePluginStateMessage(message)).toEqual(message);
  });

  it.each([
    [null],
    [{ type: 'plugins:state', plugins: [] }],
    [{ type: 'plugins:state', requestId: null, plugins: [{ pluginId: 'sample-panel' }] }],
    [{ type: 'other', requestId: null, plugins: [] }],
  ])('非法状态消息返回 null：%j', (value) => {
    expect(parsePluginStateMessage(value)).toBeNull();
  });
});

describe('parsePluginClientList', () => {
  it('解析客户端入口清单', () => {
    const entries = [
      { pluginId: 'sample-panel', title: '示例面板', url: '/plugins/sample-panel/client/index.js' },
    ];
    expect(parsePluginClientList(entries)).toEqual(entries);
  });

  it('空清单合法', () => {
    expect(parsePluginClientList([])).toEqual([]);
  });

  it.each([[null], [{}], [[{ pluginId: 'sample-panel' }]]])('非法清单返回 null：%j', (value) => {
    expect(parsePluginClientList(value)).toBeNull();
  });
});

describe('带失败原因的插件状态消息', () => {
  const message = {
    type: 'plugins:state',
    requestId: 'req-1',
    plugins: [],
    error: { code: 'COMMAND_FAILED', message: '插件命令失败' },
  };

  it('解析时保留失败码与文案', () => {
    expect(parsePluginStateMessage(message)).toEqual(message);
  });

  it.each([
    { ...message, error: { code: 'X' } },
    { ...message, error: { message: 'X' } },
    { ...message, error: 'X' },
  ])('失败字段形状不对返回 null：%j', (value) => {
    expect(parsePluginStateMessage(value)).toBeNull();
  });
});

describe('parsePluginControl', () => {
  it('解析界面发起的装卸请求', () => {
    expect(parsePluginControl({ type: 'plugin:unload', pluginId: 'sample-panel' })).toEqual({
      type: 'plugin:unload',
      pluginId: 'sample-panel',
    });
  });

  it.each([
    [null],
    [{ type: 'plugin:unload' }],
    [{ type: 'plugin:other', pluginId: 'sample-panel' }],
    [{ type: 'plugin:load', pluginId: ' ' }],
  ])('非法装卸请求返回 null：%j', (value) => {
    expect(parsePluginControl(value)).toBeNull();
  });
});
