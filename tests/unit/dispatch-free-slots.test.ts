import { describe, expect, it } from 'vitest';
import { createCenterDispatcher } from '../../plugins/dispatch/center-dispatch.mjs';
import { wireCenterDispatcher } from '../../plugins/dispatch/center-wiring.mjs';
import { createCenterService } from '../../plugins/task-board/center-service.mjs';

const scheduler = { role: 'scheduler', memberId: 'main-brain' } as const;
const noop = () => undefined;

describe('派活名额：每个在跑会话只扣一次', () => {
  it('ACP 已报在跑的会话不再按「没见到在跑」扣第二遍，空位照常派活', async () => {
    const center = createCenterService({ now: () => 1_000 });
    const reported = new Set<string>();
    let runningCount = 0;
    const started: string[] = [];
    const dispatcher = createCenterDispatcher({
      // 两拍各起一件的既有断言与错开无关，这里关掉错开。
      staggerMs: 0,
      center: () => center,
      plan: () => ({ memberId: 'm', fallbacks: [] }),
      // 上限 2、运行计数里已算进 1 条（runningCount）：还剩 1 个空位。
      freeSlots: () => 2 - runningCount,
      limitOf: () => 2,
      runningSessionIds: () => reported,
      newSessionId: (memberId: string, taskId: string) => `${taskId}-${memberId}-s`,
      prepareWorkspace: () => Promise.resolve({ cwd: 'D:/副本' }),
      start: (config: Record<string, unknown>) => {
        started.push(String(config['sessionId']));
      },
      prompt: noop,
      close: noop,
      collectChanges: () => Promise.resolve({ changedFiles: [] }),
      merge: () => Promise.resolve({ ok: true }),
      snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
      headOf: () => Promise.resolve('head-1'),
      paused: () => false,
      now: () => 1_000,
      log: noop,
      recordSkipped: noop,
    });
    const publish = (title: string, file: string): string => {
      const result = center.publish(scheduler, {
        dispatchNow: true,
        title,
        goal: '能用',
        repoPath: 'D:/仓库',
        writeScope: [file],
        steps: [`改 ${file}`],
        verify: '跑单测',
      });
      expect(result.error).toBe('');
      return result.task!.id;
    };

    const first = publish('甲', 'src/a.ts');
    await dispatcher.tick();
    expect(started).toEqual([`${first}-m-s`]);

    // 会话起好了但 ACP 先把在跑报了上来：运行计数已经算它一条，派活这边还没收到回帧。
    runningCount = 1;
    reported.add(`${first}-m-s`);
    const second = publish('乙', 'src/b.ts');
    await dispatcher.tick();

    // 只扣一次：还剩 1 个空位，乙照常派出去；扣两遍就会算成 0 个而派不出去。
    expect(started).toEqual([`${first}-m-s`, `${second}-m-s`]);
  });
});

describe('派活收回会话：名额当场空出', () => {
  it('收回会话发完 close 命令顺手把这条标成已关，运行计数不再算它', async () => {
    const acpOps: { op: string; sessionId: string; memberId: string }[] = [];
    const emitted: { event: string; payload: Record<string, unknown> }[] = [];
    const center = {
      view: () => ({
        tasks: [
          { id: 't1', status: 'cancelled', claim: { sessionId: 'other' }, workspace: { path: '' } },
        ],
      }),
      note: () => ({ ok: true }),
      sessionFailed: () => ({ ok: true }),
      renew: () => ({ ok: true }),
      claim: () => ({ ok: false }),
      card: () => ({}),
      reassign: () => ({ ok: true }),
      stuck: () => ({ ok: true }),
      requeue: () => ({ ok: true }),
    };
    const dispatcher = wireCenterDispatcher({
      ctx: {
        'task-board:center': center,
        emit: (event: string, payload: Record<string, unknown>) => emitted.push({ event, payload }),
      },
      resources: {},
      startAndPrompt: noop,
      emitAcp: (op: string, payload: { sessionId: string; memberId: string }) => {
        acpOps.push({ op, sessionId: payload.sessionId, memberId: payload.memberId });
      },
      emitWorktree: noop,
      promptCheckpoint: noop,
      dispatchRulesService: () => ({ get: () => ({ members: [] }), plan: () => null }),
      runningCountsByMember: () => ({}),
      limitOf: () => 2,
      duty: () => ({}),
      resting: () => false,
      labelOf: (memberId: string) => memberId,
      paused: () => false,
      freemem: () => 8 * 1024 ** 3,
      log: noop,
      recordSkipped: noop,
    });
    dispatcher.sessions.set('s1', { memberId: 'm', taskId: 't1', seenRunning: false });

    await dispatcher.onCenterChanged();

    expect(dispatcher.sessions.has('s1')).toBe(false);
    expect(acpOps).toEqual([{ op: 'close', sessionId: 's1', memberId: 'm' }]);
    expect(emitted).toContainEqual({
      event: 'acp/state',
      payload: { sessionId: 's1', memberId: 'm', status: 'closed' },
    });
  });
});
