import { expect, type Page } from '@playwright/test';

/** 主链路用例共用的几步：经预载接口发群命令、审批命令，在输入框里说一句话。 */

interface Bridge {
  groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
}

export async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as { fengApp: Bridge }).fengApp.groupsCommand(body);
  }, payload);
}

export async function approvals(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as { fengApp: Bridge }).fengApp.approvalCommand(body);
  }, payload);
}

/** 在输入框里说一句话，等它作为「你说的」出现在时间线上。 */
export async function say(page: Page, words: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: '消息输入框' });
  await composer.fill(words);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-entry="user"]').filter({ hasText: words }).last()).toBeVisible();
}
