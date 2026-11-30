import { describe, expect, it } from 'vitest';
import { applyCheckpoint, createCheckpoint } from './checkpoint.ts';

const state = {
  sessionId: 'sess-1',
  round: 1,
  code: 'code-1',
  conversation: [{ role: 'user' as const, text: '第一轮' }],
};

describe('ACP 检查点', () => {
  it('创建快照时深拷贝状态', () => {
    const checkpoint = createCheckpoint(state, 'both', 'cp-test');
    expect(checkpoint.id).toBe('cp-test');
    expect(checkpoint.state).toEqual(state);
    expect(checkpoint.state).not.toBe(state);
    expect(checkpoint.state.conversation).not.toBe(state.conversation);
  });

  it('只还原代码，不动对话与轮次', () => {
    const checkpoint = createCheckpoint(state, 'both', 'cp-code');
    const current = { ...state, round: 2, code: 'code-2', conversation: [] };
    const restored = applyCheckpoint(checkpoint, current, 'code');
    expect(restored).toEqual({ ...current, code: 'code-1' });
  });

  it('只还原对话：对话回到快照，代码和轮次不动', () => {
    const checkpoint = createCheckpoint(state, 'both', 'cp-conversation');
    const current = { ...state, round: 2, code: 'code-2', conversation: [] };
    const restored = applyCheckpoint(checkpoint, current, 'conversation');
    expect(restored).toEqual({
      sessionId: 'sess-1',
      round: 2,
      code: 'code-2',
      conversation: [{ role: 'user', text: '第一轮' }],
    });
  });

  it('还原两者：代码和对话回到快照，轮次不回退', () => {
    const checkpoint = createCheckpoint(state, 'both', 'cp-both');
    const current = { ...state, round: 3, code: 'code-3', conversation: [] };
    expect(applyCheckpoint(checkpoint, current, 'both')).toEqual({ ...state, round: 3 });
  });
});
