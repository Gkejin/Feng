// 覆盖：apps/ui/src/components/status
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, prepareShot } from './helpers/appWindow';
import { say } from './helpers/chat';

/**
 * 群聊里几样入口在真界面上点一遍：从一句话分出去、旁问一句、导出成 Markdown、打「/」挑提示词模板、
 * 状态栏的成员总体状态。后端那半已有 m16-sessions 守着，这里守的是按钮在不在、点了去哪、结果写没写对。
 * 全程只用 M5 假成员，不启动真的 Claude Code、Codex。
 */

const FAKE = { id: 'fake-member', label: '假成员（M5）' };

async function ready(page: Page, electronApp: ElectronApplication): Promise<void> {
  await expect(page.getByText('连接状态：已连接')).toBeVisible();
  await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
}

async function newGroup(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '建一个群' }).click();
  const dialog = page.getByRole('dialog', { name: '新建群' });
  await dialog.getByLabel('群名').fill(name);
  await dialog.getByRole('checkbox', { name: FAKE.label, exact: true }).check();
  await dialog.getByRole('button', { name: '建群' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
}

/** 另存为和「在文件夹里显示」换成假的：存到测试自己的临时目录，不弹系统对话框、不开资源管理器。 */
async function stubSaveDialog(electronApp: ElectronApplication, filePath: string): Promise<void> {
  await electronApp.evaluate(({ dialog, shell }, target) => {
    Object.defineProperty(dialog, 'showSaveDialog', {
      configurable: true,
      value: () => Promise.resolve({ canceled: false, filePath: target }),
    });
    Object.defineProperty(shell, 'showItemInFolder', {
      configurable: true,
      value: () => undefined,
    });
  }, filePath);
}

// 2026-11-30 全量里超时过一次、报告里只有「超时」；单跑都过。起应用、关应用包成步骤，下次超时写明卡在哪一步。
test('群聊入口：从一句话分出去、旁问一句、导出 Markdown，都能回到原来的会话', async () => {
  test.setTimeout(180_000);
  const exportDir = mkdtempSync(join(tmpdir(), 'feng-chat-export-'));
  const { electronApp, page } = await test.step('起应用', () => launchApp());
  try {
    await test.step('等界面就绪', () => ready(page, electronApp));
    await newGroup(page, '入口');
    await say(page, '先说第一句');
    const flow = page.getByRole('log', { name: '群聊消息' });
    await expect(flow.getByText('收到第 1 轮：先说第一句')).toBeVisible();
    // 头上第二行开头是会话标题：分出去、旁问都会换成新会话的标题。
    const topic = page.locator('.sheet-head .meta-topic');
    await expect(topic).not.toHaveText('');
    const original = (await topic.innerText()).trim();

    // 从这句分出去：开一个新会话，带着到这句为止的对话；头下写从哪分出来，点得回去。
    const userEntry = page.locator('[data-entry="user"]').filter({ hasText: '先说第一句' });
    await userEntry.hover();
    await userEntry.getByRole('button', { name: '从这句分出去' }).click();
    const forkLine = page.locator('.sheet-fork');
    await expect(forkLine).toContainText(`从「${original}」分出来的`);
    await expect(flow.getByText('先说第一句')).toBeVisible();
    await forkLine.getByRole('button', { name: '回到那里' }).click();
    await expect(forkLine).toHaveCount(0);
    await expect(topic).toHaveText(original);

    // 旁问一句：分出一个「旁问：…」会话去问，原来的会话一个字不多。
    await page.getByRole('button', { name: '旁问一句' }).click();
    await page.getByPlaceholder('@ 一个成员，或直接问').fill('顺口问一句');
    await page.getByRole('button', { name: '去问' }).click();
    await expect(topic).toHaveText('旁问：顺口问一句');
    await expect(
      page.locator('[data-entry="user"]').filter({ hasText: '顺口问一句' }),
    ).toBeVisible();
    await expect(forkLine).toContainText(`从「${original}」分出来的`);
    await forkLine.getByRole('button', { name: '回到那里' }).click();
    await expect(topic).toHaveText(original);
    await expect(page.locator('[data-entry="user"]').filter({ hasText: '顺口问一句' })).toHaveCount(
      0,
    );

    // 导出：存到另存为里选的位置，正文里有标题、你说的和成员回的。
    const target = join(exportDir, '入口.md');
    await stubSaveDialog(electronApp, target);
    await page.getByRole('button', { name: '导出这个会话' }).click();
    await expect(page.locator('.sheet-notice')).toContainText(target);
    const markdown = readFileSync(target, 'utf8');
    expect(markdown.startsWith('# ')).toBe(true);
    expect(markdown).toContain('先说第一句');
    expect(markdown).toContain('收到第 1 轮：先说第一句');
    expect(markdown).not.toContain('顺口问一句');
  } finally {
    await test.step('关应用', () => electronApp.close());
    // 测试自己建的导出目录，用完当场删。
    rmSync(exportDir, { recursive: true, force: true });
  }
});

test('打「/」挑提示词模板，正文换进输入框还能改；状态栏写成员总体状态', async () => {
  test.setTimeout(180_000);
  const { electronApp, page } = await launchApp();
  try {
    await ready(page, electronApp);

    // 设置里加一条模板。
    await page.keyboard.press('Control+Comma');
    const settings = page.getByRole('dialog', { name: '设置' });
    await expect(settings).toBeVisible();
    const panel = settings.locator('.templates-panel');
    await panel.scrollIntoViewIfNeeded();
    await panel.getByRole('button', { name: '加一条' }).click();
    await panel.getByPlaceholder('比如：周报、代码复查').fill('周报');
    await panel.getByPlaceholder('挑这条时放进输入框的话').fill('把这周做完的事列成周报');
    await panel.getByRole('button', { name: '存好' }).click();
    await expect(panel.getByRole('list', { name: '提示词模板' })).toContainText('周报');
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();

    await newGroup(page, '模板');
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await composer.fill('/周');
    const picker = page.getByRole('listbox', { name: '提示词模板' });
    await expect(picker).toContainText('周报');
    await composer.press('Enter');
    await expect(composer).toHaveValue('把这周做完的事列成周报');
    await composer.press('End');
    await composer.pressSequentially('，周五前交');
    await expect(composer).toHaveValue('把这周做完的事列成周报，周五前交');

    // 发出去，成员回完以后状态栏写「成员都就绪」。
    await composer.press('Enter');
    await expect(
      page
        .getByRole('log', { name: '群聊消息' })
        .getByText('收到第 1 轮：把这周做完的事列成周报，周五前交'),
    ).toBeVisible();
    await expect(page.locator('.overall-status')).toHaveAttribute('data-status', '就绪');
    await expect(page.locator('.overall-status')).toContainText('成员都就绪');
  } finally {
    await electronApp.close();
  }
});
