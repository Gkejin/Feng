// 覆盖：plugins/dispatch plugins/health
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  launchApp,
  prepareShot,
  setWindowWidth,
  shotFileName,
  SHOT_WIDTHS,
  THEMES,
} from './helpers/appWindow';

const SAMPLE = JSON.stringify({
  说明: 'S34a6 截图配置',
  派活名额: {
    成员: [
      { 名称: '风', 上限: 2, 锁前缀: '派命令行子代理-风-' },
      { 名称: 'Marvis', 上限: 2, 锁前缀: 'pai-marvis-' },
    ],
  },
});

function healthReport(missing: readonly string[] = []) {
  const members = ['Claude Code', 'Codex', 'Antigravity', '风', 'Marvis'];
  const ids = ['claude', 'codex', 'antigravity', 'feng', 'marvis'];
  return {
    checkedAt: Date.now(),
    rows: members.map((label, index) => {
      const installed = missing.includes(label) ? '有问题' : '正常';
      return {
        id: ids[index],
        label,
        status: installed,
        line: label + '：' + (installed === '正常' ? '正常' : '有问题'),
        fix: installed === '正常' ? null : '按这个成员的官方安装说明装好后重开风',
        checks: [
          {
            name: 'installed',
            status: installed,
            detail: installed === '正常' ? '已找到' : '没找到',
            fix: installed === '正常' ? null : '按官方安装说明安装',
            executablePath: null,
            version: null,
          },
          {
            name: 'login',
            status: '正常',
            detail: '已登录',
            fix: null,
            executablePath: null,
            version: null,
          },
        ],
      };
    }),
  };
}

async function startupHealthDone(
  app: Awaited<ReturnType<typeof launchApp>>['electronApp'],
): Promise<void> {
  await expect
    .poll(
      async () =>
        app.evaluate(() => {
          const debug = globalThis as typeof globalThis & {
            __fengAppDebug?: { getHealthReport?: () => unknown };
          };
          return (debug.__fengAppDebug?.getHealthReport?.() ?? null) !== null;
        }),
      // 等真结果落地：落地前摆的报告会被晚到的真结果盖掉
      { timeout: 60_000 },
    )
    .toBe(true);
}

async function setHealth(
  app: Awaited<ReturnType<typeof launchApp>>['electronApp'],
  report: unknown,
): Promise<void> {
  await app.evaluate((_electron, value) => {
    const debug = globalThis as typeof globalThis & {
      __fengAppDebug?: { setHealthReport?: (value: unknown) => void };
    };
    debug.__fengAppDebug?.setHealthReport?.(value);
  }, report);
}

async function openSettings(page: Page): Promise<void> {
  await expect(page.getByText('连接状态：已连接')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+Comma');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.locator('[data-member="claude"]')).toBeVisible();
}

async function expectHeaderGap(page: Page): Promise<void> {
  const measured = await page.evaluate(() => {
    const group = document.querySelector('[data-group="成员"] > .settings-group-title');
    const tier = document.querySelector('[data-tier="主力层"] > .settings-member-tier-title');
    if (group === null || tier === null) throw new Error('找不到成员组标题或主力层标题');
    const style = getComputedStyle(document.documentElement);
    const rootFont = parseFloat(style.fontSize);
    const px = (name: string): number => {
      const raw = style.getPropertyValue(name).trim();
      const value = parseFloat(raw);
      return raw.endsWith('rem') ? value * rootFont : value;
    };
    const expected =
      px('--space-1') + px('--text-caption') * px('--leading-label') + px('--space-6');
    return {
      actual: tier.getBoundingClientRect().top - group.getBoundingClientRect().bottom,
      expected,
    };
  });
  expect(measured.actual, '成员标题到主力层的间距要与有无体检时间行一致').toBeCloseTo(
    measured.expected,
    0,
  );
}

async function shotSettings(
  app: Awaited<ReturnType<typeof launchApp>>['electronApp'],
  page: Page,
  theme: 'light' | 'dark',
  width: number,
  state: string,
): Promise<void> {
  await setWindowWidth(app, width);
  await prepareShot({ electronApp: app, page, theme, width });
  await page.setViewportSize({ width, height: 920 });
  await page.locator('.settings-page').evaluate((node) => {
    const group = node.querySelector('[data-group="成员"]');
    const sticky = node.querySelector('.settings-sticky');
    if (group === null || sticky === null) return;
    node.scrollTop =
      group.getBoundingClientRect().top +
      node.scrollTop -
      sticky.getBoundingClientRect().height -
      8;
  });
  await expect(page.locator('[data-group="成员"] > .settings-group-title')).toBeVisible();
  await expectHeaderGap(page);
  await expect(page.locator('[data-tier="主力层"] > .settings-member-tier-title')).toBeVisible();
  await expect(page.locator('[data-member="claude"]')).toBeVisible();
  await expect(
    page.locator('[data-tier="辅助蜂群"] .settings-member-list > .settings-member-add'),
  ).toBeVisible();
  const shot = await page.locator('.settings-page').screenshot({
    path: test.info().outputPath(shotFileName('成员注册表-' + state, theme, width)),
  });
  const contrast = await page.evaluate(
    async ({ base64 }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      if (context === null) throw new Error('画布不可用');
      context.drawImage(image, 0, 0);
      const target = document.querySelector('#dispatch-rest-feng');
      const settings = document.querySelector('.settings-page');
      if (target === null || settings === null) throw new Error('找不到关态开关');
      const thumb = target.querySelector('.settings-switch-thumb');
      if (thumb === null) throw new Error('找不到开关圆钮');
      const pageRect = settings.getBoundingClientRect();
      const switchRect = target.getBoundingClientRect();
      const thumbRect = thumb.getBoundingClientRect();
      const at = (x: number, y: number): readonly [number, number, number] => {
        const data = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
      };
      const channel = (value: number): number => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (rgb: readonly [number, number, number]): number =>
        0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
      const ratio = (
        a: readonly [number, number, number],
        b: readonly [number, number, number],
      ): number => {
        const one = luminance(a);
        const two = luminance(b);
        return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
      };
      const localX = (value: number): number => value - pageRect.left;
      const localY = (value: number): number => value - pageRect.top;
      const thumbColor = at(
        localX(thumbRect.left) + thumbRect.width / 2,
        localY(thumbRect.top) + thumbRect.height / 2,
      );
      const trackColor = at(
        localX(switchRect.left) + switchRect.width - 8,
        localY(switchRect.top) + switchRect.height / 2,
      );
      const pageColor = at(4, 4);
      return {
        thumbTrack: ratio(thumbColor, trackColor),
        trackPage: ratio(trackColor, pageColor),
      };
    },
    { base64: shot.toString('base64') },
  );
  expect(contrast.thumbTrack, '关态圆钮对轨道要 ≥3:1').toBeGreaterThanOrEqual(3);
  expect(contrast.trackPage, '关态轨道对页面底色要 ≥3:1').toBeGreaterThanOrEqual(3);
}

function tempConfig(): { root: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), 's34a6-shots-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, SAMPLE, 'utf8');
  return { root, file };
}

