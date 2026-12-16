/**
 * 「禁止改文件」总开关（所有成员一律不准改文件）：走查 79 起状态栏不再常驻这个按钮，平时在命令面板里开；
 * 开着时状态栏出状态字和「允许改文件」。端到端照用户的走法经命令面板开。
 */
import { expect, type Page } from '@playwright/test';

export async function turnOnReadOnly(page: Page): Promise<void> {
  await page.keyboard.press('Control+KeyK');
  await expect(page.getByTestId('command-palette')).toBeVisible();
  await page.keyboard.type('禁止改文件');
  await expect(page.getByRole('option', { name: '禁止改文件', exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('command-palette')).toBeHidden();
}
