// 覆盖：全部
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  SHOT_WIDTHS,
  THEMES,
  launchApp,
  pinHealthReport,
  prepareShot,
  setTheme,
  shotFileName,
  themeLabel,
  waitForFonts,
} from './helpers/appWindow';

const CONNECTED_TEXT = '.statusbar[data-connection="已连接"]';
const FAKE = { id: 'fake-member', label: '假成员（M5）' };

// 基线按本机 Windows 字体渲染生成；GitHub runner 的字体回退和 GPU 抗锯齿不同，
// 云端逐像素比会把整页淡影判成失败。视觉基线只在本机跑，云端仍由其它端到端核布局。
test.skip(process.env['CI'] === 'true', '视觉基线只在本机比对');

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

/**
 * 时刻、用时、相对日期每次都不一样：这几处在基线里盖住，其余像素都要对得上。
 * 体检结果跟着这台电脑走，每次起应用后先钉成「还没出结果」（pinHealthReport）。
 */
function movingParts(page: Page): Locator[] {
  return [
    '.entry-side span',
    '.entry-time',
    '.session-day',
    '.work-time',
    '.step-time',
    '.thought-head',
    '.group-badge',
    '.tc-row-meta',
    '.tc-switch-hint',
    '.side-env-list',
  ].map((selector) => page.locator(selector));
}

/**
 * 审批卡「改在」那一项是成员的工作副本名：假成员没给工作副本，用的是启动时所在的文件夹，也就是源码文件夹叫什么。
 * 2026-11-30 源码文件夹从「风」改名「Feng」，这张基线就对不上了；别人把源码放在别的文件夹里也一样。
 * 拍之前钉回基线里的「风」，别的像素照常比。
 */
async function pinWorkCopyName(page: Page): Promise<void> {
  const workCopy = page.locator('section.slip .slip-facts > span').filter({ hasText: '改在' });
  await expect(workCopy).toBeVisible();
  await workCopy.evaluate((element) => {
    const texts = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
    texts.forEach((node, index) => {
      node.textContent = index === 0 ? '改在 ' : index === 1 ? '风' : '';
    });
  });
}

/**
 * 右栏「生成文件 / 改动文件」两组来自「工作副本」插件，它属延后装载组（基座握手后才串行装）：
 * 不等它装完就拍，右栏会时有时无、基线跟着抖。
 * t2215（142e314）把空状态的这两组改成整组不画，空对话里等不到它们露出来；
 * 改成等整栏文字停稳——装完有内容、或有意整组隐藏，都算稳，基线才不抖。
 */
async function rightPanelReady(page: Page): Promise<void> {
  // 右栏四组来自延后装载的工作副本 / 用量插件，且「花费」那行是用量汇总回来才画：
  // 等任一组固定文案出现都会漏（空状态整组不画、用量可能一直不回），改成等整栏各组
  // 的标题+字数连续 2 秒不再变，装完、不装、空状态、有没有花费都落在同一个稳点上。
  const snapshot = async (): Promise<string> =>
    page.evaluate(() =>
      [...document.querySelectorAll('section.side-group')]
        .map(
          (group) =>
            `${group.getAttribute('aria-label') ?? ''}:${(group.textContent ?? '').length}`,
        )
        .join('|'),
    );
  let last = await snapshot();
  let stableSince = Date.now();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(300);
    const current = await snapshot();
    if (current !== last) {
      last = current;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 2_000) {
      await centerSettled(page);
      return;
    }
  }
  throw new Error('右栏各组 60 秒内没稳下来');
}

async function groups(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (body) => {
    await (window as unknown as TestWindow).fengApp.groupsCommand(body);
  }, payload);
}

async function say(page: Page, words: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: '消息输入框' });
  await composer.fill(words);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
}

/**
 * 时间线停稳再拍：测试用的隐藏窗口里，量行高和滚动事件大约一秒才轮一次，刚出来的几行会挪几下。
 * 连着两次读到的滚动位置和总高都一样才算停稳。
 */
async function timelineSettled(page: Page): Promise<void> {
  const flow = page.getByRole('log', { name: '对话消息' });
  let last = '';
  await expect
    .poll(
      async () => {
        const now = await flow.evaluate(
          (element) => `${element.scrollTop}/${element.scrollHeight}`,
        );
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [1500], timeout: 30_000 },
    )
    .toBe(true);
}

