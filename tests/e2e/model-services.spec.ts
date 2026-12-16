// 覆盖：全部
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { KNOWLEDGE_CHAT_REUSE_FENG } from '../../packages/contracts/src/model-services';
import { launchApp, reviewShots } from './helpers/appWindow';

test('模型服务：搜得到，添加时存密钥只露末尾四位，删除前确认并连密钥一起删', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.getByPlaceholder('搜索设置').fill('API 密钥');
    const section = page.locator('[data-group="模型服务"]');
    await expect(section).toBeVisible();
    const shot = (subject: string, arrange?: () => Promise<void>) =>
      reviewShots({
        electronApp,
        page,
        screen: '模型服务',
        subject,
        ...(arrange === undefined ? {} : { arrange }),
      });
    // 换宽度后设置页会重排，每张拍前把这一组滚回视野里。
    const showSection = () => section.scrollIntoViewIfNeeded();
    await shot('模型服务-空', showSection);

    await section.getByRole('button', { name: '添加服务' }).click();
    const dialog = page.getByRole('dialog', { name: '添加模型服务' });
    await expect(dialog.getByRole('radio', { name: 'OpenAI 兼容' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // 假密钥只在这台测试机的临时数据目录里加密保存，不联网、不发请求。
    await dialog.getByLabel('API 密钥').fill(['test', 'key', 'not', 'real', '9876'].join('-'));
    await shot('模型服务-添加');
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toHaveCount(0);

    const row = section.getByRole('listitem').filter({ hasText: 'OpenAI 兼容' });
    await expect(row).toContainText('密钥已存 ····9876');
    await expect(row).toContainText('还没选模型');
    await expect(section.getByLabel('风用的模型')).toHaveValue('');
    await shot('模型服务-已加', showSection);

    await row.getByRole('button', { name: '删除' }).click();
    await row
      .getByRole('group', { name: '确认删除' })
      .getByRole('button', { name: '删除' })
      .click();
    await expect(section.getByRole('listitem')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});

/**
 * 本机环回的假 OpenAI 兼容服务：/v1/models 回两个固定模型，/bad/v1/models 回 401 看报错。
 * 只在 127.0.0.1 上听，不连任何真实模型服务。
 */
async function startFakeModels(): Promise<{ server: Server; baseUrl: string; badUrl: string }> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const url = request.url ?? '';
    if (url.startsWith('/bad/')) {
      response.statusCode = 401;
      response.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }
    if (request.method === 'GET' && url.endsWith('/models')) {
      response.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'mock-chat-1', object: 'model' },
            { id: 'mock-embed-1', object: 'model' },
          ],
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    badUrl: `http://127.0.0.1:${port}/bad/v1`,
  };
}

async function openModelServices(page: Page) {
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await page.getByPlaceholder('搜索设置').fill('模型服务');
  const section = page.locator('[data-group="模型服务"]');
  await expect(section).toBeVisible();
  return section;
}

/**
 * 四个角色的下拉：label 是界面上的名字，值存「服务编号/模型名」。
 * 资料库主力模型例外：风已经用着 mock-chat-1，下拉里写着「测试服务 · mock-chat-1」的那项就是
 * 「跟着风用的那个」（不重复列同一个模型、不写「和风一样」，界面设计约束第 4 条，C1），存的是 feng。
 */
const ROLES: readonly { label: string; model: string; stored: RegExp | string }[] = [
  { label: '风用的模型', model: 'mock-chat-1', stored: /\/mock-chat-1$/ },
  { label: '主会话用的模型', model: 'mock-chat-1', stored: /\/mock-chat-1$/ },
  { label: '资料库主力模型', model: 'mock-chat-1', stored: KNOWLEDGE_CHAT_REUSE_FENG },
  { label: '资料库按意思找用的模型', model: 'mock-embed-1', stored: /\/mock-embed-1$/ },
];

