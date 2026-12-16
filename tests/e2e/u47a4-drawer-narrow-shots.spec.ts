// 覆盖：plugins/dispatch plugins/task-board
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  launchApp,
  openTaskCenter,
  prepareShot,
  setWindowWidth,
  shotFileName,
  THEMES,
} from './helpers/appWindow';

/**
 * U47a4：中档抽屉打开、真实窄档（1024 宽 + 文字放大 150%）两组截图，用有群、有消息、有任务的数据拍。
 * 规格：08-七、验收 第 2 条；01 主界面布局。截图存在用例输出目录的「截图」里，挑好的拷进设计稿目录。
 */
type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    groupsCommand(payload: Record<string, unknown>): Promise<unknown>;
  };
};

const GROUP = 'g-u47a4';
const SESSION = 's-u47a4';
const LONG_TITLE = '核对文档站导航字段和路由相关的几处，再把截图和改法一起写进交回';

const task = (id: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  status,
  groupId: GROUP,
  memberIds: ['fake-member'],
  memberId: 'fake-member',
  sessionIds: [SESSION],
  createdAt: Date.now(),
  ...extra,
});

async function seedChat(page: Page): Promise<void> {
  await page.evaluate(
    async ({ group, session }) => {
      const api = (window as unknown as TestWindow).fengApp;
      await api.groupsCommand({
        op: 'createGroup',
        id: group,
        name: '文档站重构',
        members: [{ id: 'fake-member', label: '假成员（M5）' }],
      });
      await api.groupsCommand({
        op: 'createSession',
        id: session,
        groupId: group,
        appTitle: '导航字段核对',
      });
      const lines = [
        '导航字段我先列了一遍，有三处要改。',
        '路由那边有两条重定向要跟着一起动。',
        '改完我跑一遍内链检查再回你。',
      ];
      for (const [index, text] of lines.entries()) {
        await api.groupsCommand({
          op: 'message',
          id: 'u47a4-m' + String(index),
          sessionId: session,
          memberId: 'fake-member',
          role: 'message',
          text,
          at: Date.now() - (lines.length - index) * 60_000,
        });
      }
      await api.groupsCommand({ op: 'switchGroup', groupId: group });
    },
    { group: GROUP, session: SESSION },
  );
  await expect(page.locator('.sheet-title')).toHaveText('导航字段核对');
}

/** 任务中心三件：一件在跑、一件排队、一件标题长到要省略。 */
async function seedBoard(page: Page): Promise<void> {
  await page.evaluate(
    (detail) => {
      window.dispatchEvent(new CustomEvent('task-board-test-state', { detail }));
    },
    {
      tasks: [
        task('run', '改三处内链', 'running', {
          currentStep: 2,
          totalSteps: 5,
          startedAt: Date.now() - 90_000,
        }),
        task('queue', '补导航文档', 'queued'),
        task('queue-long', LONG_TITLE, 'queued'),
      ],
    },
  );
}

async function save(
  page: Page,
  subject: string,
  theme: 'light' | 'dark',
  width: number,
): Promise<void> {
  // 抽屉有进出场动画：等两帧再停一下，拍的是停稳的样子
  await page.evaluate(
    async () =>
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await page.waitForTimeout(400);
  const dir = test.info().outputPath('截图');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, shotFileName(subject, theme, width)) });
}

