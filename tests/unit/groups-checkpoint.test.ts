/**
 * 帮手小组：发话前先等派活给这句话钉好恢复点再发，恢复点记在消息上。
 * 3 秒没收到任何回帧就当派活不在、照发且之后不再等；回 pending 等结果最多 30 秒；
 * 结果回来马上发，恢复点编号记进这条 user 消息的 checkpoints[memberId] 并存盘、推时间线。
 */
import { describe, expect, it, vi } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;

/** 假库：和 groups-rewind.test.ts 的一样，消息按 id 覆盖，数据留在内存里。 */
function memoryStore() {
  const groups = new Map<string, Payload>();
  const sessions = new Map<string, Payload>();
  const messages = new Map<string, Payload>();
  const extras: { kind: string; id: string; payload: unknown }[] = [];
  return {
    messages,
    load() {
      return {
        groups: [...groups.values()].map((record) => ({ ...record })),
        sessions: [...sessions.values()].map((record) => ({ ...record })),
        messages: [...messages.values()].map((record) => ({ ...record })),
        extras: extras.map((entry) => ({ ...entry })),
      };
    },
    putGroup(record: Payload) {
      groups.set(String(record['id']), record);
    },
    putSession(record: Payload) {
      sessions.set(String(record['id']), record);
    },
    putMessage(record: Payload) {
      messages.set(String(record['id']), record);
    },
    putExtra(kind: string, id: string, payload: unknown) {
      extras.push({ kind, id, payload });
    },
  };
}

/** 假上下文：事件就地派给监听者，推出去的事件全记下来备查。 */
function harness(store?: unknown) {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const services: Record<string, unknown> = {};
  if (store !== undefined) services['groups:store'] = store;
  const ctx = {
    ...(store !== undefined ? { 'groups:store': store } : {}),
    reflect: {
      get(name: string) {
        if (name in services) return services[name];
        throw new Error(`no service ${name}`);
      },
    },
    on(event: string, listener: (payload: Payload) => void): () => boolean {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: string, payload: Payload) {
      emitted.push({ type: event, payload });
      for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
    },
    effect(callback: () => (() => void) | void) {
      const dispose = callback();
      return typeof dispose === 'function' ? dispose : () => undefined;
    },
  };
  const of = (type: string) =>
    emitted.filter((entry) => entry.type === type).map((entry) => entry.payload);
  const prompts = () => of('acp/command').filter((item) => item['op'] === 'prompt');
  const checkpointCommands = () =>
    of('dispatch/command').filter((item) => item['op'] === 'checkpointForMessage');
  const timelineItems = () =>
    of('groups/timeline').flatMap((item) =>
      Array.isArray(item['items']) ? (item['items'] as Payload[]) : [],
    );
  return { ctx, emitted, prompts, checkpointCommands, timelineItems };
}

async function started(store?: unknown) {
  const h = harness(store);
  await groupsServer.default(h.ctx, {});
  h.ctx.emit('groups/command', { op: 'createGroup', id: 'g', name: '群', members: ['claude'] });
  h.ctx.emit('groups/command', { op: 'createSession', id: 'c', groupId: 'g', appTitle: '会话' });
  // 派活装好时会发一帧状态：见过这帧才会发话前等恢复点。
  h.ctx.emit('dispatch/state', { type: 'dispatch/state', pluginId: 'dispatch', state: {} });
  const send = (text: string) =>
    h.ctx.emit('groups/command', { op: 'send', sessionId: 'c', memberIds: ['claude'], text });
  const reply = (frame: Payload) =>
    h.ctx.emit('dispatch/state', {
      type: 'dispatch/state',
      pluginId: 'dispatch',
      state: { checkpoint: frame },
    });
  const lastRequestId = () => {
    const id = h.checkpointCommands().at(-1)?.['requestId'];
    return typeof id === 'string' ? id : '';
  };
  return { ...h, send, reply, lastRequestId };
}

/** 回帧续跑都在 promise 里：把微任务冲干净。 */
const flush = async () => {
  await vi.advanceTimersByTimeAsync(0);
  for (let tick = 0; tick < 4; tick += 1) await Promise.resolve();
};

describe('发话前先钉恢复点', () => {
  it('派活不回帧 3 秒后照发，且下一句不再等', async () => {
    vi.useFakeTimers();
    try {
      const h = await started();
      h.send('第一句话');
      expect(h.checkpointCommands()).toHaveLength(1);
      expect(h.prompts()).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(3000);
      await flush();
      expect(h.prompts()).toHaveLength(1);

      h.send('第二句话');
      await flush();
      expect(h.prompts()).toHaveLength(2);
      // 下一句没再发等帧命令，也没再等 3 秒
      expect(h.checkpointCommands()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3000);
      expect(h.prompts()).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('收到派活任何状态事件后恢复等', async () => {
    vi.useFakeTimers();
    try {
      const h = await started();
      h.send('第一句');
      await vi.advanceTimersByTimeAsync(3000);
      await flush();
      h.send('第二句');
      expect(h.checkpointCommands()).toHaveLength(1);

      h.ctx.emit('dispatch/state', { type: 'dispatch/state', pluginId: 'dispatch', state: {} });
      h.send('第三句');
      expect(h.checkpointCommands()).toHaveLength(2);
      expect(h.prompts()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(3000);
      await flush();
      expect(h.prompts()).toHaveLength(3);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('回 pending 后等到结果才发，恢复点记进消息并存盘、推时间线', async () => {
    vi.useFakeTimers();
    try {
      const store = memoryStore();
      const h = await started(store);
      const text = '这是一句用来钉恢复点的话';
      h.send(text);
      const requestId = h.lastRequestId();
      const command = h.checkpointCommands()[0]!;
      expect(command['sessionId']).toBe('c~claude');
      expect(command['memberId']).toBe('claude');
      expect(typeof command['messageId']).toBe('string');
      expect(command['label']).toBe(`${text.slice(0, 16)}之前`);

      h.reply({ requestId, pending: true });
      await flush();
      expect(h.prompts()).toHaveLength(0);

      h.reply({ requestId, ok: true, checkpointId: 'cp-1' });
      await flush();
      expect(h.prompts()).toHaveLength(1);

      const userItems = h.timelineItems().filter((item) => item['role'] === 'user');
      const last = userItems.at(-1)!;
      expect((last['checkpoints'] as Payload | undefined)?.['claude']).toBe('cp-1');
      const saved = store.messages.get(String(last['id']));
      expect((saved?.['extra'] as Payload | undefined)?.['checkpoints']).toEqual({
        claude: 'cp-1',
      });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('pending 后 30 秒没来结果也照发', async () => {
    vi.useFakeTimers();
    try {
      const h = await started();
      h.send('第一句');
      const requestId = h.lastRequestId();
      h.reply({ requestId, pending: true });
      await flush();
      expect(h.prompts()).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(30000);
      await flush();
      expect(h.prompts()).toHaveLength(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('不在工作副本里回结果就马上发，不记恢复点', async () => {
    vi.useFakeTimers();
    try {
      const h = await started();
      h.send('第一句');
      h.reply({
        requestId: h.lastRequestId(),
        ok: false,
        reason: '这个对话没用工作副本，不留恢复点',
      });
      await flush();
      expect(h.prompts()).toHaveLength(1);
      const userItems = h.timelineItems().filter((item) => item['role'] === 'user');
      expect(userItems.at(-1)?.['checkpoints']).toBeUndefined();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
