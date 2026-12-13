/**
 * 群消息时间线：appendMessage 按 messageRank 二分插入后，顺序要和全量排序一致，
 * 长会话连续追加不再每条都整表重排（6000 条追加要在毫秒级完成）。
 */
import { describe, expect, it } from 'vitest';

const { appendMessage, createGroup, createGroupState, createSession, listMessages } =
  await import('../../plugins/groups/state.mjs');

interface TestMessage {
  id: string;
  sessionId: string;
  text: string;
  memberId: string;
  role: string;
  at: number;
  seq: number;
}

/** rank 的拼法与 state.mjs 里的 messageRank 一致，用来在测试里独立算一遍全量排序的期望顺序。 */
function rankOf(message: TestMessage): string {
  return `${String(message.at).padStart(16, '0')}|${String(message.seq).padStart(12, '0')}`;
}

/** 造一条消息：时刻和 seq 分开给，才能验「乱序追加后顺序仍对」。 */
function message(id: string, at: number, seq: number, sessionId = 's-1'): TestMessage {
  return {
    id,
    sessionId,
    text: `第 ${id} 句`,
    memberId: 'feng',
    role: 'member',
    at,
    seq,
  };
}

/** 建一个带 s-1 会话的群，返回这个状态。 */
function baseState() {
  const state = createGroupState(0);
  createGroup(state, { name: '甲群', members: ['feng'] });
  createSession(state, { id: 's-1', appTitle: '长会话' });
  return state;
}

describe('appendMessage 按 messageRank 二分插入', () => {
  it('乱序追加一批消息，顺序和全量排序的结果一致', () => {
    const state = baseState();
    // 时刻和 seq 都故意打乱：seq 大的时刻小、seq 小的时刻大，两种 rank 交叉着来。
    const inputs = [
      message('m-1', 900, 2),
      message('m-2', 300, 9),
      message('m-3', 700, 1),
      message('m-4', 100, 8),
      message('m-5', 500, 7),
      message('m-6', 800, 6),
      message('m-7', 200, 5),
      message('m-8', 600, 4),
      message('m-9', 400, 3),
    ];
    // 追加顺序再打乱一次：不按时刻、也不按 seq 的顺序写。
    for (const index of [3, 0, 6, 1, 4, 8, 2, 7, 5]) appendMessage(state, inputs[index]);

    const expected = [...inputs].sort((left, right) => rankOf(left).localeCompare(rankOf(right)));

    expect(state.messages.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(listMessages(state).map((row) => row.id)).toEqual(expected.map((row) => row.id));
  });

  it('rank 相同的消息按追加先后排列，和稳定排序一致', () => {
    const state = baseState();
    // 同一时刻、同一 seq：全量排序也分不出先后，只能按写入顺序保留。
    appendMessage(state, message('m-first', 500, 7));
    appendMessage(state, message('m-second', 500, 7));
    appendMessage(state, message('m-third', 500, 7));

    expect(state.messages.map((row) => row.id)).toEqual(['m-first', 'm-second', 'm-third']);
  });

  it('同一条（同 id 更新）先取出再插：表里只有一份，位置按新 rank 走', () => {
    const state = baseState();
    appendMessage(state, message('m-1', 100, 1));
    appendMessage(state, message('m-2', 200, 2));
    appendMessage(state, message('m-3', 300, 3));

    // m-2 改了时刻：rank 变大，该挪到 m-3 后面。
    appendMessage(state, { ...message('m-2', 500, 2), text: '改过的第二句' });

    expect(state.messages).toHaveLength(3);
    expect(state.messages.map((row) => row.id)).toEqual(['m-1', 'm-3', 'm-2']);
    expect(state.messages.find((row) => row.id === 'm-2')?.text).toBe('改过的第二句');
  });

  it('单会话连续追加 6000 条总耗时在 2 秒内', () => {
    const state = baseState();

    const started = performance.now();
    for (let index = 0; index < 6000; index += 1) {
      appendMessage(state, message(`m-${index}`, 1000 + index, index + 1));
    }
    const elapsed = performance.now() - started;

    expect(state.messages).toHaveLength(6000);
    // 追加完数组本身就是排好序的，不用再整表重排
    expect(state.messages[0]?.id).toBe('m-0');
    expect(state.messages[5999]?.id).toBe('m-5999');
    expect(listMessages(state).map((row) => row.id)).toEqual(state.messages.map((row) => row.id));
    console.log(`追加 6000 条耗时 ${elapsed.toFixed(1)} ms`);
    // 上限按 CI 忙机留余量：本机约 0.15 秒，CI 曾到 1.04 秒；2 秒仍能挡住退化成整表重排的写法。
    expect(elapsed).toBeLessThan(2000);
  });
});
