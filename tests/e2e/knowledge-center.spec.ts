// 覆盖：apps/ui/src/components/status apps/知识库
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';
import { makeFengHome } from './helpers/fengHome';

test('资料库关联笔记、按颜色搜图，缩略图与受控文件动作可用，撤回中心可打开', async () => {
  const fixture = makeFengHome();
  const directory = join(fixture.root, '知识');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'a.md'), '# 甲笔记\n[[b]]\n共享结论', 'utf8');
  writeFileSync(join(directory, 'b.md'), '# 乙笔记\n[回甲](a.md)', 'utf8');
  const { electronApp, page } = await launchApp();
  try {
    const png = await electronApp.evaluate(({ nativeImage }) => {
      // createFromBitmap 吃 BGRA：蓝、绿、红、不透明，四个像素都是红的。
      const pixels = Buffer.from([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
      return nativeImage
        .createFromBitmap(pixels, { width: 2, height: 2 })
        .toPNG()
        .toString('base64');
    });
    writeFileSync(join(directory, '红色设计稿.png'), Buffer.from(png, 'base64'));
    // 平台解码器解不出的设计稿：能列出来，取不到预览就显示文件类型图标。
    writeFileSync(
      join(directory, '版式.pdf'),
      '%PDF-1.4\n1 0 obj\nendobj\ntrailer\n%%EOF\n',
      'utf8',
    );
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    // 系统的选文件夹窗口点不了：把它换成直接回这个文件夹，走的仍是界面按钮 → 外壳接口 → 记进设置这一路。
    await electronApp.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [value] });
    }, directory);
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('资料库');
    await page.getByRole('option', { name: '打开资料库' }).click();
    const panel = page.getByTestId('knowledge-center');
    await expect(panel).toBeVisible();
    // 资料库开成占主区域的整页，不是小弹窗（2026-12-14 真机走查：弹窗里卡片挤）。
    await expect(page.getByTestId('plugin-page-knowledge-main')).toContainText('资料库');
    await expect(page.getByRole('dialog', { name: '资料库' })).toHaveCount(0);
    await panel.getByRole('button', { name: '选择文件夹' }).click();
    const folder = panel.locator('.knowledge-directory-name');
    await expect(folder).toHaveAttribute('data-path', directory);
    await expect(folder).toHaveText(basename(directory));
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.fengApp.getSettings()).values['knowledge.directory'],
        ),
      )
      .toBe(directory);
    await panel.getByRole('button', { name: '刷新资料' }).click();
    await expect(panel.locator('.knowledge-node')).toHaveCount(2);
    await expect(panel).toContainText('共享结论');
    const shot = (subject: string) => reviewShots({ electronApp, page, screen: '资料库', subject });
    await shot('资料库-关联');
    // 点开一篇看相关笔记：甲乙互相链接，点过去再一路返回。
    await panel.getByRole('button', { name: '甲笔记' }).click();
    const first = panel.getByRole('article', { name: '甲笔记' });
    await expect(first).toContainText('相关笔记');
    await expect(first).toContainText('互相链接');
    await shot('资料库-一篇');
    await first.getByRole('button', { name: '乙笔记' }).click();
    const second = panel.getByRole('article', { name: '乙笔记' });
    await expect(second).toContainText('互相链接');
    await second.getByRole('button', { name: '返回上一篇' }).click();
    await expect(panel.getByRole('article', { name: '甲笔记' })).toBeVisible();
    await panel.getByRole('button', { name: '返回列表' }).click();
    await expect(panel.getByRole('button', { name: '乙笔记' })).toBeVisible();
    await panel.getByRole('tab', { name: '图片搜索' }).click();
    await panel.getByRole('button', { name: '搜索图片' }).click();
    await expect(panel.locator('.knowledge-image')).toHaveCount(2);
    await expect(panel).toContainText('红色设计稿.png');
    await expect(panel).toContainText('版式.pdf');
    // 图片卡那行：没分析出来的那段不写，不拿「—」占位；颜色筛选列的是中文名。
    await expect(panel.locator('.knowledge-images')).not.toContainText('—');
    await expect(
      panel.getByRole('combobox', { name: '按颜色筛选' }).locator('option', { hasText: '红色' }),
    ).toHaveCount(1);
    // png 出缩略图，pdf 解不出预览就显示类型图标；复制路径走壳的受控文件命令。
    await expect(panel.locator('.knowledge-thumb img')).toHaveCount(1);
    await expect(panel.locator('.knowledge-thumb-icon', { hasText: 'PDF' })).toHaveCount(1);
    await shot('资料库-图片');
    await panel.getByRole('button', { name: '复制位置' }).first().click();
    await expect(panel.getByRole('status')).toContainText('位置已复制');
    // 资料库是整页：点页头「← 回到对话」收起。
    await page.getByTestId('plugin-page-back').click();
    await expect(panel).toBeHidden();

    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('撤回中心');
    await page.getByRole('option', { name: '打开撤回中心' }).click();
    await expect(page.getByTestId('undo-center')).toBeVisible();
    await page
      .getByRole('dialog', { name: '撤回中心' })
      .getByRole('button', { name: '关闭' })
      .click();

    // 存进记忆：刷新资料后在「全部资料」列表点一篇，资料库关掉、记忆页开一条填好的新便签，
    // 名称和正文都跟着过去（57bda6d 之前只开记忆页，内容丢掉）。
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: '搜你想做的事' }).fill('资料库');
    await page.getByRole('option', { name: '打开资料库' }).click();
    const reopened = page.getByTestId('knowledge-center');
    await expect(reopened).toBeVisible();
    await reopened.getByRole('button', { name: '刷新资料' }).click();
    await expect(reopened).toContainText('共享结论');
    await reopened
      .getByRole('article', { name: '甲笔记' })
      .getByRole('button', { name: '存进记忆' })
      .click();
    await expect(page.getByTestId('knowledge-center')).toBeHidden();
    const memoryPage = page.getByTestId('memory-page');
    await expect(memoryPage).toBeVisible();
    await expect(memoryPage.getByTestId('memory-label')).toHaveValue('甲笔记');
    await expect(memoryPage.getByTestId('memory-doc-content')).toHaveValue(/共享结论/);
    await expect(memoryPage.getByTestId('memory-notice')).toContainText('填进新便签');
  } finally {
    await electronApp.close();
  }
});
