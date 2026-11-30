import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import apply from '../../plugins/acp-driver/server/index.mjs';
import type { AcpDriverContext, AcpDriverResources } from '../../plugins/acp-driver/driver.mjs';
import {
  createTrafficRecorder,
  type AcpTrafficFrame,
  type AcpTrafficReadOptions,
} from '../../plugins/acp-driver/traffic.mjs';

const COMMAND_EVENT = 'acp/command';
const TRAFFIC_EVENT = 'acp-driver/traffic';

class FakeStdout extends EventEmitter {
  setEncoding(): void {
    // 测试里的 data 已经是字符串，不需要真实转码。
  }
}

interface EmittedEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface PluginHarness {
  readonly ctx: AcpDriverContext;
  readonly output: FakeStdout;
  readonly resources: AcpDriverResources;
  readonly listeners: Map<string, ((payload: unknown) => void)[]>;
  readonly emitted: EmittedEvent[];
  readonly disposedEvents: Set<string>;
  emitLine(line: string): void;
  emitCommand(op: string, payload?: Record<string, unknown>): Promise<void>;
  readTraffic(sessionId: string, options?: AcpTrafficReadOptions): Promise<AcpTrafficFrame[]>;
}

function createPluginHarness(sessionId = 's1'): PluginHarness {
  const output = new FakeStdout();
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const emitted: EmittedEvent[] = [];
  const disposedEvents = new Set<string>();
  function emitLine(line: string): void {
    output.emit('data', `${line}\n`);
  }
  const job = {
    stdin: {
      write(text: string): boolean {
        const message = JSON.parse(text) as { id?: number; method?: string };
        queueMicrotask(() => {
          if (typeof message.id !== 'number' || typeof message.method !== 'string') {
            return;
          }
          const id = message.id;
          if (message.method === 'initialize') {
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: { protocolVersion: 'v2' },
              }),
            );
          } else if (message.method === 'session/resume') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId } }));
          } else if (message.method === 'session/new') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId } }));
          } else if (message.method === 'session/prompt') {
            emitLine(
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '来自假成员' },
                  },
                },
              }),
            );
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }));
          } else if (message.method === 'session/close') {
            emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
          }
        });
        return true;
      },
    },
    stdout: output,
    dispose(): Promise<void> {
      // 假作业没有真实进程。
      return Promise.resolve();
    },
    killParent(): void {
      // 假作业没有真实进程。
      return;
    },
  };
  const resources: AcpDriverResources = {
    job: { spawn: () => Promise.resolve(job) },
  };
  const ctx: AcpDriverContext = {
    emit(type, payload) {
      emitted.push({ type, payload });
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return {
        dispose(): void {
          disposedEvents.add(event);
          const index = list.indexOf(listener);
          if (index >= 0) {
            list.splice(index, 1);
          }
        },
      };
    },
  };
  async function emitCommand(op: string, payload: Record<string, unknown> = {}): Promise<void> {
    const calls = (listeners.get(COMMAND_EVENT) ?? []).map((listener) =>
      Promise.resolve(
        listener({
          type: COMMAND_EVENT,
          pluginId: 'dispatch',
          targetPluginId: 'acp-driver',
          ...payload,
          op,
        }),
      ),
    );
    await Promise.all(calls);
  }
  async function readTraffic(
    session: string,
    options: AcpTrafficReadOptions = {},
  ): Promise<AcpTrafficFrame[]> {
    await emitCommand('listTraffic', { sessionId: session, ...options });
    const event = [...emitted]
      .reverse()
      .find((item) => item.type === TRAFFIC_EVENT && item.payload['sessionId'] === session);
    return (event?.payload['frames'] as AcpTrafficFrame[] | undefined) ?? [];
  }
  return {
    ctx,
    output,
    resources,
    listeners,
    emitted,
    disposedEvents,
    emitLine,
    emitCommand,
    readTraffic,
  };
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await predicate()) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error('等待 ACP 流量落地超时');
}

