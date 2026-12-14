// 覆盖：plugins/knowledge plugins/groups
// 真实规模的数据先摆好，再打开页面、什么都不点，看页面本身对不对。
// 别的端到端都是空数据文件夹、按脚本先点「刷新」再看，测不出「用户数据已经在、打开却是空的」这类毛病
// （2026-12-14 真机走查：资料库打开显示「已读进 0 份」，要自己点刷新才出资料）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { makeFengHome } from './helpers/fengHome';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, op: string, payload: Record<string, unknown> = {}) {
  await page.evaluate(
    async ({ op: commandOp, payload: commandPayload }) => {
      await (window as unknown as TestWindow).fengApp.groupsCommand({
        op: commandOp,
        ...commandPayload,
      });
    },
    { op, payload },
  );
}

async function openKnowledge(page: Page) {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: '搜你想做的事' }).fill('资料库');
  await page.getByRole('option', { name: '打开资料库' }).click();
  const panel = page.getByTestId('knowledge-center');
  await expect(panel).toBeVisible();
  return panel;
}

test('资料文件夹早就设好：再打开资料库不点刷新，资料直接在', async () => {
  const fixture = makeFengHome();
  const directory = join(fixture.root, '知识');
  mkdirSync(directory, { recursive: true });
  for (let index = 1; index <= 30; index += 1) {
    writeFileSync(join(directory, `笔记${index}.md`), `# 笔记 ${index}\n\n第 ${index} 篇。\n`);
  }
  // 带表格和小标题的一篇：卡片摘要要是纯文字，竖线、分隔行、井号都不露（2026-12-14 真机走查）。
  writeFileSync(
    join(directory, '笔记1.md'),
    '# 笔记 1\n\n## 派活规矩\n\n| 编号 | 规则 |\n|---|---|\n| 1 | **删东西**进回收站 |\n',
  );
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await electronApp.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [value] });
    }, directory);
    // 第一次：选文件夹（选好会当场读进来）。
    const first = await openKnowledge(page);
    await first.getByRole('button', { name: '选择文件夹' }).click();
    await expect(first.locator('.knowledge-node')).toHaveCount(30);
    // 资料库是整页（Esc 不关页）：点页头「← 回到对话」收起。
    await page.getByTestId('plugin-page-back').click();
    await expect(first).toBeHidden();
    // 第二次：像用户隔天再来一样直接打开，什么都不点。
    const again = await openKnowledge(page);
    await expect(again.locator('.knowledge-node')).toHaveCount(30);
    const card = again.getByRole('article', { name: '笔记 1', exact: true });
    await expect(card).toContainText('编号 · 规则');
    await expect(card).toContainText('1 · 删东西进回收站');
    await expect(card).not.toContainText('|');
    await expect(card).not.toContainText('##');
    await expect(again).not.toContainText('已读进 0 份资料');
  } finally {
    await electronApp.close();
  }
});

test('一个小组里几百个对话：左栏照常列出，全部删除报对总数', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: 'g-many', name: '很多对话', members: ['feng'] });
    await groups(page, 'switchGroup', { groupId: 'g-many' });
    for (let index = 1; index <= 300; index += 1) {
      await groups(page, 'createSession', { id: `many-${index}`, appTitle: `对话${index}` });
    }
    const list = page.getByRole('list', { name: '「很多对话」的对话' });
    await expect(list.locator('li[data-session-id]').first()).toBeVisible();
    await expect(
      page.getByRole('button', { name: '删除「很多对话」的全部 300 个对话' }),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
