import { describe, expect, it } from 'vitest';
import {
  createCenterDispatcher,
  emptyReturnDecision,
} from '../../plugins/dispatch/center-dispatch.mjs';

const NOW = 1_000_000;

interface Call {
  action: string;
  input: Record<string, unknown>;
}

function makeEntry(sessionId: string): Record<string, unknown> {
  return {
    taskId: 't1',
    sessionId,
    memberId: 'feng',
    reply: '',
    baseline: null,
    version: 1,
    round: 1,
    busy: true,
    paused: false,
    pausedAt: 0,
    waitingAt: 0,
    renewedAt: NOW,
    seenRunning: true,
    worktreePath: '',
    model: '',
    reviewAt: 0,
  };
}

/** 假中心 + 假会话：collectChanges 的改动文件由入参定，会话直接塞进 dispatcher.sessions。 */
function setup(changedFiles: string[]) {
  const calls: Call[] = [];
  const tasks: Record<string, unknown>[] = [
    {
      id: 't1',
      status: 'claimed',
      version: 1,
      repoPath: '',
      claim: { sessionId: 's1' },
      workspace: {},
      review: { at: 0, verdict: '' },
    },
  ];
  const record = (action: string, input: Record<string, unknown>) => {
    calls.push({ action, input });
  };
  const center = {
    view: () => ({ tasks, paused: false, events: [] }),
    requeue: (_actor: unknown, input: Record<string, unknown>) => {
      record('requeue', input);
      const task = tasks.find((item) => item['id'] === input['taskId']);
      if (task) task['status'] = 'open';
      return { ok: true };
    },
    stuck: (_actor: unknown, input: Record<string, unknown>) => {
      record('stuck', input);
      const task = tasks.find((item) => item['id'] === input['taskId']);
      if (task) task['status'] = 'stuck';
      return { ok: true };
    },
    submit: (_actor: unknown, input: Record<string, unknown>) => {
      record('submit', input);
      const task = tasks.find((item) => item['id'] === input['taskId']);
      if (task) {
        task['status'] = 'submitted';
        task['submission'] = { summary: input['summary'] };
      }
      return { ok: true, returned: false, task };
    },
    card: () => '任务卡',
    note: () => ({ ok: true }),
    renew: () => ({ ok: true }),
    sessionFailed: () => ({ ok: true }),
    claim: () => ({ ok: false }),
    followUp: () => '',
    attachWorktree: () => ({ ok: true }),
  };
  const noop = () => undefined;
  const dispatcher = createCenterDispatcher({
    center: () => center,
    now: () => NOW,
    collectChanges: () => ({ changedFiles, summary: '' }),
    close: noop,
    prompt: noop,
    paused: () => true,
    log: noop,
    setTimeout: noop,
    clearTimeout: noop,
    newSessionId: () => 's-new',
    snapshot: () => ({ head: '', dirty: {} }),
    headOf: () => '',
    start: () => ({ ok: true }),
    prepareWorkspace: () => ({ ok: true }),
    plan: () => ({ memberId: 'feng', fallbacks: [] }),
    freeSlots: () => 3,
    limitOf: () => 3,
    labelOf: (id: string) => id,
    magpieReachable: () => true,
    memorySlots: () => 8,
    runningSessionIds: () => new Set<string>(),
    recordSkipped: noop,
    removeWorktree: () => ({ ok: true }),
    merge: () => ({ ok: true }),
  });
  return { center, dispatcher, calls, tasks };
}

async function runTurn(env: ReturnType<typeof setup>, sessionId: string, text: string) {
  env.dispatcher.sessions.set(sessionId, makeEntry(sessionId));
  env.dispatcher.onUpdate({ sessionId, kind: 'message', round: 1, text });
  await env.dispatcher.onAttention({ sessionId, reason: 'completed', title: '', body: '' });
}

describe('派活：空交回', () => {
  it('空回复没改动：同一版本第一次放回队里重派', async () => {
    const env = setup([]);
    await runTurn(env, 's1', '   \n  ');
    expect(env.tasks[0]!['status']).toBe('open');
    const requeue = env.calls.find((call) => call.action === 'requeue');
    expect(requeue?.input['reason']).toBe('没交回也没改动，放回重派一次');
    expect(env.calls.some((call) => call.action === 'submit')).toBe(false);
    expect(env.dispatcher.sessions.size).toBe(0);
  });

  it('空回复没改动：同一版本第二次记卡住', async () => {
    const env = setup([]);
    await runTurn(env, 's1', '');
    expect(env.tasks[0]!['status']).toBe('open');
    env.tasks[0]!['status'] = 'claimed';
    await runTurn(env, 's1', '');
    expect(env.tasks[0]!['status']).toBe('stuck');
    const stuck = env.calls.filter((call) => call.action === 'stuck');
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.input['reason']).toBe('同一版本两次交回都是空的');
    expect(env.calls.some((call) => call.action === 'submit')).toBe(false);
  });

  it('空回复但有改动文件：照常交上去等验收', async () => {
    const env = setup(['a.ts']);
    await runTurn(env, 's1', '');
    expect(env.tasks[0]!['status']).toBe('submitted');
    expect(env.calls.filter((call) => call.action === 'submit')).toHaveLength(1);
    expect(env.calls.some((call) => call.action === 'requeue' || call.action === 'stuck')).toBe(
      false,
    );
  });

  it('卡片改版后重新从第一次算', async () => {
    const env = setup([]);
    await runTurn(env, 's1', '');
    expect(env.tasks[0]!['status']).toBe('open');
    env.tasks[0]!['version'] = 2;
    env.tasks[0]!['status'] = 'claimed';
    await runTurn(env, 's1', '');
    expect(env.tasks[0]!['status']).toBe('open');
    expect(env.calls.filter((call) => call.action === 'requeue')).toHaveLength(2);
    expect(env.calls.some((call) => call.action === 'stuck')).toBe(false);
  });

  it('回复不空、只缺「状态：」行：照常交不算空交回', async () => {
    const env = setup([]);
    await runTurn(env, 's1', '做完了，改了点东西');
    expect(env.tasks[0]!['status']).toBe('submitted');
    expect(env.calls.some((call) => call.action === 'requeue' || call.action === 'stuck')).toBe(
      false,
    );
  });
});

describe('emptyReturnDecision：判空规矩', () => {
  it('回复空且没改动才按版本放回或卡住', () => {
    expect(emptyReturnDecision('   ', [], 0, 1)).toEqual({
      action: '放回',
      reason: '没交回也没改动，放回重派一次',
      version: 1,
    });
    expect(emptyReturnDecision('', [], 1, 1)).toEqual({
      action: '卡住',
      reason: '同一版本两次交回都是空的',
    });
    expect(emptyReturnDecision('', ['a.ts'], 0, 1)).toEqual({ action: '交回' });
    expect(emptyReturnDecision('做了事', [], 0, 1)).toEqual({ action: '交回' });
    expect(emptyReturnDecision('', [], 1, 2)).toEqual({
      action: '放回',
      reason: '没交回也没改动，放回重派一次',
      version: 2,
    });
  });
});
