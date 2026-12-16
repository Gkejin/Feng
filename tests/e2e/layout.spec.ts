// 覆盖：全部
import { expect, test, type Locator, type Page } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/** 宽档的顶栏高、状态栏高：两条透明叠层，整页要盖住它们下面的中栏。 */
const TITLEBAR_HEIGHT = 40;
const STATUSBAR_HEIGHT = 28;
const WIDE_WIDTH = 1440;

async function noHorizontalScroll(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  );
}

/** 点得到 = Playwright 的可操作性检查全过：可见、稳定、可点，而且命中点没被别的元素盖住；不真点下去。 */
async function trialClick(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  await locator.click({ trial: true });
}

/** 中栏里有没有东西伸进顶栏那条、伸进状态栏那条：伸不进去这条用例就白量，先认下来。 */
async function centerReachesBands(page: Page): Promise<{ top: boolean; bottom: boolean } | null> {
  return page.evaluate(
    ({ titlebarHeight, statusbarHeight }) => {
      const center = document.querySelector('.col-center');
      if (center === null) return null;
      const height = window.innerHeight;
      const crosses = (test: (box: DOMRect) => boolean): boolean =>
        [...center.querySelectorAll('*')].some((element) => {
          const box = element.getBoundingClientRect();
          return box.height > 0 && box.width > 0 && test(box);
        });
      return {
        top: crosses((box) => box.top < titlebarHeight && box.bottom > 0),
        bottom: crosses((box) => box.bottom > height - statusbarHeight && box.top < height),
      };
    },
    { titlebarHeight: TITLEBAR_HEIGHT, statusbarHeight: STATUSBAR_HEIGHT },
  );
}

/**
 * 顶栏、状态栏这两条上横着取点：命中的元素只要落在中栏里，就是中栏的标题或输入框从缝里露了出来。
 * 顶栏、状态栏自己的控件接指针事件、空白处不接，所以盖严时这些点都该落在整页上。
 */
async function leakedFromCenter(page: Page): Promise<string[]> {
  return page.evaluate(
    ({ titlebarHeight, statusbarHeight }) => {
      const center = document.querySelector('.col-center')?.getBoundingClientRect() ?? null;
      if (center === null) return ['中栏不在了：这条用例量不到露没露'];
      const height = window.innerHeight;
      const rows = [
        2,
        Math.round(titlebarHeight / 2),
        titlebarHeight - 2,
        height - 2,
        height - Math.round(statusbarHeight / 2),
        height - statusbarHeight + 2,
      ];
      const describe = (element: Element): string =>
        element.getAttribute('aria-label') ??
        (String(element.className) || element.tagName.toLowerCase());
      const leaked: string[] = [];
      for (const y of rows) {
        for (let x = center.left + 8; x < center.right - 8; x += 24) {
          const hit = document.elementFromPoint(x, y);
          if (hit !== null && hit.closest('.col-center') !== null) {
            leaked.push(`${Math.round(x)},${y} 命中 ${describe(hit)}`);
          }
        }
      }
      return leaked;
    },
    { titlebarHeight: TITLEBAR_HEIGHT, statusbarHeight: STATUSBAR_HEIGHT },
  );
}

/**
 * 宽档整页（画布、记忆管理、设置）压住透明顶栏和状态栏：两条上的「风」「通知」「用量」都点得到，
 * 最上 40 像素、最下 28 像素也不许露出中栏的标题和输入框。
 */
