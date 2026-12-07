import { describe, expect, it } from 'vitest';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';

const noop = () => undefined;
type Listener = (payload: Record<string, unknown>) => void;

describe('派活名额：起会话失败收口后按实数扣', () => {
  it('会话标成 closed 后，旧会话号不再算已报在跑', () => {
    const listeners = new Map<string, Listener[]>();
    const ctx = {
      emit: noop,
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
    const dispatcher = wireCenterDispatcher({
      ctx,
      resources: {},
      startAndPrompt: noop,
      emitAcp: noop,
      emitWorktree: noop,
      promptCheckpoint: noop,
      dispatchRulesService: () => ({ get: () => ({ members: [] }), plan: () => null }),
      runningCountsByMember: () => ({}),
      limitOf: () => 3,
      duty: () => ({}),
      resting: () => false,
      labelOf: (memberId: string) => memberId,
      paused: () => false,
      freemem: () => 8 * 1024 ** 3,
      log: noop,
      recordSkipped: noop,
    });

    // ACP 先把会话报成在跑：接线先记下会话号，等本地会话建好后才不重复扣名额。
    dispatcher.onAlive('old-feng-s');
    expect(dispatcher.reportedSessionIds().has('old-feng-s')).toBe(true);

    // 起会话失败的两条路都把会话标成 closed，再发 dispatch/state。
    for (const handler of listeners.get('dispatch/state') ?? []) {
      handler({
        type: 'dispatch/state',
        state: {
          runningSessions: [{ sessionId: 'old-feng-s', memberId: 'feng', status: 'closed' }],
        },
      });
    }

    // 旧号留着会让 freeSlots 少扣一个名额、多派一件；收口后必须按实数算。
    expect(dispatcher.reportedSessionIds().has('old-feng-s')).toBe(false);
  });
});
