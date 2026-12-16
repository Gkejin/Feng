// 覆盖：plugins/knowledge plugins/groups
// 真实规模的数据先摆好，再打开页面、什么都不点，看页面本身对不对。
// 别的端到端都是空数据文件夹、按脚本先点「刷新」再看，测不出「用户数据已经在、打开却是空的」这类毛病
// （2026-12-14 真机走查：资料库打开显示「已读进 0 份」，要自己点刷新才出资料）。
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';
import { fixedFixture } from './helpers/e2eSlots.mjs';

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
  // 30 篇笔记是固定的一份测试数据：留着下次接着用，内容改了才重建（见 e2eSlots.mjs fixedFixture）。
  const notes: Record<string, string> = {};
  for (let index = 1; index <= 30; index += 1) {
    notes[`笔记${index}.md`] = `# 笔记 ${index}\n\n第 ${index} 篇。\n`;
  }
  // 带表格和小标题的一篇：卡片摘要要是纯文字，竖线、分隔行、井号都不露（2026-12-14 真机走查）；
  // 有正文句子时表格整块不上卡片，表头「编号 · 规则」这类内部格式不露（走查 50，73b026e）。
  notes['笔记1.md'] =
    '# 笔记 1\n\n## 派活规矩\n\n| 编号 | 规则 |\n|---|---|\n| 1 | **删东西**进回收站 |\n';
  // 整篇只有表格的一篇：退回用表格的数据行，去竖线、格子用「 · 」连，表头不上卡片。
  notes['笔记2.md'] = '# 笔记 2\n\n| 编号 | 规则 |\n|---|---|\n| 1 | **删东西**进回收站 |\n';
  const directory = fixedFixture('real-data-open-notes', notes);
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
    // 资料库是整页（Esc 不关页）：点页头最右的关闭收起。
    await page.getByTestId('plugin-page-back').click();
    await expect(first).toBeHidden();
    // 第二次：像用户隔天再来一样直接打开，什么都不点。
    const again = await openKnowledge(page);
    await expect(again.locator('.knowledge-node')).toHaveCount(30);
    const card = again.getByRole('article', { name: '笔记 1', exact: true });
    await expect(card.locator('.knowledge-excerpt')).toHaveText('派活规矩');
    await expect(card).not.toContainText('编号 · 规则');
    await expect(card).not.toContainText('删东西');
    await expect(card).not.toContainText('|');
    await expect(card).not.toContainText('##');
    const tableOnly = again.getByRole('article', { name: '笔记 2', exact: true });
    await expect(tableOnly.locator('.knowledge-excerpt')).toHaveText('1 · 删东西进回收站');
    await expect(tableOnly).not.toContainText('编号');
    await expect(tableOnly).not.toContainText('|');
    await expect(tableOnly).not.toContainText('**');
    await expect(again).not.toContainText('已读进 0 份资料');
  } finally {
    await electronApp.close();
  }
});

test('一个群里几百个对话：左栏照常列出，多的收进「其余会话」，全选报对总数', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: 'g-many', name: '很多对话', members: ['feng'] });
    await groups(page, 'switchGroup', { groupId: 'g-many' });
    for (let index = 1; index <= 300; index += 1) {
      await groups(page, 'createSession', { id: `many-${index}`, appTitle: `对话${index}` });
    }
    // 左栏没有小组这一层，直接列会话：先列最近的 15 条，其余收进折叠行，条数写全。
    const list = page.getByRole('list', { name: '会话列表' });
    await expect(list.locator('li[data-session-id]').first()).toBeVisible();
    await expect(list.locator('li[data-session-id]')).toHaveCount(15);
    const more = list.getByRole('button', { name: /^其余会话 · \d+ 个$/u });
    await expect(more).toBeVisible();
    const rest = Number(/(\d+)/u.exec((await more.textContent()) ?? '')?.[1] ?? '0');
    expect(rest).toBeGreaterThanOrEqual(300 - 15);
    // 勾选模式下全列出来，「全选」报的数和左栏一共几条对得上。
    await page.getByRole('button', { name: '选择', exact: true }).click();
    await page.getByRole('button', { name: '全选', exact: true }).click();
    await expect(page.locator('.side-tools-count')).toHaveText(`已选 ${rest + 15} 个`);
    await expect(page.getByRole('button', { name: '归档选中的' })).toBeEnabled();
  } finally {
    await electronApp.close();
  }
});
