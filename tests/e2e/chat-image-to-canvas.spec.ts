// 覆盖：apps/ui/src/host/kit plugins/canvas apps/shell/src/canvas-import.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 对话里的图放进画布（画布参考包第 5 节甲、乙合测）：成员正文里的图片路径能点；
 * 右键「放进画布」打开画布整页，没有画布就新建「未命名画布」，图摆进去，页顶说放进了哪张。
 */

type ControlWindow = Window & {
  fengApp: {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
    acpCommand(payload: { op: string; payload?: Record<string, unknown> }): Promise<unknown>;
  };
};

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

/** 64×64 的朱红小图。 */
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAC9SURBVHhe7ZCxDQMBEIMyQib5/UfIVp/WBQucwBINnfn8vs9rpgAkTRSApIkCkDRRAJLL9dGnpQAkl+ujT0sBSC7XR5+WApBcro8+LQUguVwffVoKQHK5Pvq0FIDkcn30aSkAyeX66NNSAJLL9dGnpQAkl+ujT0sBSJooAEkTBSBpogAkTRSApIkCkDRRAJImCkDSRAFImigASRMFIGmiACRNFICkiQKQNFEAkiYKQNJEAUiaKABJE/IAz/sHzEiwiu/Pu5IAAAAASUVORK5CYII=',
  'base64',
);

async function control(
  page: Page,
  which: 'groupsCommand' | 'acpCommand',
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate(
    async ({ which: name, op: action, payload: body }) => {
      const api = (window as unknown as ControlWindow).fengApp;
      await (name === 'groupsCommand'
        ? api.groupsCommand({ op: action, ...body })
        : api.acpCommand({ op: action, payload: body }));
    },
    { which, op, payload },
  );
}

test('对话里的图放进画布：正文路径能点，右键「放进画布」后画布里多一张图', async () => {
  test.setTimeout(180_000);
  // 夹具放系统临时目录、路径用正斜杠：Markdown 里反斜杠后跟标点会被当成转义吃掉。
  const dir = mkdtempSync(join(tmpdir(), 'feng-canvas-place-'));
  const png = join(dir, 'red.png').replaceAll('\\', '/');
  writeFileSync(png, RED_PNG);
  const { electronApp, page, dataDir } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await control(page, 'groupsCommand', 'createGroup', {
      id: 'g-canvas-place',
      name: '放图进画布',
      members: [FAKE],
    });
    await control(page, 'groupsCommand', 'switchGroup', { groupId: 'g-canvas-place' });
    await expect(page.getByRole('heading', { name: '放图进画布' })).toBeVisible();
    await control(page, 'acpCommand', 'start', {
      sessionId: 'canvas-place-session',
      logFile: join(dataDir ?? '', 'm6-fake-agent.log'),
    });
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    // 假成员把这句原样回一遍，回复里就有这条图片路径。
    await composer.fill(`图在 ${png} 请看`);
    await composer.press('Enter');
    await expect(composer).toHaveValue('');

    const link = page.locator('button.md-path', { hasText: 'red.png' }).last();
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('title', png);

    await link.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: png });
    await expect(menu.getByRole('menuitem')).toHaveText([
      '在预览里看',
      '放进画布',
      '打开',
      '在文件夹中显示',
      '复制位置',
    ]);
    await menu.getByRole('menuitem', { name: '放进画布' }).click();

    // 清单原来是空的：新建「未命名画布」，图摆进去，页顶说放进了哪张。
    await expect(page.locator('.cv-page')).toBeVisible();
    await expect(page.locator('.cv-list-item[aria-current="page"]')).toHaveText('未命名画布');
    await expect(page.locator('.cv-toolbar-note')).toContainText('已放进「未命名画布」');
    await expect(page.locator('.react-flow__node-image')).toHaveCount(1);
    await expect(page.locator('.react-flow__node-image .cv-image-img')).toBeVisible();

    // 再放一次落到同一张（最近打开的那张），多一张图。
    await page.keyboard.press('Escape');
    await page.evaluate(
      (path) => window.dispatchEvent(new CustomEvent('feng-place-in-canvas', { detail: { path } })),
      png,
    );
    await expect(page.locator('.react-flow__node-image')).toHaveCount(2);
    await expect(page.locator('.cv-list-item')).toHaveCount(1);
  } finally {
    await electronApp.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
