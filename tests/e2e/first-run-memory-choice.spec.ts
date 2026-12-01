// 覆盖：plugins/memory apps/ui/src/components/memory apps/知识库
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/**
 * 「数据\我的」是空的新用户：第一次打开问怎么接上记忆。选「先用一份空白的」就在「我的」建模板并接上；
 * 选自己已有的记忆文件夹就接那个文件夹，「我的」一个字不写；关掉不选，下次打开再问。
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

test('「我的」空着：第一次打开问怎么接上记忆，选空白的就建好模板并接上，再打开不再问', async () => {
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
      await expect(choice.getByRole('heading', { name: '接上你的记忆' })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('接上你的记忆.png') });

      await choice.getByTestId('memory-home-blank').click();
      await expect(choice).toBeHidden();
      // 弹窗收起和落盘、写设置不是同一拍：轮询等文件和设置都到位再断（并行跑时偶发失败，2026-12-01 风查）
      await expect
        .poll(() => (existsSync(mine) ? readdirSync(mine) : []))
        .toEqual(
          expect.arrayContaining([
            '通用记忆.md',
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
      expect(same(values['knowledge.directory'], mine)).toBe(true);
      // 空白模板只有骨架，带进对话没用，不打开「新对话带上规则」。
      expect(values['memory.loadRules']).not.toBe(true);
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

test('选自己已有的记忆文件夹：接那个文件夹并带上规则，「我的」不建；取消不报错，选错了说清原因', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-memory-choice-'));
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
      expect(values['memory.loadRules']).toBe(true);
      expect(existsSync(join(dataDir, '我的', '通用记忆.md'))).toBe(false);
    } finally {
      await launched.electronApp.close();
    }
  } finally {
    for (const dir of [dataDir, own, wrong]) rmSync(dir, { recursive: true, force: true });
  }
});
