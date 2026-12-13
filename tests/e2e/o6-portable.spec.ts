// 覆盖：plugins/butler plugins/health apps/ui/src/components/health
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

interface GroupProbe {
  readonly id: string;
  readonly name: string;
}

interface MessageProbe {
  readonly id: string;
  readonly text: string;
  readonly sessionId?: string;
  readonly role?: string;
  readonly memberId?: string;
}

interface GroupStateProbe {
  readonly groups?: readonly GroupProbe[];
  readonly sessions?: readonly { readonly id: string; readonly groupId: string }[];
  readonly page?: { readonly messages: readonly MessageProbe[] };
}

interface DebugProbe {
  readonly groupStates?: readonly GroupStateProbe[];
}

function readDebug(electronApp: ElectronApplication): Promise<DebugProbe | undefined> {
  return electronApp.evaluate(
    () => (globalThis as typeof globalThis & { __fengAppDebug?: DebugProbe }).__fengAppDebug,
  );
}

test('O6 挡板：数据目录指到普通文件下面，只出挡板且基座没起', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pa-o6-block-'));
  const blockedRoot = join(scratch, '普通文件');
  writeFileSync(blockedRoot, '不是文件夹', 'utf8');
  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: join(blockedRoot, '数据') },
      skipConnectionWait: true,
    });
    electronApp = launched.electronApp;
    const { page } = launched;

    await expect(page.getByRole('heading', { name: '数据存不进去' })).toBeVisible();
    await expect(page.getByRole('button', { name: '再试一次' })).toBeVisible();
    await expect(page.getByRole('button', { name: '换个数据目录' })).toBeVisible();
    await expect(page.getByRole('button', { name: '打开日志文件夹' })).toBeVisible();

    const host = await page.evaluate(() => window.fengApp.getHostStatus());
    expect(host.pid).toBe(0);
    expect(host.connected).toBe(false);
  } finally {
    if (electronApp !== undefined) {
      await electronApp.close();
    }
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('O6 首次启动：测试数据目录下开关后自动建好「主对话」并说第一句', async () => {
  const { electronApp, page } = await launchApp({
    env: { FENG_FIRST_RUN: '1' },
  });
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    // 群插件在名单第一次到达时就自动建好「主对话」，不再建固定编号的管家群。
    await expect
      .poll(async () => {
        const states = (await readDebug(electronApp))?.groupStates ?? [];
        return states.some((state) => state.groups?.some((group) => group.name === '主对话'));
      })
      .toBe(true);

    // 建好主对话和写出第一句是两步，主对话先到；这句问候可能晚一拍，先等它真出现再取状态。
    await expect
      .poll(
        async () => {
          const states = (await readDebug(electronApp))?.groupStates ?? [];
          return states
            .flatMap((state) => state.page?.messages ?? [])
            .some((item) => item.id.startsWith('app-health-'));
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    const states = (await readDebug(electronApp))?.groupStates ?? [];
    const main = states
      .flatMap((state) => state.groups ?? [])
      .find((group) => group.name === '主对话');
    const session = states
      .flatMap((state) => state.sessions ?? [])
      .find((item) => item.groupId === main?.id);
    expect(session?.id).toBeTruthy();

    const message = states
      .flatMap((state) => state.page?.messages ?? [])
      .find((item) => item.id.startsWith('app-health-'));
    expect(message?.text).toContain('这台电脑上第一次打开');
    expect(message?.sessionId).toBe(session?.id);
    expect(message?.role).toBe('app');
    expect(message?.memberId).toBe('app');
  } finally {
    await electronApp.close();
  }
});