/**
 * 右栏也要停稳再拍：工作环境、对话容量、生成和改动的文件是回完话后陆续补进来的；
 * 连着两次读到的右栏文字一样才算停稳。任务中心 12-06 搬成整页（t1240）后右栏不再是 section.tc。
 */
async function centerSettled(page: Page): Promise<void> {
  const center = page.locator('.col-right');
  let last = '';
  await expect
    .poll(
      async () => {
        const now = await center.evaluate((element) => element.textContent ?? '');
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [1500], timeout: 30_000 },
    )
    .toBe(true);
}

// 门禁用例：只比对基线，不写给人看的示意图（那份在 screenshots.spec.ts）。
test.describe('视觉基线', () => {
  for (const theme of THEMES) {
    for (const width of SHOT_WIDTHS) {
      test(`主窗口 ${themeLabel(theme)} ${width}`, async () => {
        const { electronApp, page } = await launchApp({ samplePanel: false });
        try {
          await pinHealthReport(electronApp, null);
          await prepareShot({ electronApp, page, theme, width });
          await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
          // 右栏四组是延后装载的插件陆续补的；不等它落稳，同一次跑里有时有、有时没有。
          await rightPanelReady(page);
          await expect(page).toHaveScreenshot(shotFileName('主窗口', theme, width), {
            mask: movingParts(page),
          });
        } finally {
          await electronApp.close();
        }
      });
    }
  }

  // 三套主题包各一张：墨黑、米白的字号、间距排位和暖灰一致（字号改造清单第 1 条），改了令牌就在这里看出来。
  for (const themePackage of ['ink', 'paper'] as const) {
    test(`主窗口 ${themePackage} 浅色 1440`, async () => {
      const { electronApp, page } = await launchApp({ samplePanel: false });
      try {
        await pinHealthReport(electronApp, null);
        await page.evaluate(
          (id) => window.fengApp.patchSettings({ 'theme.package': id }),
          themePackage,
        );
        await expect
          .poll(() => page.evaluate(() => document.documentElement.dataset['themePackage']))
          .toBe(themePackage);
        await prepareShot({ electronApp, page, theme: 'light', width: 1440 });
        await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
        await rightPanelReady(page);
        await expect(page).toHaveScreenshot(`主窗口-${themePackage}-浅色-1440.png`, {
          mask: movingParts(page),
        });
      } finally {
        await electronApp.close();
      }
    });
  }

  test('浅色与深色的整窗截图不得相同', async () => {
    const { electronApp, page } = await launchApp({ samplePanel: false });
    try {
      await pinHealthReport(electronApp, null);
      await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
      await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
      const light = await page.screenshot();
      await setTheme(page, 'dark');
      await waitForFonts(page);
      const dark = await page.screenshot();
      // 专抓「切了 data-theme 但界面没变」：两套主题必须是两张不同的图。
      expect(light.equals(dark)).toBe(false);
    } finally {
      await electronApp.close();
    }
  });
});

