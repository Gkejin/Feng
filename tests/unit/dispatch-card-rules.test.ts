import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const mod = (await import(dispatchUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: {
      cwd?: string;
      exists?: (path: string) => Promise<boolean>;
      writeScope?: string[];
      readOnly?: boolean;
    },
  ) => Promise<string>;
};
const { cardWithRules } = mod;

const card = '【任务卡】把 README 里的错字改掉';
const yes = () => Promise.resolve(true);

describe('派活卡首统一规矩', () => {
  it('风成员卡首有状态行、提交、浏览器、单测四条', async () => {
    const text = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    expect(text).toContain('交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号');
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
    expect(text).toContain('不 git add');
    expect(text).toContain('不启动、不操作浏览器');
    expect(text).toContain('单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端');
    expect(text).toContain('把 README 里的错字改掉');
  });

  it('只读件没有提交那条，状态行、浏览器、单测照有', async () => {
    for (const readOnlyTask of [{ writeScope: [] }, { readOnly: true }]) {
      const text = await cardWithRules('feng', card, readOnlyTask);
      expect(text).toContain('交回第一行写「状态：做完」');
      expect(text).not.toContain('git commit');
      expect(text).not.toContain('不 git add');
      expect(text).toContain('不启动、不操作浏览器');
      expect(text).toContain('单测只跑改动碰到的文件');
    }
  });

  it('Marvis 多一条先读 AGENTS.md', async () => {
    const text = await cardWithRules('marvis', card, {
      writeScope: ['README.md'],
      cwd: 'D:/仓库',
      exists: yes,
    });
    expect(text).toContain('动手前先读 D:/仓库/AGENTS.md，照里面的规矩做');
    expect(text).toContain('交回第一行写「状态：做完」');
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
    expect(text).toContain('不启动、不操作浏览器');
    expect(text).toContain('单测只跑改动碰到的文件');
  });

  it('没带写范围按有写范围处理，提交那条照加', async () => {
    const text = await cardWithRules('feng', card, {});
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
  });

  it('仓库没有 AGENTS.md 时 Marvis 不加那句话', async () => {
    const text = await cardWithRules('marvis', card, {
      writeScope: ['README.md'],
      cwd: 'D:/仓库',
      exists: () => Promise.resolve(false),
    });
    expect(text).not.toContain('AGENTS.md');
    expect(text).toContain('交回第一行写「状态：做完」');
  });
});
