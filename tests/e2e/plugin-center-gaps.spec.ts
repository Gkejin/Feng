// 覆盖：apps/ui/src/components/plugin-center apps/ui/src/components/plugin-page apps/ui/src/components/ShellParts.tsx
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 插件中心照规格补的几处（t1950）：页顶说明句、关掉后入口消失再打开、点「去看看」焦点落到页标题、
 * 关掉一个手上还有活的成员插件先就地问一句。
 */

interface DebugProbe {
  readonly taskBoardStates?: readonly {
    readonly center?: { readonly tasks?: readonly { id: string; title: string; status: string }[] };
  }[];
  readonly taskCenterCommand?: (payload: Record<string, unknown>) => Promise<unknown>;
}

const SCHEDULER = { role: 'scheduler', memberId: 'main-brain' };

async function center(
  electronApp: ElectronApplication,
  action: string,
  input: Record<string, unknown>,
): Promise<void> {
  await electronApp.evaluate(
    async (_electron, payload) => {
      const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
        .__fengAppDebug;
      await debug?.taskCenterCommand?.(payload);
    },
    { action, actor: SCHEDULER, input },
  );
}

async function taskId(electronApp: ElectronApplication, title: string): Promise<string> {
  return await electronApp.evaluate((_electron, wanted) => {
    const debug = (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe })
      .__fengAppDebug;
    return (
      debug?.taskBoardStates?.at(-1)?.center?.tasks?.find((task) => task.title === wanted)?.id ?? ''
    );
  }, title);
}

async function openPluginCenter(page: Page): Promise<void> {
  await page.getByTestId('open-plugin-center').click();
  await expect(page.getByTestId('plugin-center-page')).toBeVisible();
  await expect(page.locator('.plugin-center-row').first()).toBeVisible();
}

test('插件中心：没有说明句、关了入口收起、开了点「去看看」焦点落到页标题', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const canvasEntry = page
      .getByRole('list', { name: '插件入口' })
      .getByRole('button', { name: '画布', exact: true });
    await expect(canvasEntry).toBeVisible();
    await openPluginCenter(page);
    // 页顶不再挂一句说明（走查 82）；每行只有图标、名字和开关，说明在详情里。
    await expect(page.locator('.plugin-center-lead')).toHaveCount(0);
    await expect(page.getByTestId('plugin-center-row-canvas').locator('p')).toHaveCount(0);

    const toggle = page.getByTestId('plugin-center-switch-canvas');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    // 淡出那一下入口已经摘掉测试编号、点不了；过后整个拿掉。
    await expect(canvasEntry).toHaveCount(0);
    await expect(page.locator('[data-entry-id] .side-foot-item.is-leaving')).toHaveCount(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const notice = page.getByTestId('plugin-center-notice');
    await expect(notice).toContainText('已打开「画布」');
    await expect(canvasEntry).toBeVisible();
    await notice.getByRole('button', { name: '去看看' }).click();
    await expect(page.getByTestId('plugin-page-title')).toBeFocused();
    await expect(page.getByTestId('plugin-page-title')).toHaveText('画布');
  } finally {
    await electronApp.close();
  }
});

test('插件中心：关掉手上还有活的成员先就地问，先不关就不动；没活的直接关', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    // 发布只排队：任务中心不自动派，派活程序不会抢在 marvis 自己标在做之前把它派走。
    await center(electronApp, 'publish', {
      title: '整理桌面截图',
      goal: '把桌面截图按日期放进文件夹',
      readOnly: true,
      steps: ['看一眼'],
      verify: '回复里说了',
    });
    await expect.poll(() => taskId(electronApp, '整理桌面截图')).not.toBe('');
    // Marvis 自己标在做：任务中心里 marvis 手上就有 1 件。
    await center(electronApp, 'startBySelf', {
      taskId: await taskId(electronApp, '整理桌面截图'),
      who: 'marvis',
    });

    await openPluginCenter(page);
    const row = page.getByTestId('plugin-center-row-member-marvis');
    const toggle = page.getByTestId('plugin-center-switch-member-marvis');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(row.getByRole('alert')).toContainText('手上还有 1 件在做，关掉会停下这些活');
    const keep = row.getByRole('button', { name: '先不关' });
    await expect(keep).toBeFocused();
    // Marvis 另有插件靠它，确认按钮写一起关几个；只有手上的活时写「仍然关掉」。
    await expect(row.getByRole('button', { name: /^(仍然关掉|一起关掉 \d+ 个)$/u })).toBeVisible();
    await keep.click();
    await expect(row.getByRole('alert')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    // 手上没活的成员不问，直接关。
    const codex = page.getByTestId('plugin-center-switch-member-codex');
    await codex.click();
    await expect(page.getByTestId('plugin-center-row-member-codex').getByRole('alert')).toHaveCount(
      0,
    );
    await expect(codex).toHaveAttribute('aria-checked', 'false');
  } finally {
    await electronApp.close();
  }
});

test('插件中心：点名字进详情，详情里有介绍、开关和它自己的设置，返回焦点回到名字（走查 60、82）', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await openPluginCenter(page);
    const name = page.getByTestId('plugin-center-open-session-cleanup');
    await name.click();
    const detail = page.getByTestId('plugin-center-detail-session-cleanup');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('heading', { name: '清理帮手对话' })).toBeFocused();
    await expect(detail.getByTestId('plugin-center-switch-session-cleanup')).toBeVisible();
    await expect(detail.getByTestId('s04-session-cleanup')).toBeVisible();
    await page.getByTestId('plugin-center-detail-back').click();
    await expect(name).toBeFocused();

    // 设置页里不再有插件自己的那几节。
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.getByTestId('s04-session-cleanup')).toHaveCount(0);
    await expect(page.locator('[data-settings-key="dispatch.feng.magpie"]')).toHaveCount(0);
  } finally {
    await electronApp.close();
  }
});
