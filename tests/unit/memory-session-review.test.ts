import { describe, expect, it } from 'vitest';
import {
  msUntilHour,
  pickRecentSessionFiles,
  reportsUnfinished,
  reviewOptionsFrom,
  reviewSessions,
} from '../../plugins/memory/session-review.mjs';

const line = (value: unknown) => JSON.stringify(value);

describe('会话复查', () => {
  it('统计工具失败、超长调用和没做完，不把思考当结论', () => {
    const text = [
      line({
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '秘密想法' },
          { type: 'text', text: '状态：没做完：还差验收' },
        ],
      }),
      line({
        role: 'assistant',
        content: Array.from({ length: 81 }, (_, index) => ({ type: 'toolCall', id: `t${index}` })),
      }),
      line({
        role: 'toolResult',
        isError: true,
        content: [{ type: 'text', text: 'EACCES C:\\private\\secret.txt' }],
      }),
    ].join('\n');
    const report = reviewSessions([{ id: 's1', text }], 1000);
    expect(report.sessionsScanned).toBe(1);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'session-too-many-tools' }),
        expect.objectContaining({ code: 'session-tool-errors' }),
        expect.objectContaining({ code: 'session-unfinished' }),
      ]),
    );
    expect(JSON.stringify(report)).not.toContain('秘密想法');
    expect(JSON.stringify(report)).not.toContain('private');
  });

  it('同一会话刷屏不提，三个不同会话各出现才提', () => {
    const answer = '先查缓存再查数据库';
    const once = line({ role: 'assistant', content: [{ type: 'text', text: answer }] });
    const sameSession = Array.from({ length: 3 }, () => once).join('\n');
    expect(reviewSessions([{ id: 's1', text: sameSession }], 1000).suggestions).toEqual([]);
    expect(
      reviewSessions(
        [
          { id: 's1', text: once },
          { id: 's2', text: once },
        ],
        1000,
      ).suggestions,
    ).toEqual([]);
    const report = reviewSessions(
      [
        { id: 's1', text: sameSession },
        { id: 's2', text: once },
        { id: 's3', text: once },
      ],
      1000,
    );
    expect(report.suggestions).toHaveLength(1);
    expect(report.suggestions[0]).toMatchObject({ text: answer, count: 3 });
    expect(report.suggestions[0]?.sessions).toEqual([
      { sessionId: 's1', at: 1000 },
      { sessionId: 's2', at: 1000 },
      { sessionId: 's3', at: 1000 },
    ]);
  });

  it('跨会话出现的敏感结论仍被跳过', () => {
    const secret = ['password', 'hunter2'].join('=') + ' 这条结论不能记';
    const secretLine = line({ role: 'assistant', content: [{ type: 'text', text: secret }] });
    const report = reviewSessions(
      [
        { id: 's1', text: secretLine },
        { id: 's2', text: secretLine },
        { id: 's3', text: secretLine },
      ],
      1000,
    );
    expect(report.suggestions).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('hunter2');
  });

  it('一条工具结果既标出错、文字又命中错误码，只算 1 次失败', () => {
    const text = line({
      role: 'toolResult',
      isError: true,
      content: [{ type: 'text', text: 'EACCES C:/x' }],
    });
    const report = reviewSessions([{ id: 's1', text }], 1000);
    const message = report.issues.find((issue) => issue.code === 'session-tool-errors')?.message;
    expect(message).toContain('1 次');
    expect(message).not.toContain('2 次');
  });

  it('损坏行只记数量，不阻断整份会话', () => {
    const report = reviewSessions(
      [{ id: 's1', text: '坏行\n' + line({ role: 'user', content: '任务' }) }],
      1000,
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: 'session-invalid-lines' }),
    );
    expect(report.sessionsScanned).toBe(1);
  });

  it('空目录安全返回空报告', () => {
    expect(reviewSessions([], 1000)).toEqual({
      checkedAt: 1000,
      sessionsScanned: 0,
      issues: [],
      lookbackDays: 7,
      repeatMinCount: 3,
      suggestions: [],
    });
  });
});

describe('会话复查的参数', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 40 * DAY;
  const said = (at: number) =>
    line({
      role: 'assistant',
      timestamp: at,
      content: [{ type: 'text', text: '先查缓存再查数据库' }],
    });

  it('只读回看范围里改动过的会话文件，最新的排前面，最多读这么多份', () => {
    const entries = [
      { name: '旧的.jsonl', modifiedAt: now - 10 * DAY },
      { name: '昨天.jsonl', modifiedAt: now - DAY },
      { name: '刚才.jsonl', modifiedAt: now - 60_000 },
    ];
    expect(pickRecentSessionFiles(entries, now, 7)).toEqual(['刚才.jsonl', '昨天.jsonl']);
    expect(pickRecentSessionFiles(entries, now, 14)).toEqual([
      '刚才.jsonl',
      '昨天.jsonl',
      '旧的.jsonl',
    ]);
    expect(pickRecentSessionFiles(entries, now, 14, 1)).toEqual(['刚才.jsonl']);
  });

  it('几个会话说过算反复照参数来：门槛 2 时两个会话就提', () => {
    const sessions = [
      { id: 's1', text: said(now - DAY) },
      { id: 's2', text: said(now - DAY) },
    ];
    expect(reviewSessions(sessions, now).suggestions).toEqual([]);
    const report = reviewSessions(sessions, now, { repeatMinCount: 2 });
    expect(report.repeatMinCount).toBe(2);
    expect(report.suggestions).toHaveLength(1);
  });

  it('设置读坏了、越界了按默认 7 天、3 个会话', () => {
    expect(reviewOptionsFrom({})).toEqual({ lookbackDays: 7, repeatMinCount: 3 });
    expect(
      reviewOptionsFrom({ 'memory.reviewLookbackDays': 0, 'memory.repeatMinCount': 99 }),
    ).toEqual({ lookbackDays: 7, repeatMinCount: 3 });
    expect(
      reviewOptionsFrom({ 'memory.reviewLookbackDays': 30, 'memory.repeatMinCount': 2 }),
    ).toEqual({ lookbackDays: 30, repeatMinCount: 2 });
    expect(reviewOptionsFrom(null)).toEqual({ lookbackDays: 7, repeatMinCount: 3 });
  });

  it('到点时间：今天这个钟点还没到就排今天，过了排明天', () => {
    const morning = new Date(2026, 10, 30, 1, 30).getTime();
    expect(msUntilHour(3, morning)).toBe(90 * 60 * 1000);
    const afternoon = new Date(2026, 10, 30, 15, 0).getTime();
    expect(msUntilHour(3, afternoon)).toBe(12 * 60 * 60 * 1000);
    const exactly = new Date(2026, 10, 30, 3, 0).getTime();
    expect(msUntilHour(3, exactly)).toBe(24 * 60 * 60 * 1000);
  });
});

describe('会话复查认「没做完」只认自己报的', () => {
  it('复述交回格式、引别人的交回、代码块里的都不算', () => {
    expect(reportsUnfinished('交回第一行写「状态：做完」或「状态：没做完：原因」')).toBe(false);
    expect(reportsUnfinished('它回的是「状态：没做完：等密钥」，我接着改完了')).toBe(false);
    expect(reportsUnfinished('示例：\n```\n状态：没做完：原因\n```\n状态：做完')).toBe(false);
  });

  it('自己报的照认，句中写的也认', () => {
    expect(reportsUnfinished('状态：没做完：还差验收')).toBe(true);
    expect(reportsUnfinished('按「状态：做完」格式写：状态: 没做完，缺权限')).toBe(true);
  });
});