async function expectPageCoversBars(page: Page): Promise<void> {
  await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');

  const bars = await page.evaluate(() => {
    const height = (selector: string): number | null => {
      const element = document.querySelector(selector);
      return element === null ? null : Math.round(element.getBoundingClientRect().height);
    };
    return {
      titlebar: height('.titlebar'),
      statusbar: height('.statusbar'),
      viewport: window.innerHeight,
    };
  });
  expect(bars.titlebar, '顶栏高').toBe(TITLEBAR_HEIGHT);
  expect(bars.statusbar, '状态栏高').toBe(STATUSBAR_HEIGHT);

  // 整页从窗口顶铺到窗口底：两条透明叠层下面盖的只能是整页，不能是中栏。
  const overlay = page.locator('.plugin-page, .memory-page, .settings-page').first();
  await expect(overlay, '宽档整页').toBeVisible();
  const box = await overlay.boundingBox();
  expect(box, '量得到整页').not.toBeNull();
  expect(Math.round(box!.y), '整页从窗口顶铺起').toBe(0);
  expect(Math.round(box!.y + box!.height), '整页铺到窗口底').toBe(bars.viewport);

  await trialClick(page.locator('.titlebar-name'));
  await trialClick(page.locator('.titlebar-status').getByRole('button', { name: /^通知/ }));
  await trialClick(page.locator('.statusbar [data-kind="usage-trigger"]'));

  expect(await centerReachesBands(page), '中栏伸进两条').toEqual({ top: true, bottom: true });
  expect(await leakedFromCenter(page), '中栏的标题和输入框从两条里露出来').toEqual([]);
}

test('1280 三栏并排，1024 右栏收抽屉，两档都不横滚', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    await setWindowWidth(electronApp, 1320);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    await expect(page.locator('.col-right')).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);

    await setWindowWidth(electronApp, 1040);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'medium');
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');
    expect(await noHorizontalScroll(page)).toBe(true);

    // 中栏右缘的抽屉条：任务中心 12-06 搬成整页后右栏是「对话概览」，按钮名随右栏和件数变，按抽屉条本身认。
    const drawerButton = page.locator('.col-center button.rail');
    await drawerButton.click();
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'open');
    await page.keyboard.press('Escape');
    await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'closed');
  } finally {
    await electronApp.close();
  }
});

test('空状态只给一个动作，发不出去时同屏写原因', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await setWindowWidth(electronApp, 1320);
    await expect(page.locator('.app')).toHaveAttribute('data-layout', 'wide');
    // 第一次打开就有一条会话（页头写它的名字「新对话」）：不用先建群，直接能打字。
    await expect(
      page.getByRole('heading', { name: '新对话', exact: true, level: 2 }),
    ).toBeVisible();
    await expect(page.getByRole('textbox', { name: '消息输入框' })).toBeVisible();

    // 建一个没有成员的群：能看到群，但发不出去，原因换成「没有成员」。
    await page.evaluate(async () => {
      await (
        window.fengApp as unknown as {
          groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
        }
      ).groupsCommand({ op: 'createGroup', id: 'g-empty', name: '空群', members: [] });
      // 已经有「主对话」时建群不会自己切过去：这里点名切到空群。
      await (
        window.fengApp as unknown as {
          groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
        }
      ).groupsCommand({ op: 'switchGroup', groupId: 'g-empty' });
    });
    await expect(page.getByRole('heading', { name: '空群', level: 2 })).toBeVisible();
    await expect(page.getByRole('heading', { name: '这个会话还没有能接话的成员' })).toBeVisible();
    const send = page.getByRole('button', { name: '发送' });
    await expect(send).toHaveAttribute('aria-disabled', 'true');
  } finally {
    await electronApp.close();
  }
});

test('1440 宽档画布页：顶栏状态栏压在整页上面，风和通知、用量都点得到', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, WIDE_WIDTH);
    await page.getByTestId('open-page-canvas-main').click();
    await expect(page.locator('.plugin-page')).toBeVisible();
    await expectPageCoversBars(page);
  } finally {
    await electronApp.close();
  }
});

test('1440 宽档记忆管理页：顶栏状态栏压在整页上面，风和通知、用量都点得到', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, WIDE_WIDTH);
    await page.getByTestId('open-memory-page').click();
    await expect(page.getByTestId('memory-page')).toBeVisible();
    await expectPageCoversBars(page);
  } finally {
    await electronApp.close();
  }
});

