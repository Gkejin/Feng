import { describe, expect, it } from 'vitest';
import { selectSessionDecisions, type DecisionOrderItem } from './decision-order';

const resolved = (id: string, resolvedSeq: number): DecisionOrderItem => ({
  id,
  taskId: 'task-' + id,
  status: 'resolved',
  createdAt: 1000,
  resolvedAt: 5000,
  resolvedSeq,
});

describe('时间线决策排序', () => {
  it('同一毫秒定下时取 resolvedSeq 更大的那条，不靠数组末位', () => {
    const result = selectSessionDecisions(
      [resolved('先入数组但后定', 2), resolved('后入数组但先定', 1)],
      () => true,
    );
    expect(result.open).toEqual([]);
    expect(result.resolved.map((item) => item.id)).toEqual(['先入数组但后定']);
  });
});
