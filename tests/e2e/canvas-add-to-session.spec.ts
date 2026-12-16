// 覆盖：plugins/canvas plugins/chat apps/ui/src/host/contracts/chat-composer.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 画布「添加到会话」和时间线划选同一条路：选中的块挂成「摘自 画布「名字」：」引用块，
 * 素材原件挂成附件芯片，光标进输入框，只挂不发。
 */

type ControlWindow = Window & {
  fengApp: { groupsCommand(payload: Record<string, unknown>): Promise<unknown> };
};

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

/** 64×64 的朱红小图。 */
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAC9SURBVHhe7ZCxDQMBEIMyQib5/UfIVp/WBQucwBINnfn8vs9rpgAkTRSApIkCkDRRAJLL9dGnpQAkl+ujT0sBSC7XR5+WApBcro8+LQUguVwffVoKQHK5Pvq0FIDkcn30aSkAyeX66NNSAJLL9dGnpQAkl+ujT0sBSJooAEkTBSBpogAkTRSApIkCkDRRAJImCkDSRAFImigASRMFIGmiACRNFICkiQKQNFEAkiYKQNJEAUiaKABJE/IAz/sHzEiwiu/Pu5IAAAAASUVORK5CYII=',
  'base64',
);

async function groups(page: Page, op: string, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    async ({ action, body }) => {
      await (window as unknown as ControlWindow).fengApp.groupsCommand({ op: action, ...body });
    },
    { action: op, body: payload },
  );
}

async function place(page: Page, path: string): Promise<void> {
  await page.evaluate(
    (target) =>
      window.dispatchEvent(new CustomEvent('feng-place-in-canvas', { detail: { path: target } })),
    path,
  );
}

test('画布选中块「添加到会话」：挂成引用块和附件，光标进框，不发', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'feng-canvas-quote-'));
  const png = join(dir, 'red.png');
  writeFileSync(png, RED_PNG);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await groups(page, 'createGroup', { id: 'g-canvas-quote', name: '画布引用', members: [FAKE] });
    await groups(page, 'switchGroup', { groupId: 'g-canvas-quote' });
    await expect(page.getByRole('heading', { name: '画布引用' })).toBeVisible();

    // 放一张图，放好整批选中。
    await place(page, png);
    await expect(page.locator('.react-flow__node-image')).toHaveCount(1);

    const add = page
      .getByRole('toolbar', { name: '添加到画布' })
      .getByRole('button', { name: '添加到会话' });
    await expect(add).toBeEnabled();
    await add.click();

    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await expect(composer).toBeFocused();
    const quotes = page.locator('[data-kind="composer-quotes"] .composer-quote');
    await expect(quotes).toHaveCount(1);
    await expect(quotes.first()).toHaveAttribute('data-kind', 'quote-add');
    await expect(quotes.first()).toContainText('画布「未命名画布」');
    // 引用块不进正文：框里还是空的。
    await expect(composer).toHaveValue('');
    const chips = page.locator('[data-kind="attachment-chips"] .attachment-chip');
    await expect(chips).toHaveCount(1);
    // 只挂不发：时间线里没有这一句。
    await expect(page.locator('[data-kind="user"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
