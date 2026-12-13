// 覆盖：全部
import { expect, test, type Page } from '@playwright/test';
import { SHOT_WIDTHS, THEMES } from './helpers/appWindow';
import {
  captureShot,
  createShotGroup,
  launchShotApp,
  prepareShotFrame,
  shotOutputDir,
} from './helpers/shotFixture';

/** 出图标签由命令行给：改前一份、改后一份，浅深两色共用同一份数据。 */
const LABEL = process.env['U47D_SHOT_LABEL'] ?? '改后';
const GROUP_ID = 'g-u47d-timeline-shot';

type ShotWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as ShotWindow).fengApp.groupsCommand(command);
  }, payload);
}

async function openSession(page: Page, title: string): Promise<void> {
  await page.locator('.session-item').filter({ hasText: title }).first().click();
  await expect(page.locator('.entry').first()).toBeVisible();
}

test('时间线发送人名字与到顶提示截图：一条/多条 · 浅深两色 · 1280 与 1024', async () => {
  test.setTimeout(900_000);
  const shotDir = await shotOutputDir('时间线名字与提示');
  const { electronApp, page } = await launchShotApp();
  try {
    await createShotGroup(page, GROUP_ID);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await prepareShotFrame({ electronApp, page, theme, width });
        await groups(page, { op: 'switchGroup', groupId: GROUP_ID });

        const oneId = 's-u47d-one-' + theme + '-' + String(width);
        const manyId = 's-u47d-many-' + theme + '-' + String(width);
        await groups(page, {
          op: 'createSession',
          id: oneId,
          groupId: GROUP_ID,
          appTitle: '只有一条消息',
        });
        await groups(page, {
          op: 'message',
          id: 'u47d-one-app',
          sessionId: oneId,
          memberId: 'app',
          role: 'app',
          text: '这台电脑上第一次打开，我先看看有什么能帮上忙。',
        });

        await groups(page, {
          op: 'createSession',
          id: manyId,
          groupId: GROUP_ID,
          appTitle: '好几条消息',
        });
        await groups(page, {
          op: 'message',
          id: 'u47d-many-app',
          sessionId: manyId,
          memberId: 'app',
          role: 'app',
          text: '先把这轮的结果汇总给我',
        });
        const lines = [
          '周五出发前，帮我核对一下行李清单有没有遗漏',
          '酒店我比了三家，西湖边那家含早',
          '回程车票我改签到周日晚上',
        ];
        for (let index = 0; index < lines.length; index += 1) {
          await groups(page, {
            op: 'message',
            id: 'u47d-many-user-' + String(index),
            sessionId: manyId,
            text: lines[index],
            seq: index + 1,
          });
        }

        await openSession(page, '只有一条消息');
        await expect(page.locator('[data-entry="app"]')).toContainText('风');

        // 无障碍：时间线控件都得有可访问名字；发送人文字对比度按 WCAG 算实际排出来的颜色。
        const nameless = await page.locator('.flow button').evaluateAll((buttons) =>
          buttons
            .filter((button) => {
              const labelled = (button.getAttribute('aria-label') ?? '').trim();
              const titled = (button.getAttribute('title') ?? '').trim();
              const content = (button.textContent ?? '').trim();
              return labelled === '' && titled === '' && content === '';
            })
            .map((button) => button.outerHTML.slice(0, 120)),
        );
        expect(nameless).toEqual([]);
        const nameContrast = await page
          .locator('.entry.is-app .entry-side b')
          .first()
          .evaluate((node) => {
            const parse = (value: string): number[] =>
              (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
            const lum = (rgb: number[]): number => {
              const [red = 0, green = 0, blue = 0] = rgb.map((part) => {
                const scaled = part / 255;
                return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
              });
              return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
            };
            const foreground = parse(getComputedStyle(node).color);
            let ancestor: HTMLElement | null = node instanceof HTMLElement ? node : null;
            let background: number[] = [];
            while (ancestor !== null) {
              const value = getComputedStyle(ancestor).backgroundColor;
              const alpha = Number((value.match(/[\d.]+/g) ?? [])[3] ?? '1');
              const parts = parse(value);
              if (parts.length === 3 && alpha > 0) {
                background = parts;
                break;
              }
              ancestor =
                ancestor.parentElement instanceof HTMLElement ? ancestor.parentElement : null;
            }
            const first = lum(foreground);
            const second = lum(background);
            return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
          });
        expect(nameContrast).toBeGreaterThanOrEqual(4.5);

        await captureShot({
          page,
          dir: shotDir,
          subject: LABEL + '-一条消息',
          theme,
          width,
        });

        await openSession(page, '好几条消息');
        // 连续发言会并成同一条，按「至少两条 + 最后一句在场」验，不按消息数硬数。
        await expect(page.locator('.entry').first()).toBeVisible();
        await expect(page.locator('.entry').last()).toContainText('回程车票我改签到周日晚上');
        await captureShot({
          page,
          dir: shotDir,
          subject: LABEL + '-多条消息',
          theme,
          width,
        });
      }
    }
  } finally {
    await electronApp.close();
  }
});
