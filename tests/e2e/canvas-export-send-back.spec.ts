// 覆盖：plugins/canvas apps/ui/src/host/index.ts
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 导出后发回群聊（画布参考包第 5 节丙、丁合测）：只导一张时「复制到剪贴板」能点、多张时灰着并说明；
 * 导出一张后结果行路径能点、两个按钮都在；「发回群聊」回到对话、光标在输入框、附件挂着没发出去。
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

/** 选文件夹换成固定答案、打开文件夹和在文件夹中显示只记一笔：测试不弹系统窗口。 */
async function stubShell(electronApp: ElectronApplication, folder: string): Promise<void> {
  await electronApp.evaluate(({ dialog, shell }, target) => {
    const calls: string[] = [];
    (globalThis as typeof globalThis & { __shellCalls?: string[] }).__shellCalls = calls;
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [target] });
    shell.openPath = (path: string) => {
      calls.push(`open:${path}`);
      return Promise.resolve('');
    };
    shell.showItemInFolder = (path: string) => {
      calls.push(`reveal:${path}`);
    };
  }, folder);
}

async function shellCalls(electronApp: ElectronApplication): Promise<string[]> {
  return await electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __shellCalls?: string[] }).__shellCalls ?? [],
  );
}

async function place(page: Page, path: string): Promise<void> {
  await page.evaluate(
    (target) =>
      window.dispatchEvent(new CustomEvent('feng-place-in-canvas', { detail: { path: target } })),
    path,
  );
}

test('导出后发回群聊：复制只认一张，结果行能点，发回去只挂草稿不发', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'feng-canvas-export-'));
  const png = join(dir, 'red.png');
  writeFileSync(png, RED_PNG);
  const out = join(dir, '导出');
  mkdirSync(out);
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await stubShell(electronApp, out);
    await groups(page, 'createGroup', { id: 'g-canvas-send', name: '导出发回', members: [FAKE] });
    await groups(page, 'switchGroup', { groupId: 'g-canvas-send' });
    await expect(page.getByRole('heading', { name: '导出发回' })).toBeVisible();

    // 画布上两张图，后放的那张选中。
    await place(page, png);
    await expect(page.locator('.react-flow__node-image')).toHaveCount(1);
    await place(page, png);
    await expect(page.locator('.react-flow__node-image')).toHaveCount(2);

    await page
      .getByRole('toolbar', { name: '添加到画布' })
      .getByRole('button', { name: '导出' })
      .click();
    const dialog = page.getByRole('dialog', { name: '导出图片' });
    const copy = dialog.getByRole('button', { name: '复制到剪贴板' });
    // 全部两张：复制灰着，悬停说一次只能一张。
    await dialog.getByLabel('画布上全部图片（2 张）').check();
    await expect(copy).toBeDisabled();
    await expect(copy).toHaveAttribute('title', '一次只能复制一张，多张请导出到文件夹');
    // 选中的一张：能复制，按钮变「已复制」，剪贴板里有图。
    await dialog.getByLabel('选中的图片（1 张）').check();
    await expect(copy).toBeEnabled();
    // 剪贴板换成只记一笔：不动这台电脑真实的剪贴板。
    await page.evaluate(() => {
      const types: string[] = [];
      (window as typeof window & { __copiedTypes?: string[] }).__copiedTypes = types;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: (items: ClipboardItem[]) => {
            for (const item of items) types.push(...item.types);
            return Promise.resolve();
          },
        },
      });
    });
    await copy.click();
    await expect(dialog.getByRole('button', { name: '已复制' })).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as typeof window & { __copiedTypes?: string[] }).__copiedTypes ?? [],
      ),
    ).toEqual(['image/png']);

    await dialog.getByRole('button', { name: '选文件夹并导出' }).click();
    await expect(dialog).toHaveCount(0);
    const note = page.locator('.cv-toolbar-note');
    await expect(note).toContainText('已导出 1 张到');
    const folderLink = note.locator('button.cv-exported-path');
    await expect(folderLink).toHaveText(out);
    const written = join(out, `${'未命名画布'}.png`);
    await expect.poll(() => existsSync(written)).toBe(true);

    await note.getByRole('button', { name: '在文件夹中显示' }).click();
    await expect.poll(() => shellCalls(electronApp)).toContain(`reveal:${written}`);
    // 结果行带按钮，不会 4 秒自己收。
    await page.waitForTimeout(4500);
    await expect(note).toBeVisible();

    await note.getByRole('button', { name: '发回群聊' }).click();
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await expect(composer).toBeFocused();
    const chips = page.locator('[data-kind="attachment-chips"] .attachment-chip');
    await expect(chips).toHaveCount(1);
    await expect(chips.first()).toContainText('未命名画布.png');
    // 只挂不发：时间线里没有这一句。
    await expect(page.locator('[data-kind="user"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
