import { describe, expect, it } from 'vitest';

// 覆盖：plugins/groups 时间线解析（parseItem 读 askId）
// 这里的模块路径写成变量：根目录的 tsconfig 没有 @host 别名，静态引进来会让 plugins/groups 的界面代码
// 混进根目录的类型检查里报错；vitest 侧照常解析（配置里 @host 指向 apps/ui/src/host/index.ts）。
const parsePath = '../../plugins/groups/client/ui/parse.ts';
const { parseItem } = (await import(parsePath)) as {
  parseItem: (value: unknown) => {
    readonly memberId: string;
    readonly round: number;
    readonly askId?: string;
  } | null;
};

const base = {
  id: 'i1',
  sessionId: 's1',
  memberId: 'claude',
  role: 'message',
  text: '甲',
  at: 5,
  seq: 2,
  round: 1,
};

describe('parseItem 的 askId', () => {
  it('带 askId 时原样读回', () => {
    expect(parseItem({ ...base, askId: 'ask-1' })?.askId).toBe('ask-1');
  });

  it('没有 askId 时结果里不带这个字段', () => {
    const parsed = parseItem(base);
    expect(parsed).not.toBeNull();
    expect(parsed !== null && 'askId' in parsed).toBe(false);
  });

  it('askId 是空串或不是字符串时按没有处理', () => {
    for (const askId of ['', 42, null]) {
      const parsed = parseItem({ ...base, askId });
      expect(parsed).not.toBeNull();
      expect(parsed !== null && 'askId' in parsed).toBe(false);
    }
  });

  it('其余字段照旧读，读不出时给安全默认值', () => {
    const parsed = parseItem({ ...base, askId: 'ask-2', memberId: undefined, round: undefined });
    expect(parsed?.askId).toBe('ask-2');
    expect(parsed?.memberId).toBe('member');
    expect(parsed?.round).toBe(0);
  });

  it('缺 id 或 sessionId 时读不出条目', () => {
    expect(parseItem({ ...base, id: '', askId: 'ask-1' })).toBeNull();
    expect(parseItem({ ...base, sessionId: '', askId: 'ask-1' })).toBeNull();
  });
});
