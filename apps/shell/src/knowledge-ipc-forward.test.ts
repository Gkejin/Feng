import { describe, expect, it } from 'vitest';
import type { ShellCommand } from './base-events';
import { createKnowledgeForward, forwardKnowledgeIpcCommand } from './knowledge-ipc-forward';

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

  it('ask 转给插件，{ ok, answer, reason } 原样回给界面', async () => {
    const result0 = { ok: true, answer: '把按钮左对齐就行', reason: '' };
    const fake = fakeSend({ op: 'ask', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand(
      'ask',
      { directory: KB, question: '按钮怎么对齐', passages: [{ text: '按钮左对齐' }] },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])).toMatchObject({
      op: 'ask',
      directory: KB,
      question: '按钮怎么对齐',
      passages: [{ text: '按钮左对齐' }],
    });
  });

  it('ask 的纯文本段也按 { text } 转给插件，回包不整形', async () => {
    const result0 = { ok: false, answer: '', reason: '还没配主力模型' };
    const fake = fakeSend({ op: 'ask', ok: true, result: result0 });
    const result = await forwardKnowledgeIpcCommand(
      'ask',
      { directory: KB, question: '按钮怎么对齐', passages: ['按钮左对齐'] },
      fake.send,
    );
    expect(result).toEqual(result0);
    expect(payloadOf(fake.sent[0])['passages']).toEqual([{ text: '按钮左对齐' }]);
  });

  it('ask 入参不合法：报知识命令格式不对，一条命令也不发给插件', async () => {
    const valid = { question: '按钮怎么对齐', passages: [{ text: '按钮左对齐' }] };
    const bad: Record<string, unknown>[] = [
      { ...valid, question: '' },
      { ...valid, question: '   ' },
      { ...valid, question: '问'.repeat(2001) },
      { ...valid, passages: '按钮左对齐' },
      { ...valid, passages: Array.from({ length: 21 }, () => ({ text: '一段' })) },
      { ...valid, passages: [{ text: '段'.repeat(20001) }] },
      { ...valid, passages: [{ text: 42 }] },
      { ...valid, passages: [null] },
    ];
    for (const payload of bad) {
      const fake = fakeSend({ op: 'ask', ok: true, result: { ok: true } });
      await expect(
        forwardKnowledgeIpcCommand('ask', { directory: KB, ...payload }, fake.send),
      ).rejects.toThrow('知识命令格式不对');
      expect(fake.sent).toHaveLength(0);
    }
  });

  it('插件没开（没有状态回执，或命令发不出去）报人话', async () => {
    await expect(
      forwardKnowledgeIpcCommand('graph', { directory: KB }, fakeSend(null).send),
    ).rejects.toThrow('资料库插件没开：在左栏的「插件中心」打开它');
    await expect(
      forwardKnowledgeIpcCommand('graph', { directory: KB }, fakeSend(null, true).send),
    ).rejects.toThrow('资料库插件没开：在左栏的「插件中心」打开它');
  });
});

