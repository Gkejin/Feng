import { describe, expect, it } from 'vitest';
import {
  createCenterDispatcher,
  mergeConflictReturnReason,
} from '../../plugins/dispatch/center-dispatch.mjs';

const NOW = 1_000_000;

interface MergeResult {
  ok: boolean;
  conflict?: boolean;
  conflictFiles?: string[];
  error?: string;
  retryable?: boolean;
}

/** 一个已完成、正在等并回的任务卡，配一个原成员会话；只关心并回撞冲突后的退回行为。 */
function setup(results: MergeResult[]) {
  const task: Record<string, unknown> = {
    id: 't1',
    status: 'accepted',
    version: 1,
    repoPath: 'D:/仓库',
    readOnly: false,
    merge: { status: 'pending', error: '', at: NOW - 1000, attempts: 0 },
    review: { at: NOW - 1000, verdict: 'accepted', note: '', output: '' },
    claim: { sessionId: 's1', memberId: 'feng', leaseUntil: NOW + 100000 },
    workspace: { targetBranch: 'main' },
    submission: { version: 1 },
  };
  const prompts: { sessionId: string; text: string }[] = [];
  const notes: { kind: string; text: string }[] = [];
  const mergeDoneCalls: { ok: boolean; error: string }[] = [];
  const merges: string[] = [];
  let index = 0;
  const center = {
    view: () => ({ tasks: [task], paused: false, events: [] }),
    card: () => '任务卡正文',
    note: (_actor: unknown, input: Record<string, unknown>) => {
      notes.push({ kind: String(input['kind']), text: String(input['text']) });
      return { ok: true };
    },
    renew: () => ({ ok: true }),
    mergeDone: (_actor: unknown, input: Record<string, unknown>) => {
      mergeDoneCalls.push({
        ok: input['ok'] === true,
        error: typeof input['error'] === 'string' ? input['error'] : '',
      });
      if (input['ok'] === true) {
        task['merge'] = { status: 'merged', error: '', at: NOW, attempts: 0 };
      } else {
        task['merge'] = {
          status: 'blocked',
          error: typeof input['error'] === 'string' ? input['error'] : '',
          at: NOW,
          attempts: 1,
          nextRetryAt: NOW + 30000,
        };
      }
      return { ok: true, task };
    },
    followUp: () => '',
    claim: () => ({ ok: false }),
    requeue: () => ({ ok: true }),
    sessionFailed: () => ({ ok: true }),
    events: [] as unknown[],
  };
  const dispatcher = createCenterDispatcher({
    center: () => center,
    plan: () => ({ memberId: 'feng', model: '', fallbacks: [] }),
    freeSlots: () => 3,
    limitOf: () => 3,
    newSessionId: () => 's1',
    prepareWorkspace: () =>
      Promise.resolve({ cwd: 'D:/副本', worktreePath: 'D:/副本', baseCommit: 'b' }),
    start: () => undefined,
    prompt: (input: Record<string, unknown>) => {
      prompts.push({ sessionId: String(input['sessionId']), text: String(input['text']) });
    },
    close: () => undefined,
    collectChanges: () => Promise.resolve({ changedFiles: [] }),
    merge: () => {
      merges.push('merge');
      const next = results[Math.min(index, results.length - 1)];
      index += 1;
      return Promise.resolve(next);
    },
    headOf: () => Promise.resolve('h'),
    snapshot: () => Promise.resolve({ head: 'h', dirty: {} }),
    labelOf: (memberId: string) => memberId,
    paused: () => true,
    now: () => NOW,
    recordSkipped: () => undefined,
  });
  dispatcher.sessions.set('s1', {
    taskId: 't1',
    memberId: 'feng',
    model: '',
    worktreePath: 'D:/副本',
    targetBranch: 'main',
    baseline: null,
    reply: '',
    round: null,
    version: 1,
    reviewAt: NOW - 1000,
    renewedAt: NOW,
    busy: false,
    seenRunning: true,
    settling: false,
    waitingAt: 0,
  });
  return { task, center, dispatcher, prompts, notes, mergeDoneCalls, merges };
}