async function captureState(
  state: string,
  report: unknown,
  verify: (page: Page) => Promise<void>,
): Promise<void> {
  const { root, file } = tempConfig();
  const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
  try {
    const { page, electronApp } = launched;
    await startupHealthDone(electronApp);
    await openSettings(page);
    await setHealth(electronApp, report);
    await verify(page);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotSettings(electronApp, page, theme, width, state);
      }
    }
  } finally {
    await launched.electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('S34a6 截图：正常', async () => {
  test.setTimeout(180_000);
  await captureState('正常', healthReport(), async (page) => {
    await expect(page.locator('[data-member="antigravity"]')).toContainText(
      '这一期还没接进来，暂时派不了活',
    );
    await expect(page.getByRole('switch', { name: 'Antigravity在岗' })).toHaveCount(0);
    await expect(page.locator('[data-member="antigravity"]')).not.toContainText('在岗');
  });
});

test('S34a6 截图：体检还没出结果', async () => {
  test.setTimeout(180_000);
  await captureState('体检还没出结果', null, async (page) => {
    await expect(page.locator('[data-member="claude"] .settings-member-description')).toContainText(
      '正在查能不能干活',
    );
    await expect(
      page.locator('[data-member="antigravity"] .settings-member-description'),
    ).toContainText('这一期还没接进来，暂时派不了活');
  });
});

test('S34a6 截图：有成员没装', async () => {
  test.setTimeout(180_000);
  await captureState('有成员没装', healthReport(['Codex']), async (page) => {
    const codex = page.locator('[data-member="codex"]');
    await expect(codex).toContainText('这台电脑上还没装，装完就能一起派活');
    await expect(codex.getByRole('button', { name: '看怎么装' })).toBeVisible();
    await expect(codex.getByRole('switch', { name: 'Codex在岗' })).toHaveCount(0);
    await expect(codex).not.toContainText('在岗');
    await expect(page.locator('[data-member="antigravity"]')).toContainText(
      '这一期还没接进来，暂时派不了活',
    );
    await expect(page.locator('[data-member="antigravity"]')).not.toContainText('看怎么装');
    await expect(page.getByRole('switch', { name: 'Antigravity在岗' })).toHaveCount(0);
    await expect(page.locator('[data-member="antigravity"]')).not.toContainText('在岗');
  });
});

test('S34a6 截图：写入失败', async () => {
  test.setTimeout(180_000);
  const { root, file } = tempConfig();
  const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
  try {
    const { page, electronApp } = launched;
    await startupHealthDone(electronApp);
    await openSettings(page);
    await setHealth(electronApp, healthReport());
    rmSync(file);
    await page.getByRole('switch', { name: 'Codex在岗' }).click();
    const codex = page.locator('[data-member="codex"]');
    await expect(codex).toContainText('没存上：派活配置文件不见了，开关回到了原来的样子。');
    const failureText = await codex.innerText();
    expect(failureText).not.toMatch(/Error invoking|dispatch:patch|ENOENT|[A-Za-z]:\\/);
    // 红字排在成员说明下面，不夹在块头和说明中间
    const descBox = await codex.locator('.settings-member-description').boundingBox();
    const errorBox = await codex.locator('.settings-member-save-error').boundingBox();
    expect(descBox).not.toBeNull();
    expect(errorBox).not.toBeNull();
    expect(errorBox!.y).toBeGreaterThanOrEqual(descBox!.y + descBox!.height - 1);
    for (const theme of THEMES) {
      for (const width of SHOT_WIDTHS) {
        await shotSettings(electronApp, page, theme, width, '写入失败');
      }
    }
  } finally {
    await launched.electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