test('1440 宽档设置页：顶栏状态栏压在整页上面，风和通知、用量都点得到', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, WIDE_WIDTH);
    await page.getByTestId('open-settings-page').click();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expectPageCoversBars(page);
  } finally {
    await electronApp.close();
  }
});

/**
 * 宽档设置页的吸顶：顶栏那 40 像素是整页的上边框、不在滚动区里，所以吸顶页头滚到哪都钉在 40；
 * 设置是中栏页面，左栏常驻不盖（界面架构重整「一个骨架」）：设置页从左栏右沿开始。
 * 左目录是贴在设置页左边的固定侧栏（走查 25）：从顶栏下沿一直到底，和吸顶页头并排、不压在页头上。
 */
test('1440 宽档设置页：吸顶页头钉在顶栏下沿，左目录贴左成侧栏、不压页头', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await setWindowWidth(electronApp, WIDE_WIDTH);
    await page.getByTestId('open-settings-page').click();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    // 窄了左目录收起来，这条用例量的就是它。
    await expect(page.locator('.settings-nav')).toBeVisible();

    const geometry = () =>
      page.evaluate(() => {
        const root = document.querySelector('.settings-page');
        const sticky = document.querySelector('.settings-sticky');
        const nav = document.querySelector('.settings-nav');
        const left = document.querySelector('.col-left');
        if (root === null || sticky === null || nav === null || left === null) return null;
        const stickyBox = sticky.getBoundingClientRect();
        const leftBox = left.getBoundingClientRect();
        return {
          leftColumnRight: Math.round(leftBox.right),
          leftColumnShown: leftBox.width > 0 && getComputedStyle(left).visibility !== 'hidden',
          pageLeft: Math.round(root.getBoundingClientRect().left),
          scrollTop: Math.round(root.scrollTop),
          stickyTop: Math.round(stickyBox.top),
          stickyBottom: Math.round(stickyBox.bottom),
          stickyLeft: Math.round(stickyBox.left),
          navTop: Math.round(nav.getBoundingClientRect().top),
          navLeft: Math.round(nav.getBoundingClientRect().left),
          navRight: Math.round(nav.getBoundingClientRect().right),
        };
      });

    const atOpen = await geometry();
    expect(atOpen, '量得到吸顶页头和左目录').not.toBeNull();
    expect(atOpen!.stickyTop, '打开时吸顶页头在顶栏下沿').toBe(TITLEBAR_HEIGHT);
    expect(atOpen!.navTop, '左目录从顶栏下沿开始').toBe(TITLEBAR_HEIGHT);
    expect(atOpen!.leftColumnShown, '设置页开着左栏照样在').toBe(true);
    expect(atOpen!.pageLeft, '设置页从左栏右沿开始，不盖左栏').toBe(atOpen!.leftColumnRight);
    expect(atOpen!.navLeft, '左目录贴在设置页左边').toBe(atOpen!.pageLeft);
    expect(atOpen!.navRight, '左目录和页头并排、不压页头').toBeLessThanOrEqual(atOpen!.stickyLeft);

    // 滚到底：内容全滚过去，吸顶页头还钉在顶栏下沿，左目录还在页头下面。
    await page.evaluate(() => {
      const root = document.querySelector('.settings-page');
      if (root !== null) root.scrollTop = root.scrollHeight;
    });
    await expect.poll(async () => (await geometry())?.scrollTop ?? 0, '滚到底').toBeGreaterThan(0);
    const atBottom = await geometry();
    expect(atBottom!.stickyTop, '滚到底吸顶页头仍在顶栏下沿').toBe(TITLEBAR_HEIGHT);
    expect(atBottom!.navTop, '滚到底左目录还钉在顶栏下沿').toBe(TITLEBAR_HEIGHT);
    expect(atBottom!.navLeft, '滚到底左目录还贴在设置页左边').toBe(atBottom!.pageLeft);
    expect(atBottom!.navRight, '滚到底左目录仍不压页头').toBeLessThanOrEqual(atBottom!.stickyLeft);
  } finally {
    await electronApp.close();
  }
});
