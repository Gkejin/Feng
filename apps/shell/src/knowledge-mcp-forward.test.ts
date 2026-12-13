import { describe, expect, it } from 'vitest';
import type { ShellCommand } from './base-events';
import { handleKnowledgeMcpViaPlugin } from './knowledge-mcp-forward';

/** 假 send 记住命令，再按它带的 requestId 拼一份插件回执。 */
function fakeSend(receipt: Record<string, unknown> | null, flat = false, echoRequestId = true) {
  const sent: ShellCommand[] = [];
  const send = (command: ShellCommand): Promise<unknown> => {
    sent.push(command);
    const payload = (command as unknown as { payload: Record<string, unknown> }).payload;
    const fields =
      receipt === null
        ? { other: '旧状态' }
        : { ...receipt, ...(echoRequestId ? { requestId: payload['requestId'] } : {}) };
    const state = flat ? { type: 'knowledge/state', pluginId: 'knowledge', ...fields } : fields;
    return Promise.resolve({ plugins: [], states: { 'knowledge/state': { state } } });
  };
  return { send, sent };
}

function payloadOf(command: ShellCommand | undefined): Record<string, unknown> {
  return (command as unknown as { payload: Record<string, unknown> }).payload;
}

describe('任务中心 MCP 资料库转发给插件', () => {
  it('search 生成 requestId 发给插件，搜索结果结构不变', async () => {
    const result0 = {
      mode: '只按字面找：用户没给风选按意思找用的模型',
      passages: [
        {
          file: '记忆/界面.md',
          title: '界面',
          heading: '按钮',
          startLine: 2,
          endLine: 3,
          text: '按钮左对齐',
        },
      ],
    };
    const fake = fakeSend({ op: 'mcp', ok: true, result: result0 });
    const result = await handleKnowledgeMcpViaPlugin(
      { type: 'knowledge', op: 'search', question: '按钮怎么对齐' },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(fake.sent[0]).toMatchObject({
      type: 'plugin:event',
      pluginId: 'knowledge',
      event: 'knowledge/command',
    });
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'mcp',
      command: { type: 'knowledge', op: 'search', question: '按钮怎么对齐' },
    });
    expect(typeof payloadOf(fake.sent[0])['requestId']).toBe('string');
  });

  it('read 的原文按 requestId 认领，返回结构不变', async () => {
    const result0 = {
      file: '记忆/界面.md',
      title: '界面',
      startLine: 1,
      endLine: 3,
      totalLines: 5,
      text: '第一行',
    };
    const fake = fakeSend({ op: 'mcp', ok: true, result: result0 });
    const result = await handleKnowledgeMcpViaPlugin(
      { type: 'knowledge', op: 'read', file: '记忆/界面.md', startLine: 1, endLine: 3 },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])['command']).toMatchObject({ op: 'read', file: '记忆/界面.md' });
  });

  it('插件平铺在事件上的回执（knowledge 插件现在的形状）也认', async () => {
    const result0 = { passages: [{ file: '记忆/界面.md' }] };
    const fake = fakeSend({ op: 'mcp', ok: true, result: result0 }, true, false);
    const result = await handleKnowledgeMcpViaPlugin(
      { type: 'knowledge', op: 'search', question: '按钮' },
      fake.send,
    );
    expect(result).toEqual(result0);
  });

  it('插件回错误就照实抛出', async () => {
    const fake = fakeSend({
      op: 'mcp',
      ok: false,
      error: '用户还没在风的设置里选资料文件夹，查不了笔记',
    });
    await expect(
      handleKnowledgeMcpViaPlugin({ type: 'knowledge', op: 'search', question: '按钮' }, fake.send),
    ).rejects.toThrow('还没在风的设置里选资料文件夹');
  });

  it('回执里没有自己那条状态，就报插件没开', async () => {
    const fake = fakeSend(null);
    await expect(
      handleKnowledgeMcpViaPlugin({ type: 'knowledge', op: 'search', question: '按钮' }, fake.send),
    ).rejects.toThrow('资料库插件没开：在设置的插件里打开它');
  });
});