async function launch(): Promise<{ electronApp: ElectronApplication; page: Page }> {
  const launched = await launchApp();
  // 等连上、灌对话任何一步出错都先关窗再抛，不留 Electron 进程。
  try {
    await expect(launched.page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await seedChat(launched.page);
  } catch (error: unknown) {
    await launched.electronApp.close().catch(() => undefined);
    throw error;
  }
  return launched;
}

test('U47a4 中档：1263 与 1024，浅深两色，右栏抽屉贴边；任务中心整页三件任务、长标题最多两行省略', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launch();
  try {
    for (const theme of THEMES) {
      for (const width of [1263, 1024]) {
        // 窗口外框比视口宽就行；奇数宽在这台机器上会被取整成 +1，固定用 1320
        await setWindowWidth(electronApp, 1320);
        await prepareShot({ electronApp, page, theme, width });
        await expect(page.locator('.app')).toHaveAttribute('data-layout', 'medium');
        const rail = page.locator('.rail');
        await expect(rail).toBeVisible();
        if ((await page.locator('.app').getAttribute('data-drawer')) !== 'open') {
          await rail.click();
        }
        await expect(page.locator('.app')).toHaveAttribute('data-drawer', 'open');
        await page.mouse.move(-1, -1);

        // 抽屉 320 宽贴右边；遮罩从标题栏下沿起，不盖标题栏
        const drawer = page.locator('.col-right');
        await expect
          .poll(async () => {
            const box = await drawer.boundingBox();
            return box === null ? -1 : Math.round(box.x + box.width);
          })
          .toBe(width);
        const drawerBox = await drawer.boundingBox();
        expect(Math.round(drawerBox?.width ?? 0)).toBe(320);
        const overlayTop = await page
          .locator('.drawer-overlay')
          .evaluate((node) => node.getBoundingClientRect().top);
        expect(Math.round(overlayTop)).toBe(40);

        await save(page, '主界面-中档抽屉', theme, width);

        // 任务中心是整页：收起抽屉、开页、灌三件；长标题最多两行，再长截断，不横向溢出、不出半截字
        await page.keyboard.press('Escape');
        await expect(page.locator('.app')).not.toHaveAttribute('data-drawer', 'open');
        const board = await openTaskCenter(page);
        await seedBoard(page);
        await page.mouse.move(-1, -1);
        const long = board.getByText(LONG_TITLE, { exact: true });
        await expect(long).toBeVisible();
        const line = await long.evaluate((node) => {
          const style = getComputedStyle(node);
          const lineHeight = Number.parseFloat(style.lineHeight);
          const lines = node.clientHeight / lineHeight;
          return {
            rows: node.getClientRects().length,
            clamp: style.getPropertyValue('-webkit-line-clamp').trim(),
            overflow: style.overflow,
            lines: Math.round(lines),
            whole: Math.abs(lines - Math.round(lines)) < 0.05,
            spilled: node.scrollWidth > node.clientWidth + 1,
          };
        });
        expect(line.rows).toBe(1);
        expect(line.clamp).toBe('2');
        expect(line.overflow).toBe('hidden');
        expect(line.lines).toBeGreaterThanOrEqual(1);
        expect(line.lines).toBeLessThanOrEqual(2);
        expect(line.whole).toBe(true);
        expect(line.spilled).toBe(false);

        await save(page, '任务中心-中档', theme, width);
        await page.getByTestId('plugin-page-back').click();
      }
    }
  } finally {
    await electronApp.close();
  }
});

test('U47a4 真实窄档：1024 宽、文字放大 150%，收起、开左栏、开右栏，浅深两色', async () => {
  test.setTimeout(240_000);
  const { electronApp, page } = await launch();
  try {
    await page.evaluate(() => window.fengApp.patchSettings({ 'reading.fontSize': 150 }));
    for (const theme of THEMES) {
      await setWindowWidth(electronApp, 1064);
      await prepareShot({ electronApp, page, theme, width: 1024 });
      await expect(page.locator('.app')).toHaveAttribute('data-layout', 'narrow');
      await seedBoard(page);
      const shots = [
        { state: '收起', open: null },
        { state: '开左栏', open: '展开对话列表' },
        { state: '开右栏', open: '展开对话概览' },
      ] as const;
      for (const shot of shots) {
        await page.keyboard.press('Escape');
        await expect(page.locator('.app')).not.toHaveAttribute('data-tab', /left|right/);
        if (shot.open !== null) {
          await page.getByRole('button', { name: shot.open }).click();
          await expect(page.locator('.app')).toHaveAttribute(
            'data-tab',
            shot.open === '展开对话列表' ? 'left' : 'right',
          );
        }
        await page.mouse.move(-1, -1);
        // 单栏时内容列不横滚
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
        ).toBe(true);
        await save(page, '主界面-窄档150-' + shot.state, theme, 1024);
      }
    }
  } finally {
    await electronApp.close();
  }
});
