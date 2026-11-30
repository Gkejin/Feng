import { describe, expect, it } from 'vitest';
import { findRepeatedConclusions } from './repeated-conclusions';

const DAY = 24 * 60 * 60 * 1000;
const at = (day: number) => day * DAY;

describe('反复出现的结论', () => {
  it('默认七天内累计三次，并保留首次和末次时间', () => {
    const result = findRepeatedConclusions([
      { text: '先查缓存再查数据库', at: at(0) },
      { text: '先查缓存，再查数据库。', at: at(1) },
      { text: '先查缓存  再查数据库！', at: at(6) },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ count: 3, firstSeenAt: at(0), lastSeenAt: at(6) });
    expect(result[0]?.suggestedLabel).toBe('先查缓存再查数据库');
  });

  it('按空白与中英文标点归一化，不影响大小写', () => {
    const result = findRepeatedConclusions(
      ['Retry the Job!', 'retry，the job。', '  RETRY\tTHE JOB  '].map((text) => ({
        text,
        at: 1,
      })),
    );
    expect(result.map((item) => item.count)).toEqual([3]);
  });

  it('至少跨三个不同会话才提，同一会话刷屏只算一个会话', () => {
    expect(
      findRepeatedConclusions(
        Array.from({ length: 3 }, () => ({
          text: '同一会话里说三遍不算数',
          at: 1,
          sessionId: 's1',
        })),
      ),
    ).toEqual([]);
    expect(
      findRepeatedConclusions([
        { text: '两个会话还不足以提议', at: 1, sessionId: 's1' },
        { text: '两个会话还不足以提议', at: 2, sessionId: 's2' },
      ]),
    ).toEqual([]);
    const result = findRepeatedConclusions([
      { text: '三个会话都提到这条', at: 1, sessionId: 's1' },
      { text: '三个会话都提到这条', at: 2, sessionId: 's2' },
      { text: '三个会话都提到这条', at: 3, sessionId: 's3' },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ count: 3, firstSeenAt: 1, lastSeenAt: 3 });
    expect(result[0]?.sessions).toEqual([
      { sessionId: 's1', at: 1 },
      { sessionId: 's2', at: 2 },
      { sessionId: 's3', at: 3 },
    ]);
  });

  it('同会话重复合并进一个来源，窗口按会话首次时间计算', () => {
    const result = findRepeatedConclusions([
      { text: '先落盘再发完成通知', at: 1, sessionId: 's1' },
      { text: '先落盘再发完成通知', at: 2, sessionId: 's1' },
      { text: '先落盘再发完成通知', at: 3, sessionId: 's2' },
      { text: '先落盘再发完成通知', at: 4, sessionId: 's3' },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ count: 3, firstSeenAt: 1, lastSeenAt: 4 });
    expect(result[0]?.sessions).toEqual([
      { sessionId: 's1', at: 1 },
      { sessionId: 's2', at: 3 },
      { sessionId: 's3', at: 4 },
    ]);
  });

  it('忽略空文本、过短文本和纯工具输出', () => {
    const texts = [
      '',
      '   ',
      '太短',
      '...',
      'stdout: same tool output',
      '<tool_result>same tool output</tool_result>',
      '{"type":"tool_result","content":"same"}',
    ];
    expect(
      findRepeatedConclusions(
        texts.flatMap((text) => Array.from({ length: 3 }, () => ({ text, at: 1 }))),
      ),
    ).toEqual([]);
  });

  it('窗口外出现不计入，并在新窗口内重新累计', () => {
    expect(
      findRepeatedConclusions([
        { text: '这个结论会重复出现', at: 0 },
        { text: '这个结论会重复出现', at: 1 },
        { text: '这个结论会重复出现', at: 8 * DAY },
      ]),
    ).toEqual([]);
    const result = findRepeatedConclusions(
      [
        { text: '这个结论会重复出现', at: 0 },
        { text: '这个结论会重复出现', at: 8 * DAY },
        { text: '这个结论会重复出现', at: 8 * DAY + 1 },
      ],
      { windowMs: 1000, minCount: 2 },
    );
    expect(result[0]).toMatchObject({ count: 2, firstSeenAt: 8 * DAY, lastSeenAt: 8 * DAY + 1 });
  });

  it('按次数和末次时间排序，遵守结果上限', () => {
    const text = (name: string) => `${name}这个结论会重复出现`;
    const items = [
      { text: text('甲'), at: 1 },
      { text: text('甲'), at: 2 },
      { text: text('乙'), at: 3 },
      { text: text('乙'), at: 4 },
      { text: text('乙'), at: 5 },
      { text: text('丙'), at: 6 },
      { text: text('丙'), at: 7 },
      { text: text('丙'), at: 8 },
    ];
    expect(findRepeatedConclusions(items, { maxResults: 2 }).map((item) => item.text)).toEqual([
      text('丙'),
      text('乙'),
    ]);
    expect(findRepeatedConclusions(items, { maxResults: 10 })).toHaveLength(2);
  });

  it('支持自定义最少次数和窗口，输入顺序不影响结果', () => {
    // 会话编号跟着内容走，倒序后来源归属不变。
    const items = [
      { text: '相同结论应该被找到', at: 20, sessionId: '会话甲' },
      { text: '相同结论应该被找到', at: 0, sessionId: '会话乙' },
      { text: '相同结论应该被找到', at: 10, sessionId: '会话丙' },
    ];
    expect(findRepeatedConclusions(items, { minCount: 4 })).toEqual([]);
    expect(findRepeatedConclusions(items, { minCount: 2, windowMs: 11 })[0]?.count).toBe(2);
    expect(findRepeatedConclusions([...items].reverse(), { minCount: 2, windowMs: 11 })).toEqual(
      findRepeatedConclusions(items, { minCount: 2, windowMs: 11 }),
    );
  });

  it('疑似密钥、密码和 token 整条跳过', () => {
    const texts = [
      'password=hunter2 这个结论会重复出现',
      'API key: abc123 这个结论会重复出现',
      '请保存登录 token 这个结论会重复出现',
      '-----BEGIN PRIVATE KEY----- 这个结论会重复出现',
    ];
    expect(
      findRepeatedConclusions(
        texts.flatMap((text) => Array.from({ length: 3 }, () => ({ text, at: 1 }))),
      ),
    ).toEqual([]);
  });

  it('id 与标签稳定且不泄漏敏感原文', () => {
    const first = findRepeatedConclusions(
      Array.from({ length: 3 }, () => ({ text: '稳定结论的编号不变', at: 1 })),
    );
    const second = findRepeatedConclusions(
      Array.from({ length: 3 }, () => ({ text: '稳定结论的编号不变', at: 2 })),
    );
    expect(first[0]?.id).toBe(second[0]?.id);
    expect(first[0]?.id).toMatch(/^rc-[0-9a-f]{8}$/);
    const secret = ['sk', 'live-A1b2C3d4E5f6G7h8I9j0K1l2'].join('-');
    expect(
      findRepeatedConclusions(Array.from({ length: 3 }, () => ({ text: secret, at: 1 }))),
    ).toEqual([]);
    expect(JSON.stringify(first)).not.toContain('sk-live');
  });

  it('长标签截断，非法时间和零上限安全处理', () => {
    const text = '这是一个非常非常长的结论用于检查标签截断行为是否正确';
    const result = findRepeatedConclusions(Array.from({ length: 3 }, () => ({ text, at: 1 })));
    expect(Array.from(result[0]?.suggestedLabel ?? '').length).toBe(25);
    expect(result[0]?.suggestedLabel.endsWith('…')).toBe(true);
    expect(findRepeatedConclusions([{ text, at: NaN }])).toEqual([]);
    expect(findRepeatedConclusions([{ text, at: 1 }], { maxResults: 0 })).toEqual([]);
  });
});