describe('资料库命令按 requestId 认领随后到的回执', () => {
  /** send 只记命令、回一个空的插件列表；回执由 acceptEvent 过后送进来。 */
  function harness() {
    const sent: ShellCommand[] = [];
    const forward = createKnowledgeForward((command) => {
      sent.push(command);
      return Promise.resolve({ plugins: [] });
    }, 200);
    return { forward, sent, requestId: () => String(payloadOf(sent[0])['requestId']) };
  }
  const receipt = (requestId: string, fields: Record<string, unknown>) => ({
    type: 'knowledge/state',
    pluginId: 'knowledge',
    requestId,
    ...fields,
  });

  it('recommend 等到带自己 requestId 的那条状态，拿回 result', async () => {
    const h = harness();
    const result0 = [{ path: NOTE, title: '笔记', reasons: ['互相链接'] }];
    const done = h.forward.forward('recommend', { directory: KB, path: NOTE });
    // 旧图谱那条状态先到（没有 requestId / 别的需求的 id），不能被当成推荐回执。
    expect(
      h.forward.acceptEvent(receipt('knowledge-other', { op: 'graph', ok: true, result: [] })),
    ).toBe(false);
    expect(
      h.forward.acceptEvent(receipt(h.requestId(), { op: 'recommend', ok: true, result: result0 })),
    ).toBe(true);
    await expect(done).resolves.toEqual(result0);
    expect(payloadOf(h.sent[0])).toMatchObject({ op: 'recommend', path: NOTE });
  });

  it('ask 等回执那条路也原样交回回答，合法入参照发', async () => {
    const h = harness();
    const result0 = { ok: true, answer: '番茄先催芽', reason: '' };
    const done = h.forward.forward('ask', {
      directory: KB,
      question: '番茄怎么育苗',
      passages: [{ text: '苗床保温' }],
    });
    expect(payloadOf(h.sent[0])).toMatchObject({
      op: 'ask',
      directory: KB,
      question: '番茄怎么育苗',
      passages: [{ text: '苗床保温' }],
    });
    expect(
      h.forward.acceptEvent(receipt(h.requestId(), { op: 'ask', ok: true, result: result0 })),
    ).toBe(true);
    await expect(done).resolves.toEqual(result0);
  });

  it('ask 入参不合法：等回执那条路也不发命令、不留等待', async () => {
    const h = harness();
    await expect(
      h.forward.forward('ask', { directory: KB, question: '', passages: [] }),
    ).rejects.toThrow('知识命令格式不对');
    await expect(
      h.forward.forward('ask', {
        directory: KB,
        question: '番茄怎么育苗',
        passages: Array.from({ length: 21 }, () => ({ text: '一段' })),
      }),
    ).rejects.toThrow('知识命令格式不对');
    expect(h.sent).toHaveLength(0);
  });

  it('插件回失败状态时把原因交给界面', async () => {
    const h = harness();
    const done = h.forward.forward('recommend', { directory: KB, path: NOTE });
    h.forward.acceptEvent(
      receipt(h.requestId(), { op: 'recommend', ok: false, error: '笔记不在扫描结果里' }),
    );
    await expect(done).rejects.toThrow('笔记不在扫描结果里');
  });

  it('始终没有回执时报搜得太久，不报插件没开', async () => {
    const h = harness();
    const done = h.forward.forward('recommend', { directory: KB, path: NOTE });
    await expect(done).rejects.toThrow('资料库这次等得太久，没等到结果');
    await expect(done).rejects.not.toThrow('资料库插件没开：在左栏的「插件中心」打开它');
  });

  it('直接回答上一次没回来时不再发第二条，回一句在忙；回来后照常放行', async () => {
    const h = harness();
    const first = h.forward.forward('ask', {
      directory: KB,
      question: '番茄怎么育苗',
      passages: [{ text: '苗床保温' }],
    });
    const busy = await h.forward.forward('ask', {
      directory: KB,
      question: '番茄怎么育苗',
      passages: [{ text: '苗床保温' }],
    });
    expect(busy).toEqual({ ok: false, reason: '上一次回答还在后台算，等它结束再问' });
    expect(h.sent).toHaveLength(1);
    h.forward.acceptEvent(
      receipt(h.requestId(), { op: 'ask', ok: true, result: { ok: true, answer: '先催芽' } }),
    );
    await expect(first).resolves.toEqual({ ok: true, answer: '先催芽' });
    expect(h.sent).toHaveLength(1);
  });

  it('命令根本发不出去时仍报插件没开，和等太久分开', async () => {
    const forward = createKnowledgeForward(
      () => Promise.reject(new Error('插件「knowledge」不在清单里，命令没执行。')),
      200,
    );
    await expect(forward.forward('graph', { directory: KB })).rejects.toThrow(
      '资料库插件没开：在左栏的「插件中心」打开它',
    );
  });
});
