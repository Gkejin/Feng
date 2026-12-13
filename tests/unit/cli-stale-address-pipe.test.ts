// 基座地址文件过期时，命令行仍要把任务状态经管道交给开着的风，不能直写任务库。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { TASK_MCP_PROTOCOL, taskMcpPipeName } from '@feng/contracts';
import { runCli, type Settings } from '../../apps/风/src/cli.ts';

interface Rpc {
  protocol?: string;
  token?: string;
  id?: string;
  command?: {
    type?: string;
    pluginId?: string;
    event?: string;
    payload?: { op?: string; action?: string; requestId?: string; [key: string]: unknown };
  };
}

type Command = NonNullable<Rpc['command']>;

const settings: Settings = {
  模型: {
    服务: 'magpie',
    接口: 'anthropic-messages',
    地址: 'http://127.0.0.1:3425',
    模型名: 'group/group',
    密钥: 'test-key-not-real',
    上下文窗口: 200000,
    单次最多输出: 32000,
  },
  工具: {},
};

function message(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'anthropic-messages',
    provider: 'magpie',
    model: 'group/group',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  };
}

function streamOf(text: string) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: message('') });
    stream.push({ type: 'done', reason: 'stop', message: message(text) });
  });
  return stream;
}

/** 已装版后台的替身：只认空令牌；旧令牌当场回「令牌不对」，和真后台一样。 */
async function startFakeBackend(): Promise<{
  path: string;
  seen: { token: string; command: Command }[];
  close: () => Promise<void>;
}> {
  const path = taskMcpPipeName(`cli-stale-${process.pid}-${Math.random().toString(16).slice(2)}`);
  const seen: { token: string; command: Command }[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const request = JSON.parse(line) as Rpc;
        const reply = (ok: boolean, result: unknown, error?: string) =>
          socket.write(
            JSON.stringify({ protocol: TASK_MCP_PROTOCOL, id: request.id, ok, result, error }) +
              '\n',
          );
        if (request.protocol !== TASK_MCP_PROTOCOL) continue;
        if (request.token !== '') {
          reply(false, null, '令牌不对');
          continue;
        }
        const command = request.command ?? {};
        seen.push({ token: request.token ?? '', command });
        const payload = command.payload ?? {};
        if (payload.op === 'state') {
          reply(true, { states: { 'task-board/state': { state: { center: {} } } } });
        } else {
          reply(true, {
            states: {
              'task-board/state': {
                state: {
                  center: {
                    lastResult: {
                      requestId: payload.requestId,
                      action: payload.action,
                      ok: true,
                      error: '',
                    },
                  },
                },
              },
            },
          });
        }
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((ready, fail) => {
    server.once('error', fail);
    server.listen(path, () => {
      server.off('error', fail);
      ready();
    });
  });
  return {
    path,
    seen,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

describe('命令行带 --task-id：基座地址过期时仍走管道', () => {
  const made: string[] = [];
  const saved: Record<string, string | undefined> = {};
  afterEach(() => {
    for (const key of Object.keys(saved)) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('地址文件里 pid 已死、后台在管道上应答：开工和交回都经管道，不直写任务库', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-stale-address-'));
    made.push(dir);
    mkdirSync(join(dir, '运行'), { recursive: true });
    // pid 是不存在的进程，令牌是开发版留下的旧值，也没有可用的 pipe 字段：默认管道才是已装版后台那条。
    writeFileSync(
      join(dir, '运行', '基座地址.json'),
      JSON.stringify({
        port: 32109,
        token: '开发版旧令牌',
        pid: 99999999,
        version: 'dev-stale',
        startedAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const backend = await startFakeBackend();
    for (const key of ['FENG_MCP_PIPE', 'FENG_DATA_DIR', 'FENG_NO_AUTOSTART']) {
      saved[key] = process.env[key];
    }
    // 管道名经 FENG_MCP_PIPE 覆盖：和数据文件夹算出来的名字无关，照样是同一条已装版管道。
    process.env['FENG_MCP_PIPE'] = backend.path;
    process.env['FENG_DATA_DIR'] = dir;
    process.env['FENG_NO_AUTOSTART'] = '1';

    let directOpened = false;
    const directCalls: string[] = [];
    const code = await runCli(
      { task: '改一行', taskId: 't434', who: '风' },
      {
        settings,
        streamFn: () => streamOf('状态：做完'),
        sessionsDir: (() => {
          const sessions = mkdtempSync(join(tmpdir(), 'cli-stale-sessions-'));
          made.push(sessions);
          return sessions;
        })(),
        log: () => undefined,
        env: { FENG_DATA_DIR: dir, FENG_NO_AUTOSTART: '1' },
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () => {
          directOpened = true;
          return Promise.resolve({
            sendCommand: (command: unknown) => {
              directCalls.push((command as Command).payload?.action ?? '?');
              return Promise.resolve({});
            },
          });
        },
      },
    );

    try {
      expect(code).toBe(0);
      expect(directOpened).toBe(false);
      expect(directCalls).toEqual([]);
      const centerActions = backend.seen
        .filter((item) => item.command.payload?.op === 'center')
        .map((item) => item.command.payload?.action);
      // 执行阶段夹零或多条 heartbeat 心跳；去掉心跳后仍严格是领活 → 交回。
      const nonHeartbeat = centerActions.filter((a) => a !== 'heartbeat');
      expect(nonHeartbeat).toEqual(['startBySelf', 'submit']);
      // 心跳只夹在中间，首尾仍是领活与交回；全部走空令牌这条通道（见下）。
      expect(centerActions[0]).toBe('startBySelf');
      expect(centerActions[centerActions.length - 1]).toBe('submit');
      // 探通用的是空令牌，后续命令也全走这条空令牌连接；旧令牌一条都没发。
      expect(backend.seen.every((item) => item.token === '')).toBe(true);
      expect(backend.seen[0]?.command.payload?.op).toBe('state');
    } finally {
      await backend.close();
    }
  });
});
