import { describe, expect, it } from 'vitest';
import type { ShellCommand } from './base-events';
import { handleGeminiMcp } from './gemini-mcp';

/** 假 send 记住命令，再按它带的 requestId 拼一份插件回执。 */
function fakeSend(receipt: Record<string, unknown> | null) {
  const sent: ShellCommand[] = [];
  const send = (command: ShellCommand): Promise<unknown> => {
    sent.push(command);
    const payload = (command as unknown as { payload: Record<string, unknown> }).payload;
    const state =
      receipt === null ? { other: '旧状态' } : { ...receipt, requestId: payload['requestId'] };
    return Promise.resolve({
      plugins: [],
      states: { 'gemini-bridge/state': { state } },
    });
  };
  return { send, sent };
}

function payloadOf(command: ShellCommand | undefined): Record<string, unknown> {
  return (command as unknown as { payload: Record<string, unknown> }).payload;
}

describe('Gemini MCP 转发给插件', () => {
  it('ask 生成 requestId 发给插件，从回执拿到编号', async () => {
    const fake = fakeSend({ op: 'ask', ok: true, id: 'g1', status: 'queued' });
    const result = await handleGeminiMcp(
      { type: 'gemini', op: 'ask', prompt: '问一句', deepResearch: true },
      fake.send,
    );
    expect(result).toMatchObject({ id: 'g1', status: 'queued' });
    expect(fake.sent[0]).toMatchObject({
      type: 'plugin:event',
      pluginId: 'gemini-bridge',
      event: 'gemini-bridge/command',
    });
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'ask',
      prompt: '问一句',
      deepResearch: true,
    });
    expect(typeof payloadOf(fake.sent[0])['requestId']).toBe('string');
  });

  it('result 按 requestId 认领回执，拿到 done 和回答', async () => {
    const fake = fakeSend({
      op: 'result',
      ok: true,
      id: 'g1',
      status: 'done',
      answer: '回答全文',
      links: ['https://example.com/a'],
    });
    const result = await handleGeminiMcp({ type: 'gemini', op: 'result', id: 'g1' }, fake.send);
    expect(result).toMatchObject({
      status: 'done',
      answer: '回答全文',
      links: ['https://example.com/a'],
    });
    expect(payloadOf(fake.sent[0])).toMatchObject({ op: 'result', id: 'g1' });
  });

  it('回执里没有自己那条状态，就报插件没开', async () => {
    const fake = fakeSend(null);
    await expect(
      handleGeminiMcp({ type: 'gemini', op: 'result', id: 'g1' }, fake.send),
    ).rejects.toThrow('Gemini 网页版插件没开：在设置里打开它，再在 Chrome 里装好扩展');
  });
});
