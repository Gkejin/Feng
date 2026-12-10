// 覆盖：apps/ui/src/components/status apps/ui/src/styles
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  setWindowWidth,
  shotFileName,
  shotOutputDir,
  THEMES,
} from './helpers/appWindow';
import { expectPageButtonsClearOfNotices } from './helpers/notices';

/**
 * t2064：右栏抽屉开着时提示条不伸进抽屉，右边收到抽屉左边缘；抽屉关上恢复原宽。
 * 1024（中档，右栏是抽屉）、1440 和 1920（宽档，右栏是普通一栏）三档、浅深两色各拍一张。
 */
const FAKE = '端到端临时补的提示条：量它和右栏抽屉叠不叠';

async function addNotice(page: Page): Promise<void> {
  await page.evaluate((text) => {
    const stack = document.querySelector('[data-testid="notice-stack"]');
    if (stack?.querySelector('[data-e2e-fake]') !== null) return;
    const bar = document.createElement('div');
    bar.className = 'app-notice';
    bar.dataset['e2eFake'] = '1';
    bar.setAttribute('role', 'status');
    bar.textContent = text;
    stack.append(bar);
  }, FAKE);
}

async function removeNotice(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelector('[data-e2e-fake]')?.remove());
}

/** 提示条右边和右栏左边（右栏藏着时是 null）；都取停稳以后的。 */
async function edges(page: Page): Promise<{ notice: number; drawer: number | null }> {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-e2e-fake]');
    const right = document.querySelector('.col-right');
    const rightShown =
      right !== null &&
      getComputedStyle(right).visibility !== 'hidden' &&
      right.getClientRects().length > 0;
    return {
      notice: bar === null ? 0 : bar.getBoundingClientRect().right,
      drawer: rightShown ? right.getBoundingClientRect().left : null,
    };
  });
}

async function settle(page: Page): Promise<void> {
  // 抽屉有滑动动画：等两帧再停一下，量和拍的都是停稳的样子
  await page.evaluate(
    async () =>
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await page.waitForTimeout(400);
}

test('t2064 右栏抽屉开着时提示条右边不过抽屉左边缘，关上恢复原宽；1024、1440、1920 浅深两色', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp({ useTempDataDir: true });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const dir = shotOutputDir();
    for (const theme of THEMES) {
      for (const width of [1024, 1440, 1920]) {
        await setWindowWidth(electronApp, width + 80);
        await prepareShot({ electronApp, page, theme, width });
        const app = page.locator('.app');
        const medium = (await app.getAttribute('data-layout')) === 'medium';
        await addNotice(page);
        await expect(page.locator('[data-testid="notice-stack"]')).toHaveAttribute(
          'data-anchor',
          'composer',
        );
        if (medium) {
          await settle(page);
          if ((await app.getAttribute('data-drawer')) === 'open')
            await page.locator('.rail').click();
          await expect(app).not.toHaveAttribute('data-drawer', 'open');
          await settle(page);
          const closedRight = (await edges(page)).notice;
          await page.locator('.rail').click();
          await expect(app).toHaveAttribute('data-drawer', 'open');
          await page.mouse.move(-1, -1);
          await settle(page);
          // 抽屉开着输入框区还在原处：提示条照旧贴在输入框区上方，只是右边让开
          await expect(page.locator('[data-testid="notice-stack"]')).toHaveAttribute(
            'data-anchor',
            'composer',
          );
          // 抽屉滑动、提示条重摆都要一两帧：机器忙时等它停稳再判
          await expect
            .poll(async () => {
              const open = await edges(page);
              return open.drawer !== null && open.notice <= open.drawer + 1;
            })
            .toBe(true);
          await page.screenshot({ path: join(dir, shotFileName('提示条-抽屉开', theme, width)) });
          // 关上抽屉：提示条恢复原宽
          await page.locator('.drawer-overlay').click({ position: { x: 8, y: 200 } });
          await expect(app).not.toHaveAttribute('data-drawer', 'open');
          await settle(page);
          await expect
            .poll(async () => Math.abs((await edges(page)).notice - closedRight) <= 1)
            .toBe(true);
        } else {
          await settle(page);
          const shown = await edges(page);
          if (shown.drawer !== null) expect(shown.notice).toBeLessThanOrEqual(shown.drawer + 1);
          await page.screenshot({ path: join(dir, shotFileName('提示条-右栏', theme, width)) });
        }
        await removeNotice(page);
      }
    }
  } finally {
    await electronApp.close().catch(() => undefined);
  }
});

test('t2075 整页开着、有提示条时整页底边让开，底部按钮能点到；1024、1440、1920 浅深两色', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launchApp({ useTempDataDir: true });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const dir = shotOutputDir();
    await page.getByRole('button', { name: '记忆管理' }).click();
    const memory = page.getByTestId('memory-page');
    await expect(memory).toBeVisible();
    for (const theme of THEMES) {
      for (const width of [1024, 1440, 1920]) {
        await setWindowWidth(electronApp, width + 80);
        await prepareShot({ electronApp, page, theme, width });
        await addNotice(page);
        await settle(page);
        // 整页底边在提示条上沿再往上 8 之上
        await expect
          .poll(() =>
            page.evaluate(() => {
              const root = document.querySelector('[data-testid="memory-page"]');
              const bar = document.querySelector('[data-e2e-fake]');
              if (root === null || bar === null) return false;
              const box = root.getBoundingClientRect();
              const inner = box.top + root.clientTop + root.clientHeight;
              return inner <= bar.getBoundingClientRect().top - 8 + 1;
            }),
          )
          .toBe(true);
        await expectPageButtonsClearOfNotices(page, '[data-testid="memory-page"]');
        await page.screenshot({ path: join(dir, shotFileName('提示条-记忆页', theme, width)) });
        await removeNotice(page);
        // 提示条走了，底边跟着收：只剩别的提示条时让到剩下那摞，一条不剩时归 0
        await expect
          .poll(() =>
            page.evaluate(() => {
              const stack = document.querySelector('[data-testid="notice-stack"]');
              const reach = Number.parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue('--notice-stack-reach'),
              );
              if (stack === null || stack.childElementCount === 0) return reach === 0;
              const top = Math.min(
                ...[...stack.children].map((bar) => bar.getBoundingClientRect().top),
              );
              return Math.abs(reach - Math.ceil(window.innerHeight - top + 8)) <= 1;
            }),
          )
          .toBe(true);
      }
    }
  } finally {
    await electronApp.close().catch(() => undefined);
  }
});
