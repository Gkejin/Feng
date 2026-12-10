// 覆盖：风命令行直写任务库时后台起来，收到「风后台在跑」当场换管道重发这条命令。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { runCli, type Settings, type TaskPipeLink } from './cli.ts';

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

interface TaskCommand {
  pluginId: string;
  event: string;
  payload: {
    op: string;
    action: string;
    actor: { role: string; memberId: string };
    input: Record<string, unknown>;
    requestId: string;
  };
}

function replyOf(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    stopReason: 'stop',
    api: 'openai-completions',
    provider: 'test',
    model: 'test',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: Date.now(),
  };
}

function streamOf(final: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  void Promise.resolve().then(() => {
    stream.push({ type: 'start', partial: final });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

function taskReply(sent: TaskCommand): unknown {
  return {
    states: {
      'task-board/state': {
        state: {
          center: {
            lastResult: {
              requestId: sent.payload.requestId,
              action: sent.payload.action,
              ok: true,
              error: '',
            },
          },
        },
      },
    },
  };
}

function actionsOf(calls: readonly TaskCommand[]): string[] {
  return calls.map((call) => call.payload.action);
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

describe('直写被拒后改走管道', () => {
  it('开工时连不上管道走直写，后台起来后心跳和交回都经管道交上', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'feng-direct-to-pipe-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, '运行'));
    writeFileSync(
      join(dir, '运行', '基座地址.json'),
      JSON.stringify({ pid: 999999, pipe: 'ignored', token: 'new-token' }),
      'utf8',
    );
    const directCalls: TaskCommand[] = [];
    const pipeCalls: TaskCommand[] = [];
    const tokens: string[] = [];
    let pipeAvailable = false;
    let pipeClosed = false;
    const connectTaskPipe = (_path: string, token = ''): Promise<TaskPipeLink> => {
      tokens.push(token);
      if (!pipeAvailable) return Promise.reject(new Error('风没开'));
      return Promise.resolve({
        sendCommand(command: unknown) {
          const sent = command as TaskCommand;
          pipeCalls.push(sent);
          return Promise.resolve(taskReply(sent));
        },
        close() {
          pipeClosed = true;
        },
        isClosed: () => pipeClosed,
      });
    };
    let tick: () => void = () => undefined;
    const setIntervalFn = ((fn: () => void) => {
      tick = fn;
      return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>;
    }) as typeof globalThis.setInterval;
    const clearIntervalFn = (() => {
      tick = () => undefined;
    }) as typeof globalThis.clearInterval;

    const code = await runCli(
      { taskId: 't2052', task: '改一行' },
      {
        settings,
        streamFn: () => streamOf(replyOf('状态：做完，改好了')),
        sessionsDir: dir,
        log: () => undefined,
        env: { FENG_DATA_DIR: dir },
        connectTaskPipe,
        ensureBase: () => Promise.resolve(null),
        openDirectTaskBridge: () =>
          Promise.resolve({
            sendCommand(command: unknown) {
              const sent = command as TaskCommand;
              directCalls.push(sent);
              if (sent.payload.action === 'startBySelf') return Promise.resolve(taskReply(sent));
              pipeAvailable = true;
              return Promise.reject(new Error('风后台在跑，改任务中心走管道'));
            },
          }),
        setIntervalFn,
        clearIntervalFn,
        gitRun: () => Promise.resolve(undefined),
      },
    );
    expect(code).toBe(0);
    expect(actionsOf(directCalls)).toEqual(['startBySelf', 'heartbeat']);
    expect(actionsOf(directCalls)).not.toContain('submit');
    expect(tokens[0]).toBe('new-token');
    expect(actionsOf(pipeCalls)).toContain('heartbeat');
    expect(actionsOf(pipeCalls)).toContain('submit');
    tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(actionsOf(pipeCalls).filter((a) => a === 'heartbeat').length).toBeGreaterThanOrEqual(1);
    expect(pipeClosed).toBe(true);
  });
});
