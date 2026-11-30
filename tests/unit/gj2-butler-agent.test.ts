import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '../../packages/agent-core/node_modules/@earendil-works/pi-ai/dist/index.js';

type FakeMessage = Omit<AssistantMessage, 'stopReason'> & {
  stopReason: 'stop' | 'toolUse';
};

type ApplyButler = (
  ctx: Record<string, unknown>,
  resources?: Record<string, unknown>,
) => (() => void) | Promise<() => void>;

function assistantMessage(overrides: Partial<FakeMessage> = {}): FakeMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    api: 'openai-completions',
    provider: 'fake-local',
    model: 'fake-model',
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
    ...overrides,
  };
}

function streamOf(final: FakeMessage): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: 'start', partial: assistantMessage({ content: [] }) });
    stream.push({ type: 'done', reason: final.stopReason, message: final });
  });
  return stream;
}

function toolCallMessage(name: string, args: Record<string, unknown>): FakeMessage {
  return assistantMessage({
    content: [
      { type: 'toolCall', id: `call-${name}`, name, arguments: args },
    ] as AssistantMessage['content'],
    stopReason: 'toolUse',
  });
}

function textMessage(text: string): FakeMessage {
  return assistantMessage({ content: [{ type: 'text', text }], stopReason: 'stop' });
}

function createSettings(initial: Record<string, unknown>) {
  const values = { ...initial };
  return {
    values,
    get: vi.fn((key: string) => values[key]),
    all: vi.fn(() => ({ values: { ...values } })),
    set: vi.fn((key: string, value: unknown) => {
      values[key] = value;
      return { applied: true };
    }),
  };
}

function createCtx() {
  const emit = vi.fn();
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const effectCleanups: (() => void)[] = [];
  const ctx = {
    emit,
    on: vi.fn((event: string, listener: (payload: unknown) => unknown) => {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
      return () =>
        listeners.set(
          event,
          current.filter((item) => item !== listener),
        );
    }),
    effect: vi.fn((factory: () => () => void) => {
      effectCleanups.push(factory());
    }),
    emitCalls: emit,
    listeners,
    effectCleanups,
  };
  return ctx;
}

async function settle() {
  for (let index = 0; index < 20; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function latestState(ctx: ReturnType<typeof createCtx>) {
  const calls = ctx.emit.mock.calls.filter((call) => call[0] === 'butler/state');
  expect(calls.length).toBeGreaterThan(0);
  const last = calls[calls.length - 1];
  if (last === undefined) {
    throw new Error('没有 butler/state 事件');
  }
  return last[1] as {
    type: string;
    pluginId: string;
    state: {
      answer: string;
      pendingConfirmation: null | {
        toolId: string;
        status: string;
        settings: { key: string; oldValue: unknown; newValue: unknown }[];
      };
      providers: { name: string; type: string; secretRef: number; secret?: string }[];
      pluginToggles: Record<string, boolean>;
      lastError: string;
    };
  };
}

async function command(
  ctx: ReturnType<typeof createCtx>,
  payload: Record<string, unknown>,
): Promise<void> {
  const listener = ctx.listeners.get('butler/command')?.[0];
  expect(listener).toBeTypeOf('function');
  listener?.(payload);
  await settle();
}

describe('GJ2 管家智能体循环', () => {
  let applyButler: ApplyButler;

  beforeEach(async () => {
    const module = await import('../../plugins/butler/server/index.mjs');
    applyButler = module.default;
  });

  it('只读问题：假模型调读设置再回答，状态里有回答', async () => {
    let calls = 0;
    const streamFn = () => {
      calls += 1;
      return calls === 1
        ? streamOf(toolCallMessage('BUTLER-004', { key: 'theme' }))
        : streamOf(textMessage('已从管家读到 system，可以回答。'));
    };

    const ctx = createCtx();
    const settings = createSettings({ theme: 'system' });
    Object.assign(ctx, { 'settings:service': settings });
    const dispose = await applyButler(ctx, {
      provide: vi.fn(),
      butlerStreamFn: streamFn,
    });

    await command(ctx, { op: 'ask', question: '当前主题是什么？' });

    expect(calls).toBe(2);
    expect(latestState(ctx).state.answer).toContain('system');
    expect(latestState(ctx).state.pendingConfirmation).toBeNull();
    expect(latestState(ctx).state.lastError).toBe('');
    dispose();
  });

  it('写设置：先出待确认卡，取消不改，确认后才改', async () => {
    let calls = 0;
    const streamFn = () =>
      streamOf(
        toolCallMessage('BUTLER-005', {
          key: 'theme',
          newValue: 'dark',
          oldValue: '模型乱给的旧值',
        }),
      );

    const ctx = createCtx();
    const settings = createSettings({ theme: 'system' });
    Object.assign(ctx, { 'settings:service': settings });
    const resources = {
      provide: vi.fn(),
      butlerStreamFn: () => {
        calls += 1;
        return streamFn();
      },
    };
    const dispose = await applyButler(ctx, resources);

    await command(ctx, { op: 'ask', question: '把主题改成深色' });

    expect(calls).toBe(1);
    expect(settings.get).toHaveBeenCalledWith('theme');
    expect(settings.set).not.toHaveBeenCalled();
    expect(settings.values['theme']).toBe('system');
    const card = latestState(ctx).state.pendingConfirmation;
    expect(card?.toolId).toBe('BUTLER-005');
    expect(card?.status).toBe('待确认');
    expect(card?.settings[0]?.oldValue).toBe('system');
    expect(card?.settings[0]?.newValue).toBe('dark');

    await command(ctx, { op: 'cancel' });
    expect(latestState(ctx).state.pendingConfirmation).toBeNull();
    expect(settings.set).not.toHaveBeenCalled();
    expect(settings.values['theme']).toBe('system');

    calls = 0;
    await command(ctx, { op: 'ask', question: '再把主题改成深色' });
    expect(latestState(ctx).state.pendingConfirmation?.toolId).toBe('BUTLER-005');
    await command(ctx, { op: 'confirm' });

    expect(settings.set).toHaveBeenCalledTimes(1);
    expect(settings.set).toHaveBeenCalledWith('theme', 'dark');
    expect(settings.values['theme']).toBe('dark');
    expect(latestState(ctx).state.pendingConfirmation).toBeNull();
    dispose();
  });

  it('服务商配置只留编号，不存密钥内容；发状态走 butler/state', async () => {
    const ctx = createCtx();
    const settings = createSettings({});
    Object.assign(ctx, { 'settings:service': settings });
    const provide = vi.fn(() => ({ dispose: vi.fn() }));
    const dispose = await applyButler(ctx, {
      provide,
      providerConfigs: [
        {
          name: 'fake-openai',
          type: 'openai-compatible',
          baseUrl: 'http://127.0.0.1:0/v1',
          model: 'fake-model',
          secretRef: 42,
        },
      ],
    });

    expect(provide).toHaveBeenCalledWith('allowlist', expect.any(Object));
    await command(ctx, { op: 'state' });
    const state = latestState(ctx).state;
    expect(state.providers).toEqual([
      {
        name: 'fake-openai',
        type: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:0/v1',
        model: 'fake-model',
        secretRef: 42,
      },
    ]);
    expect(Object.keys(state.providers[0] ?? {})).not.toContain('secret');
    expect(ctx.emit.mock.calls.some((call) => call[0] === 'butler/state')).toBe(true);
    dispose();
  });
});
