import { expect, type Locator, type Page } from '@playwright/test';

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

/** 左栏「会话列表」（主会话和挂在下面的侧边会话）。 */
export function sessionList(page: Page): Locator {
  return page.getByRole('list', { name: '会话列表' });
}

/** 左栏里标题带这几个字的会话行（点它打开那条会话）。 */
export function sessionRow(page: Page, title: string): Locator {
  return sessionList(page).locator('.session-item').filter({ hasText: title }).first();
}

/** 左栏里中栏正看着的那一行。 */
export function currentSessionRow(page: Page): Locator {
  return page.locator('.session-item[aria-current="true"]');
}

/**
 * 第一次打开就自动建好的那条会话：左栏只有它一条，中栏是它的空态（6 条示例），
 * 不出「还没有会话」。原来按小组名「主对话」找，小组这一层去掉后行里写会话标题。
 */
export async function expectFirstOpen(page: Page): Promise<void> {
  await expect(sessionList(page).locator('li[data-session-id]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '还没有会话' })).toHaveCount(0);
  await expect(page.locator('.first-chat-example')).toHaveCount(6);
}

/**
 * 开一个只有这位成员接话的新会话：左栏「已接入的产品」（默认收起）展开，点它那一行。
 * 替掉原来「新建帮手小组」起名、勾成员那一步；左栏会话多出一条、正看着的换成它才算开好。
 */
export async function newSessionWith(page: Page, label: string): Promise<void> {
  const fold = page.locator('.side-products .side-fold');
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  const rows = sessionList(page).locator('li[data-session-id]');
  const before = await rows.count();
  await page.getByRole('button', { name: `和 ${label} 开一个新会话` }).click();
  await expect(rows).toHaveCount(before + 1);
  await expect(currentSessionRow(page)).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeEditable();
}
