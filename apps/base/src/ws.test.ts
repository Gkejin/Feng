import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { TOKEN_HEADER, MAX_PLUGIN_COMMAND_FIELDS } from '@feng/contracts';
import type { WebSocketServer } from 'ws';
import { WebSocket } from 'ws';
import { startBaseServer } from './http';
import { MAX_WS_PAYLOAD_BYTES } from './request-guard';
import { attachWebSocket } from './ws';

const TOKEN = 'b'.repeat(64);
let server: Server | undefined;
let webSocketServer: WebSocketServer | undefined;
const clients: WebSocket[] = [];

afterEach(async () => {
  for (const client of clients) {
    client.terminate();
  }
  clients.length = 0;
  webSocketServer?.close();
  webSocketServer = undefined;
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
    server = undefined;
  }
});

describe('基座 WebSocket 接口', () => {
  it('正确口令能连上 /events', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    webSocketServer = attachWebSocket(started.server, TOKEN);
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    clients.push(client);
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('error', () => resolve('error'));
    });
    expect(outcome).toBe('open');
  });

  it('错误口令被拒绝', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    webSocketServer = attachWebSocket(started.server, TOKEN);
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: 'wrong' },
    });
    clients.push(client);
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_request, response) => {
        resolve(`status:${response.statusCode}`);
      });
      client.once('error', () => resolve('error'));
    });
    expect(outcome).toBe('status:401');
  });

  it('口令正确但 Host 不是本机端口时拒绝升级', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    webSocketServer = attachWebSocket(started.server, TOKEN);
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: TOKEN, host: `evil.example:${started.port}` },
    });
    clients.push(client);
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_request, response) => {
        resolve(`status:${response.statusCode}`);
      });
      client.once('error', () => resolve('error'));
    });
    expect(outcome).toBe('status:403');
  });

  it('口令正确但 Origin 不是本应用时拒绝升级', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    webSocketServer = attachWebSocket(started.server, TOKEN);
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: TOKEN, origin: 'https://evil.example' },
    });
    clients.push(client);
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_request, response) => {
        resolve(`status:${response.statusCode}`);
      });
      client.once('error', () => resolve('error'));
    });
    expect(outcome).toBe('status:403');
  });

  it('其他路径不升级为 WebSocket', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    webSocketServer = attachWebSocket(started.server, TOKEN);
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/other`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    clients.push(client);
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_request, response) => {
        resolve(`status:${response.statusCode}`);
      });
      client.once('error', () => resolve('error'));
    });
    expect(outcome).not.toBe('open');
  });
});

describe('基座插件命令桥', () => {
  it('连上先收到插件清单，命令能回给内核，广播能到达客户端', async () => {
    const started = await startBaseServer(TOKEN);
    server = started.server;
    const received: unknown[] = [];
    const commands: string[] = [];
    webSocketServer = attachWebSocket(started.server, TOKEN, {
      snapshot: () => [
        {
          pluginId: 'sample-panel',
          title: '示例面板',
          url: '/plugins/sample-panel/client/index.js',
        },
      ],
      onCommand: (command) => commands.push(`${command.type}:${command.pluginId}`),
    });
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
      headers: { [TOKEN_HEADER]: TOKEN },
    });
    clients.push(client);
    client.on('message', (data: Buffer | string) => {
      received.push(JSON.parse(data.toString()) as unknown);
    });
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => resolve());
      client.once('error', () => reject(new Error('连接失败')));
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 120));

    expect(received[0]).toMatchObject({ type: 'plugins:state', requestId: null });
    client.send(
      JSON.stringify({
        type: 'plugin:load',
        pluginId: 'sample-panel',
        requestId: 'req-1',
      }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    expect(commands).toEqual(['plugin:load:sample-panel']);

    const { broadcastPluginState } = await import('./ws');
    broadcastPluginState(webSocketServer, [], 'req-1');
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    expect(received.at(-1)).toMatchObject({ type: 'plugins:state', requestId: 'req-1' });
  });
});

async function connectWithBridge(): Promise<{
  port: number;
  client: WebSocket;
  commands: string[];
}> {
  const started = await startBaseServer(TOKEN);
  server = started.server;
  const commands: string[] = [];
  webSocketServer = attachWebSocket(started.server, TOKEN, {
    snapshot: () => [],
    onCommand: (command) => commands.push(`${command.type}:${command.pluginId}`),
  });
  const client = new WebSocket(`ws://127.0.0.1:${started.port}/events`, {
    headers: { [TOKEN_HEADER]: TOKEN },
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once('open', () => resolve());
    client.once('error', () => reject(new Error('连接失败')));
  });
  return { port: started.port, client, commands };
}

describe('消息体量与命令字段封顶（第 21 步）', () => {
  it('单条消息超过 64KB 被断开，按 1009 走', async () => {
    expect(MAX_WS_PAYLOAD_BYTES).toBe(64 * 1024);
    const { client } = await connectWithBridge();
    // 超限是预期内的报错，ws 客户端会先抛 error 再断开，这里收掉，别让 vitest 判成未处理异常。
    client.on('error', () => undefined);
    const outcome = new Promise<number | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 2000);
      client.once('close', (code: number) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    client.send('x'.repeat(MAX_WS_PAYLOAD_BYTES + 1024));
    expect(await outcome).toBe(1009);
  });

  it('字段数超过上限的命令不交给内核', async () => {
    const { client, commands } = await connectWithBridge();
    const overLimit: Record<string, unknown> = {
      type: 'plugin:load',
      pluginId: 'sample-panel',
      requestId: 'req-2',
    };
    for (let index = 0; index <= MAX_PLUGIN_COMMAND_FIELDS; index += 1) {
      overLimit[`extra${index}`] = index;
    }
    client.send(JSON.stringify(overLimit));
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(commands).toEqual([]);

    client.send(
      JSON.stringify({ type: 'plugin:load', pluginId: 'sample-panel', requestId: 'req-3' }),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    expect(commands).toEqual(['plugin:load:sample-panel']);
  });
});
