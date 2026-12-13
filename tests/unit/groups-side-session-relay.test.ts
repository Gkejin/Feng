/**
 * 侧边会话单向捎话：侧边会话把话捎给 sourceSessionId 指向的原会话。原会话在跑就排队，
 * 这一轮结束后作为下一轮开头的一条消息收进去；原会话空着就直接收。只有侧边会话能捎，原会话不往侧边同步。
 */
import { describe, expect, it } from 'vitest';

const groupsServer = (await import('../../plugins/groups/server/index.mjs')) as unknown as {
  default: (ctx: unknown, resources: Record<string, unknown>) => Promise<void>;
};

type Payload = Record<string, unknown>;
interface Event {
  readonly type: string;
  readonly payload: Payload;
}

/** 假上下文：事件就地派给监听者，推出去的事件全记下来。 */
function serverHarness() {
  const listeners = new Map<string, Set<(payload: Payload) => void>>();
  const emitted: { type: string; payload: Payload }[] = [];
  const ctx = {
    reflect: {
      get(): never {
        throw new Error('没有这个服务');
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
  return { ctx, emitted };
}

/** 只看推给界面的时间线，不碰插件内部状态。 */
function timelineTexts(events: readonly Event[], sessionId: string): string[] {
  return events
    .filter((event) => event.type === 'groups/timeline' && event.payload['sessionId'] === sessionId)
    .flatMap((event) => {
      const items = event.payload['items'];
      return Array.isArray(items)
        ? items.map((item: Payload) => {
            const text = item['text'];
            return typeof text === 'string' ? text : '';
          })
        : [];
    });
}

/** 最近一次 relayToSource 推回来的结果。 */
function lastRelay(events: readonly Event[]): Payload | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const state = events[index]?.payload['state'];
    if (typeof state !== 'object' || state === null) continue;
    const relay = (state as Payload)['relay'];
    if (typeof relay === 'object' && relay !== null) return relay as Payload;
  }
  return null;
}

/** 建好群、主会话和侧边会话。running 时主会话先发一句、成员还在回话；否则只落一句。 */
async function started(running: boolean) {
  const harness = serverHarness();
  await groupsServer.default(harness.ctx, {});
  harness.ctx.emit('groups/command', {
    op: 'createGroup',
    id: 'g-1',
    name: '甲群',
    members: ['claude', 'codex'],
  });
  harness.ctx.emit('groups/command', {
    op: 'createSession',
    id: 's-main',
    groupId: 'g-1',
    appTitle: '主会话',
  });
  if (running) {
    harness.ctx.emit('groups/command', {
      op: 'send',
      sessionId: 's-main',
      memberIds: ['claude', 'codex'],
      text: '主会话在干活',
    });
  } else {
    harness.ctx.emit('groups/command', {
      op: 'message',
      sessionId: 's-main',
      memberId: 'user',
      role: 'user',
      text: '主会话第一句',
    });
  }
  harness.ctx.emit('groups/command', {
    op: 'forkSession',
    id: 's-side',
    sessionId: 's-main',
    mode: 'side',
  });
  return harness;
}

function relay(harness: ReturnType<typeof serverHarness>, text: string, sessionId: string) {
  harness.ctx.emit('groups/command', {
    op: 'relayToSource',
    sessionId,
    text,
    memberIds: ['claude', 'codex'],
  });
}

function attention(
  harness: ReturnType<typeof serverHarness>,
  memberId: string,
  reason: 'completed' | 'aborted',
) {
  harness.ctx.emit('member/attention', {
    type: 'member/attention',
    pluginId: 'acp-driver',
    memberId,
    conversationId: 's-main',
    reason,
    body: '',
  });
}

describe('侧边会话往原会话捎话', () => {
  it('原会话在跑时捎话排队，不立刻落进原会话', async () => {
    const h = await started(true);
    relay(h, '顺口一问', 's-side');
    expect(lastRelay(h.emitted)?.['ok']).toBe(true);
    expect(timelineTexts(h.emitted, 's-main').some((text) => text.includes('顺口一问'))).toBe(
      false,
    );
    // 单向：侧边会话自己也看不到这句话
    expect(timelineTexts(h.emitted, 's-side').some((text) => text.includes('顺口一问'))).toBe(
      false,
    );
  });

  it('这一轮结束后捎话作为下一轮开头的一条消息收进去', async () => {
    const h = await started(true);
    h.ctx.emit('member/update', {
      type: 'member/update',
      pluginId: 'acp-driver',
      memberId: 'claude',
      conversationId: 's-main',
      kind: 'message',
      text: '上一轮的回话',
      round: 1,
    });
    relay(h, '顺口一问', 's-side');
    expect(timelineTexts(h.emitted, 's-main').some((text) => text.includes('顺口一问'))).toBe(
      false,
    );

    attention(h, 'claude', 'completed');
    // 还有人在回话，这一轮没完
    expect(timelineTexts(h.emitted, 's-main').some((text) => text.includes('顺口一问'))).toBe(
      false,
    );
    attention(h, 'codex', 'completed');

    const texts = timelineTexts(h.emitted, 's-main');
    const relayed = texts.find((text) => text.includes('顺口一问'));
    expect(relayed).toBeDefined();
    expect(relayed).toContain('s-side');
    // 收进去后接着给成员派下一轮，轮次号从上一轮的 1 往后
    const prompts = h.emitted.filter(
      (event) =>
        event.type === 'acp/command' &&
        event.payload['op'] === 'prompt' &&
        event.payload['memberId'] === 'claude',
    );
    expect(prompts.length).toBeGreaterThan(1);
    expect(prompts[prompts.length - 1]?.payload['afterRound']).toBe(1);
  });

  it('原会话空闲时直接收，标明来自哪个侧边会话', async () => {
    const h = await started(false);
    relay(h, '空着时捎一句', 's-side');
    expect(lastRelay(h.emitted)?.['ok']).toBe(true);
    const relayed = timelineTexts(h.emitted, 's-main').find((text) =>
      text.includes('空着时捎一句'),
    );
    expect(relayed).toBeDefined();
    expect(relayed).toContain('侧边会话');
    expect(relayed).toContain('s-side');
    expect(timelineTexts(h.emitted, 's-side').some((text) => text.includes('空着时捎一句'))).toBe(
      false,
    );
  });

  it('非侧边会话调 relayToSource 被拒绝', async () => {
    const h = await started(false);
    relay(h, '原会话自己捎', 's-main');
    expect(lastRelay(h.emitted)).toMatchObject({ ok: false, error: 'not-side-session' });
    expect(timelineTexts(h.emitted, 's-main').some((text) => text.includes('原会话自己捎'))).toBe(
      false,
    );
  });
});
