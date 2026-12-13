// 覆盖：plugins/dispatch
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

interface Config {
  ['派活名额']: { ['成员']: Record<string, unknown>[] };
}
function parseConfig(text: string): Config {
  return JSON.parse(text) as Config;
}

const SAMPLE = `{
  "说明": "别动我",
  "派活名额": {
    "成员": [
      {
        "名称": "风",
        "上限": 1,
        "锁前缀": "派命令行子代理-风-"
      },
      {
        "名称": "Marvis",
        "上限": 2,
        "锁前缀": "pai-marvis-"
      }
    ]
  },
  "测试用": { "claude": { "程序": "x" } }
}
`;

test('成员组：上限与休息只读写派活配置.json 的临时副本', async () => {
  const root = mkdtempSync(join(tmpdir(), 's09r3-e2e-'));
  const file = join(root, '派活配置.json');
  writeFileSync(file, SAMPLE, 'utf8');
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({ env: { FENG_DISPATCH_CONFIG: file } });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.locator('[data-settings-key="dispatch.feng.limit"]')).toBeVisible();

    // 读到配置里的上限，不是默认值
    await expect(page.locator('#dispatch-limit-feng')).toHaveValue('1');
    await expect(page.locator('#dispatch-limit-marvis')).toHaveValue('2');

    // 改风的上限：只动那一项，其余原样
    await page.locator('#dispatch-limit-feng').fill('4');
    await page.locator('#dispatch-limit-feng').blur();
    await expect
      .poll(() => parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][0]!['上限'])
      .toBe(4);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('"说明": "别动我"');
    expect(text).toContain('"上限": 2');
    expect(text).toContain('"锁前缀": "派命令行子代理-风-"');

    // 打开定时休息：写三个框，出下次休息小字
    const sw = page.locator('#dispatch-rest-marvis');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByText(/下次休息/)).toBeVisible();
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    const rest = parsed['派活名额']['成员'][1]!['休息'] as Record<string, unknown>;
    expect(rest['每隔分钟']).toBe(120);
    expect(rest['休息分钟']).toBe(30);

    // 关掉定时休息：只删休息
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][1]!['休息']).toBeUndefined();
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('成员组：配置不在时显示原因，不给默认值', async () => {
  const root = mkdtempSync(join(tmpdir(), 's09r3-e2e-missing-'));
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({
      env: { FENG_DISPATCH_CONFIG: join(root, '没有.json') },
    });
    electronApp = launched.electronApp;
    const { page } = launched;
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    // 文字 063f973 统一改过：说读不到、说清哪几项暂时改不了；不拿默认值顶上，所以没有各成员的上限框。
    await expect(page.getByText(/没能读到成员设置/)).toBeVisible();
    await expect(page.getByText(/暂时改不了/)).toBeVisible();
    await expect(page.locator('input[aria-label$="同时最多干几件"]')).toHaveCount(0);
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('成员组：第一次打开在数据目录里照默认建派活配置，风和 Marvis 各 2 个；改了派活马上照新的', async () => {
  // 不指临时副本：走第一次打开的默认位置（临时数据目录里），看它自己建出来。
  const { electronApp, page, dataDir } = await launchApp({
    useTempDataDir: true,
    env: { FENG_DISPATCH_CONFIG: '' },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    const file = join(dataDir!, '派活配置.json');
    expect(existsSync(file)).toBe(true);
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await expect(page.locator('#dispatch-limit-feng')).toHaveValue('2');
    await expect(page.locator('#dispatch-limit-marvis')).toHaveValue('2');

    await page.locator('#dispatch-limit-feng').fill('3');
    await page.locator('#dispatch-limit-feng').blur();
    await expect
      .poll(() => parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][0]!['上限'])
      .toBe(3);
    // 派活收到新的名额：它报回的指纹里风的上限是 3。
    await expect
      .poll(() =>
        electronApp.evaluate(() => {
          const debug = globalThis as typeof globalThis & {
            __fengAppDebug?: { dispatchStates?: readonly { quotaStamp?: string | null }[] };
          };
          return debug.__fengAppDebug?.dispatchStates?.at(-1)?.quotaStamp ?? '';
        }),
      )
      .toContain('feng:3:');
  } finally {
    await electronApp.close();
  }
});
