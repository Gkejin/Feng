import { describe, expect, it } from 'vitest';

// 存分工规则出错时要回一帧带原因的状态：界面靠这帧把「正在存…」收掉并显示原因。

const serverUrl = new URL('../../plugins/dispatch-rules/server/index.mjs', import.meta.url).href;
const { default: applyDispatchRules } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<unknown>;
};

const COMMAND_EVENT = 'dispatch-rules/command';
const STATE_EVENT = 'dispatch-rules/state';
const STORE_SERVICE = 'dispatch-rules:store';

type Listener = (payload: Record<string, unknown>) => void;

interface HarnessEvent {
  event: string;
  payload: Record<string, unknown>;
}

interface Harness {
  service: { get(): Record<string, unknown> };
  command(op: string, payload?: Record<string, unknown>): void;
  states(): Record<string, unknown>[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function makeHarness(onSave: (record: unknown) => void): Promise<Harness> {
  const listeners = new Map<string, Listener[]>();
  const events: HarnessEvent[] = [];
  let provided: Record<string, unknown> | null = null;

  const ctx: Record<string, unknown> = {
    emit(event: string, payload: Record<string, unknown>) {
      events.push({ event, payload });
      for (const handler of [...(listeners.get(event) ?? [])]) {
        handler(payload);
      }
    },
    on(event: string, handler: Listener) {
      const current = [...(listeners.get(event) ?? []), handler];
      listeners.set(event, current);
      return () => {
        listeners.set(
          event,
          current.filter((item) => item !== handler),
        );
      };
    },
  };
  ctx[STORE_SERVICE] = {
    get: () => null,
    set: (record: unknown) => {
      onSave(record);
    },
  };
  const resources = {
    provide(_name: string, value: unknown) {
      provided = isRecord(value) ? value : null;
      return { dispose: () => undefined };
    },
  };

  await applyDispatchRules(ctx, resources);
  if (provided === null) {
    throw new Error('插件没有提供派活规则服务');
  }
  const service = provided as Harness['service'];
  return {
    service,
    command(op, payload = {}) {
      for (const handler of [...(listeners.get(COMMAND_EVENT) ?? [])]) {
        handler({ op, ...payload });
      }
    },
    states() {
      return events
        .filter((item) => item.event === STATE_EVENT)
        .map((item) => (isRecord(item.payload['state']) ? item.payload['state'] : {}));
    },
  };
}

function setStates(harness: Harness): Record<string, unknown>[] {
  return harness.states().filter((state) => state['op'] === 'set');
}

const twoMembers = {
  members: [
    { memberId: 'antigravity', enabled: true },
    { memberId: 'marvis', enabled: true },
  ],
};

describe('dispatch-rules/server 存规则出错', () => {
  it('写盘失败时回一帧 op=set 带原因的，不再什么都不回', async () => {
    const harness = await makeHarness(() => {
      throw new Error('磁盘写满了，存档没写成');
    });

    harness.command('set', { data: { ...twoMembers, chatDefaultTarget: 'antigravity' } });

    const frames = setStates(harness);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.['error']).toBe('磁盘写满了，存档没写成');
  });

  it('整理规则时抛错也回一帧带原因的', async () => {
    const harness = await makeHarness(() => undefined);
    const broken = {
      get taskTags(): never {
        throw new Error('规则里的任务标签读不出来');
      },
    };

    harness.command('set', { data: broken });

    const frames = setStates(harness);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.['error']).toBe('规则里的任务标签读不出来');
  });

  it('报错里没带原因也回一帧说明服务端没给原因', async () => {
    const harness = await makeHarness(() => {
      throw new Error('');
    });

    harness.command('set', { data: twoMembers });

    const frames = setStates(harness);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.['error']).toBe('服务端没有给出原因');
  });

  it('写盘失败后内存和读回的规则还是上一份存好的', async () => {
    let failing = false;
    const harness = await makeHarness(() => {
      if (failing) throw new Error('磁盘满了');
    });

    harness.command('set', { data: { ...twoMembers, chatDefaultTarget: 'antigravity' } });
    expect(harness.service.get()['chatDefaultTarget']).toBe('antigravity');

    failing = true;
    harness.command('set', { data: { ...twoMembers, chatDefaultTarget: 'marvis' } });

    const frames = setStates(harness);
    expect(frames).toHaveLength(2);
    expect(frames[1]?.['error']).toBe('磁盘满了');
    expect(harness.service.get()['chatDefaultTarget']).toBe('antigravity');
  });

  it('存成功的一帧照旧不带 error', async () => {
    const harness = await makeHarness(() => undefined);

    harness.command('set', { data: { ...twoMembers, chatDefaultTarget: 'marvis' } });

    const frames = setStates(harness);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.['error']).toBeUndefined();
    expect(frames[0]?.['rules']).toMatchObject({ chatDefaultTarget: 'marvis' });
  });
});
