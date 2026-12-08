import { afterEach, describe, expect, it } from 'vitest';
import type { PluginHost } from '@host';
import {
  applyFrame,
  DETERMINACY,
  determinacyFor,
  EMPTY_DETERMINACY,
  EMPTY_RUN,
  EMPTY_S19,
  s19For,
  s19ForMessage,
  startRenderRun,
  type BySession,
  type DeterminacyData,
} from './session';

/** 会话 A：退文件在等批准，菜单问过这句能退。 */
const FRAME_A = {
  sessionId: 's-a',
  restoring: { messageId: 'm-a', mode: 'code', since: 5 },
  restores: [],
  restoreOptions: {
    'm-a': {
      file: { ok: true, reason: '', label: '退回文件', createdAt: 1, retry: false },
      checkedAt: 2,
    },
  },
};

/** 会话 B：没在等，只收起过一次对话。 */
const FRAME_B = {
  sessionId: 's-b',
  restoring: null,
  restores: [
    { messageId: 'm-b', mode: 'conversation', at: 9, files: { ok: true }, rewoundCount: 2 },
  ],
  restoreOptions: {},
};

describe('执行条状态按会话分开存', () => {
  it('先后来 A、B 两帧：按 A 取仍有 A 的等批准和菜单结果，按 B 取只有 B 的', () => {
    const state = applyFrame(applyFrame(EMPTY_RUN, FRAME_A), FRAME_B);
    const a = s19For(state.s19, 's-a');
    expect(a.restoring).toEqual({ messageId: 'm-a', mode: 'code', since: 5 });
    expect(a.restoreOptions['m-a']).toEqual({
      ok: true,
      reason: '',
      label: '退回文件',
      createdAt: 1,
      retry: false,
      checkedAt: 2,
    });
    expect(s19For(state.s19, 's-b')).toEqual({
      restores: [{ messageId: 'm-b', mode: 'conversation', at: 9, file: null, rewoundCount: 2 }],
      restoring: null,
      restoreOptions: {},
    });
  });

  it('同一会话的新帧换掉旧的；别的会话那格还是同一个对象', () => {
    const first = applyFrame(applyFrame(EMPTY_RUN, FRAME_A), FRAME_B);
    const next = applyFrame(first, { ...FRAME_A, restoring: null });
    expect(s19For(next.s19, 's-a').restoring).toBeNull();
    expect(s19For(next.s19, 's-b')).toBe(s19For(first.s19, 's-b'));
    expect(s19For(first.s19, 's-a').restoring).not.toBeNull();
  });

  it('确定性按「群对话~成员」分开：另一个成员的帧不抹掉这个成员的标记', () => {
    const state = applyFrame(
      applyFrame(EMPTY_RUN, { sessionId: 's-a~m1', determinacy: 'certain', summary: '做完了' }),
      { sessionId: 's-a~m2', determinacy: '', summary: '' },
    );
    expect(determinacyFor(state.determinacy, 's-a~m1')).toEqual({
      sessionId: 's-a~m1',
      level: 'certain',
      summary: '做完了',
    });
    expect(determinacyFor(state.determinacy, 's-a~m2').level).toBe('');
  });

  it('没来过帧的会话取空的', () => {
    const state = applyFrame(EMPTY_RUN, FRAME_A);
    expect(s19For(state.s19, 's-x')).toBe(EMPTY_S19);
    expect(determinacyFor(state.determinacy, 's-x')).toBe(EMPTY_DETERMINACY);
  });

  it('收起那一行按消息编号找到它所在的会话，找不到取空的', () => {
    const state = applyFrame(applyFrame(EMPTY_RUN, FRAME_A), FRAME_B);
    expect(s19ForMessage(state.s19, 'm-a')).toBe(s19For(state.s19, 's-a'));
    expect(s19ForMessage(state.s19, 'm-b')).toBe(s19For(state.s19, 's-b'));
    expect(s19ForMessage(state.s19, 'm-x')).toBe(EMPTY_S19);
  });
});

type Listener = (value: unknown) => void;

/** 假宿主：记下发给后端的命令，状态帧和连上的消息由测试推。 */
function fakeHost() {
  const listeners = new Map<string, Listener>();
  const services = new Map<string, unknown>();
  const sent: Record<string, unknown>[] = [];
  let connection: Listener = () => undefined;
  const host = {
    events: {
      on: (type: string, listener: Listener) => {
        listeners.set(type, listener);
        return () => listeners.delete(type);
      },
    },
    backend: {
      command: (payload: Record<string, unknown>) => {
        sent.push(payload);
        return Promise.resolve(undefined);
      },
    },
    connection: {
      on: (listener: Listener) => {
        connection = listener;
        return () => undefined;
      },
    },
    services: {
      provide: (ref: { id: string }, impl: unknown) => {
        services.set(ref.id, impl);
        return () => services.delete(ref.id);
      },
    },
  } as unknown as PluginHost;
  const push = (state: Record<string, unknown>): void => {
    listeners.get('render-run/state')?.({ type: 'render-run/state', state });
  };
  const determinacy = (): BySession<DeterminacyData> =>
    (
      services.get(DETERMINACY.id) as {
        store: { getState: () => BySession<DeterminacyData> };
      }
    ).store.getState();
  return { host, sent, push, determinacy, reconnect: () => connection(true) };
}

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
});

describe('装上后的状态帧', () => {
  it('A、B 两个会话先后来帧，两份确定性都留着', () => {
    const fake = fakeHost();
    stop = startRenderRun(fake.host);
    fake.push({ sessionId: 's-a~m1', determinacy: 'likely', summary: '大概做完了' });
    fake.push({ sessionId: 's-b~m1', determinacy: 'certain', summary: '做完了' });
    expect(determinacyFor(fake.determinacy(), 's-a~m1').level).toBe('likely');
    expect(determinacyFor(fake.determinacy(), 's-b~m1').level).toBe('certain');
  });

  it('重连时除了总快照，还把有退文件在等批准的会话再问一遍', () => {
    const fake = fakeHost();
    stop = startRenderRun(fake.host);
    fake.push(FRAME_A);
    fake.push(FRAME_B);
    fake.sent.length = 0;
    fake.reconnect();
    expect(fake.sent).toEqual([
      { op: 'state', payload: {} },
      { op: 'state', payload: { sessionId: 's-a' } },
    ]);
  });
});
