import { createServer, type Server } from 'node:http';
import { AppError, TOKEN_HEADER, type SettingsView } from '@feng/contracts';
import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { MAX_WS_PAYLOAD_BYTES } from '../../base/src/request-guard';
import { BASE_MESSAGE_MAX_BYTES, connectBaseEvents, toCommandError } from './base-events';

const TOKEN = 'c'.repeat(64);
let server: Server | undefined;
let webSocketServer: WebSocketServer | undefined;
let seenToken: string | undefined;

afterEach(async () => {
  for (const client of webSocketServer?.clients ?? []) {
    client.terminate();
  }
  webSocketServer?.close();
  webSocketServer = undefined;
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
    server = undefined;
  }
  seenToken = undefined;
});

describe('connectBaseEvents', () => {
  it('用口令连上服务端并回报已连接', async () => {
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    webSocketServer.on('connection', (_socket, request: IncomingMessage) => {
      const header = request.headers[TOKEN_HEADER];
      seenToken = Array.isArray(header) ? header[0] : header;
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const holder: { controller: ReturnType<typeof connectBaseEvents> | null } = {
      controller: null,
    };
    const connected = new Promise<void>((resolve) => {
      holder.controller = connectBaseEvents(address.port, TOKEN, (value) => {
        if (value) {
          resolve();
        }
      });
    });
    await connected;

    expect(seenToken).toBe(TOKEN);
    holder.controller?.close();
  });
});

describe('connectBaseEvents 的插件命令', () => {
  it('sendCommand 用同一 requestId 兑现插件清单', async () => {
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    webSocketServer.on('connection', (socket) => {
      socket.on('message', (raw: Buffer) => {
        const payload = JSON.parse(raw.toString()) as { requestId: string };
        socket.send(
          JSON.stringify({
            type: 'plugins:state',
            requestId: payload.requestId,
            plugins: [
              {
                pluginId: 'sample-panel',
                title: '示例面板',
                url: '/plugins/sample-panel/client/index.js',
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const states: unknown[] = [];
    const controller = connectBaseEvents(
      address.port,
      TOKEN,
      () => undefined,
      (plugins) => states.push(plugins),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 120));

    const plugins = await controller.sendCommand(
      { type: 'plugin:load', pluginId: 'sample-panel' },
      2000,
    );
    expect(plugins).toMatchObject([
      { pluginId: 'sample-panel', url: '/plugins/sample-panel/client/index.js' },
    ]);
    expect(states.length).toBeGreaterThan(0);

    controller.close();
  });

  it('回包里的插件列表没变就不再往外报，变了才报', async () => {
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    const groups = { pluginId: 'groups', title: '群', url: '/plugins/groups/client/index.mjs' };
    const approvals = {
      pluginId: 'approvals',
      title: '审批',
      url: '/plugins/approvals/client/index.mjs',
    };
    let replies = 0;
    webSocketServer.on('connection', (socket) => {
      socket.on('message', (raw: Buffer) => {
        const payload = JSON.parse(raw.toString()) as { requestId: string };
        replies += 1;
        socket.send(
          JSON.stringify({
            type: 'plugins:state',
            requestId: payload.requestId,
            plugins: replies < 3 ? [groups] : [groups, approvals],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const states: unknown[] = [];
    const controller = connectBaseEvents(
      address.port,
      TOKEN,
      () => undefined,
      (plugins) => states.push(plugins),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 120));

    await controller.sendCommand({ type: 'plugin:load', pluginId: 'groups' }, 2000);
    await controller.sendCommand({ type: 'plugin:load', pluginId: 'groups' }, 2000);
    expect(states).toHaveLength(1);
    await controller.sendCommand({ type: 'plugin:load', pluginId: 'approvals' }, 2000);
    expect(states).toHaveLength(2);

    controller.close();
  });
});

describe('插件命令失败传播', () => {
  it('带 error 的状态回包 reject 同一 requestId，不当成空列表成功', async () => {
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    webSocketServer.on('connection', (socket) => {
      socket.on('message', (raw: Buffer) => {
        const payload = JSON.parse(raw.toString()) as { requestId: string };
        socket.send(
          JSON.stringify({
            type: 'plugins:state',
            requestId: payload.requestId,
            plugins: [],
            error: { code: 'UNLOAD_FAILED', message: '卸载没成功' },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const controller = connectBaseEvents(address.port, TOKEN, () => undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    const pending = controller.sendCommand(
      { type: 'plugin:unload', pluginId: 'sample-panel' },
      2000,
    );
    const rejected = await pending.then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejected).toBeInstanceOf(AppError);
    if (!(rejected instanceof AppError)) {
      throw new Error('插件命令失败没有以 AppError 形式传出');
    }
    expect(rejected.code).toBe('UNLOAD_FAILED');
    expect(rejected.message).toContain('卸载没成功');
    controller.close();
  });

  it('close 时等待中的命令被 reject，不兑现成空列表', async () => {
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const controller = connectBaseEvents(address.port, TOKEN, () => undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    const pending = controller.sendCommand({ type: 'plugin:load', pluginId: 'sample-panel' }, 2000);
    controller.close();
    await expect(pending).rejects.toThrow(/连接已关闭|基座连接/);
  });

  it('壳侧把失败整理成带码错误，不吞成空列表', () => {
    const fromRecord = toCommandError({ code: 'PLUGIN_NOT_FOUND', message: '插件不存在' });
    expect(fromRecord.code).toBe('PLUGIN_NOT_FOUND');
    expect(fromRecord.message).toContain('PLUGIN_NOT_FOUND');
    const fromError = toCommandError(new Error('普通失败'));
    expect(fromError.code).toBe('COMMAND_FAILED');
    expect(fromError.message).toContain('COMMAND_FAILED');
  });
});

describe('connectBaseEvents 的设置事件', () => {
  it('settings/changed 把设置视图转给界面', async () => {
    const view: SettingsView = {
      values: { theme: 'dark' },
      origins: { theme: 'local' },
      changedDefaults: [],
      problems: [],
    };
    server = createServer();
    webSocketServer = new WebSocketServer({ server });
    webSocketServer.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'settings/changed', requestId: null, view }));
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }

    const received = new Promise<SettingsView>((resolve) => {
      connectBaseEvents(address.port, TOKEN, () => undefined, undefined, undefined, resolve);
    });
    expect(await received).toEqual(view);
  });
});

describe('connectBaseEvents 的大内容', () => {
  it('超过基座单条上限的命令当场报「太大」，连接不断，后面的命令照常走', async () => {
    // 照基座 ws.ts 的设置：单条超上限按协议断开（1009）。壳里量的上限要和基座的同一个数。
    expect(BASE_MESSAGE_MAX_BYTES).toBe(MAX_WS_PAYLOAD_BYTES);
    server = createServer();
    webSocketServer = new WebSocketServer({ server, maxPayload: MAX_WS_PAYLOAD_BYTES });
    let closes = 0;
    webSocketServer.on('connection', (socket) => {
      socket.on('close', () => {
        closes += 1;
      });
      socket.on('error', () => undefined);
      socket.on('message', (raw: Buffer) => {
        const payload = JSON.parse(raw.toString()) as { requestId: string };
        socket.send(
          JSON.stringify({ type: 'plugins:state', requestId: payload.requestId, plugins: [] }),
        );
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server?.address();
    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('测试服务监听地址不可用');
    }
    const changes: boolean[] = [];
    const controller = connectBaseEvents(address.port, TOKEN, (value) => changes.push(value));
    await new Promise<void>((resolve) => setTimeout(resolve, 120));

    // 随手记整页粘进来三万字：比 20000 字的上限还长，界面没拦住也不能把连接弄断。
    const big = {
      type: 'plugin:event',
      pluginId: 'quick-memo',
      payload: { op: 'memo.add', text: '长'.repeat(30_000) },
    } as const;
    await expect(controller.sendCommand(big as never, 2000)).rejects.toMatchObject({
      code: 'COMMAND_TOO_LARGE',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    expect(closes).toBe(0);
    expect(changes).toEqual([true]);
    await expect(
      controller.sendCommand({ type: 'plugin:load', pluginId: 'quick-memo' }, 2000),
    ).resolves.toEqual([]);
    controller.close();
  });
});
