import { describe, expect, it, vi } from 'vitest';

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
