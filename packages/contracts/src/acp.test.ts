import { describe, expect, it } from 'vitest';
import { ACP_COMMAND_EVENT, MEMBER_ATTENTION_EVENT, parseAcpCommand, parseAcpEvent } from './acp';

const state = {
  sessionId: 'sess-1',
  round: 1,
  code: 'code-1',
  conversation: [{ role: 'user', text: '你好' }],
};

describe('ACP 事件契约', () => {
  it('接受成员注意事件并拒绝错的理由', () => {
    expect(
      parseAcpEvent({
        type: MEMBER_ATTENTION_EVENT,
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        round: 1,
        reason: 'completed',
        title: '成员完成',
        body: '回复完成',
        taskComplete: true,
      }),
    ).toMatchObject({ type: MEMBER_ATTENTION_EVENT, reason: 'completed' });
    expect(
      parseAcpEvent({
        type: MEMBER_ATTENTION_EVENT,
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        round: 1,
        reason: 'unknown',
        title: '成员完成',
        body: '',
        taskComplete: true,
      }),
    ).toBeNull();
  });

  it('接受检查点还原事件并核对 mode 与状态', () => {
    expect(
      parseAcpEvent({
        type: 'checkpoint/restored',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        id: 'cp-1',
        round: 1,
        mode: 'both',
        state,
      }),
    ).toMatchObject({ mode: 'both', state });
    expect(
      parseAcpEvent({
        type: 'checkpoint/restored',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        id: 'cp-1',
        round: 1,
        mode: 'all',
        state,
      }),
    ).toBeNull();
  });

  it('acp/state 的 code 可选：不带 code 照常解析，带 code 照旧', () => {
    const withoutCode = {
      sessionId: 'sess-1',
      round: 1,
      conversation: [{ role: 'user', text: '你好' }],
    };
    expect(
      parseAcpEvent({
        type: 'acp/state',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        status: 'running',
        state: withoutCode,
      }),
    ).toMatchObject({ type: 'acp/state', status: 'running', state: withoutCode });
    expect(
      parseAcpEvent({
        type: 'acp/state',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        state,
      }),
    ).toMatchObject({ type: 'acp/state', state });
  });

  it('用量与压缩事件各按字段守卫', () => {
    expect(
      parseAcpEvent({
        type: 'usage/updated',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        round: 2,
        size: 1000,
        used: 200,
        cost: null,
      }),
    ).toMatchObject({ used: 200 });
    expect(
      parseAcpEvent({
        type: 'context/compacted',
        pluginId: 'acp-driver',
        memberId: 'fake',
        sessionId: 'sess-1',
        round: 2,
        compactionId: 'cmp-1',
        status: 'completed',
        summary: '摘要',
      }),
    ).toMatchObject({ compactionId: 'cmp-1' });
    expect(parseAcpEvent({ type: 'usage/updated', pluginId: 'x' })).toBeNull();
  });

  it('命令守卫只放行 acp:command 且载荷是对象', () => {
    expect(
      parseAcpCommand({
        type: 'acp:command',
        pluginId: 'acp-driver',
        requestId: 'r1',
        payload: { op: 'start' },
      }),
    ).toMatchObject({ requestId: 'r1' });
    expect(parseAcpCommand({ type: ACP_COMMAND_EVENT, payload: [] })).toBeNull();
    expect(parseAcpCommand(null)).toBeNull();
  });
});
