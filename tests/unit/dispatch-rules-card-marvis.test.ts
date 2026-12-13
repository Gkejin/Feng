import { describe, expect, it } from 'vitest';

const rulesCardUrl = new URL('../../plugins/dispatch/server/rules-card.mjs', import.meta.url).href;
const { cardWithRules } = (await import(rulesCardUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: { cwd?: string; exists?: (path: string) => Promise<boolean>; writeScope?: string[] },
  ) => Promise<string>;
};

const card = '【任务卡】用 Edge 打开五个页面截图';
const yes = () => Promise.resolve(true);

describe('Marvis 的卡首放行 Edge', () => {
  it('Marvis 卡首是可以开 Edge 那句，没有不启动、不操作浏览器那句', async () => {
    const text = await cardWithRules('marvis', card, {
      writeScope: ['shots/'],
      cwd: 'D:/仓库',
      exists: yes,
    });
    expect(text).toContain(
      '可以开 Edge、在 Edge 里打开、点击、读页面和截图；不用 Chrome；不开 Claude 相关网站；遇到要登录、填密码或验证码、扫码、本人身份确认就停下，交回写卡住。',
    );
    expect(text).not.toContain('不启动、不操作浏览器');
  });

  it('Marvis 卡首那句话在任务卡正文之前', async () => {
    const text = await cardWithRules('marvis', card, { writeScope: ['shots/'] });
    expect(text.indexOf('可以开 Edge')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('可以开 Edge')).toBeLessThan(text.indexOf('用 Edge 打开五个页面截图'));
  });

  it('风、Antigravity 的卡首照旧不启动、不操作浏览器，也没有可以开 Edge 那句', async () => {
    for (const memberId of ['feng', 'antigravity']) {
      const text = await cardWithRules(memberId, card, { writeScope: ['shots/'] });
      expect(text).toContain('不启动、不操作浏览器（Chrome、Edge），浏览器没开就在交回写卡住。');
      expect(text).not.toContain('可以开 Edge');
    }
  });

  it('每张卡首的浏览器规矩只出现一次', async () => {
    const marvisText = await cardWithRules('marvis', card, { writeScope: ['shots/'] });
    expect(marvisText.split('可以开 Edge').length - 1).toBe(1);
    const fengText = await cardWithRules('feng', card, { writeScope: ['shots/'] });
    expect(fengText.split('不启动、不操作浏览器').length - 1).toBe(1);
  });
});
