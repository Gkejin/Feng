import { describe, expect, it } from 'vitest';
import type { ShellCommand } from './base-events';
import { forwardKnowledgeIpcCommand } from './knowledge-ipc-forward';

const KB = 'C:/临时/知识';
const NOTE = 'C:/临时/知识/笔记.md';

function payloadOf(command: ShellCommand | undefined): Record<string, unknown> {
  return (command as unknown as { payload: Record<string, unknown> }).payload;
}

/** 假 send 记住命令，再按 knowledge 插件的形状回一份状态（不回显 requestId）。 */
function fakeSend(receipt: Record<string, unknown> | null, fail = false) {
  const sent: ShellCommand[] = [];
  const send = (command: ShellCommand): Promise<unknown> => {
    sent.push(command);
    if (fail) return Promise.reject(new Error('插件「knowledge」不在清单里，命令没执行。'));
    return Promise.resolve({
      plugins: [],
      states: {
        'knowledge/state':
          receipt === null
            ? { type: 'other/state' }
            : { type: 'knowledge/state', pluginId: 'knowledge', ...receipt },
      },
    });
  };
  return { send, sent };
}

describe('界面资料库通道转给插件', () => {
  it('graph 转给插件，扫描结果原样回给界面', async () => {
    const result0 = { nodes: [{ path: NOTE, title: '笔记' }], links: [] };
    const fake = fakeSend({ op: 'graph', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand('graph', { directory: KB }, fake.send);
    expect(result).toEqual(result0);
    expect(fake.sent[0]).toMatchObject({
      type: 'plugin:event',
      pluginId: 'knowledge',
      event: 'knowledge/command',
    });
    expect(payloadOf(fake.sent[0])).toMatchObject({ op: 'graph', directory: KB });
    expect(typeof payloadOf(fake.sent[0])['requestId']).toBe('string');
  });

  it('images 转给插件，图片搜索结果形状不变', async () => {
    const result0 = [
      {
        path: KB + '/图.png',
        name: '图.png',
        thumbnail: 'data:image/png;base64,x',
        width: 10,
        height: 8,
        color: '红',
        style: '照片',
        kind: 'image',
      },
    ];
    const fake = fakeSend({ op: 'images', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand(
      'images',
      { directory: KB, query: '猫', color: '红', style: '照片' },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'images',
      directory: KB,
      query: '猫',
      color: '红',
      style: '照片',
    });
  });

  it('recommend 转给插件，推荐结果形状不变', async () => {
    const result0 = [{ path: NOTE, title: '笔记', score: 0.8 }];
    const fake = fakeSend({ op: 'recommend', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand(
      'recommend',
      { directory: KB, path: NOTE, limit: 3 },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'recommend',
      directory: KB,
      path: NOTE,
      limit: 3,
    });
  });

  it('passages 转给插件，段落检索结果形状不变', async () => {
    const result0 = {
      passages: [{ path: NOTE, startLine: 1, endLine: 3, text: '按钮左对齐' }],
      semantic: { state: 'off' },
    };
    const fake = fakeSend({ op: 'passages', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand(
      'passages',
      { directory: KB, question: '按钮怎么对齐' },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'passages',
      directory: KB,
      question: '按钮怎么对齐',
    });
  });

  it('插件没开（没有状态回执，或命令发不出去）报人话', async () => {
    await expect(
      forwardKnowledgeIpcCommand('graph', { directory: KB }, fakeSend(null).send),
    ).rejects.toThrow('资料库插件没开：在设置的插件里打开它');
    await expect(
      forwardKnowledgeIpcCommand('graph', { directory: KB }, fakeSend(null, true).send),
    ).rejects.toThrow('资料库插件没开：在设置的插件里打开它');
  });
});
