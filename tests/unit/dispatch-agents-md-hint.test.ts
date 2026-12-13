import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const mod = (await import(dispatchUrl)) as unknown as {
  withProjectRulesCard: (
    prompt: string,
    memberId: string,
    cwd: string,
    exists: (path: string) => Promise<boolean>,
  ) => Promise<string>;
};
const { withProjectRulesCard } = mod;

const card = '【任务卡】把文件导出来';
const yes = () => Promise.resolve(true);
const no = () => Promise.resolve(false);

describe('派活卡给不会自己读项目规则的成员提醒读 AGENTS.md', () => {
  it('Marvis：仓库根有 AGENTS.md 时卡开头加一句提醒，只加一次', async () => {
    const text = await withProjectRulesCard(card, 'marvis', 'D:/仓库', yes);
    expect(text).toContain('动手前先读 D:/仓库/AGENTS.md，照里面的规矩做');
    expect(text).toContain('把文件导出来');
    expect(text.match(/AGENTS\.md/g)).toHaveLength(1);
  });

  it('风、Claude、Codex、Antigravity 会自己读，不加提醒', async () => {
    for (const memberId of ['feng', 'claude', 'codex', 'antigravity']) {
      const text = await withProjectRulesCard(card, memberId, 'D:/仓库', yes);
      expect(text).toBe(card);
      expect(text).not.toContain('AGENTS.md');
    }
  });

  it('仓库根没有 AGENTS.md 时不加提醒', async () => {
    const text = await withProjectRulesCard(card, 'marvis', 'D:/仓库', no);
    expect(text).toBe(card);
    expect(text).not.toContain('AGENTS.md');
  });

  it('卡里已经写过 AGENTS.md 的不重复加', async () => {
    const already = '先读 D:/仓库/AGENTS.md 再动手';
    const text = await withProjectRulesCard(already, 'marvis', 'D:/仓库', yes);
    expect(text).toBe(already);
    expect(text.match(/AGENTS\.md/g)).toHaveLength(1);
  });
});
