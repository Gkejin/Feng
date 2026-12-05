import { describe, expect, it, vi } from 'vitest';
import type { Actor } from '../../plugins/task-board/center.mjs';
import { createCenter, publish } from '../../plugins/task-board/center.mjs';
import { createMcpServer } from '../../plugins/dispatch/mcp/core.mjs';

const {
  acceptTask,
  createDecision,
  createTaskBoardState,
  finishTask,
  queueTask,
  resolveDecision,
  viewState,
} = await import('../../plugins/task-board/state.mjs');

describe('S27 任务中心接手与收工', () => {
  it('接手后进执行中，记下第几步、共几步和谁在做', () => {
    const state = createTaskBoardState();
    queueTask(state, { taskId: 't-1', title: '改三处内链', memberIds: ['fake-member'] });
    const task = acceptTask(state, {
      taskId: 't-1',
      memberId: 'fake-member',
      currentStep: 4,
      totalSteps: 7,
    });
    expect(task).toMatchObject({
      status: 'running',
      memberId: 'fake-member',
      currentStep: 4,
      totalSteps: 7,
    });
    expect(viewState(state).tasks[0]).toMatchObject({ status: 'running', currentStep: 4 });
  });

  it('同一毫秒连续定下两条时，定下序号单调递增且不重排创建顺序', () => {
    const state = createTaskBoardState();
    queueTask(state, { taskId: 't-same-a', title: '甲', memberIds: ['fake-member'] });
    queueTask(state, { taskId: 't-same-b', title: '乙', memberIds: ['fake-member'] });
    const options = [
      {
        id: 'short',
        label: '短版',
        files: [],
        estimateMinutes: 1,
        reversible: true,
        confidence: 'certain',
        recommended: true,
      },
    ];
    createDecision(state, { taskId: 't-same-a', decisionId: 'd-a', options });
    createDecision(state, { taskId: 't-same-b', decisionId: 'd-b', options });
    const now = vi.spyOn(Date, 'now').mockReturnValue(5000);
    try {
      resolveDecision(state, { decisionId: 'd-b', optionId: 'short' });
      resolveDecision(state, { decisionId: 'd-a', optionId: 'short' });
      const decisions = viewState(state).decisions;
      expect(decisions.map((item) => item.id)).toEqual(['d-a', 'd-b']);
      expect(decisions.map((item) => item.resolvedSeq)).toEqual([2, 1]);
      expect(decisions.map((item) => item.resolvedAt)).toEqual([5000, 5000]);
    } finally {
      now.mockRestore();
    }
  });

  it('收工后进已完成并记时长；带原因则落到打开失败', () => {
    const state = createTaskBoardState();
    queueTask(state, { taskId: 't-2', title: '补文档', memberIds: ['fake-member'] });
    acceptTask(state, { taskId: 't-2', memberId: 'fake-member', startedAt: 1000 });
    expect(finishTask(state, { taskId: 't-2', durationMs: 192000 })).toMatchObject({
      status: 'completed',
      durationMs: 192000,
    });
    queueTask(state, { taskId: 't-3', title: '跑测试', memberIds: ['fake-member'] });
    expect(
      finishTask(state, { taskId: 't-3', ok: false, failureReason: '端口被占' }),
    ).toMatchObject({ status: 'failed', failureReason: '端口被占' });
  });
});

const scheduler: Actor = { role: 'scheduler', memberId: 'main-brain' } as const;
const at = 1_700_000_000_000;
const file = 'src/chat-entries.spec.ts';

interface WithOverlaps {
  overlaps?: { id: string; title: string; status: string }[];
}

function input(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    goal: '改同一处聊天记录',
    steps: ['改文件'],
    verify: '跑相关单测',
    writeScope: [file],
    repoPath: 'D:/repo',
    ...extra,
  };
}

function overlapsOf(result: unknown) {
  return (result as WithOverlaps).overlaps;
}