test('模型服务：本机假服务测连通取到模型，四个角色各选一个，401 时报错不清勾选，重开应用还在', async () => {
  test.setTimeout(240_000);
  const fake = await startFakeModels();
  // 自己建的数据目录：两次起应用用同一个，看重开以后还在不在；收尾时删掉。
  const dataDir = mkdtempSync(join(tmpdir(), 'pa-e2e-models-'));
  try {
    let { electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    });
    try {
      await expect
        .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
        .toMatchObject({ connected: true });
      const section = await openModelServices(page);

      // 免密那条：勾「不用密钥」、地址指到假服务，连上应该取到两个模型。
      // 现在外壳测连通不管免不免密都去取密钥，回「还没存这个服务的密钥」（产品问题已交回）：
      // 用软断言记着，修好自然转过；下面的主流程改用带假密钥的服务走完。
      await section.getByRole('button', { name: '添加服务' }).click();
      const noKey = page.getByRole('dialog', { name: '添加模型服务' });
      await noKey.getByRole('radio', { name: 'OpenAI 兼容' }).click();
      await noKey.getByLabel('名字').fill('免密服务');
      await noKey.getByRole('checkbox', { name: /不用密钥/ }).check();
      await noKey.getByLabel('Base URL').fill(fake.baseUrl);
      await noKey.getByRole('button', { name: '连接并取模型列表' }).click();
      await expect(noKey.locator('.model-service-result')).not.toHaveText('', { timeout: 30_000 });
      expect
        .soft(await noKey.locator('.model-service-result').textContent())
        .toBe('连上了，取到 2 个模型，勾上要用的再保存');
      await noKey.getByRole('button', { name: '取消' }).click();
      await expect(noKey).toHaveCount(0);
      // 测连通时先存过一次，取消就撤回：列表里不留没点保存的服务。
      await expect(section.getByRole('listitem').filter({ hasText: '免密服务' })).toHaveCount(0);

      // 1–3：添加 OpenAI 兼容服务、地址指到假服务，连上取到两个模型，都勾上保存。
      // 假密钥只在这台测试机的临时数据目录里加密保存，只发给 127.0.0.1 上的假服务。
      await section.getByRole('button', { name: '添加服务' }).click();
      const dialog = page.getByRole('dialog', { name: '添加模型服务' });
      await dialog.getByRole('radio', { name: 'OpenAI 兼容' }).click();
      await dialog.getByLabel('名字').fill('测试服务');
      await dialog.getByLabel('API 密钥').fill(['test', 'key', 'not', 'real', '4321'].join('-'));
      await dialog.getByLabel('Base URL').fill(fake.baseUrl);
      await dialog.getByRole('button', { name: '连接并取模型列表' }).click();
      await expect(dialog.getByRole('status')).toHaveText(
        '连上了，取到 2 个模型，勾上要用的再保存',
        { timeout: 30_000 },
      );
      // 连上以后密钥框不清空，提示里露出已存的末尾四位。
      await expect(dialog.getByLabel('API 密钥')).not.toHaveValue('');
      await expect(dialog.getByText(/已存 ····4321/)).toBeVisible();
      for (const model of ['mock-chat-1', 'mock-embed-1']) {
        await dialog.getByRole('checkbox', { name: model }).check();
      }
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toHaveCount(0);
      const row = section.getByRole('listitem').filter({ hasText: '测试服务' });
      await expect(row).toContainText('OpenAI 兼容 · 密钥已存 ····4321 · 2 个模型');

      // 4：四个角色各选一个；按意思找那个只列 OpenAI 兼容服务的模型。
      const embedOptions = await section
        .getByLabel('资料库按意思找用的模型')
        .locator('option')
        .allTextContents();
      expect(embedOptions.filter((label) => label.includes(' · '))).toEqual([
        '测试服务 · mock-chat-1',
        '测试服务 · mock-embed-1',
      ]);
      for (const role of ROLES) {
        const select = section.getByLabel(role.label, { exact: true });
        await select.selectOption({ label: `测试服务 · ${role.model}` });
        await expect(select).toHaveValue(role.stored);
        // 下拉上显示的就是选中的那个模型。
        await expect(select.locator('option:checked')).toHaveText(`测试服务 · ${role.model}`);
      }
      await expect(section.getByRole('alert')).toHaveCount(0);

      // 5：改成 401 的地址再连：红字报错，勾过的两个模型还勾着；取消不存勾选以外的改动。
      await row.getByRole('button', { name: '改测试服务' }).click();
      const edit = page.getByRole('dialog', { name: '改「测试服务」' });
      await edit.getByLabel('Base URL').fill(fake.badUrl);
      await edit.getByRole('button', { name: '连接并取模型列表' }).click();
      const alert = edit.getByRole('alert');
      await expect(alert).toBeVisible({ timeout: 30_000 });
      await expect(alert).not.toHaveText('');
      for (const model of ['mock-chat-1', 'mock-embed-1']) {
        await expect(edit.getByRole('checkbox', { name: model })).toBeChecked();
      }
      // 地址改回能用的那个再保存，重开以后列表照样是 2 个模型。
      await edit.getByLabel('Base URL').fill(fake.baseUrl);
      await edit.getByRole('button', { name: '保存' }).click();
      await expect(edit).toHaveCount(0);
    } finally {
      await electronApp.close();
    }

    // 重开应用：服务和四个角色的选择都还在。
    ({ electronApp, page } = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir },
    }));
    try {
      await expect
        .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
        .toMatchObject({ connected: true });
      const section = await openModelServices(page);
      await expect(section.getByRole('listitem').filter({ hasText: '测试服务' })).toContainText(
        'OpenAI 兼容 · 密钥已存 ····4321 · 2 个模型',
      );
      for (const role of ROLES) {
        const select = section.getByLabel(role.label, { exact: true });
        await expect(select).toHaveValue(role.stored);
        await expect(select.locator('option:checked')).toHaveText(`测试服务 · ${role.model}`);
      }
    } finally {
      await electronApp.close();
    }
  } finally {
    await new Promise<void>((resolve) => fake.server.close(() => resolve()));
    // 测试自建的临时目录收尾时删掉。
    rmSync(dataDir, { recursive: true, force: true });
  }
});
