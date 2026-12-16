// 覆盖：plugins/memory plugins/memory/client/ui apps/知识库
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/**
 * 「数据\我的」是空的新用户：第一次打开不再弹窗挡路，后台先建好空白记忆，中栏顶上出一张小卡。
 * 点「知道了」收起，下次打开不再出；点「换用已有文件夹」另选一处。
 */

function same(value: unknown, folder: string): boolean {
  return typeof value === 'string' && realpathSync.native(value) === realpathSync.native(folder);
}

/** 选文件夹的系统窗口换成直接交回给定的结果：null 是用户点了取消。 */
async function stubFolderPicker(app: ElectronApplication, folder: string | null): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = () =>
      Promise.resolve(
        picked === null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [picked] },
      );
  }, folder);
}

test('「我的」空着：第一次打开先建好空白记忆、中栏顶上出小卡，点知道了收起后再打开不再出', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-memory-choice-'));
  const mine = join(dataDir, '我的');
  try {
    const first = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
    });
    try {
      const { electronApp, page } = first;
      await setWindowWidth(electronApp, 1440);
      const choice = page.getByTestId('memory-home-choice');
      await expect(choice).toBeVisible({ timeout: 60_000 });
      // 小卡不是对话框：一句话说清记在哪，两个按钮分别「换用已有文件夹」「知道了」。
      await expect(choice).toHaveAttribute('aria-label', '记忆存放位置');
      await expect(choice).toContainText('风会把你的习惯记在');
      await expect(choice.getByRole('button', { name: '换用已有文件夹' })).toBeVisible();
      await expect(choice.getByRole('button', { name: '知道了' })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('记忆小卡.png') });

      await choice.getByTestId('memory-home-blank').click();
      await expect(choice).toBeHidden();
      // 弹窗收起和落盘、写设置不是同一拍：轮询等文件和设置都到位再断（并行跑时偶发失败，2026-12-01 风查）
      await expect
        .poll(() => (existsSync(mine) ? readdirSync(mine) : []))
        .toEqual(
          // 核心记忆在「记忆/通用记忆.md」（78938d3 起不再放最外层）。
          expect.arrayContaining([
            '.gitignore',
            '记忆',
            '经验',
            '技能',
            '项目',
            'MCP',
            'README.md',
          ]),
        );
      await expect
        .poll(async () =>
          same(
            (await page.evaluate(() => window.fengApp.getSettings())).values['memory.rulesPath'],
            mine,
          ),
        )
        .toBe(true);
      const values = (await page.evaluate(() => window.fengApp.getSettings())).values;
      expect(same(values['memory.rulesPath'], mine)).toBe(true);
      expect(existsSync(join(mine, '记忆', '通用记忆.md'))).toBe(true);
      // 数据仓库建在「数据」这一层（走查 104），「我的」里不再单独有一个仓库。
      expect(existsSync(join(dataDir, '.git'))).toBe(true);
      expect(existsSync(join(dataDir, '.gitignore'))).toBe(true);
      expect(existsSync(join(mine, '.git'))).toBe(false);
      expect(same(values['knowledge.directory'], mine)).toBe(true);
      // 空白模板只有骨架，带进对话没用，不打开「新对话带上规则」。
      expect(values['memory.loadRules']).not.toBe(true);

      // 主对话首次打开就自动建好并发了欢迎语，不再是 6 条示例的空态。云端首次建会话慢，给 30 秒。
      await expect(page.locator('.first-chat-example')).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await first.electronApp.close();
    }

    const again = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
    });
    try {
      expect(await again.page.evaluate(() => window.fengApp.getMemoryHomeState())).toMatchObject({
        needsChoice: false,
      });
      await expect(again.page.getByTestId('memory-home-choice')).toHaveCount(0);
    } finally {
      await again.electronApp.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('选自己已有的记忆文件夹：小卡能收起，取消不报错，选错了说清原因', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-memory-choice-'));
  const mine = join(dataDir, '我的');
  const own = mkdtempSync(join(tmpdir(), 'feng-own-folder-'));
  const wrong = mkdtempSync(join(tmpdir(), 'feng-wrong-folder-'));
  writeFileSync(join(own, '通用记忆.md'), '# 通用记忆\n\n先说结论，再讲原因。\n', 'utf8');
  writeFileSync(join(wrong, '照片.txt'), '不是记忆', 'utf8');
  try {
    const launched = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
    });
    try {
      const { electronApp, page } = launched;
      const choice = page.getByTestId('memory-home-choice');
      await expect(choice).toBeVisible({ timeout: 60_000 });
      await expect(choice).toContainText('换用已有文件夹');
      await expect(choice).toContainText('知道了');

      await stubFolderPicker(electronApp, null);
      await choice.getByTestId('memory-home-pick').click();
      await expect(choice.getByTestId('memory-home-pick')).toBeEnabled();
      await expect(choice.getByTestId('memory-home-problem')).toHaveCount(0);
      await expect(choice).toBeVisible();

      await stubFolderPicker(electronApp, wrong);
      await choice.getByTestId('memory-home-pick').click();
      await expect(choice.getByTestId('memory-home-problem')).toContainText('没有 .md');
      await expect(choice).toBeVisible();

      await stubFolderPicker(electronApp, own);
      await choice.getByTestId('memory-home-pick').click();
      await expect(choice).toBeHidden();
      // 小卡出现时空白记忆已经建好、设置也指向「我的」；再点「换用已有文件夹」选了别处，
      // 这两项就换成新选的文件夹（自动建的那份不算用户自己设的），「我的」里的空白模板留着不动。
      await expect
        .poll(async () =>
          same(
            (await page.evaluate(() => window.fengApp.getSettings())).values['memory.rulesPath'],
            own,
          ),
        )
        .toBe(true);
      const values = (await page.evaluate(() => window.fengApp.getSettings())).values;
      expect(same(values['memory.rulesPath'], own)).toBe(true);
      expect(same(values['knowledge.directory'], own)).toBe(true);
      expect(values['memory.loadRules']).not.toBe(true);
      expect(existsSync(join(mine, '记忆', '通用记忆.md'))).toBe(true);
      // 数据仓库建在「数据」这一层（走查 104），「我的」里不再单独有一个仓库。
      expect(existsSync(join(dataDir, '.git'))).toBe(true);
      expect(existsSync(join(dataDir, '.gitignore'))).toBe(true);
      expect(existsSync(join(mine, '.git'))).toBe(false);
    } finally {
      await launched.electronApp.close();
    }
  } finally {
    for (const dir of [dataDir, own, wrong]) rmSync(dir, { recursive: true, force: true });
  }
});