describe('M19 ACP 流量检查器', () => {
  it('命令事件取到发请求、收通知、收响应，并按 id 配对', async () => {
    const harness = createPluginHarness();
    const disposePlugin = await apply(harness.ctx, harness.resources);
    try {
      await harness.emitCommand('prompt', { sessionId: 's1', text: '检查流量' });
      await waitFor(async () => (await harness.readTraffic('s1')).length >= 3);
      const frames = await harness.readTraffic('s1');
      const request = frames.find(
        (frame) => frame.direction === '发出' && frame.method === 'session/prompt',
      );
      const notification = frames.find(
        (frame) => frame.kind === '通知' && frame.method === 'session/update',
      );
      const response = frames.find(
        (frame) => frame.direction === '收到' && frame.kind === '响应' && frame.id === request?.id,
      );
      expect(request).toBeDefined();
      expect(notification).toBeDefined();
      expect(response).toBeDefined();
      expect(request?.kind).toBe('请求');
      expect(response?.pairedWith).toBe(request?.seq);
      expect(request?.pairedWith).toBe(response?.seq);
      expect(notification?.pairedWith).toBeNull();
      expect(
        frames.some((frame) => frame.direction === '收到' && frame.method === 'session/prompt'),
      ).toBe(false);
      const notifications = await harness.readTraffic('s1', { kind: '通知' });
      expect(notifications.every((frame) => frame.kind === '通知')).toBe(true);
      const latest = await harness.readTraffic('s1', { limit: 1 });
      expect(latest).toHaveLength(1);
      expect(latest[0]?.seq).toBe(frames.at(-1)?.seq);
    } finally {
      await disposePlugin();
    }
  });

  it('坏 JSON 经命令事件读到 -32700，缺 jsonrpc 读到 -32600', async () => {
    const harness = createPluginHarness();
    const disposePlugin = await apply(harness.ctx, harness.resources);
    try {
      await harness.emitCommand('prompt', { sessionId: 's1', text: '坏行检查' });
      await waitFor(async () => (await harness.readTraffic('s1')).length >= 3);
      harness.emitLine('{not-json');
      harness.emitLine(JSON.stringify({ id: 0, method: 'session/update', params: {} }));
      await waitFor(async () => (await harness.readTraffic('s1')).length >= 5);
      const invalid = (await harness.readTraffic('s1', { kind: '无效' })).slice(-2);
      expect(invalid).toHaveLength(2);
      expect(invalid[0]?.errorCode).toBe(-32700);
      expect(invalid[0]?.reason).toContain('JSON');
      expect(invalid[1]?.errorCode).toBe(-32600);
      expect(invalid[1]?.reason).toContain('jsonrpc');
    } finally {
      await disposePlugin();
    }
  });

  it('超过上限只留最新帧，默认上限为 500', () => {
    const recorder = createTrafficRecorder({ limit: 2 });
    for (let index = 1; index <= 5; index += 1) {
      recorder.record(
        'limit-session',
        '发出',
        JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { index } }),
      );
    }
    const frames = recorder.listTraffic('limit-session');
    expect(frames.map((frame) => frame.seq)).toEqual([4, 5]);
    expect(recorder.listTraffic('limit-session', { limit: 1 }).map((frame) => frame.seq)).toEqual([
      5,
    ]);
    expect(createTrafficRecorder().listTraffic('empty-session')).toEqual([]);
  });

  it('假密钥不进帧原文', () => {
    const fakeKey = 'sk-TESTABCDEF123456';
    const recorder = createTrafficRecorder();
    recorder.record(
      'redact-session',
      '发出',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'session/prompt',
        params: { text: `token ${fakeKey}` },
      }),
    );
    const frame = recorder.listTraffic('redact-session')[0];
    expect(frame?.raw).not.toContain(fakeKey);
    expect(frame?.raw).toContain('«redacted');
  });

  it('会话结束清该会话，插件卸载清全部并释放命令监听', async () => {
    const harness = createPluginHarness();
    const traffic = createTrafficRecorder();
    const disposePlugin = await apply(harness.ctx, harness.resources, { traffic });
    try {
      await harness.emitCommand('prompt', { sessionId: 's1', text: '卸载检查' });
      await waitFor(async () => (await harness.readTraffic('s1')).length >= 3);
      await harness.emitCommand('clearTraffic', { sessionId: 's1' });
      expect(await harness.readTraffic('s1')).toEqual([]);
      await harness.emitCommand('prompt', { sessionId: 's1', text: '关闭检查' });
      await waitFor(async () => (await harness.readTraffic('s1')).length >= 3);
      await harness.emitCommand('close', { sessionId: 's1' });
      await waitFor(async () => (await harness.readTraffic('s1')).length === 0);
    } finally {
      await disposePlugin();
    }
    expect(harness.disposedEvents.has(COMMAND_EVENT)).toBe(true);
    expect(traffic.listTraffic('s1')).toEqual([]);
  });
});