describe('发布时的写范围撞件提醒', () => {
  it('两件改同一文件、彼此没有依赖：发布照常成功，带回撞的那件', () => {
    const center = createCenter();
    expect(publish(center, scheduler, input('t1', '改聊天记录'), at).ok).toBe(true);
    const second = publish(center, scheduler, input('t2', '重做聊天记录'), at);
    expect(second.ok).toBe(true);
    expect(overlapsOf(second)).toEqual([{ id: 't1', title: '改聊天记录', status: 'open' }]);
    expect(center.tasks.size).toBe(2);
  });

  it('新件直接依赖对方，或隔着几层依赖对方：都不提醒', () => {
    const direct = createCenter();
    publish(direct, scheduler, input('t1', '改聊天记录'), at);
    const second = publish(direct, scheduler, input('t2', '接着改', { dependsOn: ['t1'] }), at);
    expect(overlapsOf(second)).toEqual([]);

    const indirect = createCenter();
    publish(indirect, scheduler, input('t0', '先改一遍'), at);
    const middle = publish(
      indirect,
      scheduler,
      input('t1', '改聊天记录', { dependsOn: ['t0'] }),
      at,
    );
    expect(overlapsOf(middle)).toEqual([]);
    const last = publish(indirect, scheduler, input('t2', '再改一遍', { dependsOn: ['t1'] }), at);
    expect(overlapsOf(last)).toEqual([]);
  });

  it('对方已经通过或作废：都不提醒', () => {
    for (const status of ['accepted', 'cancelled'] as const) {
      const center = createCenter();
      publish(center, scheduler, input('t1', '改聊天记录'), at);
      const other = center.tasks.get('t1');
      expect(other).toBeDefined();
      other!.status = status;
      const second = publish(center, scheduler, input('t2', '重做聊天记录'), at);
      expect(overlapsOf(second)).toEqual([]);
    }
  });

  it('新件是只读的：就算写了同一个文件也不提醒', () => {
    const center = createCenter();
    publish(center, scheduler, input('t1', '改聊天记录'), at);
    const second = publish(center, scheduler, input('t2', '只看聊天记录', { readOnly: true }), at);
    expect(overlapsOf(second)).toEqual([]);
  });
});

/** 假的基座桥：按请求编号回一份带动作结果的任务中心状态。 */
function bridge(result: Record<string, unknown>) {
  return (command: Record<string, unknown>) => {
    const payload = command['payload'] as Record<string, unknown>;
    return Promise.resolve({
      plugins: [],
      states: {
        'task-board/state': {
          state: {
            center: {
              tasks: [],
              lastResult: { requestId: payload['requestId'], ...result },
            },
          },
        },
      },
    });
  };
}

interface Rpc extends Record<string, unknown> {
  result?: { content: { text: string }[]; isError: boolean };
}

async function callPublish(result: Record<string, unknown>) {
  const server = createMcpServer({ sendCommand: bridge(result) });
  await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' },
  });
  await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'notifications/initialized' });
  const reply = (await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'task_publish',
      arguments: { title: '重做聊天记录', writeScope: [file], repoPath: 'D:/repo' },
    },
  })) as Rpc;
  return {
    value: JSON.parse(reply.result!.content[0]!.text) as Rpc,
    isError: reply.result!.isError,
  };
}

describe('任务中心 MCP 把撞件回给调用方', () => {
  it('overlaps 非空时加一句提醒，发布照样成功', async () => {
    const { value, isError } = await callPublish({
      action: 'publish',
      ok: true,
      error: '',
      task: { id: 't2', title: '重做聊天记录' },
      overlaps: [{ id: 't1', title: '改聊天记录', status: 'claimed' }],
    });
    expect(value).toMatchObject({ ok: true, task: { id: 't2' } });
    expect(isError).toBe(false);
    expect(value['overlapHint']).toBe(
      '写范围和 t1「改聊天记录」（进行中）撞了：是同一件事就作废新发的这件，不是就写 dependsOn 排先后',
    );
  });

  it('没有 overlaps 时不加提醒', async () => {
    const { value } = await callPublish({
      action: 'publish',
      ok: true,
      error: '',
      task: { id: 't2', title: '重做聊天记录' },
    });
    expect(value['overlapHint']).toBeUndefined();
  });
});