/** 成员在副本里解完冲突、重跑验收后回一句「状态：做完」。 */
async function memberReplies(env: ReturnType<typeof setup>) {
  await env.dispatcher.onAttention({ sessionId: 's1', reason: 'completed', text: '状态：做完' });
}

describe('并回撞冲突退回原人原会话', () => {
  it('退回说明写清在副本里合原项目、解冲突、重跑验收，并逐个列出冲突文件', () => {
    expect(mergeConflictReturnReason(['src/a.ts', 'src/b.ts'])).toBe(
      '并回撞冲突：在副本里合进原项目最新提交、解冲突、重跑验收；冲突文件：src/a.ts、src/b.ts',
    );
    expect(mergeConflictReturnReason([])).toBe(
      '并回撞冲突：在副本里合进原项目最新提交、解冲突、重跑验收',
    );
  });

  it('第一次冲突退回原会话、写清冲突文件，不记成没并回、件仍是已完成待并回', async () => {
    const env = setup([
      {
        ok: false,
        conflict: true,
        conflictFiles: ['src/a.ts'],
        error: '预演有冲突',
        retryable: false,
      },
    ]);
    await env.dispatcher.onCenterChanged();

    expect(env.prompts).toHaveLength(1);
    expect(env.prompts[0]?.sessionId).toBe('s1');
    expect(env.prompts[0]?.text).toContain(
      '并回撞冲突：在副本里合进原项目最新提交、解冲突、重跑验收',
    );
    expect(env.prompts[0]?.text).toContain('冲突文件：src/a.ts');
    // 走的是退回原会话那条出口：用同一份 returnPrompt，连任务卡再给一遍。
    expect(env.prompts[0]?.text).toContain('【任务中心】上次交的被退回：');
    expect(env.prompts[0]?.text).toContain('任务卡（再给一遍）：');
    expect(env.prompts[0]?.text).toContain('任务卡正文');
    expect(env.notes.map((item) => item.kind)).toContain('merge_conflict_return');
    expect(env.mergeDoneCalls).toEqual([]);
    expect(env.task['merge']).toMatchObject({ status: 'pending' });
    expect(env.dispatcher.sessions.has('s1')).toBe(true);
  });

  it('成员解完冲突回一句后再并一次；并成了记 merged、不再退回', async () => {
    const env = setup([
      {
        ok: false,
        conflict: true,
        conflictFiles: ['src/a.ts'],
        error: '预演有冲突',
        retryable: false,
      },
      { ok: true },
    ]);
    await env.dispatcher.onCenterChanged();
    expect(env.prompts).toHaveLength(1);
    await memberReplies(env);

    expect(env.merges).toHaveLength(2);
    expect(env.mergeDoneCalls).toEqual([{ ok: true, error: '' }]);
    expect(env.prompts).toHaveLength(1);
    expect(env.task['merge']).toMatchObject({ status: 'merged' });
  });

  it('退满两次后第三次冲突转主会话：记没并回、不再退回原会话', async () => {
    const env = setup([
      {
        ok: false,
        conflict: true,
        conflictFiles: ['src/a.ts'],
        error: '预演有冲突',
        retryable: false,
      },
    ]);
    await env.dispatcher.onCenterChanged(); // 第一次退
    await memberReplies(env); // 第二次冲突 → 第二次退
    await memberReplies(env); // 第三次冲突 → 转主会话

    expect(env.prompts).toHaveLength(2);
    expect(env.mergeDoneCalls).toHaveLength(1);
    expect(env.mergeDoneCalls[0]?.ok).toBe(false);
    expect(env.mergeDoneCalls[0]?.error).toContain('src/a.ts');
    expect(env.task['merge']).toMatchObject({ status: 'blocked' });
  });

  it('原会话已不在时当场转主会话，不空退', async () => {
    const env = setup([
      {
        ok: false,
        conflict: true,
        conflictFiles: ['src/a.ts'],
        error: '预演有冲突',
        retryable: false,
      },
    ]);
    env.dispatcher.sessions.clear();
    await env.dispatcher.onCenterChanged();

    expect(env.prompts).toHaveLength(0);
    expect(env.mergeDoneCalls).toHaveLength(1);
    expect(env.mergeDoneCalls[0]?.ok).toBe(false);
    expect(env.task['merge']).toMatchObject({ status: 'blocked' });
  });
});
