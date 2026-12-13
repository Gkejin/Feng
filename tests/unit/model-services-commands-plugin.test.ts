import { describe, expect, it, vi } from 'vitest';

const commandsUrl = new URL('../../plugins/model-services/server/commands.mjs', import.meta.url)
  .href;
const indexUrl = new URL('../../plugins/model-services/server/index.mjs', import.meta.url).href;
const { MODEL_SERVICES_COMMAND_EVENT, MODEL_SERVICES_STATE_EVENT, handleModelServicesCommand } =
  (await import(commandsUrl)) as {
    MODEL_SERVICES_COMMAND_EVENT: string;
    MODEL_SERVICES_STATE_EVENT: string;
    handleModelServicesCommand: (
      ctx: FakeCtx,
      service: Record<string, unknown>,
      payload: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };
const { default: applyModelServices } = (await import(indexUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

type Listener = (payload: Record<string, unknown>) => unknown;

interface FakeCtx {
  on(event: string, listener: Listener): () => void;
  emit(event: string, payload: Record<string, unknown>): void;
  [key: string]: unknown;
}

interface Harness {
  ctx: FakeCtx;
  states: { event: string; payload: Record<string, unknown> }[];
  calls: { op: string; args: unknown[] }[];
  service: Record<string, unknown>;
  listeners(): Listener[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeHarness(): Harness {
  const listeners = new Map<string, Set<Listener>>();
  const states: { event: string; payload: Record<string, unknown> }[] = [];
  const calls: { op: string; args: unknown[] }[] = [];
  const ctx: FakeCtx = {
    on(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
      };
    },
    emit(event, payload) {
      states.push({ event, payload });
    },
  };
  const service: Record<string, unknown> = {};
  for (const op of ['list', 'save', 'remove', 'clearKey', 'test', 'choose']) {
    service[op] = vi.fn((...args: unknown[]) => {
      calls.push({ op, args });
      return Promise.resolve({ op, args });
    });
  }
  return {
    ctx,
    states,
    calls,
    service,
    listeners: () => [...(listeners.get(MODEL_SERVICES_COMMAND_EVENT) ?? [])],
  };
}

function lastState(h: Harness): Record<string, unknown> {
  const last = h.states.at(-1);
  expect(last?.event).toBe(MODEL_SERVICES_STATE_EVENT);
  return isRecord(last?.payload) ? last.payload : {};
}

describe('模型服务插件命令事件', () => {
  it('命令通道名和状态通道名固定', () => {
    expect(MODEL_SERVICES_COMMAND_EVENT).toBe('model-services/command');
    expect(MODEL_SERVICES_STATE_EVENT).toBe('model-services/state');
  });

  it('list 转发到服务并回原样结果', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, { op: 'list' });
    expect(h.calls[0]?.op).toBe('list');
    expect(h.calls[0]?.args).toEqual([]);
    expect(state['ok']).toBe(true);
    expect(isRecord(state['result']) && state['result']['op']).toBe('list');
    expect(lastState(h)['result']).toBe(state['result']);
  });

  it('save 把整条服务资料转给服务', async () => {
    const h = makeHarness();
    const input = { name: 'DeepSeek', type: 'openai-compatible', enabled: true };
    const state = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'save',
      service: input,
    });
    expect(h.calls[0]?.op).toBe('save');
    expect(h.calls[0]?.args).toEqual([input]);
    expect(state['ok']).toBe(true);
  });

  it('save 的免密标记随服务资料一起转成消息', async () => {
    const h = makeHarness();
    const input = { name: 'Ollama', type: 'openai-compatible', enabled: true };
    const state = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'save',
      service: input,
      noKey: true,
    });
    const forwarded = { ...input, noKey: true };
    expect(h.calls[0]?.args).toEqual([forwarded]);
    expect(isRecord(state['result']) && state['result']['args']).toEqual([forwarded]);
    expect(state['ok']).toBe(true);
  });

  it('remove / clearKey / test 把服务编号转给服务', async () => {
    for (const op of ['remove', 'clearKey', 'test']) {
      const h = makeHarness();
      const state = await handleModelServicesCommand(h.ctx, h.service, { op, id: 'svc-1' });
      expect(h.calls[0]?.op).toBe(op);
      expect(h.calls[0]?.args).toEqual(['svc-1']);
      expect(state['ok']).toBe(true);
    }
  });

  it('choose 把目标和选用串转给服务', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'choose',
      target: 'feng',
      choice: 'svc-1/model',
    });
    expect(h.calls[0]?.op).toBe('choose');
    expect(h.calls[0]?.args).toEqual(['feng', 'svc-1/model']);
    expect(state['ok']).toBe(true);
  });

  it('setKey 只回错误，绝不转给服务、绝不碰明文', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'setKey',
      id: 'svc-1',
      apiKey: 'sk-should-not-reach-plugin',
    });
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('新密钥只在外壳保存，不经插件命令');
    expect(h.calls).toEqual([]);
    expect(JSON.stringify(h.states)).not.toContain('sk-should-not-reach-plugin');
    expect(lastState(h)['error']).toBe(state['error']);
  });

  it('回执回显外壳给的 requestId，成功失败都回', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'list',
      requestId: 'model-services-req-7',
    });
    expect(state['requestId']).toBe('model-services-req-7');
    expect(lastState(h)['requestId']).toBe('model-services-req-7');

    const failed = await handleModelServicesCommand(h.ctx, h.service, {
      op: 'unknown',
      requestId: 'model-services-req-8',
    });
    expect(failed['ok']).toBe(false);
    expect(failed['requestId']).toBe('model-services-req-8');
    expect(lastState(h)['requestId']).toBe('model-services-req-8');
  });

  it('没给 requestId 时回执不硬塞这一项', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, { op: 'list' });
    expect('requestId' in state).toBe(false);
  });

  it('不认识的 op 回错误文案', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(h.ctx, h.service, { op: 'unknown' });
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('模型服务命令格式不对');
    expect(h.calls).toEqual([]);
  });

  it('空载荷回错误文案而不是抛出去', async () => {
    const h = makeHarness();
    const state = await handleModelServicesCommand(
      h.ctx,
      h.service,
      null as unknown as Record<string, unknown>,
    );
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('模型服务命令格式不对');
  });

  it('服务抛错时转成带错误文案的状态回执', async () => {
    const h = makeHarness();
    h.service['list'] = vi.fn(() => Promise.reject(new Error('设置服务不可用')));
    const state = await handleModelServicesCommand(h.ctx, h.service, { op: 'list' });
    expect(state['ok']).toBe(false);
    expect(state['error']).toBe('设置服务不可用');
  });

  it('插件入口注册命令监听器并在卸载时解绑', () => {
    const listeners = new Map<string, Set<Listener>>();
    const ctx = {
      'settings:service': {
        all: () => Promise.resolve({ values: {} }),
        setMany: () => Promise.resolve({ applied: [], rejected: [] }),
      },
      on(event: string, listener: Listener) {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(event, set);
        return () => {
          set.delete(listener);
        };
      },
      emit: () => undefined,
      askHost: () => Promise.resolve({ state: 'unconfigured', maskedTail: null }),
    };
    const resources = {
      provide: () => ({ dispose: () => undefined }),
      askHost: () => Promise.resolve({ state: 'unconfigured', maskedTail: null }),
    };
    const dispose = applyModelServices(ctx, resources);
    expect(listeners.get(MODEL_SERVICES_COMMAND_EVENT)?.size).toBe(1);
    dispose();
    expect(listeners.get(MODEL_SERVICES_COMMAND_EVENT)?.size).toBe(0);
    dispose();
    expect(listeners.get(MODEL_SERVICES_COMMAND_EVENT)?.size).toBe(0);
  });
});