// S06、S17、S23 的基线：只用 M5 假成员，宽 1280 浅色各一张。
test.describe('主链路基线', () => {
  test('审批卡 浅色 1280', async () => {
    const { electronApp, page } = await launchApp();
    try {
      await pinHealthReport(electronApp, null);
      await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
      await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
      await groups(page, {
        op: 'createGroup',
        id: 'g-shot',
        name: '文档站重构',
        members: [FAKE],
      });
      await say(page, 'o2-danger 把旧的构建目录清掉');
      await expect(page.locator('section.slip[data-approval-id]')).toBeVisible();
      await timelineSettled(page);
      await pinWorkCopyName(page);
      await rightPanelReady(page);
      await expect(page).toHaveScreenshot('主链路-审批卡-浅色-1280.png', {
        mask: movingParts(page),
        timeout: 30_000,
      });
    } finally {
      await electronApp.close();
    }
  });

  test('执行条七类事件 浅色 1280', async () => {
    const { electronApp, page } = await launchApp();
    try {
      await pinHealthReport(electronApp, null);
      await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
      await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
      await groups(page, {
        op: 'createGroup',
        id: 'g-shot',
        name: '文档站重构',
        members: [FAKE],
      });
      await say(page, 'm6-kinds compact');
      const turn = page.locator('[data-entry="turn"]').filter({ hasText: '：m6-kinds compact' });
      // 上下文没快满，回复下面不挂用量那行
      await expect(turn).toBeVisible();
      await expect(turn.locator('[data-kind="usage"]')).toHaveCount(0);
      await expect(page.locator('.titlebar-status')).not.toContainText('在回话');
      await turn.locator('.work-toggle').click();
      await expect(turn.locator('[data-kind="plan"]')).toBeInViewport();
      await timelineSettled(page);
      await rightPanelReady(page);
      await centerSettled(page);
      await expect(page).toHaveScreenshot('主链路-执行条七类-浅色-1280.png', {
        mask: movingParts(page),
        timeout: 30_000,
      });
    } finally {
      await electronApp.close();
    }
  });

  test('两个群 浅色 1280', async () => {
    const { electronApp, page } = await launchApp();
    try {
      await pinHealthReport(electronApp, null);
      await prepareShot({ electronApp, page, theme: 'light', width: 1280 });
      await expect(page.locator(CONNECTED_TEXT)).toBeVisible();
      const start = Date.now() - 60 * 60_000;
      await groups(page, {
        op: 'createGroup',
        id: 'g-quiet',
        name: '周报自动化',
        members: [FAKE],
        createdAt: start,
      });
      await groups(page, {
        op: 'createGroup',
        id: 'g-docs',
        name: '文档站重构',
        members: [FAKE],
        createdAt: start + 1000,
      });
      await groups(page, {
        op: 'createSession',
        id: 's-docs',
        groupId: 'g-docs',
        appTitle: '重排侧边栏导航',
        createdAt: start + 2000,
      });
      const lines = [
        ['user', '重排侧边栏导航，失效内链一并清掉，改完给我看改动。'],
        [FAKE.id, '先读导航配置，再按目录层级重排，内链清理放在最后一步。'],
        ['user', '内链清理前先列个清单给我。'],
        [FAKE.id, '好，清单列出来之前不动任何文件。'],
      ];
      for (const [index, [memberId, text]] of lines.entries()) {
        await groups(page, {
          op: 'message',
          id: `docs-${index}`,
          sessionId: 's-docs',
          groupId: 'g-docs',
          memberId,
          role: memberId === 'user' ? 'user' : 'message',
          text,
          at: start + 60_000 * (index + 1),
          seq: index + 1,
        });
      }
      await groups(page, { op: 'switchGroup', groupId: 'g-docs' });
      await expect(page.getByRole('heading', { name: '文档站重构', level: 2 })).toBeVisible();
      await expect(
        page.getByRole('log', { name: '对话消息' }).getByText('好，清单列出来之前不动任何文件。'),
      ).toBeVisible();
      await timelineSettled(page);
      await rightPanelReady(page);
      await expect(page).toHaveScreenshot('主链路-两个群-浅色-1280.png', {
        mask: movingParts(page),
        timeout: 30_000,
      });
    } finally {
      await electronApp.close();
    }
  });
});

// S10：设置页四张基线（浅/深 × 1280/1024）。滚到主题组，让新主题卡进入基线而不是只拍成员区。
test.describe('设置页基线', () => {
  for (const theme of THEMES) {
    for (const width of SHOT_WIDTHS) {
      test(`设置页 ${themeLabel(theme)} ${width}`, async () => {
        const { electronApp, page } = await launchApp();
        try {
          await pinHealthReport(electronApp, null);
          await prepareShot({ electronApp, page, theme, width });
          await page.keyboard.press('Control+Comma');
          await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
          await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
          await page.locator('.settings-theme-group').evaluate((element) => {
            element.scrollIntoView({ block: 'start' });
          });
          await expect(page.locator('.settings-theme-card').first()).toBeInViewport();
          await expect(page).toHaveScreenshot(shotFileName('设置页', theme, width));
        } finally {
          await electronApp.close();
        }
      });
    }
  }

  // 宽屏一张（用户屏最大化约 2043 宽）：内容列放宽、目录贴着正文，两边不空出一大块（字号改造清单第 9 条）。
  test('设置页 浅色 1920', async () => {
    const { electronApp, page } = await launchApp();
    try {
      await pinHealthReport(electronApp, null);
      await prepareShot({ electronApp, page, theme: 'light', width: 1920 });
      await page.keyboard.press('Control+Comma');
      await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
      await expect(page.locator('[data-settings-key="reading.fontSize"]')).toBeVisible();
      await page.locator('.settings-theme-group').evaluate((element) => {
        element.scrollIntoView({ block: 'start' });
      });
      await expect(page.locator('.settings-theme-card').first()).toBeInViewport();
      await expect(page).toHaveScreenshot(shotFileName('设置页', 'light', 1920));
    } finally {
      await electronApp.close();
    }
  });
});
